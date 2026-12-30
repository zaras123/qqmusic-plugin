from __future__ import annotations

import asyncio
import os
import re
import shutil
import time
from urllib.parse import urljoin, urlsplit
from uuid import uuid4
from pathlib import Path

import aiohttp
from astrbot.api.message_components import File, Record

from . import api as qqapi
from .quality import platform_quality_label, song_source
from .astrbot_transport import onebot, supports
from .features import safe_page

FFPROBE = shutil.which("ffprobe")

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"


_PASSIVE_LIMITED = {"qq_official", "qq_official_webhook", "weixin_official_account"}


def _is_passive_limited(event) -> bool:
    return event.get_platform_name() in _PASSIVE_LIMITED


def get_temp_dir(cfg: dict, plugin_dir: str) -> str:
    d = str(cfg.get("tempDir") or "temp/qqmusic")
    p = Path(d)
    if not p.is_absolute():
        p = Path(cfg.get("_data_dir") or plugin_dir) / p
    p.mkdir(parents=True, exist_ok=True)
    return str(p)


def _clean_track_text(s: str, max_len: int = 40) -> str:
    if not s:
        return ""
    s = str(s)
    s = s.replace("【", "(").replace("】", ")").replace("《", "(").replace("》", ")")
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > max_len:
        s = s[:max_len]
    return re.sub(r'[\\/:*?"<>|]', "", s).strip()


def build_music_filename(*, singer: str, title: str, ext: str = "") -> str:
    s = _clean_track_text(singer, 30)
    t = _clean_track_text(title, 40)
    base = f"{s}-{t}" if (s and t) else (s or t or "QQMusic")
    return f"{base}{ext}"


def _audio_ext(head: bytes) -> str:
    if head.startswith(b"fLaC"):
        return ".flac"
    if head.startswith(b"MAC "):
        return ".ape"
    if head.startswith(b"OggS"):
        return ".ogg"
    if head.startswith(b"RIFF") and head[8:12] == b"WAVE":
        return ".wav"
    if head[4:8] == b"ftyp":
        return ".m4a"
    # FLAC 可能带 ID3v2 标签，fLaC 标记在标签之后；只看前 32 字节会误判成 mp3，
    # 进而把 FLAC 当 mp3 交给语音组件，触发 invalid sync code / invalid frame header。
    if head.startswith(b"ID3") and len(head) >= 10:
        size = (
            ((head[6] & 0x7F) << 21)
            | ((head[7] & 0x7F) << 14)
            | ((head[8] & 0x7F) << 7)
            | (head[9] & 0x7F)
        )
        start = 10 + size
        if head[start : start + 4] == b"fLaC":
            return ".flac"
        if head[start : start + 4] == b"MAC ":
            return ".ape"
    if b"fLaC" in head[:4096]:
        return ".flac"
    if head.startswith(b"ID3") or (
        len(head) >= 2 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0
    ):
        return ".mp3"
    return ""


def _ext_for_quality(quality_hint: str, url: str) -> str:
    q = (quality_hint or "").lower()
    if q == "video":
        return ".mp4"
    if q in ("flac", "hires", "master", "atmos", "atmos_master", "ape"):
        return ".flac" if q != "ape" else ".ape"
    if q in ("m4a",):
        return ".m4a"
    u = (url or "").lower()
    # 与 JS send.js 对齐：显式扩展名优先，再按前缀推断
    for ext in (".ape", ".ogg", ".flac", ".m4a", ".mp3"):
        if ext in u:
            return ext
    if re.search(r"f000|rs01|rs02|q000", u):
        return ".flac"
    if re.search(r"a000|ape", u):
        return ".ape"
    if re.search(r"c400|m4a", u):
        return ".m4a"
    if re.search(r"m800|m500|mp3", u):
        return ".mp3"
    return ".mp3"


