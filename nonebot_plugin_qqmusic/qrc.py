"""QQ 音乐 QRC 逐字歌词：拉取、解密、解析（与 main 分支 utils/qrc.js 对齐）。

QRC 自带每个字（英文为每个词）的起止毫秒时间，是逐字高亮最准确的数据源；
拿不到时再由页面端 lyric-analysis.js 用音频起音对齐兜底。
"""
from __future__ import annotations

import base64
import html
import json
import os
import re
import tempfile
import time
import zlib
from pathlib import Path

import aiohttp

from .qrc_des import des

_QRC_KEYS = (
    b"!@#)(NHLiuy*$%^&",
    b"123ZXC!@#)(*$%^&",
    b"!@#)(*$%^&abcDEF",
)
_NEW_QRC_MASK = (
    0x77, 0x48, 0x32, 0x73, 0xde, 0xf2, 0xc0, 0xc8, 0x95, 0xec, 0x30, 0xb2, 0x51, 0xc3, 0xe1, 0xa0,
    0x9e, 0xe6, 0x9d, 0xcf, 0xfa, 0x7f, 0x14, 0xd1, 0xce, 0xb8, 0xdc, 0xc3, 0x4a, 0x67, 0x93, 0xd6,
    0x28, 0xc2, 0x91, 0x70, 0xca, 0x8d, 0xa2, 0xa4, 0xf0, 0x08, 0x61, 0x90, 0x7e, 0x6f, 0xa2, 0xe0,
    0xeb, 0xae, 0x3e, 0xb6, 0x67, 0xc7, 0x92, 0xf4, 0x91, 0xb5, 0xf6, 0x6c, 0x5e, 0x84, 0x40, 0xf7,
    0xf3, 0x1b, 0x02, 0x7f, 0xd5, 0xab, 0x41, 0x89, 0x28, 0xf4, 0x25, 0xcc, 0x52, 0x11, 0xad, 0x43,
    0x68, 0xa6, 0x41, 0x8b, 0x84, 0xb5, 0xff, 0x2c, 0x92, 0x4a, 0x26, 0xd8, 0x47, 0x6a, 0x7c, 0x95,
    0x61, 0xcc, 0xe6, 0xcb, 0xbb, 0x3f, 0x47, 0x58, 0x89, 0x75, 0xc3, 0x75, 0xa1, 0xd9, 0xaf, 0xcc,
    0x08, 0x73, 0x17, 0xdc, 0xaa, 0x9a, 0xa2, 0x16, 0x41, 0xd8, 0xa2, 0x06, 0xc6, 0x8b, 0xfc, 0x66,
    0x34, 0x9f, 0xcf, 0x18, 0x23, 0xa0, 0x0a, 0x74, 0xe7, 0x2b, 0x27, 0x70, 0x92, 0xe9, 0xaf, 0x37,
    0xe6, 0x8c, 0xa7, 0xbc, 0x62, 0x65, 0x9c, 0xc2, 0x08, 0xc9, 0x88, 0xb3, 0xf3, 0x43, 0xac, 0x74,
    0x2c, 0x0f, 0xd4, 0xaf, 0xa1, 0xc3, 0x01, 0x64, 0x95, 0x4e, 0x48, 0x9f, 0xf4, 0x35, 0x78, 0x95,
    0x7a, 0x39, 0xd6, 0x6a, 0xa0, 0x6d, 0x40, 0xe8, 0x4f, 0xa8, 0xef, 0x11, 0x1d, 0xf3, 0x1b, 0x3f,
    0x3f, 0x07, 0xdd, 0x6f, 0x5b, 0x19, 0x30, 0x19, 0xfb, 0xef, 0x0e, 0x37, 0xf0, 0x0e, 0xcd, 0x16,
    0x49, 0xfe, 0x53, 0x47, 0x13, 0x1a, 0xbd, 0xa4, 0xf1, 0x40, 0x19, 0x60, 0x0e, 0xed, 0x68, 0x09,
    0x06, 0x5f, 0x4d, 0xcf, 0x3d, 0x1a, 0xfe, 0x20, 0x77, 0xe4, 0xd9, 0xda, 0xf9, 0xa4, 0x2b, 0x76,
    0x1c, 0x71, 0xdb, 0x00, 0xbc, 0xfd, 0x0c, 0x6c, 0xa5, 0x47, 0xf7, 0xf6, 0x00, 0x79, 0x4a, 0x11,
)
_HEX = re.compile(r"^[0-9a-f]+$", re.I)
_QRC_LINE = re.compile(r"^\[(-?\d+),(-?\d+)\](.*)$")
_QRC_TAG = re.compile(r"\((-?\d+),(-?\d+)\)")
_LRC_LINE = re.compile(r"^\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\](.*)$")
_NAMED_ENTITIES = {"amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'", "nbsp": " "}
_ENTITY = re.compile(r"&(#x[0-9a-f]+|#\d+|[a-z]+);", re.I)


