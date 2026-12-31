import { lyric } from './api.js';
import fs from 'node:fs';
import { renderCard } from './render.js';
import { logInfo, logWarn } from './log.js';
import { cardOutputModeOf } from './theme.js';
const clock = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
// 非 QQ 音源 LRC 头里常见 [QQ：...] / [来源:...] / [by:...] 等元信息，必须剔除，否则会显示在歌词开头
const META = /\[(?:ar|al|ti|by|qq|source|from|provider|url|offset|length|re|ve|ver|id|language|kana|hash|sign|tool|encoding|au|composer|publisher|bpm|total|lyricist|writer|producer|arranger|mixer|master|label|来源|歌词|版权|QQ音乐)[:：][^\]]*\]/gi;
const WATERMARK = /^(?:QQ音乐|网易云音乐|酷狗音乐|酷我音乐|汽水音乐|LRCLib|歌词由[^\n]{0,40}提供)$/i;
const WIDTHS = [920, 1120, 1440];
const TWO_COLUMN_LIMIT = 88;
/** 视频卡发出后立刻释放 MP4；失败留给周期清理兜底 */
function cleanupSentCardMedia(segment) {
    const file = segment?.file;
    if (typeof file !== 'string' || !file)
        return;
    try {
        if (fs.existsSync(file))
            fs.unlinkSync(file);
    }
    catch {
        /* Windows 占用时等定时清理 */
    }
}
function decodeEntities(raw) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”' };
    return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, key) => {
        if (key[0] !== '#')
            return named[key.toLowerCase()] ?? all;
        const n = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
        return String.fromCodePoint(n <= 0 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) ? 0xfffd : n);
    });
}
export function lyricRecords(raw) {
    const source = decodeEntities(String(raw || '')).replace(/\ufeff/g, '').replace(/<br\s*\/?>/gi, '\n');
    const offsetMatch = source.match(/\[offset\s*[:：]\s*([+-]?\d+)\s*\]/i);
    const offset = offsetMatch ? (Number(offsetMatch[1]) || 0) / 1000 : 0;
    const text = source.replace(META, '');
    const records = [];
    for (let line of text.split(/\r\n?|\n/)) {
        line = line.trim();
        const times = [];
        let m;
        while ((m = line.match(/^\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\]/))) {
            times.push(+m[1] * 60 + +m[2] + Number('0.' + (m[3] || '0')) + offset);
            line = line.slice(m[0].length).trimStart();
        }
        line = line.replace(/<\d+,\d+(?:,\d+)?>|<\d{1,4}:\d{2}(?:[.:]\d{1,3})?>/g, '').replace(/<\/?(?:font|span|b|i)(?:\s[^>]*)?>/gi, '').trim();
        if (!line || WATERMARK.test(line))
            continue;
        if (line)
            for (const time of times.length ? times : [null])
                records.push({ time, text: line });
    }
    if (records.every(row => row.time != null))
        records.sort((a, b) => a.time - b.time);
    return records;
}
function balancedColumns(rows, count) {
    const columns = [];
    let start = 0, remaining = rows.reduce((n, r) => n + r.cost, 0);
    for (let index = 0; index < count; index++) {
        const left = count - index;
        if (left === 1) {
            columns.push(rows.slice(start));
            break;
        }
        const target = remaining / left;
        let used = 0, best = start + 1, distance = Infinity;
        for (let stop = start + 1; stop <= rows.length - left + 1; stop++) {
            used += rows[stop - 1].cost;
            const delta = Math.abs(used - target);
            if (delta < distance) {
                best = stop;
                distance = delta;
            }
        }
        const column = rows.slice(start, best);
        columns.push(column);
        remaining -= column.reduce((n, r) => n + r.cost, 0);
        start = best;
    }
    return columns;
}
export function playerPages(song, raw) {
    const records = lyricRecords(raw), pages = [[]];
    let units = 0;
    for (const { time, text } of records) {
        const chars = Array.from(text), credit = /^(?:作词|作曲|编曲|制作人|混音|录音|词|曲)\s*[:：]/.test(text);
        for (let pos = 0; pos < chars.length; pos += 360) {
            const part = chars.slice(pos, pos + 360), width = part.reduce((n, c) => n + (/\s/.test(c) ? 7 : c.codePointAt(0) <= 255 ? 11 : 20), 0);
            const cost = Math.max(1, Math.ceil(width / 380));
            if (pages.at(-1).length && units + cost > 384) {
                pages.push([]);
                units = 0;
            }
            pages.at(-1).push({ text: part.join(''), time, cost, credit });
            units += cost;
        }
    }
    const duration = String(song.duration || '').match(/^(\d+):(\d{2})$/);
    const total = Math.max(0, Math.floor(Number(song.interval) || 0)) || (duration ? +duration[1] * 60 + +duration[2] : 0);
    return pages.map((rows, number) => {
        const count = Math.min(rows.length || 1, rows.reduce((n, r) => n + r.cost, 0) > TWO_COLUMN_LIMIT ? 3 : 2);
        let columns = balancedColumns(rows, count);
        for (const column of columns) {
            let last = 0, previous = null;
            column.forEach((row, i) => {
                const time = row.time, gap = time != null && previous != null && time - previous >= 7;
                if (!row.credit && (i === 0 || column[i - 1].credit || gap || i - last >= 6)) {
                    row.lead = true;
                    row.mark = time == null ? '' : clock(Math.floor(time));
                    last = i;
                }
                previous = time;
            });
        }
        if (!rows.length)
            columns = [[{ text: '暂无可用歌词' }]];
        return {
            songName: song.songName || '未知歌曲', singerName: song.singerName || '未知歌手', albumName: song.albumName || '',
            cover: /^https?:\/\//i.test(song.cover) ? song.cover : '', duration: total ? clock(total) : '--:--',
            columns, columnCount: count, cardWidth: WIDTHS[count - 1], lyricFontSize: count === 1 ? 24 : 22,
            left: columns[0], right: columns.slice(1).flat(), lines: rows.length ? rows.map(r => r.text) : ['暂无可用歌词'],
            countLabel: records.length ? '共 ' + records.length + ' 行' : '',
            footer: pages.length > 1 ? String(number + 1).padStart(2, '0') + ' / ' + String(pages.length).padStart(2, '0') : ''
        };
    });
}
const HAN = /[\p{Script=Han}]/u;
const FOREIGN_LETTER = /[\p{Script=Latin}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** 判断是否为外语歌：歌词中拉丁/假名/韩文字母占字母总数比例足够高 */
function isForeignLyrics(rows) {
    let han = 0;
    let foreign = 0;
    for (const row of rows) {
        if (row.credit || !row.time && row.time !== 0)
            continue;
        for (const ch of Array.from(row.text || '')) {
            if (HAN.test(ch))
                han++;
            else if (FOREIGN_LETTER.test(ch))
                foreign++;
        }
    }
    return foreign > 0 && foreign / Math.max(1, han + foreign) >= 0.45;
}
/**
 * 把翻译行按时间对齐到歌词行，仅外语歌显示小字译文。
 * 用保持先后顺序的单调 DP 对齐（而非逐行贪心抢最近译文）：
 * 遇到重复前缀行（If I can / If I can give them all...）或某行缺译文时，
 * 不会抢走下一行的译文导致从该行往下全部错位。
 */
export function attachTranslations(pages, transRows, transOffsetMs = 0) {
    if (!Array.isArray(transRows) || !transRows.length || !pages.length)
        return;
    const allRows = pages.flatMap((p) => p.columns || [p.left || []]).flat();
    if (!isForeignLyrics(allRows))
        return;
    const delta = (Number(transOffsetMs) || 0) / 1000;
    const timed = transRows
        .map((r) => ({ ...r, time: Number(r.time) + delta }))
        .filter((r) => Number.isFinite(r.time) && String(r.text || '').trim())
        .sort((a, b) => a.time - b.time);
    if (!timed.length)
        return;
    const lyrics = allRows
        .filter((r) => !r.credit && r.time != null && Number.isFinite(Number(r.time)))
        .sort((a, b) => Number(a.time) - Number(b.time));
    if (!lyrics.length)
        return;
    const n = lyrics.length, m = timed.length;
    const SKIP = 0.35, MAX_GAP = 0.75, INF = 1e9;
    const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(INF));
    const prev = Array.from({ length: n + 1 }, () => new Int8Array(m + 1).fill(-1));
    dp[0][0] = 0;
    for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= m; j++) {
            if (i === 0 && j === 0)
                continue;
            let best = INF, mode = -1;
            if (i > 0 && dp[i - 1][j] + SKIP < best) {
                best = dp[i - 1][j] + SKIP;
                mode = 1;
            }
            if (j > 0 && dp[i][j - 1] + SKIP < best) {
                best = dp[i][j - 1] + SKIP;
                mode = 2;
            }
            if (i > 0 && j > 0 && dp[i - 1][j - 1] < INF) {
                const gap = Math.abs(Number(timed[j - 1].time) - Number(lyrics[i - 1].time));
                if (gap <= MAX_GAP && dp[i - 1][j - 1] + gap < best) {
                    best = dp[i - 1][j - 1] + gap;
                    mode = 3;
                }
            }
            dp[i][j] = best;
            prev[i][j] = mode;
        }
    }
    for (let i = n, j = m; i > 0 && j > 0;) {
        const mode = prev[i][j];
        if (mode === 3) {
            lyrics[i - 1].trans = String(timed[j - 1].text).trim();
            i--;
            j--;
        }
        else if (mode === 1)
            i--;
        else if (mode === 2)
            j--;
        else
            break;
    }
}
function firstTimedRow(page) {
    for (const column of page.columns || [page.left || []]) {
        for (const row of column || []) {
            if (row && row.time != null)
                return Number(row.time);
        }
    }
    return null;
}
/**
 * 给播放器页补上视频卡片所需的时间边界（interval / pageStart / pageEnd）。
 * 只在发送播放器时附加，playerPages() 的输出保持与 Python lyric_layout.py 对拍测试一致。
 */
