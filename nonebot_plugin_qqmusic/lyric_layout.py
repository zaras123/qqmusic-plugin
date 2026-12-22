"""Plain-LRC cleanup and bounded, balanced wide-sheet layout (no network/decoding)."""
import html
import math
import re

META = re.compile(r"\[(?:ar|al|ti|by|offset|length|re|ve|ver|id|language|kana|hash|sign|tool|encoding|au|composer|publisher|bpm|total):[^\]]*\]", re.I)
STAMP = re.compile(r"\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\]")
PAGE_UNITS = 384  # Safety bound for pathological inputs; ordinary full songs stay together.
WIDTHS = (920, 1120, 1440)
TWO_COLUMN_LIMIT = 88


def clock(seconds):
    return f"{int(seconds) // 60}:{int(seconds) % 60:02d}"


def lyric_records(raw):
    text = html.unescape(str(raw or "")).replace("\ufeff", "")
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = META.sub("", text)
    records = []
    for line in text.splitlines():
        line = line.strip()
        times = []
        while match := STAMP.match(line):
            minute, second, fraction = match.groups()
            times.append(60 * int(minute) + int(second) + int((fraction or "").ljust(3, "0")) / 1000)
            line = line[match.end():].lstrip()
        line = re.sub(r"<\d+,\d+(?:,\d+)?>|<\d{1,4}:\d{2}(?:[.:]\d{1,3})?>", "", line)
        line = re.sub(r"</?(?:font|span|b|i)(?:\s[^>]*)?>", "", line, flags=re.I).strip()
        if line:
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