def _decode_entities(raw: str) -> str:
    def repl(match: re.Match) -> str:
        key = match.group(1)
        if key[0] != "#":
            return _NAMED_ENTITIES.get(key.lower(), match.group(0))
        code = int(key[2:], 16) if key[1].lower() == "x" else int(key[1:], 10)
        if 0 < code <= 0x10FFFF:
            return chr(code)
        return match.group(0)

    return _ENTITY.sub(repl, raw or "")


def decrypt_qrc(data: str | bytes) -> str:
    """解密 QRC 密文（hex 字符串或 bytes），返回 XML/QRC 文本。"""
    if isinstance(data, (bytes, bytearray)):
        buffer = bytes(data)
    else:
        buffer = bytes.fromhex(str(data or "").strip())
    if len(buffer) < 8:
        raise ValueError("QRC 密文为空")
    if buffer[0] == 0x98 and buffer[1] == 0x25:
        buffer = bytes(b ^ _NEW_QRC_MASK[(i * i + 0x013C1B) % 256] for i, b in enumerate(buffer))
    if len(buffer) % 8:
        buffer += bytes(8 - len(buffer) % 8)
    content = des(buffer, _QRC_KEYS[0], decrypt=True)
    content = des(content, _QRC_KEYS[1], decrypt=False)
    content = des(content, _QRC_KEYS[2], decrypt=True)
    text = zlib.decompress(bytes(content)).decode("utf-8", errors="replace")
    return text[1:] if text.startswith("\ufeff") else text


def _extract_content(text: str) -> str:
    xml = str(text or "")
    match = re.search(r'LyricContent="([\s\S]*?)"\s*/?>', xml, re.I)
    body = _decode_entities(match.group(1) if match else xml)
    return body.replace("\ufeff", "").replace("\r\n", "\n").replace("\r", "\n")


def parse_qrc(raw: str) -> dict:
    """解析 QRC 正文：行 [起始ms,时长ms]字(起始ms,时长ms)…"""
    body = _extract_content(raw)
    rows = []
    for raw_line in body.split("\n"):
        line = raw_line.strip()
        if not line or re.match(r"^\[[a-zA-Z]+:", line):
            continue
        head = _QRC_LINE.match(line)
        if not head:
            continue
        line_start_ms = int(head.group(1))
        line_duration = max(0, int(head.group(2)))
        line_start = line_start_ms / 1000
        line_end = (line_start_ms + line_duration) / 1000
        content = head.group(3)
        chars = []
        cursor = 0
        for match in _QRC_TAG.finditer(content):
            _push_char(chars, content[cursor:match.start()], int(match.group(1)), int(match.group(2)))
            cursor = match.end()
        tail = content[cursor:]
        if tail:
            _push_char(chars, tail, round(line_end * 1000), 0)
        text = "".join(c["text"] for c in chars).strip()
        if not text:
            continue
        last_end = chars[-1]["end"] if chars else line_start
        rows.append({
            "time": line_start,
            "end": max(line_end, last_end),
            "text": text,
            "chars": chars,
        })
    return {"rows": rows, "enhanced": any(len(row["chars"]) > 1 for row in rows)}


