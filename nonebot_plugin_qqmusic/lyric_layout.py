"""Plain-LRC cleanup and bounded, balanced wide-sheet layout (no network/decoding)."""
import html
import math
import re

# 非 QQ 音源 LRC 头里常见 [qq:] / [QQ：...] / [来源:...] 等元信息，必须剔除
META = re.compile(r"\[(?:ar|al|ti|by|qq|source|from|provider|url|offset|length|re|ve|ver|id|language|kana|hash|sign|tool|encoding|au|composer|publisher|bpm|total|lyricist|writer|producer|arranger|mixer|master|label|来源|歌词|版权|QQ音乐)[:：][^\]]*\]", re.I)
WATERMARK = re.compile(r"^(?:QQ音乐|网易云音乐|酷狗音乐|酷我音乐|汽水音乐|LRCLib|歌词由[^\n]{0,40}提供)$", re.I)
OFFSET = re.compile(r"\[offset\s*[:：]\s*([+-]?\d+)\s*\]", re.I)
STAMP = re.compile(r"\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\]")
PAGE_UNITS = 384  # Safety bound for pathological inputs; ordinary full songs stay together.
WIDTHS = (920, 1120, 1440)
TWO_COLUMN_LIMIT = 88


def clock(seconds):
    return f"{int(seconds) // 60}:{int(seconds) % 60:02d}"


def lyric_records(raw):
    text = html.unescape(str(raw or "")).replace("\ufeff", "")
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    om = OFFSET.search(text)
    offset = (float(om.group(1)) or 0.0) / 1000 if om else 0.0
    text = META.sub("", text)
    records = []
    for line in text.splitlines():
        line = line.strip()
        times = []
        while match := STAMP.match(line):
            minute, second, fraction = match.groups()
            times.append(60 * int(minute) + int(second) + int((fraction or "").ljust(3, "0")) / 1000 + offset)
            line = line[match.end():].lstrip()
        line = re.sub(r"<\d+,\d+(?:,\d+)?>|<\d{1,4}:\d{2}(?:[.:]\d{1,3})?>", "", line)
        line = re.sub(r"</?(?:font|span|b|i)(?:\s[^>]*)?>", "", line, flags=re.I).strip()
        if line and not WATERMARK.match(line):
            records.extend({"time": time, "text": line} for time in times or [None])
    if all(row["time"] is not None for row in records):
        records.sort(key=lambda row: row["time"])
    return records


def balanced_columns(rows, count):
    columns, start = [], 0
    remaining = sum(row["cost"] for row in rows)
    for index in range(count):
        left = count - index
        if left == 1:
            columns.append(rows[start:])
            break
        target, used, best, distance = remaining / left, 0, start + 1, float("inf")
        for stop in range(start + 1, len(rows) - left + 2):
            used += rows[stop - 1]["cost"]
            delta = abs(used - target)
            if delta < distance:
                best, distance = stop, delta
        column = rows[start:best]
        columns.append(column)
        remaining -= sum(row["cost"] for row in column)
        start = best
    return columns


def player_pages(song, raw):
    records = lyric_records(raw)
    pages, units = [[]], 0
    for row in records:
        text, time = row["text"], row["time"]
        credit = bool(re.match(r"^(?:作词|作曲|编曲|制作人|混音|录音|词|曲)\s*[:：]", text))
        for pos in range(0, len(text), 360):
            part = text[pos:pos + 360]
            width = sum(7 if c.isspace() else 11 if ord(c) <= 255 else 20 for c in part)
            cost = max(1, math.ceil(width / 380))
            if pages[-1] and units + cost > PAGE_UNITS:
                pages.append([])
                units = 0
            pages[-1].append({"text": part, "time": time, "cost": cost, "credit": credit})
            units += cost
    duration = re.fullmatch(r"(\d+):(\d{2})", str(song.get("duration") or ""))
    try:
        total = max(0, int(float(song.get("interval") or 0)))
    except (TypeError, ValueError):
        total = 0
    if not total and duration:
        total = int(duration[1]) * 60 + int(duration[2])
    def first_time(rows):
        return next((row["time"] for row in rows if row.get("time") is not None), None)

    bounds = []
    for index, rows in enumerate(pages):
        start = first_time(rows)
        if start is None:
            start = bounds[-1][1] if bounds else 0
        next_start = first_time(pages[index + 1]) if index + 1 < len(pages) else None
        if next_start is not None and next_start > start:
            end = next_start
        elif total > start:
            end = total
        else:
            last = max((row["time"] for row in rows if row.get("time") is not None), default=start)
            end = max(last, start) + 30
        bounds.append((start, max(end, start + 1)))

    for number, (rows, (page_start, page_end)) in enumerate(zip(pages, bounds), 1):
        count = min(len(rows) or 1, 3 if sum(row["cost"] for row in rows) > TWO_COLUMN_LIMIT else 2)
        columns = balanced_columns(rows, count)
        for column in columns:
            last, previous = 0, None
            for i, row in enumerate(column):
                time = row["time"]
                gap = time is not None and previous is not None and time - previous >= 7
                if not row["credit"] and (i == 0 or column[i-1]["credit"] or gap or i-last >= 6):
                    row["lead"] = True
                    row["mark"] = clock(time) if time is not None else ""
                    last = i
                previous = time
        if not rows:
            columns = [[{"text": "暂无可用歌词"}]]
        cover = str(song.get("cover") or "")
        yield {
            "songName": song.get("songName") or "未知歌曲", "singerName": song.get("singerName") or "未知歌手",
            "albumName": song.get("albumName") or "", "cover": cover if re.match("https?://", cover, re.I) else "",
            "duration": clock(total) if total else "--:--", "columns": columns, "columnCount": count,
            "interval": total, "pageStart": page_start, "pageEnd": page_end,
            "cardWidth": WIDTHS[count-1], "lyricFontSize": 24 if count == 1 else 22,
            "left": columns[0], "right": [row for column in columns[1:] for row in column],
            "lines": [row["text"] for row in rows] or ["暂无可用歌词"],
            "countLabel": f"共 {len(records)} 行" if records else "",
            "footer": f"{number:02d} / {len(pages):02d}" if len(pages) > 1 else "",
        }


