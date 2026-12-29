"""字级歌词来源统一解析：QRC / TTML / YRC / 增强 LRC / 普通 LRC（与 main 分支 utils/lyric-sources.js 对齐）。

纯文本解析，不引入第三方模型或 GPL/NC 代码；统一输出
{"rows": [{"time", "end", "text", "chars": [{"text", "time", "end"}]}], "enhanced", "source"}。
"""
from __future__ import annotations

import re

from .qrc import parse_qrc

_LRC_TIME = re.compile(r"\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]")
_ENH_TAG = re.compile(r"<(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?>")
_YRC_CHAR = re.compile(r"\((-?\d+),(\d+)\)")
_CLOCK = re.compile(r"^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?$")
_QRC_LINE = re.compile(r"^\[(-?\d+),(-?\d+)\](.*)$")
_QRC_TAG = re.compile(r"\((-?\d+),(\d+)\)")


def _round3(v: float) -> float:
    return round(v, 3)


def _clock(raw: str | None) -> float | None:
    s = str(raw or "").strip().rstrip("s")
    if not s:
        return None
    if re.match(r"^\d+(?:\.\d+)?$", s):
        return float(s)
    m = _CLOCK.match(s)
    if not m:
        return None
    return (int(m.group(1) or 0) * 3600 + int(m.group(2)) * 60 + int(m.group(3))
            + float("0." + (m.group(4) or "0").ljust(3, "0")))


def _lrc_stamp(m: re.Match) -> float:
    return _round3(int(m.group(1)) * 60 + int(m.group(2)) + float("0." + (m.group(3) or "0").ljust(3, "0")))


OFFSET = re.compile(r"\[offset\s*[:：]\s*([+-]?\d+)\s*\]", re.I)


def lrc_offset_ms(raw: str) -> float:
    m = OFFSET.search(str(raw or ""))
    return float(m.group(1)) if m else 0.0


def apply_lrc_offset(rows: list[dict], offset_ms: float) -> list[dict]:
    delta = float(offset_ms or 0) / 1000
    if not delta:
        return rows
    out = []
    for row in rows:
        r = dict(row)
        if r.get("time") is not None:
            r["time"] = float(r["time"]) + delta
        if r.get("end") is not None:
            r["end"] = float(r["end"]) + delta
        if isinstance(r.get("chars"), list):
            r["chars"] = [
                {**c, **({"time": float(c["time"]) + delta} if c.get("time") is not None else {}),
                 **({"end": float(c["end"]) + delta} if c.get("end") is not None else {})}
                for c in r["chars"]
            ]
        out.append(r)
    return out


def parse_enhanced_lrc(raw: str) -> dict:
    text = str(raw or "").replace("\ufeff", "").replace("<br>", "\n").replace("<br/>", "\n")
    offset = lrc_offset_ms(text)
    rows = []
    for line in text.splitlines():
        line = line.strip()
        head = _LRC_TIME.match(line)
        if not head:
            continue
        time = _lrc_stamp(head)
        body = line[head.end():]
        chars = []
        pending = time
        cursor = 0
        total = ""
        for m in _ENH_TAG.finditer(body):
            for ch in body[cursor:m.start()]:
                chars.append({"text": ch, "time": pending})
                total += ch
            pending = _lrc_stamp(m)
            cursor = m.end()
        for ch in body[cursor:]:
            chars.append({"text": ch, "time": pending})
            total += ch
        if not total.strip():
            continue
        rows.append({"time": time, "end": chars[-1]["time"] if chars else time, "text": total.strip(), "chars": chars})
    enhanced = any(
        c["text"].strip() and abs(c["time"] - row["time"]) > 1e-6
        for row in rows for c in row["chars"]
    )
    return {"rows": apply_lrc_offset(rows, offset), "enhanced": enhanced, "source": "enhanced" if enhanced else "lrc"}