def _push_char(chars: list, text: str, start_ms: int, duration_ms: int) -> None:
    if not text:
        return
    start = max(0, start_ms / 1000)
    end = max(start + 0.01, (start_ms + max(0, duration_ms)) / 1000)
    chars.append({"text": text, "time": start, "end": end})


def _parse_trans_lrc_text(text: str) -> list[dict] | None:
    if not re.search(r"\[\d{1,4}:\d{2}", text):
        return None
    om = re.search(r"\[offset\s*[:：]\s*([+-]?\d+)\s*\]", text, re.I)
    offset = (float(om.group(1)) if om else 0.0) / 1000
    rows = []
    for raw_line in text.replace("\ufeff", "").splitlines():
        match = _LRC_LINE.match(raw_line.strip())
        if not match:
            continue
        fraction = (match.group(3) or "0").ljust(3, "0")
        time = int(match.group(1)) * 60 + int(match.group(2)) + int(fraction) / 1000 + offset
        content = re.sub(r"<\d+,\d+(?:,\d+)?>", "", match.group(4)).strip()
        if not content or content == "//":
            continue
        rows.append({"time": time, "text": content})
    return rows or None


def parse_trans_lrc(raw: str | None) -> list[dict] | None:
    """解析 base64 编码的行级 LRC 翻译，返回 [{time, text}]；失败返回 None。"""
    try:
        text = base64.b64decode(str(raw or ""), validate=False).decode("utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        return None
    return _parse_trans_lrc_text(text)


def parse_trans_lrc_plain(raw: str | None) -> list[dict] | None:
    """解析外部音源的明文 LRC 翻译（网易云 / 酷狗 / LRCLib），也兼容 base64。"""
    s = str(raw or "").strip()
    if not s:
        return None
    return _parse_trans_lrc_text(s) if re.search(r"\[\d{1,4}:\d{2}", s) else parse_trans_lrc(s)


_QRC_CACHE: dict[str, dict | None] = {}
_QRC_CACHE_LIMIT = 24


def _cache_dir() -> Path:
    # 放系统临时目录而不是插件目录：避免缓存随插件打包/上传/同步泄露
    return Path(tempfile.gettempdir()) / "qqmusic-qrc"


def _cache_ttl_ms() -> float:
    try:
        value = float(os.environ.get("QQM_QRC_CACHE_TTL_MS", ""))
    except ValueError:
        value = 7 * 24 * 60 * 60 * 1000
    return max(0.0, value)


def _read_disk_cache(mid: str, *, allow_stale: bool = False) -> dict | None:
    try:
        raw = json.loads((_cache_dir() / f"{mid}.json").read_text(encoding="utf-8"))
        if not isinstance(raw, dict) or raw.get("v") != 1 or not raw.get("rows"):
            return None
        stale = time.time() * 1000 - float(raw.get("at") or 0) > _cache_ttl_ms()
        if stale and not allow_stale:
            return None
        value = {
            "rows": raw["rows"],
            "enhanced": True,
            "trans_rows": raw.get("trans_rows"),
        }
        if not stale:
            remember_qrc(mid, value)
        return value
    except Exception:  # noqa: BLE001
        return None


def _write_disk_cache(mid: str, value: dict) -> None:
    try:
        cache_dir = _cache_dir()
        cache_dir.mkdir(parents=True, exist_ok=True)
        target = cache_dir / f"{mid}.json"
        tmp = cache_dir / f"{mid}.{os.getpid()}.tmp"
        tmp.write_text(
            json.dumps({"v": 1, "at": int(time.time() * 1000), "rows": value["rows"], "trans_rows": value.get("trans_rows")}),
            encoding="utf-8",
        )
        os.replace(tmp, target)
        entries = sorted(
            (p for p in cache_dir.glob("*.json")),
            key=lambda p: p.stat().st_mtime,
        )
        for old in entries[:max(0, len(entries) - 200)]:
            try:
                old.unlink()
            except OSError:
                pass
    except Exception:  # noqa: BLE001
        pass


def remember_qrc(mid: str, value: dict | None) -> None:
    if len(_QRC_CACHE) >= _QRC_CACHE_LIMIT:
        _QRC_CACHE.pop(next(iter(_QRC_CACHE)), None)
    _QRC_CACHE[mid] = value


def clear_qrc_cache(*, disk: bool = False) -> None:
    _QRC_CACHE.clear()
    if disk:
        try:
            for p in _cache_dir().glob("*.json"):
                p.unlink()
        except Exception:  # noqa: BLE001
            pass


async def _request_qrc(mid: str, timeout: float) -> dict | None:
    payload = {
        "comm": {"ct": 11, "cv": 1003006, "v": 1003006, "uin": "0"},
        "req": {
            "module": "music.musichallSong.PlayLyricInfo",
            "method": "GetPlayLyricInfo",
            "param": {
                "songMID": mid, "songID": 0, "ct": 11, "cv": 1003006,
                "qrc": 1, "trans": 1, "roma": 0, "crypto": 1,
            },
        },
    }
    client_timeout = aiohttp.ClientTimeout(total=timeout)
    async with aiohttp.ClientSession(timeout=client_timeout) as session:
        async with session.post(
            "https://u.y.qq.com/cgi-bin/musicu.fcg",
            json=payload,
            headers={
                "Referer": "https://y.qq.com/",
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/124 Safari/537.36"
                ),
            },
        ) as response:
            if response.status != 200:
                return None
            body = await response.json(content_type=None)
    data = ((body or {}).get("req") or {}).get("data") or {}
    raw = str(data.get("lyric") or "")
    if not raw:
        return None
    if _HEX.match(raw) and len(raw) % 2 == 0:
        raw = decrypt_qrc(raw)
    if "LyricContent" not in raw and not re.search(r"\[\d+,\d+\]", raw):
        return None
    parsed = parse_qrc(raw)
    if not parsed["rows"]:
        return None
    trans_raw = data.get("trans")
    trans_rows = parse_trans_lrc(trans_raw)
    if not trans_rows and isinstance(trans_raw, str) and _HEX.match(trans_raw) and len(trans_raw) % 2 == 0:
        try:
            trans = parse_qrc(decrypt_qrc(trans_raw))
            if trans["rows"]:
                trans_rows = trans["rows"]
        except Exception:  # noqa: BLE001
            trans_rows = None
    return {**parsed, "trans_rows": trans_rows}


async def fetch_qrc(songmid: str, *, timeout: float = 2.6, retries: int = 1, disk_cache: bool = True) -> dict | None:
    """从 QQ 音乐公开接口获取 QRC 逐字歌词（无需登录 Cookie）。

    优先内存 → 落盘缓存（默认 7 天）→ 网络（失败重试一次）→ 过期缓存兜底。
    返回 {"rows", "enhanced", "trans_rows"}；全部失败返回 None。
    """
    mid = str(songmid or "").strip()
    if not re.match(r"^[0-9A-Za-z]{8,}$", mid):
        return None
    if mid in _QRC_CACHE:
        return _QRC_CACHE[mid]
    stale = None
    if disk_cache:
        fresh = _read_disk_cache(mid)
        if fresh:
            return fresh
        stale = _read_disk_cache(mid, allow_stale=True)
    for i in range(max(1, min(3, 1 + max(0, int(retries))))):
        try:
            value = await _request_qrc(mid, timeout if i == 0 else min(timeout, 1.8))
            if value:
                remember_qrc(mid, value)
                if disk_cache:
                    _write_disk_cache(mid, value)
                return value
        except Exception:  # noqa: BLE001
            pass
    return stale