export function addTimelineBounds(pages, total) {
    const normalizedTotal = Math.max(0, Math.floor(Number(total) || 0));
    const bounds = [];
    pages.forEach((page, index) => {
        let start = firstTimedRow(page);
        if (start === null)
            start = bounds.length ? bounds[bounds.length - 1][1] : 0;
        const next = index + 1 < pages.length ? firstTimedRow(pages[index + 1]) : null;
        let end;
        if (next !== null && next > start)
            end = next;
        else if (normalizedTotal > start)
            end = normalizedTotal;
        else {
            let last = start;
            for (const column of page.columns || [page.left || []]) {
                for (const row of column || []) {
                    if (row && row.time != null)
                        last = Math.max(last, Number(row.time));
                }
            }
            end = Math.max(last, start) + 30;
        }
        bounds.push([start, Math.max(end, start + 1)]);
    });
    return pages.map((page, index) => ({
        ...page,
        interval: normalizedTotal,
        pageStart: bounds[index][0],
        pageEnd: bounds[index][1],
    }));
}
const CREDIT_LINE = /^(?:作词|作曲|编曲|制作人|混音|录音|词|曲|lyrics?|music|producer|arranger)\s*[:：]/i;
/** 视频窗口起点：跳过开头的「歌名 - 歌手」标题行与作词/作曲/编曲等制作信息，从该页第一句真正唱的歌词开始 */
export function videoWindowStart(page, song = {}) {
    if (!page)
        return 0;
    const pageStart = Number(page.pageStart) || 0;
    const title = String(song.songName || '').trim().toLowerCase();
    const isMeta = row => {
        if (!row || row.time == null || row.credit)
            return true;
        const text = String(row.text || '').trim().toLowerCase();
        if (!text || CREDIT_LINE.test(text))
            return true;
        // QQ 音乐 LRC 开头常见的「歌名 - 歌手 (Artist)」标题行
        if (title && (text === title || (text.includes(title) && /\s[-–—]\s/.test(text))))
            return true;
        // 无歌名元数据时，开头 0 秒附近「X - Y」样式的标题行同样跳过
        const time = Number(row.time);
        if (Number.isFinite(time) && time <= 0.5 && /\s[-–—]\s/.test(text) && text.length <= 80)
            return true;
        return false;
    };
    for (const column of page.columns || [page.left || []]) {
        for (const row of column || []) {
            if (isMeta(row))
                continue;
            const time = Number(row.time);
            if (Number.isFinite(time) && time >= pageStart)
                return time;
        }
    }
    return pageStart;
}
function windowOf(page, start = page?.pageStart || 0) {
    if (!page)
        return 8;
    const from = Number.isFinite(Number(start)) ? Number(start) : Number(page.pageStart || 0);
    return Math.min(8, Math.max(3, Number(page.pageEnd || 0) - from));
}
/**
 * 歌词播放器卡：整首歌词视频。
 * sendGate：可选 Promise，渲染可与语音/文件投递并行，但 e.reply 等它 resolve 后再发，
 * 保证群里消息顺序仍是「详情卡 → 语音/文件 → 歌词视频」。
 */
