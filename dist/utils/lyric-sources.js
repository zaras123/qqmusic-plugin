/**
 * 字级歌词来源统一解析：QRC（QQ 官方）/ TTML / YRC（网易云）/ 增强 LRC / 普通 LRC。
 *
 * 全部为纯文本解析，不引入第三方模型或 GPL/NC 代码；输出统一为
 * { rows: [{ time, end, text, chars: [{ text, time, end }] }], enhanced, source }，
 * 可直接经 rowsToWords 转成 videoWords 喂给 mask_lut.png 的 worded 分支。
 */
import { parseQrc } from './qrc.js';
import { parseEnhancedLrc } from './lyric-align.js';
const LRC_TIME_TAG = /\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/;
const YRC_CHAR = /\((-?\d+),(\d+)\)/g;
const TTML_TIME = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?$/;
const round3 = (v) => Math.round(v * 1000) / 1000;
function parseClock(raw) {
    const s = String(raw || '').trim().replace(/s$/, '');
    if (!s)
        return null;
    if (/^\d+(?:\.\d+)?$/.test(s))
        return Number(s);
    const m = s.match(TTML_TIME);
    if (!m)
        return null;
    const h = m[1] ? Number(m[1]) : 0;
    return h * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${(m[4] || '0').padEnd(3, '0')}`);
}
/** 网易云 YRC：[mm:ss.xx]字(相对ms,时长ms)字(...) */
export function parseYrc(raw) {
    const text = String(raw || '').replace(/\ufeff/g, '');
    const rows = [];
    for (const line of text.split(/\r\n?|\n/)) {
        const trimmed = line.trim();
        const head = LRC_TIME_TAG.exec(trimmed);
        if (!head || !trimmed.startsWith('['))
            continue;
        const lineStart = round3(Number(head[1]) * 60 + Number(head[2]) + Number(`0.${(head[3] || '0').padEnd(3, '0')}`));
        const body = trimmed.slice(head[0].length);
        let cursor = 0;
        let match;
        let total = '';
        let lastEnd = lineStart;
        const chars = [];
        YRC_CHAR.lastIndex = 0;
        while ((match = YRC_CHAR.exec(body))) {
            const seg = body.slice(cursor, match.index);
            const at = round3(lineStart + Number(match[1]) / 1000);
            const until = round3(Math.max(at + 0.02, at + Number(match[2]) / 1000));
            for (const ch of Array.from(seg))
                chars.push({ text: ch, time: at, end: until });
            total += seg;
            cursor = YRC_CHAR.lastIndex;
            lastEnd = Math.max(lastEnd, until);
        }
        const tail = body.slice(cursor);
        for (const ch of Array.from(tail))
            chars.push({ text: ch, time: lastEnd, end: lastEnd + 0.02 });
        total += tail;
        if (!total.trim())
            continue;
        rows.push({ time: lineStart, end: lastEnd, text: total.trim(), chars });
    }
    return { rows, enhanced: rows.some((r) => r.chars.length > 1 && r.chars[1].time > r.chars[0].time), source: 'yrc' };
}
/** TTML（NeriPlayer / Apple）：<p begin="..." end="..."><span begin="..." end="...">字</span></p> */
export function parseTtml(raw) {
    const text = String(raw || '');
    if (!/<tt[\s>]/.test(text) || !/<p[\s>]/.test(text))
        return { rows: [], enhanced: false, source: 'ttml' };
    const rows = [];
    const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
    const spanRe = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;
    const attr = (tag, name) => {
        const m = tag.match(new RegExp(`\\b${name}="([^"]+)"`, 'i'));
        return m ? m[1] : null;
    };
    let pm;
    while ((pm = pRe.exec(text))) {
        const lineTime = parseClock(attr(pm[1], 'begin'));
        const lineEnd = parseClock(attr(pm[1], 'end'));
        if (lineTime === null)
            continue;
        const chars = [];
        let sm;
        spanRe.lastIndex = 0;
        let total = '';
        while ((sm = spanRe.exec(pm[2]))) {
            const content = sm[2].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
            const at = parseClock(attr(sm[1], 'begin'));
            const until = parseClock(attr(sm[1], 'end'));
            let cursor = at === null ? lineTime : at;
            for (const ch of Array.from(content)) {
                chars.push({ text: ch, time: cursor, end: until === null ? cursor + 0.02 : Math.max(cursor + 0.02, until) });
                cursor = until === null ? cursor + 0.02 : until;
            }
            total += content;
        }
        if (!total.trim())
            continue;
        rows.push({
            time: lineTime,
            end: lineEnd === null ? (chars[chars.length - 1]?.end || lineTime + 0.2) : lineEnd,
            text: total.trim(),
            chars,
        });
    }
    return { rows, enhanced: rows.some((r) => r.chars.length > 1 && r.chars[1].time > r.chars[0].time), source: 'ttml' };
}
/**
 * 从任意歌词文本中解析字级时间；无字级时间时返回行级 rows 与 enhanced=false。
 * 识别顺序：QRC → TTML → YRC → 增强 LRC → 普通 LRC。
 */
export function parseWordLevelLyric(raw) {
    const text = String(raw || '').replace(/\ufeff/g, '');
    if (!text.trim())
        return { rows: [], enhanced: false, source: 'lrc' };
    if (/\[-?\d+,-?\d+\][^\n]*\(-?\d+,\d+\)/.test(text)) {
        const qrc = parseQrc(text);
        if (qrc.rows.length)
            return { ...qrc, source: 'qrc' };
    }
    if (/<tt[\s>]/.test(text) && /<p\b[^>]*begin="/.test(text)) {
        const ttml = parseTtml(text);
        if (ttml.rows.length)
            return ttml;
    }
    if (/\[\d{1,2}:\d{2}[.:]\d{1,3}\][^\n]*\([-]?\d+,\d+\)/.test(text)) {
        const yrc = parseYrc(text);
        if (yrc.rows.length)
            return yrc;
    }
    const lrc = parseEnhancedLrc(text);
    return { ...lrc, source: lrc.enhanced ? 'enhanced' : 'lrc' };
}
//# sourceMappingURL=lyric-sources.js.map