def parse_yrc(raw: str) -> dict:
    """网易云 YRC：[mm:ss.xx]字(相对ms,时长ms)字(...)"""
    rows = []
    for line in str(raw or "").replace("\ufeff", "").splitlines():
        line = line.strip()
        head = _LRC_TIME.match(line)
        if not head:
            continue
        line_start = _lrc_stamp(head)
        body = line[head.end():]
        chars = []
        cursor = 0
        total = ""
        last_end = line_start
        for m in _YRC_CHAR.finditer(body):
            seg = body[cursor:m.start()]
            at = _round3(line_start + int(m.group(1)) / 1000)
            until = _round3(max(at + 0.02, at + int(m.group(2)) / 1000))
            for ch in seg:
                chars.append({"text": ch, "time": at, "end": until})
            total += seg
            cursor = m.end()
            last_end = max(last_end, until)
        tail = body[cursor:]
        for ch in tail:
            chars.append({"text": ch, "time": last_end, "end": _round3(last_end + 0.02)})
        total += tail
        if not total.strip():
            continue
        rows.append({"time": line_start, "end": last_end, "text": total.strip(), "chars": chars})
    enhanced = any(any(abs(c["time"] - r["time"]) > 1e-6 for c in r["chars"]) for r in rows)
    return {"rows": rows, "enhanced": enhanced, "source": "yrc"}


def parse_ttml(raw: str) -> dict:
    """TTML（NeriPlayer / Apple）：<p begin="..." end="..."><span begin="..." end="...">字</span></p>"""
    text = str(raw or "")
    rows = []
    for pm in re.finditer(r"<p\b([^>]*)>([\s\S]*?)</p>", text, re.I):
        begin = re.search(r'\bbegin="([^"]+)"', pm.group(1), re.I)
        end = re.search(r'\bend="([^"]+)"', pm.group(1), re.I)
        line_time = _clock(begin.group(1) if begin else None)
        line_end = _clock(end.group(1) if end else None)
        if line_time is None:
            continue
        chars = []
        total = ""
        for sm in re.finditer(r"<span\b([^>]*)>([\s\S]*?)</span>", pm.group(2), re.I):
            sb = re.search(r'\bbegin="([^"]+)"', sm.group(1), re.I)
            se = re.search(r'\bend="([^"]+)"', sm.group(1), re.I)
            at = _clock(sb.group(1) if sb else None)
            until = _clock(se.group(1) if se else None)
            cursor = line_time if at is None else at
            content = re.sub(r"<[^>]+>", "", sm.group(2))
            content = content.replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
            for ch in content:
                chars.append({"text": ch, "time": cursor, "end": (until if until is not None else cursor + 0.02)})
                cursor = until if until is not None else cursor + 0.02
            total += content
        if not total.strip():
            continue
        rows.append({
            "time": line_time,
            "end": line_end if line_end is not None else (chars[-1]["end"] if chars else line_time + 0.2),
            "text": total.strip(),
            "chars": chars,
        })
    enhanced = any(any(abs(c["time"] - r["time"]) > 1e-6 for c in r["chars"]) for r in rows)
    return {"rows": rows, "enhanced": enhanced, "source": "ttml"}


def _parse_qrc_text(raw: str) -> dict:
    parsed = parse_qrc(raw)
    return {"rows": parsed["rows"], "enhanced": parsed.get("enhanced") or bool(parsed["rows"]), "source": "qrc"}


def parse_word_level_lyric(raw: str) -> dict:
    """从歌词文本解析字级时间；无字级时间时返回行级 rows 与 enhanced=False。"""
    text = str(raw or "").replace("\ufeff", "")
    if not text.strip():
        return {"rows": [], "enhanced": False, "source": "lrc"}
    offset = lrc_offset_ms(text)
    if re.search(r"\[-?\d+,-?\d+\][^\n]*\(-?\d+,\d+\)", text):
        qrc = _parse_qrc_text(text)
        if qrc["rows"]:
            return {**qrc, "rows": apply_lrc_offset(qrc["rows"], offset)}
    if "<tt" in text and re.search(r"<p\b[^>]*begin=\"", text):
        ttml = parse_ttml(text)
        if ttml["rows"]:
            return {**ttml, "rows": apply_lrc_offset(ttml["rows"], offset)}
    if re.search(r"\[\d{1,2}:\d{2}[.:]\d{1,3}\][^\n]*\(-?\d+,\d+\)", text):
        yrc = parse_yrc(text)
        if yrc["rows"]:
            return {**yrc, "rows": apply_lrc_offset(yrc["rows"], offset)}
    return parse_enhanced_lrc(text)


def rows_to_words(rows: list[dict]) -> list[dict]:
    return [
        {
            "text": r["text"],
            "time": r["time"],
            "end": r["end"],
            "chars": [{"text": c["text"], "time": c["time"], "end": c["end"]} for c in r["chars"]],
        }
        for r in rows
    ]
