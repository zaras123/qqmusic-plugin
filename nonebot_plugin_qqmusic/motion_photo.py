"""Standalone MP4 card output: generic deck animation and synced lyric player video."""
from __future__ import annotations

import asyncio
import base64
import math
import os
import shutil
import tempfile
from pathlib import Path

MAX_LYRIC_SECONDS = 12.0
MIN_LYRIC_SECONDS = 3.0
LYRIC_FPS = 20


def build_lyric_timeline(data, *, fps: int = LYRIC_FPS, max_seconds: float = MAX_LYRIC_SECONDS,
                         min_seconds: float = MIN_LYRIC_SECONDS) -> dict:
    """Build a bounded lyric/progress timeline from a rendered player page payload."""
    data = data if isinstance(data, dict) else {}
    groups = data.get("columns")
    if not isinstance(groups, (list, tuple)):
        groups = [data.get("left") or []]
        if data.get("right"):
            groups.append(data["right"])

    def number(value):
        try:
            result = float(value)
        except (TypeError, ValueError):
            return None
        return result if math.isfinite(result) else None

    lines = []
    for group in groups:
        if not isinstance(group, (list, tuple)):
            continue
        for row in group:
            if not isinstance(row, dict):
                continue
            text = str(row.get("text") or "")
            if not text.strip():
                continue
            at = number(row.get("time"))
            lines.append({"text": text, "time": at if at is not None and at >= 0 else None})
    if not lines:
        lines = [{"text": "暂无可用歌词", "time": None}]

    total = number(data.get("interval")) or 0.0
    if total <= 0:
        clock = str(data.get("duration") or "").strip()
        if ":" in clock and clock != "--:--":
            minutes, _, seconds = clock.partition(":")
            if minutes.isdigit() and seconds.isdigit():
                total = float(int(minutes) * 60 + int(seconds))
    timed = [line["time"] for line in lines if line["time"] is not None]
    start = number(data.get("pageStart"))
    if start is None:
        start = timed[0] if timed else 0.0
    end = number(data.get("pageEnd"))
    if end is None or end <= start:
        if total > start:
            end = total
        elif timed:
            end = max(max(timed), start) + 3.0
        else:
            end = start + min_seconds
    if end <= start:
        end = start + max(1.0, min_seconds)
    if total <= 0:
        total = max(end, 1.0)

    span = end - start
    frames = max(1, round(min(max_seconds, max(min_seconds, span)) * fps))
    duration = frames / fps
    return {
        "lines": lines,
        "start": round(start, 3),
        "end": round(end, 3),
        "total": round(total, 3),
        "duration": duration,
        "fps": fps,
        "frames": frames,
    }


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


async def _encode(encoder: str, work: Path, fps: int, target: Path):
    proc = await asyncio.create_subprocess_exec(
        encoder, "-nostdin", "-v", "error", "-framerate", str(fps), "-i", "%05d.jpg",
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-threads", "2",
        "-preset", "veryfast", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart",
        "-an", str(target), cwd=work, stderr=asyncio.subprocess.PIPE,
    )
    try:
        _, err = await proc.communicate()
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
    if proc.returncode:
        raise RuntimeError(err.decode(errors="replace")[:180])
    if not target.is_file():
        raise RuntimeError("FFmpeg 未产出视频")


async def _clip(page, work: Path) -> Path | None:
    """Capture 60 atlas frames and encode the animated deck region into one MP4."""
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


async def _record_lyric(page, target: Path, data: dict):
    """Render a lyric player card with synced progress, clock, motion and word-fill highlight."""
    timeline = build_lyric_timeline(data)
    encoder = await find_encoder()
    session = await page.context.new_cdp_session(page)
    try:
        await session.send("Emulation.setDeviceMetricsOverride", {
            **page.viewport_size, "deviceScaleFactor": 1, "mobile": False,
        })
        script = Path(__file__).parent / "resources/shared/lyric-video.js"
        await page.evaluate(script.read_text(encoding="utf-8-sig"))
        meta = await page.evaluate("opts => window.qqmCardVideo(opts)", timeline)
        frames = int(meta.get("frames") or timeline["frames"])
        geo = await page.evaluate(
            "() => { const el=document.querySelector('.page')||document.querySelector('.card')||document.body;"
            " const r=el.getBoundingClientRect(); return {x:r.left+scrollX,y:r.top+scrollY,w:r.width,h:r.height}; }"
        )
        clip = {
            "x": max(0, math.floor(geo["x"])),
            "y": max(0, math.floor(geo["y"])),
            "width": max(2, math.ceil(geo["w"])),
            "height": max(2, math.ceil(geo["h"])),
            "scale": 1,
        }
        with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
            work = Path(tmp)
            for index in range(frames):
                await page.evaluate("i => window.qqmCardVideoFrame(i)", index)
                shot = await session.send("Page.captureScreenshot", {
                    "clip": clip, "format": "jpeg", "quality": 92,
                    "captureBeyondViewport": True, "optimizeForSpeed": True,
                })
                (work / f"{index:05d}.jpg").write_bytes(base64.b64decode(shot["data"]))
            await _encode(encoder, work, int(meta.get("fps") or timeline["fps"]), target)
        return target
    finally:
        try:
            await session.detach()
        except Exception:  # noqa: BLE001
            pass


async def record(page, target: Path, data: dict | None = None):
    """Render a card as a silent MP4. Player pages get the synced lyric timeline."""
    target = Path(target).resolve()
    if data is not None:
        return await _record_lyric(page, target, data)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        work = Path(tmp)
        clip = await _clip(page, work)
        if clip is None:
            raise RuntimeError("卡片没有可动画的媒体部件")
        clip.replace(target)
    return target