async def download_audio(
    url: str, save_dir: str, filename: str = "qqmusic",
    timeout_ms: int = 90000, quality_hint: str = "", user_key: str = "", *, client=None,
) -> dict:
    client = client or qqapi
    base = client._get_base()
    url = urljoin(base.rstrip("/") + "/", url)
    parsed = urlsplit(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password:
        raise RuntimeError("无效的媒体 URL")
    headers = {"User-Agent": UA, "Referer": "https://y.qq.com/", "Accept-Encoding": "identity"}
    if parsed.hostname == "music.126.net" or parsed.hostname.endswith(".music.126.net"):
        headers["Referer"] = "https://music.163.com/"
    if parsed.hostname == "bilivideo.com" or parsed.hostname.endswith((".bilivideo.com", ".bilivideo.cn", ".hdslb.com")):
        headers["Referer"] = "https://www.bilibili.com/"
    elif parsed.hostname.endswith((".kugou.com", ".kugou.net", ".kgimg.com")):
        headers["Referer"] = "https://www.kugou.com/"
    origin = urlsplit(base)
    authenticated = (parsed.scheme, parsed.netloc) == (origin.scheme, origin.netloc) and parsed.path.rsplit("/", 1)[-1] in {"file", "download", "relay"}
    if authenticated:
        token = client._get_token()
        if token:
            headers["x-api-token"] = token
            headers["Authorization"] = f"Bearer {token}"
        if user_key:
            headers["x-qqmusic-user"] = qqapi._sanitize_for_header(user_key)
    save = Path(save_dir)
    name = re.sub(r"[^\w.-]", "", filename) or "qqmusic"
    out = save / f"{name}_{uuid4().hex}.part"
    timeout = aiohttp.ClientTimeout(total=timeout_ms / 1000)
    max_size = 150 * 1024 * 1024
    size = 0
    try:
        async with aiohttp.ClientSession(timeout=timeout) as sess:
            async with sess.get(url, headers=headers, allow_redirects=not authenticated) as res:
                if res.status not in (200, 206):
                    detail = ""
                    try:
                        raw_head = await res.content.read(400)
                        text_head = raw_head.decode("utf-8", "ignore").strip()
                        if text_head.startswith("{"):
                            import json as _json
                            j = _json.loads(text_head)
                            detail = str(j.get("errMsg") or j.get("tip") or "")[:140]
                    except Exception:
                        pass
                    if authenticated and res.status in (401, 403):
                        raise RuntimeError(f"下载失败 HTTP {res.status}（API 拒绝访问{('：' + detail) if detail else ''}）")
                    raise RuntimeError(f"下载失败 HTTP {res.status}{('：' + detail) if detail else ''}")
                expected = res.content_length
                if (expected or 0) > max_size:
                    raise RuntimeError("媒体文件超过 150 MB")
                # read(n) may return a single network fragment, not the complete header.
                try:
                    head = await res.content.readexactly(4096)
                except asyncio.IncompleteReadError as exc:
                    head = exc.partial
                if not head:
                    raise RuntimeError("下载内容为空")
                if quality_hint == "video":
                    ext = ".mp4" if head[4:8] == b"ftyp" else ""
                else:
                    ext = _audio_ext(head)
                if not ext:
                    raise RuntimeError("下载内容不是已识别的媒体格式")
                with out.open("wb") as fh:
                    fh.write(head)
                    size = len(head)
                    async for data in res.content.iter_chunked(256 * 1024):
                        size += len(data)
                        if size > max_size:
                            raise RuntimeError("媒体文件超过 150 MB")
                        fh.write(data)
        if size < 256:
            raise RuntimeError("下载内容过小")
        if expected and expected > 0 and size < expected:
            raise RuntimeError("下载不完整")
        target = out.with_suffix(ext)
        out.replace(target)
        return {"filePath": str(target), "size": size}
    finally:
        out.unlink(missing_ok=True)


def _is_flac_tail_error(stderr: str) -> bool:
    """FFmpeg 8 treats QQ FLAC trailing bytes after the last frame as an extra packet."""
    text = str(stderr or "")
    if not all(token in text for token in ("invalid sync code", "invalid frame header", "decode_frame() failed")):
        return False
    return not re.search(
        r"overread|invalid residual|header crc mismatch|illegal sample rate|invalid channel|"
        r"reserved blocksize|broken stream|invalid padding",
        text,
        re.I,
    )


async def _capture_process(*args: str, timeout: float) -> tuple[int, bytes, bytes]:
    process = await asyncio.create_subprocess_exec(
        *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
    )
    try:
        out, err = await asyncio.wait_for(process.communicate(), timeout=timeout)
        return process.returncode or 0, out, err
    except BaseException:
        if process.returncode is None:
            process.kill()
            await process.wait()
        raise


async def _flac_without_tail(path: str) -> str | None:
    """Trim trailing bytes outside the FLAC stream only after a single benign underread.

    The trimmed copy must still pass a strict -xerror decode; mid-stream corruption is rejected.
    """
    source = Path(path).resolve()
    if source.suffix.lower() != ".flac":
        return None
    try:
        code, _, err = await _capture_process(
            "ffmpeg", "-nostdin", "-hide_banner", "-v", "debug", "-xerror",
            "-i", str(source), "-map", "0:a:0", "-vn", "-f", "null", "-",
            timeout=180,
        )
    except Exception:
        return None
    text = err.decode("utf-8", "ignore")
    if code == 0 or not _is_flac_tail_error(text):
        return None
    underreads = re.findall(r"underread: (\d+) orig size: (\d+)", text)
    if len(underreads) != 1 or text.count("decode_frame() failed") != 1:
        return None
    trim = int(underreads[0][0])
    raw = source.read_bytes()
    if not 0 < trim <= 65536 or trim >= len(raw):
        return None
    trimmed = source.with_name(f".{source.name}.tail-{uuid4().hex[:8]}.flac")
    try:
        trimmed.write_bytes(raw[:-trim])
        check, _, _ = await _capture_process(
            "ffmpeg", "-nostdin", "-hide_banner", "-v", "error", "-xerror",
            "-i", str(trimmed), "-map", "0:a:0", "-vn", "-f", "null", "-",
            timeout=180,
        )
    except Exception:
        trimmed.unlink(missing_ok=True)
        return None
    if check != 0:
        trimmed.unlink(missing_ok=True)
        return None
    return str(trimmed)


async def _ffmpeg_mp3(path: str, limit: int | None = None, *, compact: bool = False, onebot_voice: bool = False) -> str:
    suffix = "_compact.mp3" if compact else "_voice.mp3"
    output = str(Path(path).with_name(Path(path).stem + suffix))
    bitrate = "48k" if onebot_voice else ("64k" if compact else "128k")

    def build_args(source: str) -> list[str]:
        args = ["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-i", source, "-vn"]
        if limit:
            args += ["-t", str(limit)]
        if onebot_voice:
            args += ["-ac", "1", "-ar", "24000"]
        return [*args, "-c:a", "libmp3lame", "-b:a", bitrate, output]

    async def run_once(source: str) -> tuple[bool, str]:
        try:
            code, _, err = await _capture_process(*build_args(source), timeout=45)
            stat = Path(output).stat() if Path(output).exists() else None
            return code == 0 and stat is not None and stat.st_size >= 256, err.decode("utf-8", "ignore")
        except BaseException:
            Path(output).unlink(missing_ok=True)
            raise

    try:
        ok, err = await run_once(path)
        if not ok and Path(path).suffix.lower() == ".flac" and _is_flac_tail_error(err):
            trimmed = await _flac_without_tail(path)
            if trimmed:
                try:
                    Path(output).unlink(missing_ok=True)
                    ok, _ = await run_once(trimmed)
                finally:
                    Path(trimmed).unlink(missing_ok=True)
        if not ok or not Path(output).exists() or Path(output).stat().st_size < 256:
            raise RuntimeError("音频转码失败")
    except BaseException:
        Path(output).unlink(missing_ok=True)
        raise
    return output


def _uncertain(exc):
    # aiocqhttp wraps WebSocket timeouts in NetworkError.
    return isinstance(exc, (TimeoutError, ConnectionError)) or type(exc).__name__ == "NetworkError"


async def _voice_parts(voice, files):
    # 48 kbps CBR: retry only long records, never flood a chat with an entire podcast.
    size = Path(voice).stat().st_size
    if not 55 * 6000 < size < 660 * 6000:
        return []
    prefix = uuid4().hex
    folder = Path(voice).parent
    proc = await asyncio.create_subprocess_exec(
        "ffmpeg", "-nostdin", "-loglevel", "error", "-i", voice, "-map", "0:a:0",
        "-c:a", "copy", "-f", "segment", "-segment_time", "55", "-reset_timestamps", "1",
        str(folder / (prefix + "-%03d.mp3")),
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        code = await asyncio.wait_for(proc.wait(), 20)
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
        parts = sorted(folder.glob(prefix + "-*.mp3"))
        files.update(map(str, parts))
    if code or not 2 <= len(parts) <= 12 or any(p.stat().st_size < 256 for p in parts):
        return []
    return parts


async def _probe_codec(path: str) -> str:
    if not FFPROBE:
        return "unknown"
    try:
        process = await asyncio.create_subprocess_exec(
            FFPROBE,
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "csv=p=0",
            path,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        out, _ = await asyncio.wait_for(process.communicate(), timeout=15)
        return out.decode("utf-8", "ignore").strip() if process.returncode == 0 else ""
    except Exception:
        return ""


async def _audio_ok(path: str) -> bool:
    # 没有 ffprobe 时不做拦截，避免把正常文件误判成损坏。
    if not FFPROBE:
        return True
    return bool(await _probe_codec(path))


async def _probe_duration(path: str) -> float:
    if not FFPROBE:
        return 0.0
    try:
        process = await asyncio.create_subprocess_exec(
            FFPROBE,
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            path,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        out, _ = await asyncio.wait_for(process.communicate(), timeout=15)
        return float(out.decode("utf-8", "ignore").strip() or 0) if process.returncode == 0 else 0.0
    except Exception:
        return 0.0


async def _duration_ok(path: str, expected_seconds: float) -> bool:
    """原曲时长已知时，明显更短的音频（30/45s 试听片段）不算完整音频；没有 ffprobe 时不拦截。"""
    if not FFPROBE or expected_seconds <= 0:
        return True
    got = await _probe_duration(path)
    return got <= 0 or got >= expected_seconds * 0.85


def _schedule_cleanup(file_path: str, keep_sec: int):
    delay = max(0, keep_sec)
    if delay == 0:
        try:
            Path(file_path).unlink(missing_ok=True)
        except Exception:
            pass
        return
    loop = asyncio.get_event_loop()

    def _rm():
        try:
            Path(file_path).unlink(missing_ok=True)
        except Exception:
            pass

    loop.call_later(delay, _rm)


def cleanup_temp_dir(cfg: dict, plugin_dir: str, *, max_age_sec: int = 600) -> int:
    """Remove orphan files left in the plugin media temp dir."""
    root = Path(get_temp_dir(cfg, plugin_dir))
    cutoff = time.time() - max(0, int(max_age_sec))
    removed = 0
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        try:
            if path.stat().st_mtime <= cutoff:
                path.unlink(missing_ok=True)
                removed += 1
        except Exception:
            continue
    return removed


def _write_bytes(path: str, data: bytes):
    Path(path).write_bytes(data)


async def send_native_music_card(event, platform_type: str, music_id: str) -> bool:
    return await _music_card(event, {"type": platform_type, "id": str(music_id)})


async def _music_card(event, data: dict) -> bool:
    if not supports(event, "music") or not hasattr(event, "get_group_id"):
        return False
    try:
        action = "send_group_msg" if event.get_group_id() else "send_private_msg"
        result = await onebot(event, action, {"message": [{"type": "music", "data": data}]})
        return not isinstance(result, dict) or result.get("retcode", 0) in (0, "0")
    except Exception:
        return False


async def send_custom_music_card(event, *, url, audio, title, image="", content="") -> bool:
    # Never expose a private/authenticated stream in a native card payload.
    stream = urlsplit(audio or "")
    if stream.scheme != "https" or not stream.hostname or not any(
        stream.hostname == d or stream.hostname.endswith("." + d) for d in ("qq.com", "gtimg.cn", "qqmusic.qq.com")
    ):
        return False
    if stream.username or stream.password or stream.query:
        return False
    return await _music_card(event, {"type": "custom", "url": url, "audio": audio,
                                     "title": title, "image": image, "content": content})


def _publish_receipt(event, result, media):
    result = dict(result)
    if media == "video":
        result["videoSent"] = result.get("ok") is True
    else:
        result.setdefault("audioSent", False)
    capture = getattr(event, "qqmusic_mcp_receipt", None)
    if callable(capture):
        capture(result)
    return result


async def deliver_song(plugin, event, song, play, *, cfg, plugin_dir, options=None, rendered_path=None) -> dict:
    options = options or {}
    title, singer = song.get("songName") or "未知歌曲", song.get("singerName") or "未知歌手"
    platform = event.get_platform_name()
    preview = options.get("preview", False)
    media = play.get("raw") if isinstance(play.get("raw"), dict) else play
    source = song_source(song)
    user_key = play.get("userKey") or plugin._user_key(event)
    if source != "apple" and cfg.get("forceMasterAccount", True):
        user_key = cfg.get("publicAccount") or cfg.get("lastLoginUserKey") or user_key
    mid = str(song.get("songmid") or "")
    page = safe_page(song.get("pageUrl"))
    if not page and source == "qq" and re.fullmatch(r"[A-Za-z0-9]+", mid):
        page = f"https://y.qq.com/n/ryqq/songDetail/{mid}"
    text = f"{'试听 · ' if preview else ''}{title} - {singer}"
    # 音质名按平台自己的口径（QQ 表只兜底）；外部曲目别显示成 QQ 叫法或英文档位值
    label = platform_quality_label(play)
    if label and not preview:
        text += f" · {label}"
    text = text if cfg.get("sendTextInfo", True) and not options.get("skipTextInfo") else ""
    url = play.get("url")
    card_ok = False
    if not preview and not media.get("local") and source == "qq" and cfg.get("sendNativeCard") and not options.get("skipNativeCard") and song.get("songid"):
        card_ok = await send_native_music_card(event, "qq", song["songid"])
    if not card_ok and not preview and not media.get("local") and page and url and cfg.get("sendCustomCard") and not options.get("skipCustomCard"):
        card_ok = await send_custom_music_card(event, url=page, audio=url, title=title, image=song.get("cover", ""), content=singer)
    if not url:
        if text:
            await plugin._reply(event, text + "\n未获取到播放链接")
        return _publish_receipt(event, {"ok": card_ok, "reason": "no_url"}, "audio")
    want_voice = cfg.get("sendVocal", True) and supports(event, "record")
    want_file = cfg.get("uploadFile", True) and supports(event, "file")
    if not (want_voice or want_file):
        if not card_ok:
            await plugin._reply(event, "\n".join(x for x in [text, "此会话无法发送音频。", page] if x))
        return _publish_receipt(event, {"ok": card_ok, "reason": "no_media"}, "audio")
    files = set()
    sent = False
    stage = "download"
    reason = ""
    download_error = ""
    import time as _time
    _t0 = _time.monotonic()
    _stages = []
    try:
        async def fetch_audio(candidate, quality):
            if rendered_path is not None:
                return {"filePath": rendered_path}
            return await download_audio(
                candidate, get_temp_dir(cfg, plugin_dir), "preview" if preview else "qqmusic",
                int(cfg.get("downloadTimeout") or 90000), str(quality or ""), user_key,
                client=qqapi.for_plugin(plugin),
            )

        dl = None
        last_dl_exc = None
        local_qq = media.get("local") and source == "qq" and re.fullmatch(r"[A-Za-z0-9]{10,20}", mid)
        is_ext = source and source != "qq" and not media.get("local") and mid
        try:
            dl = await fetch_audio(url, play.get("quality"))
        except Exception as exc:
            last_dl_exc = exc
            low_q = "standard" if source == "netease" else "128" if source == "kugou" else "auto"
            if local_qq:
                try:
                    fresh = await qqapi.for_plugin(plugin).song_url(
                        mid, type_=str(play.get("quality") or "auto"), user_key=user_key,
                        fallback=cfg.get("qualityFallback", True), official_only=True, source=source)
                    if fresh.get("url") and not fresh.get("local") and fresh["url"] != url:
                        dl = await fetch_audio(fresh["url"], fresh.get("quality"))
                        last_dl_exc = None
                except Exception as retry_exc:
                    last_dl_exc = retry_exc
            elif is_ext and re.search(r"HTTP (?:401|403|404|410)\b", str(exc)):
                # 外源 CDN 403：先补低档新鲜直链，再补 API 服务端代传地址，逐个尝试
                from urllib.parse import urlencode
                extra_urls = []
                try:
                    fresh = await qqapi.for_plugin(plugin).song_url(
                        mid, type_=low_q, user_key=user_key, fallback=True, official_only=True, source=source)
                    if fresh.get("url") and not fresh.get("local") and fresh["url"] != url:
                        extra_urls.append(fresh["url"])
                except Exception:
                    pass
                if "/song/relay" not in url:
                    try:
                        api_client = qqapi.for_plugin(plugin)
                        get_base_fn = getattr(api_client, "_get_base", None) or qqapi._get_base
                        base_u = str(get_base_fn() or "").rstrip("/")
                        if base_u:
                            relay_u = f"{base_u}/song/relay?" + urlencode({"id": str(mid), "quality": low_q, "local": "0"})
                            extra_urls.append(relay_u)
                    except Exception:
                        pass
                tried_urls = {url}
                for cand in extra_urls:
                    if cand in tried_urls:
                        continue
                    tried_urls.add(cand)
                    try:
                        dl = await fetch_audio(cand, low_q)
                        last_dl_exc = None
                        break
                    except Exception as cand_exc:
                        last_dl_exc = cand_exc
            if dl is None:
                download_error = str(last_dl_exc or exc)
                raise last_dl_exc or exc
        _stages.append(f"download={_time.monotonic() - _t0:.1f}s")
        stage = "validate"
        path = dl["filePath"]
        files.add(path)
        if str(play.get("quality") or "") != "video" and not await _audio_ok(path):
            fresh = None
            if source == "qq" and re.fullmatch(r"[A-Za-z0-9]{10,20}", mid):
                try:
                    fresh = await qqapi.for_plugin(plugin).song_url(
                        mid,
                        type_="128",
                        user_key=user_key,
                        fallback=cfg.get("qualityFallback", True),
                        official_only=True,
                    )
                except Exception:
                    fresh = None
            if fresh and fresh.get("url") and not fresh.get("local") and fresh["url"] != url:
                dl = await fetch_audio(fresh["url"], fresh.get("quality") or "128")
                path = dl["filePath"]
                files.add(path)
            if not await _audio_ok(path):
                raise RuntimeError("音频文件无法解码")
        if not preview and str(play.get("quality") or "") != "video":
            expected_seconds = float(play.get("durationSeconds") or song.get("durationSeconds") or song.get("interval") or 0)
            if not await _duration_ok(path, expected_seconds):
                raise RuntimeError("音频时长明显短于原曲，疑似试听片段，已拒绝发送")

        if preview:
            stage = "transcode"
            path = await _ffmpeg_mp3(path, max(5, min(60, int(cfg.get("previewSec", 30)))))
            files.add(path)
        def log_rejection(route, fp, exc):
            target = Path(fp)
            try:
                size = target.stat().st_size
            except OSError:
                size = -1
            plugin._log_warn(
                f"音频投递失败 platform={platform} stage={stage} route={route} "
                f"ext={target.suffix} bytes={size} error={type(exc).__name__}"
            )

        async def send_voice_once():
            nonlocal text, sent, stage
            stage = "transcode"
            voice = await _ffmpeg_mp3(path, onebot_voice=platform == "aiocqhttp")
            files.add(voice)
            _stages.append(f"transcode={_time.monotonic() - _t0:.1f}s")
            stage = "send_voice"
            if platform == "aiocqhttp" and text:
                await plugin._reply(event, text)
                text = ""
            try:
                await plugin._send_chain(event, plugin._plain(text) if text else None, Record.fromFileSystem(voice))
            except Exception as exc:
                log_rejection("record", voice, exc)
                if platform != "aiocqhttp" or _uncertain(exc):
                    raise
                parts = await _voice_parts(voice, files)
                if not parts:
                    raise
                for index, part in enumerate(parts, 1):
                    try:
                        await plugin._send_chain(event, Record.fromFileSystem(str(part)))
                    except Exception as part_exc:
                        log_rejection(f"part_{index}_of_{len(parts)}", part, part_exc)
                        raise
                    if index < len(parts):
                        await asyncio.sleep(0.5)
            sent = True
            text = ""

        if want_voice:
            try:
                await send_voice_once()
            except Exception as exc:
                reason = "transcode_failed" if stage == "transcode" else "voice_send_failed"
                plugin._log_warn(f"音频投递失败 stage={stage} reason={reason} error={type(exc).__name__}")

        _stages.append(f"voice={_time.monotonic() - _t0:.1f}s")
        if want_file:
            stage = "send_file"
            async def send_file_once(fp: str) -> None:
                name = build_music_filename(singer=singer, title=title, ext=Path(fp).suffix)
                # OneBot 的 File 消息段在 NapCat/Lagrange 上常被 retcode 0 吞掉，
                # 表现为“开了文件发送但群里没有文件”。aiocqhttp 优先走标准上传接口。
                if (
                    platform == "aiocqhttp"
                    and hasattr(event, "get_group_id")
                    and hasattr(event, "get_sender_id")
                ):
                    action = "upload_group_file" if event.get_group_id() else "upload_private_file"
                    for inline in (False, True):
                        try:
                            receipt = await onebot(event, action, {"file": fp, "name": name, "inline": inline})
                            if receipt is False or (isinstance(receipt, dict) and (
                                receipt.get("retcode", 0) not in (0, "0")
                                or receipt.get("status") == "failed"
                            )):
                                raise RuntimeError("OneBot 文件上传被拒绝")
                            return
                        except Exception as upload_exc:
                            if _uncertain(upload_exc):
                                raise
                            log_rejection(action + ("_inline" if inline else "_path"), fp, upload_exc)
                            # A second file URI still requires a shared filesystem.
                            if not inline and Path(fp).stat().st_size > 12 * 1024 * 1024:
                                raise
                await plugin._send_chain(event, plugin._plain(text) if text else None, File(name, file=fp))

            file_sent = False
            try:
                # 优先发原始文件，尽量保留无损；官方接口拒绝大 FLAC 时再降级压缩 MP3。
                await send_file_once(path)
                file_sent = True
            except Exception as exc:
                reason = "file_send_failed"
                log_rejection("original", path, exc)
                # 超时可能已投递，不重复发送。压缩文件与语音分开，避免覆盖异步读取中的文件。
                if not _uncertain(exc):
                    try:
                        compressed = await _ffmpeg_mp3(path, compact=True)
                        files.add(compressed)
                        if Path(compressed).stat().st_size < Path(path).stat().st_size:
                            try:
                                await send_file_once(compressed)
                                file_sent = True
                            except Exception as retry_exc:
                                log_rejection("compact", compressed, retry_exc)
                    except Exception as fallback_exc:
                        log_rejection("transcode_compact", path, fallback_exc)
            if file_sent:
                sent = True
        _stages.append(f"file={_time.monotonic() - _t0:.1f}s")
    except Exception as exc:
        if not download_error:
            download_error = str(exc)
        reason = {"download": "download_failed", "validate": "invalid_audio", "transcode": "transcode_failed"}.get(stage, "delivery_failed")
        plugin._log_warn(f"音频投递失败 stage={stage} reason={reason} error={type(exc).__name__}")
    finally:
        keep = int(cfg.get("keepFileSec", 60))
        if sent and not preview and rendered_path is None:
            # Normal song delivery: components have already consumed the path.
            keep = 0
        for path in files:
            _schedule_cleanup(path, keep)
        plugin._log_info(f"歌曲投递耗时: {' '.join(_stages)} total={_time.monotonic() - _t0:.1f}s")
    if sent and not preview and rendered_path is None:
        try:
            await plugin._runtime_record(event, song)
        except Exception as exc:
            plugin._log_warn(f"本地听歌统计写入失败（{type(exc).__name__}）")
    if not sent:
        reason = reason or "delivery_failed"
    if not sent:
        hint = {
            "download_failed": "音频下载失败，请检查音源链接有效期和服务器网络。",
            "invalid_audio": "音源文件无法解码，请换音质或音源重试。",
            "transcode_failed": "音频转码失败，请检查服务器 ffmpeg 是否可用。",
            "voice_send_failed": "语音发送被适配器拒绝，请检查适配器日志和文件发送开关。",
            "file_send_failed": "音频文件发送失败，请检查适配器日志和文件大小限制。",
        }.get(reason, "音频未能投递，请检查适配器日志。")
        if reason == "download_failed":
            status_m = re.search(r"HTTP (\d{3})", download_error or "")
            status_label = f"（HTTP {status_m.group(1)}）" if status_m else ""
            if "API 拒绝访问" in (download_error or ""):
                hint = f"音频下载被 API 服务拒绝{status_label}。这不是音源账号问题，请检查插件 API Token 是否与 API 端一致，或检查 API 的 IP 白名单与封禁列表。"
            elif media.get("local"):
                hint = f"本地曲库文件读取失败{status_label}，请检查 API 服务器上的曲库文件是否完整可用。"
            elif source == "netease":
                hint = f"网易云音频链接鉴权未通过{status_label}（已尝试降低音质重取和 API 代传）。可发送 #qqm网易云音质 标准 降档后再点歌，或确认扫码账号有这首歌的播放权限。"
            elif source != "qq":
                hint = f"当前音源音频下载失败{status_label}（已尝试降档与代传），可稍后重试、换音质或切换其它音源。"
            else:
                hint = f"音频下载失败{status_label}，请检查 QQ 音乐登录状态与服务器网络后重试。"
        if "疑似试听片段" in (download_error or ""):
            hint = "音源只返回了试听片段（时长明显短于原曲），已拒绝发送。请登录有该曲版权的账号、切换其它音源或换一首歌。"
        await plugin._reply(event, "\n".join(x for x in [text, hint, page] if x))
    return _publish_receipt(event, {"ok": sent or card_ok, "audioSent": sent, "cardSent": card_ok, "downloaded": bool(files),
            "stage": "sent" if sent else stage, "reason": "" if sent else reason}, "audio")


async def deliver_video(
    plugin,
    event,
    mv: dict,
    url: str,
    *,
    cfg: dict,
    plugin_dir: str,
    download: bool = False,
    extra: list | None = None,
) -> dict:
    """发送 MV 视频（多适配器降级链）：

    - 受限平台（qq_official 被动回复受限）：跳过 URL 直发（官方 API 不支持外链视频直发），
      直接落盘发文件；extra（如 MV 详情卡图片）并入同一条消息省被动回复额度
    - 播放（其余平台）：Video.fromURL 直发 → 失败落盘 → 发下载文件（File，全平台支持）
    - 下载：落盘后直接发下载文件（File 主发送）
    - File 也失败：再试 Video.fromFileSystem（内嵌视频）
    - 全部失败：返回 filePath 供调用方兜底，最终回退 URL 文本

    返回 {"ok": bool, "reason": str, "url": str, "filePath": str}
    """
    from astrbot.api.message_components import File, Video

    title = mv.get("mvtitle") or mv.get("name") or mv.get("songName") or "MV"
    extra = list(extra or [])
    local_path = ""
    keep_sec = int(cfg.get("keepFileSec", 120))
    passive_limited = _is_passive_limited(event)
    if not (supports(event, "file") or supports(event, "video")):
        return _publish_receipt(event, {"ok": False, "reason": "unsupported", "url": "", "filePath": ""}, "video")
    file_name = _clean_track_text(title, 30) + ".mp4"

    async def _download() -> str:
        save_dir = get_temp_dir(cfg, plugin_dir)
        timeout = int(cfg.get("downloadTimeout") or 120000)
        dl = await download_audio(
            url, save_dir, "mv_" + _clean_track_text(title, 30), timeout, "video",
            client=qqapi.for_plugin(plugin),
        )
        return dl["filePath"]

    if download:
        try:
            local_path = await _download()
        except Exception as err:
            plugin._log_warn(f"MV 下载失败: {err}")

    if not local_path and not download and not passive_limited:
        # 播放：直发 URL（受限平台跳过，官方 API 需先上传文件）
        try:
            await plugin._send_chain(event, *extra, Video.fromURL(url))
            return _publish_receipt(event, {"ok": True, "reason": "url", "url": url}, "video")
        except Exception as err:
            plugin._log_warn(f"MV 直发 URL 失败，尝试落盘: {err}")
            try:
                local_path = await _download()
            except Exception as err2:
                plugin._log_warn(f"MV 落盘失败: {err2}")

    if not local_path and (download or passive_limited):
        try:
            local_path = await _download()
        except Exception as err:
            plugin._log_warn(f"MV 落盘失败: {err}")

    if local_path:
        # 视频发送失败 / 下载模式：发下载文件（适配器支持 File 时发送）
        try:
            await plugin._send_chain(event, *extra, File(file_name, file=local_path))
            _schedule_cleanup(local_path, keep_sec)
            return _publish_receipt(event, {"ok": True, "reason": "file", "url": url, "filePath": local_path}, "video")
        except Exception as err:
            plugin._log_warn(f"MV 文件发送失败，重试视频组件: {err}")
            try:
                await plugin._send_chain(event, *extra, Video.fromFileSystem(local_path))
                _schedule_cleanup(local_path, keep_sec)
                return _publish_receipt(event, {"ok": True, "reason": "video-file", "url": url, "filePath": local_path}, "video")
            except Exception as err2:
                plugin._log_warn(f"MV 视频组件发送也失败: {err2}")
                _schedule_cleanup(local_path, 10)

    return _publish_receipt(event, {"ok": False, "reason": "send_fail", "url": url, "filePath": local_path}, "video")
