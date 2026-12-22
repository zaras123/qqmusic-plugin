"""JPEG Motion Photo 1.0 and standalone MP4 for animated lyric cards."""
import asyncio
import base64
import os
import shutil
import tempfile
from pathlib import Path


def pack(jpg: bytes, mp4: bytes) -> bytes:
    if not (jpg.startswith(b"\xff\xd8") and jpg.endswith(b"\xff\xd9") and mp4[4:8] == b"ftyp"):
        raise ValueError("Invalid still or motion stream")
    xmp = f'''<x:xmpmeta xmlns:x="adobe:ns:meta/">
    <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:Camera="http://ns.google.com/photos/1.0/camera/"
     xmlns:Container="http://ns.google.com/photos/1.0/container/"
     xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
     Camera:MotionPhoto="1" Camera:MotionPhotoVersion="1" Camera:MotionPhotoPresentationTimestampUs="0">
    <Container:Directory><rdf:Seq>
    <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary"/></rdf:li>
    <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="{len(mp4)}"/></rdf:li>
    </rdf:Seq></Container:Directory>
    </rdf:Description></rdf:RDF></x:xmpmeta>'''
    payload=b'http://ns.adobe.com/xap/1.0/\0'+xmp.encode()
    pos=4+int.from_bytes(jpg[4:6],'big') if jpg[2:4]==b'\xff\xe0' else 2
    app1 = b"\xff\xe1" + (len(payload) + 2).to_bytes(2, "big") + payload
    return jpg[:pos] + app1 + jpg[pos:] + mp4


_encoder = None


async def find_encoder():
    global _encoder
    if _encoder and os.access(_encoder, os.X_OK):
        return _encoder
    # A minimal FFmpeg build may shadow a complete build on PATH.
    for folder in os.get_exec_path():
        if not os.path.isabs(folder):
            continue
        exe = shutil.which("ffmpeg", path=folder)
        if not exe or Path(exe).parent.resolve() != Path(folder).resolve():
            continue
        proc = await asyncio.create_subprocess_exec(
            exe, "-hide_banner", "-encoders", stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            listing, _ = await proc.communicate()
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        if b" libx264 " in listing:
            _encoder = exe
            return exe
    raise FileNotFoundError("FFmpeg with libx264")


async def _clip(page, work: Path) -> Path | None:
    """Capture 60 frames and encode the animated region into one silent MP4."""
    encoder = await find_encoder()
    session = await page.context.new_cdp_session(page)
    try:
        await session.send("Emulation.setDeviceMetricsOverride", {
            **page.viewport_size, "deviceScaleFactor": 1, "mobile": False,
        })
        script = Path(__file__).parent / "resources/shared/media-motion.js"
        region = await page.evaluate(script.read_text(encoding="utf-8-sig"))
        if not region:
            return None
        cols, rows = region["cols"], region["rows"]
        batch = cols * rows
        area = {"x": 0, "y": 0, "width": region["w"] * cols,
                "height": region["h"] * rows, "scale": 1}

        async def snapshot(rect):
            shot = await session.send("Page.captureScreenshot", {
                "clip": rect, "format": "png", "captureBeyondViewport": rect is not area,
                "optimizeForSpeed": True,
            })
            return shot["data"]

        clip = work / "motion.mp4"
        base = await snapshot(region["base"])
        (work / "base.png").write_bytes(base64.b64decode(base))
        await page.evaluate("s => window.qqmAtlas(s)", base)
        # Keep the whole atlas onscreen instead of resizing the surface on every capture.
        await session.send("Emulation.setDeviceMetricsOverride", {
            "width": area["width"], "height": area["height"], "deviceScaleFactor": 1, "mobile": False,
        })
        for i in range(60 // batch):
            await page.evaluate("offset => window.qqmBatch(offset)", i * batch)
            (work / f"{i}.png").write_bytes(base64.b64decode(await snapshot(area)))
        graph = (
            "[0:v]format=yuv420p,loop=loop=-1:size=1:start=0[bg];"
            f"[1:v]untile={cols}x{rows}[motion];"
            f"[bg][motion]overlay={region['x']}:{region['y']}:shortest=1,"
            "crop=trunc(iw/2)*2:trunc(ih/2)*2"
        )
        proc = await asyncio.create_subprocess_exec(
            encoder, "-nostdin", "-v", "error", "-filter_complex_threads", "2",
            "-framerate", "20", "-i", "base.png", "-framerate", f"20/{batch}", "-i", "%d.png",
            "-filter_complex", graph, "-frames:v", "60", "-c:v", "libx264", "-threads", "2",
            "-preset", "veryfast", "-pix_fmt", "yuv420p", "-crf", "16", "-movflags", "+faststart", "-an", clip.name,
            cwd=work, stderr=asyncio.subprocess.PIPE,
        )
        try:
            _, err = await proc.communicate()
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        if proc.returncode:
            raise RuntimeError(err.decode(errors="replace")[:180])
        if not clip.is_file():
            raise RuntimeError("FFmpeg 未产出视频")
        return clip
    finally:
        try:
            await session.detach()
        except Exception:  # noqa: BLE001
            pass


async def animate(page, target: Path):
    """Embed the animation into the still JPEG as a Motion Photo."""
    target = Path(target)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        work = Path(tmp)
        clip = await _clip(page, work)
        if clip is None:
            return
        result = work / target.name
        result.write_bytes(pack(target.read_bytes(), clip.read_bytes()))
        result.replace(target)


async def record(page, target: Path):
    """Render the animation as a standalone MP4 video (silent, yuv420p)."""
    target = Path(target)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        work = Path(tmp)
        clip = await _clip(page, work)
        if clip is None:
            raise RuntimeError("卡片没有可动画的媒体部件")
        clip.replace(target)