_HAN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")
_FOREIGN_LETTER = re.compile(r"[A-Za-z\u3040-\u30ff\uac00-\ud7af]")
_CREDIT_LINE = re.compile(
    r"^(?:作词|作曲|编曲|制作人|混音|录音|词|曲|lyrics?|music|producer|arranger)\s*[:：]", re.I
)


def _page_rows(page):
    groups = page.get("columns") or [page.get("left") or []]
    for column in groups:
        for row in column or []:
            if isinstance(row, dict):
                yield row


def is_foreign_lyrics(rows) -> bool:
    """判断是否为外语歌：歌词中拉丁/假名/韩文字母占字母总数比例足够高。"""
    han = 0
    foreign = 0
    for row in rows:
        if row.get("credit") or row.get("time") is None:
            continue
        for ch in str(row.get("text") or ""):
            if _HAN.match(ch):
                han += 1
            elif _FOREIGN_LETTER.match(ch):
                foreign += 1
    return foreign > 0 and foreign / max(1, han + foreign) >= 0.45


def attach_translations(pages, trans_rows, trans_offset_ms: float = 0) -> None:
    """把翻译行按时间对齐到歌词行（仅外语歌显示小字译文），原地写入 row["trans"]。
    用保持先后顺序的单调 DP 对齐，避免重复前缀行或缺译文时贪心抢走下一行译文、造成后续全部错位。
    """
    if not trans_rows or not pages:
        return
    all_rows = [row for page in pages for row in _page_rows(page)]
    if not is_foreign_lyrics(all_rows):
        return
    delta = (float(trans_offset_ms) or 0.0) / 1000
    timed = []
    for row in trans_rows:
        try:
            time = float(row.get("time")) + delta
        except (TypeError, ValueError):
            continue
        text = str(row.get("text") or "").strip()
        if text and time == time:  # 过滤 NaN
            timed.append({"time": time, "text": text})
    if not timed:
        return
    timed.sort(key=lambda r: r["time"])
    lyrics = []
    for row in all_rows:
        if row.get("credit") or row.get("time") is None:
            continue
        try:
            lyrics.append((float(row["time"]), row))
        except (TypeError, ValueError):
            continue
    if not lyrics:
        return
    lyrics.sort(key=lambda pair: pair[0])
    n, m = len(lyrics), len(timed)
    skip, max_gap, inf = 0.35, 0.75, 1e9
    dp = [[inf] * (m + 1) for _ in range(n + 1)]
    prev = [[-1] * (m + 1) for _ in range(n + 1)]
    dp[0][0] = 0.0
    for i in range(n + 1):
        for j in range(m + 1):
            if i == 0 and j == 0:
                continue
            best, mode = inf, -1
            if i > 0 and dp[i - 1][j] + skip < best:
                best, mode = dp[i - 1][j] + skip, 1
            if j > 0 and dp[i][j - 1] + skip < best:
                best, mode = dp[i][j - 1] + skip, 2
            if i > 0 and j > 0 and dp[i - 1][j - 1] < inf:
                gap = abs(timed[j - 1]["time"] - lyrics[i - 1][0])
                if gap <= max_gap and dp[i - 1][j - 1] + gap < best:
                    best, mode = dp[i - 1][j - 1] + gap, 3
            dp[i][j], prev[i][j] = best, mode
    i, j = n, m
    while i > 0 and j > 0:
        mode = prev[i][j]
        if mode == 3:
            lyrics[i - 1][1]["trans"] = timed[j - 1]["text"]
            i -= 1
            j -= 1
        elif mode == 1:
            i -= 1
        elif mode == 2:
            j -= 1
        else:
            break
def video_window_start(page, song=None) -> float:
    """视频窗口起点：跳过开头「歌名 - 歌手」标题行与作词/作曲等制作信息，从第一句真正唱的歌词开始。"""
    if not page:
        return 0.0
    page_start = float(page.get("pageStart") or 0)
    title = str((song or {}).get("songName") or "").strip().lower()

    def is_meta(row):
        if not row or row.get("time") is None or row.get("credit"):
            return True
        text = str(row.get("text") or "").strip().lower()
        if not text or _CREDIT_LINE.match(text):
            return True
        if title and (text == title or (title in text and re.search(r"\s[-–—]\s", text))):
            return True
        try:
            time = float(row.get("time"))
        except (TypeError, ValueError):
            return False
        if time <= 0.5 and re.search(r"\s[-–—]\s", text) and len(text) <= 80:
            return True
        return False

    for row in _page_rows(page):
        if is_meta(row):
            continue
        try:
            time = float(row.get("time"))
        except (TypeError, ValueError):
            continue
        if time >= page_start:
            return time
    return page_start


def video_window_seconds(page, start) -> float:
    """视频窗口时长：与 main 一致取 3~8 秒，按页面跨度实时播放。"""
    if not page:
        return 8.0
    try:
        from_ = float(start)
    except (TypeError, ValueError):
        from_ = float(page.get("pageStart") or 0)
    try:
        end = float(page.get("pageEnd") or 0)
    except (TypeError, ValueError):
        end = 0.0
    return min(8.0, max(3.0, end - from_))
