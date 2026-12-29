/**
 * QQ 音乐 QRC 逐字歌词：拉取、解密、解析。
 *
 * QRC 自带每个字（英文为每个词）的起止毫秒时间，是逐字高亮最准确的数据源，
 * 效果相当于 NeriPlayer 的「歌词自带逐字时间」路径；拿不到时再由 lyric-align.js
 * 用音频起音对齐兜底。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { des, DesType } from './qrc-des.js';
import { tempPath } from './path.js';
const QRC_KEYS = [
    Buffer.from('!@#)(NHLiuy*$%^&'),
    Buffer.from('123ZXC!@#)(*$%^&'),
    Buffer.from('!@#)(*$%^&abcDEF'),
];
const NEW_QRC_MASK = [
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
];
const HEX = /^[0-9a-f]+$/i;
function padBlock(buffer) {
    const mod = buffer.length % 8;
    return mod ? Buffer.concat([buffer, Buffer.alloc(8 - mod)]) : buffer;
}
function convertNewQrc(buffer) {
    const out = Buffer.alloc(buffer.length);
    for (let i = 0; i < buffer.length; i++) {
        out[i] = buffer[i] ^ NEW_QRC_MASK[(i * i + 0x013c1b) % 256];
    }
    return out;
}
/** 解密 QRC 密文（hex 字符串或 Buffer），返回解密后的 XML/QRC 文本 */
export function decryptQrc(input) {
    let buffer = Buffer.isBuffer(input) ? Buffer.from(input) : Buffer.from(String(input || '').trim(), 'hex');
    if (buffer.length < 8)
        throw new Error('QRC 密文为空');
    if (buffer[0] === 0x98 && buffer[1] === 0x25)
        buffer = convertNewQrc(buffer);
    const content = padBlock(buffer);
    des(content, QRC_KEYS[0], DesType.Decode);
    des(content, QRC_KEYS[1], DesType.Encode);
    des(content, QRC_KEYS[2], DesType.Decode);
    const text = zlib.inflateSync(content).toString('utf8');
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decodeEntities(raw) {
    return String(raw || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, key) => {
        if (key[0] !== '#')
            return NAMED[key.toLowerCase()] ?? all;
        const code = key[1].toLowerCase() === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
}
/** 从 QrcInfos XML 中取出 LyricContent；也接受直接传入 QRC 正文 */
function extractContent(text) {
    const xml = String(text || '');
    const match = xml.match(/LyricContent="([\s\S]*?)"\s*\/?>/i);
    const body = match ? decodeEntities(match[1]) : decodeEntities(xml);
    return body.replace(/\ufeff/g, '').replace(/\r\n?/g, '\n');
}
/**
 * 解析 QRC 正文：行 [起始ms,时长ms]字(起始ms,时长ms)…
 * 返回 { rows: [{ time, end, text, chars: [{ text, time, end }] }], enhanced: true }
 */
export function parseQrc(input) {
    const body = extractContent(input);
    const rows = [];
    const lineRe = /^\[(-?\d+),(-?\d+)\](.*)$/;
    const tagRe = /\((-?\d+),(-?\d+)\)/g;
    for (const rawLine of body.split('\n')) {
        const line = rawLine.trim();
        if (!line || /^\[[a-zA-Z]+:/.test(line))
            continue;
        const head = line.match(lineRe);
        if (!head)
            continue;
        const lineStart = Number(head[1]) / 1000;
        const lineEnd = (Number(head[1]) + Math.max(0, Number(head[2]))) / 1000;
        const content = head[3];
        const chars = [];
        let cursor = 0;
        tagRe.lastIndex = 0;
        let match;
        const push = (text, startMs, durationMs) => {
            if (!text)
                return;
            const time = Math.max(0, startMs / 1000);
            const end = Math.max(time + 0.01, (startMs + Math.max(0, durationMs)) / 1000);
            chars.push({ text, time, end });
        };
        while ((match = tagRe.exec(content))) {
            push(content.slice(cursor, match.index), Number(match[1]), Number(match[2]));
            cursor = tagRe.lastIndex;
        }
        const tail = content.slice(cursor);
        if (tail)
            push(tail, Math.round(lineEnd * 1000), 0);
        const text = chars.map((c) => c.text).join('').trim();
        if (!text)
            continue;
        rows.push({
            time: lineStart,
            end: Math.max(lineEnd, chars[chars.length - 1]?.end || lineStart),
            text,
            chars,
        });
    }
    return { rows, enhanced: rows.some((row) => row.chars.length > 1) };
}
const LRC_LINE = /^\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\](.*)$/;
function parseTransLrcText(text) {
    if (!/\[\d{1,4}:\d{2}/.test(text))
        return null;
    const offsetMatch = text.match(/\[offset\s*[:：]\s*([+-]?\d+)\s*\]/i);
    const offset = offsetMatch ? (Number(offsetMatch[1]) || 0) / 1000 : 0;
    const rows = [];
    for (const raw of text.replace(/\ufeff/g, '').split(/\r?\n/)) {
        const m = raw.trim().match(LRC_LINE);
        if (!m)
            continue;
        const time = Number(m[1]) * 60 + Number(m[2]) + Number('0.' + (m[3] || '0').padEnd(3, '0')) + offset;
        const content = m[4].replace(/<\d+,\d+(?:,\d+)?>/g, '').trim();
        if (!content || content === '//')
            continue;
        rows.push({ time, text: content });
    }
    return rows.length ? rows : null;
}
/** 解析 base64 编码的行级 LRC 翻译，返回 [{ time, text }]；失败返回 null */
export function parseTransLrc(input) {
    let text = '';
    try {
        text = Buffer.from(String(input || ''), 'base64').toString('utf8');
    }
    catch {
        return null;
    }
    return parseTransLrcText(text);
}
/** 解析明文 LRC 翻译（网易云 / 酷狗 / LRCLib 等外部音源），也兼容 base64 */
export function parseTransLrcPlain(input) {
    const raw = String(input || '').trim();
    if (!raw)
        return null;
    if (/\[\d{1,4}:\d{2}/.test(raw))
        return parseTransLrcText(raw);
    return parseTransLrc(raw);
}
const cache = new Map();
const CACHE_LIMIT = 24;
// 放框架运行期 temp 而不是插件目录：避免缓存随插件打包/上传/同步泄露，
// 与 utils/background.js 的 qqmusic-bg 口径一致；惰性取 tempPath 以便 KARIN_PLUGIN_INIT 覆盖。
const cacheDir = () => path.join(tempPath, 'qqmusic-qrc');
const DISK_CACHE_LIMIT = 200;
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
function cacheTtlMs() {
    const n = Number(process.env.QQM_QRC_CACHE_TTL_MS);
    return Number.isFinite(n) && n >= 0 ? n : DEFAULT_TTL_MS;
}
function remember(songmid, value) {
    if (cache.size >= CACHE_LIMIT)
        cache.delete(cache.keys().next().value);
    cache.set(songmid, value);
}
function diskCacheFile(mid) {
    return path.join(cacheDir(), `${mid}.json`);
}
/** 读落盘缓存；allowStale 时过期缓存也可作网络失败兜底 */
function readDiskCache(mid, { allowStale = false } = {}) {
    try {
        const file = diskCacheFile(mid);
        const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!raw || raw.v !== 1 || !Array.isArray(raw.rows) || !raw.rows.length)
            return null;
        const age = Date.now() - Number(raw.at || 0);
        const ttl = cacheTtlMs();
        if (age > ttl && !allowStale)
            return null;
        const value = {
            rows: raw.rows,
            enhanced: true,
            transRows: Array.isArray(raw.transRows) ? raw.transRows : null,
            stale: age > ttl,
        };
        if (!value.stale)
            remember(mid, value);
        return value;
    }
    catch {
        return null;
    }
}
/** 原子写落盘缓存，并限制文件数，避免长期运行后无限膨胀 */
function writeDiskCache(mid, value) {
    try {
        fs.mkdirSync(cacheDir(), { recursive: true });
        const file = diskCacheFile(mid);
        const tmp = `${file}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify({ v: 1, at: Date.now(), rows: value.rows, transRows: value.transRows || null }), 'utf8');
        fs.renameSync(tmp, file);
        const entries = fs.readdirSync(cacheDir())
            .filter((n) => n.endsWith('.json'))
            .map((n) => {
            try {
                return { n, at: fs.statSync(path.join(cacheDir(), n)).mtimeMs };
            }
            catch {
                return null;
            }
        })
            .filter(Boolean)
            .sort((a, b) => a.at - b.at);
        for (const e of entries.slice(0, Math.max(0, entries.length - DISK_CACHE_LIMIT))) {
            try {
                fs.unlinkSync(path.join(cacheDir(), e.n));
            }
            catch { /* ignore */ }
        }
    }
    catch {
        /* 缓存写失败不影响主流程 */
    }
}
async function requestQrc(mid, timeout) {
    const payload = {
        comm: { ct: 11, cv: 1003006, v: 1003006, uin: '0' },
        req: {
            module: 'music.musichallSong.PlayLyricInfo',
            method: 'GetPlayLyricInfo',
            param: { songMID: mid, songID: 0, ct: 11, cv: 1003006, qrc: 1, trans: 1, roma: 0, crypto: 1 },
        },
    };
    const res = await fetch('https://u.y.qq.com/cgi-bin/musicu.fcg', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Referer: 'https://y.qq.com/',
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeout),
    });
    if (!res.ok)
        return null;
    const json = await res.json();
    const data = json?.req?.data || {};
    let raw = String(data.lyric || '');
    if (!raw)
        return null;
    if (HEX.test(raw) && raw.length % 2 === 0)
        raw = decryptQrc(raw);
    if (!/LyricContent|\[\d+,\d+\]/.test(raw))
        return null;
    const parsed = parseQrc(raw);
    if (!parsed.rows.length)
        return null;
    // 外语歌的中文翻译：base64 编码的行级 LRC，少数情况下也可能是加密 QRC
    let transRows = parseTransLrc(data.trans);
    if (!transRows && HEX.test(String(data.trans || '')) && String(data.trans).length % 2 === 0) {
        try {
            const trans = parseQrc(decryptQrc(String(data.trans)));
            if (trans.rows.length)
                transRows = trans.rows;
        }
        catch {
            transRows = null;
        }
    }
    return { ...parsed, transRows };
}
/**
 * 从 QQ 音乐公开接口获取 QRC 逐字歌词（无需登录 Cookie）。
 * 优先内存 → 落盘缓存（默认 7 天）→ 网络（失败重试一次）→ 过期缓存兜底。
 * 全部失败返回 null，由调用方回退到其它字级歌词源或行级时间轴。
 */
export async function fetchQrc(songmid, { timeout = 2600, retries = 1, diskCache = true } = {}) {
    const mid = String(songmid || '').trim();
    if (!/^[0-9A-Za-z]{8,}$/.test(mid))
        return null;
    if (cache.has(mid))
        return cache.get(mid);
    let stale = null;
    if (diskCache) {
        const fresh = readDiskCache(mid);
        if (fresh)
            return fresh;
        stale = readDiskCache(mid, { allowStale: true });
    }
    const attempts = Math.max(1, Math.min(3, 1 + (Number(retries) || 0)));
    for (let i = 0; i < attempts; i++) {
        try {
            const value = await requestQrc(mid, i === 0 ? timeout : Math.min(timeout, 1800));
            if (value) {
                remember(mid, value);
                if (diskCache)
                    writeDiskCache(mid, value);
                return value;
            }
        }
        catch {
            /* 超时或网络失败后重试 */
        }
    }
    return stale;
}
export function clearQrcCache({ disk = false } = {}) {
    cache.clear();
    if (!disk)
        return;
    try {
        for (const n of fs.readdirSync(cacheDir())) {
            if (n.endsWith('.json'))
                fs.unlinkSync(path.join(cacheDir(), n));
        }
    }
    catch {
        /* ignore */
    }
}
//# sourceMappingURL=qrc.js.map