export async function sendLyricPlayer(e, song, cfg, { sendGate = null } = {}) {
    if (cfg.renderPlayerCard === false || e.qqmusicMcpCapture || e.qqmusicMcpFallback)
        return;
    const tAll = Date.now();
    const stages = [];
    const lap = (name) => stages.push(`${name}=${((Date.now() - tAll) / 1000).toFixed(1)}s`);
    let raw = song.lyric || '';
    let transRaw = song.trans || '';
    let yrcRaw = song.yrc || '';
    let transOffsetMs = 0;
    if (song.songmid && !song.local) {
        let timer;
        try {
            // 带上歌名/歌手/时长：外部音源缺歌词时后端才能走酷狗/LRCLib 兜底；qrc=1 可拿 QQ 逐字与翻译
            const result = await Promise.race([
                lyric(song.songmid, String(e.user_id || ''), {
                    title: song.songName || '',
                    artist: song.singerName || '',
                    duration: song.interval || '',
                    qrc: 1,
                }),
                new Promise(resolve => { timer = setTimeout(() => resolve(null), 4000); })
            ]);
            if (!raw)
                raw = result?.lyric || '';
            if (!transRaw)
                transRaw = result?.trans || '';
            if (!yrcRaw)
                yrcRaw = result?.yrc || '';
            const om = String(result?.lyric || '').match(/\[offset\s*[:：]\s*([+-]?\d+)\s*\]/i);
            if (om)
                transOffsetMs = Number(om[1]) || 0;
        }
        catch { /* 无歌词时仍展示封面和播放信息 */ }
        finally {
            clearTimeout(timer);
        }
    }
    lap('lyric');
    try {
        const duration = String(song.duration || '').match(/^(\d+):(\d{2})$/);
        const total = Math.max(0, Math.floor(Number(song.interval) || 0)) ||
            (duration ? +duration[1] * 60 + +duration[2] : 0);
        const pages = addTimelineBounds(playerPages(song, raw), total);
        // 完整歌曲视频从 0:00 开始（进度条 0%、歌词从第一行起）；声学分析仍从第一句真正唱的歌词开始
        for (let index = 0; index < pages.length; index++) {
            pages[index].videoStart = index === 0 ? 0 : Number(pages[index].pageStart) || 0;
        }
        let audio = null;
        if (cardOutputModeOf(cfg) === 'video' && (song.songmid || song.media_mid)) {
            try {
                const { prepareLyricVideo } = await import('./card-audio.js');
                const analysisStart = videoWindowStart(pages[0], song);
                audio = await prepareLyricVideo({
                    songmid: song.songmid || song.media_mid,
                    mediaId: song.media_mid || song.songmid,
                    userKey: String(e.user_id || ''),
                    start: analysisStart,
                    duration: windowOf(pages[0], analysisStart),
                    rawLyric: raw,
                    transLyric: transRaw,
                    yrc: yrcRaw,
                    cfg,
                });
            }
            catch {
                /* 无声视频兜底 */
            }
            // 非 QQ 音源也能拿到后端 trans 轨：优先用 QRC 自带 base64 翻译，否则用明文 trans LRC
            const transRows = audio?.transRows || (await import('./qrc.js')).parseTransLrcPlain(transRaw);
            if (transRows)
                attachTranslations(pages, transRows, audio?.transRows ? 0 : transOffsetMs);
        }
        lap('audio');
        try {
            for (const page of pages) {
                if (audio) {
                    // 音频在后台下载，渲染帧时并行进行；编码前由 motion-video 等待这个 promise
                    page.videoAudio = {
                        start: page.videoStart ?? page.pageStart ?? 0,
                        promise: audio.audio?.ready || Promise.resolve(null),
                        analysis: audio.analysis || Promise.resolve(null),
                    };
                    if (audio.mood)
                        page.videoMood = audio.mood;
                    // QRC 逐字时间是整首歌的绝对时间，每页都能用；声学兜底只对首页窗口算过
                    if (audio.words && (audio.wordScope === 'song' || page === pages[0]))
                        page.videoWords = audio.words;
                }
                const image = await renderCard(e, page, 'qqmusic-player');
                lap('render');
                if (image) {
                    if (sendGate)
                        await sendGate;
                    const sent = await e.reply(image);
                    if (sent !== false)
                        cleanupSentCardMedia(image);
                    lap('send');
                }
            }
        }
        finally {
            // 先等声学分析读完临时音频再删文件：视频渲染失败回落静态图时，
            // 否则 release() 会抢在 ffmpeg 分析前删掉 qqmv_*.flac 并报 No such file or directory。
            // 同时兜住音频准备本身的完成（analysis 只是派生 promise，音频还没就绪时它可能恒为空）。
            await Promise.resolve(audio?.audio?.ready).catch(() => null);
            await Promise.resolve(audio?.analysis).catch(() => null);
            await audio?.release?.();
        }
        logInfo(`[qqmusic-plugin] 歌词播放器卡耗时: pages=${pages.length} ${stages.join(' ')} total=${((Date.now() - tAll) / 1000).toFixed(1)}s`);
    }
    catch {
        logInfo(`[qqmusic-plugin] 歌词播放器卡耗时(异常): ${stages.join(' ')} total=${((Date.now() - tAll) / 1000).toFixed(1)}s`);
        logWarn('歌词播放器卡片发送失败，继续音频投递');
    }
}
//# sourceMappingURL=lyric-player.js.map