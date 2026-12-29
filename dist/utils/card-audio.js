/**
 * 视频卡片的数据准备：
 *  - prepareLyricVideo：歌词播放器卡用。先快速取 QRC 逐字歌词与纯歌词情绪，
 *    音频下载/解析放到后台 promise，渲染帧的同时进行，编码前再等它完成；
 *  - prepareVideoAudio：详情/列表卡用。同步等音频，并补上声学特征与起音对齐兜底。
 * 拿不到音频时仍返回 QRC 逐字歌词与纯歌词情绪，无声视频也能逐字高亮并显示情绪。
 */
import fs from 'node:fs';
import { songUrlBest } from './api.js';
import { downloadAudio, downloadUrlFor, getTempDir } from './send.js';
import { logWarn } from './log.js';
import { findEncoder } from './motion-video.js';
import { decodeAudioPcm, detectOnsets, buildWordTimings, classifyMood, detectChorus, } from './lyric-align.js';
import { fetchQrc, parseTransLrcPlain } from './qrc.js';
import { parseWordLevelLyric } from './lyric-sources.js';
/** 非 QQ 音源 mid 带 ne_/kw_/kg_/qs_/ss_ 等前缀，直接调 QQ QRC 接口只会白等超时 */
function isQqSongMid(mid) {
    return /^[0-9A-Za-z]{10,}$/.test(String(mid || ''));
}
function withTimeout(promise, ms, label) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error(`${label} 超时`)), ms);
            timer.unref?.();
        }),
    ]).finally(() => clearTimeout(timer));
}
function removeQuietly(file) {
    if (!file)
        return;
    try {
        fs.unlinkSync(file);
    }
    catch {
        /* ignore */
    }
}
async function resolveAudio({ songmid, mediaId, userKey, cfg }) {
    const play = await withTimeout(songUrlBest(songmid, {
        quality: '128',
        mediaId: mediaId || songmid,
        fallback: true,
        probe: false,
        userKey,
        local: cfg.localLibrary !== false,
    }), 12000, '音频地址解析');
    const url = await downloadUrlFor(play, userKey);
    const dl = await withTimeout(downloadAudio(url, getTempDir(), 'qqmv', 20000, play.quality, play.ext), 25000, '音频下载');
    const file = dl?.filePath;
    return file && fs.existsSync(file) ? file : null;
}
function rowsToWords(rows) {
    return rows.map((row) => ({
        text: row.text,
        time: row.time,
        end: row.end,
        chars: row.chars.map((c) => ({ text: c.text, time: c.time, end: c.end })),
    }));
}
/** 纯起音逐字的可信度上限：默认低于前端 0.55 门槛，低可信行回退整行高亮 */
export function acousticConfidenceCap() {
    const capRaw = Number(process.env.QQM_ACOUSTIC_WORD_CONF ?? 0.5);
    return Number.isFinite(capRaw) ? Math.max(0, Math.min(1, capRaw)) : 0.5;
}
export function applyAcousticConfidence(words, { enhanced = false } = {}) {
    const cap = acousticConfidenceCap();
    return words.map((row) => ({
        ...row,
        confidence: enhanced ? 1 : Math.min(Number(row.confidence) || 0, cap),
    }));
}
/** 只依赖歌词的快速部分：QRC / YRC 逐字时间 + 纯歌词情绪（不碰网络音频） */
export async function prepareLyricMeta({ songmid, rawLyric = '', transLyric = '', yrc = '' }) {
    let qrc = null;
    if (isQqSongMid(songmid)) {
        try {
            qrc = await fetchQrc(songmid, { timeout: 2600 });
        }
        catch {
            qrc = null;
        }
    }
    let parsed;
    let words = null;
    let timingMode = 'estimated';
    let wordScope = 'page';
    if (qrc && qrc.rows.length) {
        parsed = qrc;
        words = rowsToWords(qrc.rows);
        timingMode = 'qrc';
        wordScope = 'song';
    }
    else {
        // QRC 不可用时优先用外部音源自带的 YRC（网易云/汽水逐字），再退 TTML / 增强 LRC / 纯 LRC
        parsed = yrc ? parseWordLevelLyric(yrc) : { rows: [], enhanced: false, source: 'lrc' };
        if (!parsed.rows.length)
            parsed = parseWordLevelLyric(rawLyric);
        if (parsed.enhanced) {
            words = rowsToWords(parsed.rows);
            timingMode = parsed.source;
            wordScope = 'song';
        }
    }
    const text = parsed.rows.map((r) => r.text).join('\n') || String(rawLyric || '');
    const mood = classifyMood({ text });
    return {
        rows: parsed.rows, enhanced: parsed.enhanced, words,
        transRows: qrc?.transRows || parseTransLrcPlain(transLyric),
        mood, timingMode, wordScope, text,
    };
}
/** 从已下载的音频窗口提取声学线索、强度曲线与高潮点，并据此修正情绪 */
export async function analyzeAudioWindow(file, { start = 0, duration = 8, text = '', title = '' } = {}) {
    const codec = await findEncoder();
    const pcm = await decodeAudioPcm(codec, file, start, duration);
    const detected = detectOnsets(pcm);
    const features = detected.features || null;
    const mood = classifyMood({
        text,
        title,
        features,
        intensity: detected.intensity,
        highPoints: detected.highPoints,
    });
    return {
        mood,
        features,
        intensity: detected.intensity,
        highPoints: detected.highPoints,
        onsets: detected.onsets,
    };
}
/** 整首歌解码为 8kHz 单声道 PCM 做全曲高潮检测，返回全曲绝对秒数的副歌峰 */
export async function analyzeFullChorus(file) {
    try {
        const codec = await findEncoder();
        const pcm = await decodeAudioPcm(codec, file, 0, 900, 8000);
        return detectChorus(pcm, 8000);
    }
    catch (err) {
        logWarn(`[qqmusic-plugin] 全曲高潮检测失败，退回窗口高潮点: ${err.message}`);
        return [];
    }
}
function startAudioJob(options) {
    let filePromise = null;
    const ready = () => {
        if (!filePromise) {
            filePromise = resolveAudio(options).catch((err) => {
                logWarn(`[qqmusic-plugin] 视频卡片音频准备失败，按无声视频生成: ${err.message}`);
                return null;
            });
        }
        return filePromise;
    };
    ready();
    return {
        ready: ready(),
        release: async () => {
            const file = await Promise.resolve(ready()).catch(() => null);
            removeQuietly(file);
        },
    };
}
/** 歌词播放器卡：QRC/歌词情绪先返回，音频在后台准备，渲染帧时并行下载 */
export async function prepareLyricVideo({ songmid, mediaId, userKey = '', start = 0, duration = 8, rawLyric = '', transLyric = '', yrc = '', cfg = {}, }) {
    if (!songmid)
        return null;
    const meta = await prepareLyricMeta({ songmid, rawLyric, transLyric, yrc });
    const audio = startAudioJob({ songmid, mediaId, userKey, cfg });
    // 音频下载与帧渲染并行；下载完成后补做声学分析，编码前有界等待即可拿到真实强度曲线与修正情绪
    // 同时做全曲高潮检测（8kHz 全曲解码约 0.4s），让进度条鼓包落在整首歌真正的副歌位置
    const analysis = Promise.resolve(audio.ready)
        .then(async (file) => {
        if (!file)
            return null;
        const [windowed, chorus] = await Promise.all([
            analyzeAudioWindow(file, { start, duration, text: meta.text }).catch((err) => {
                logWarn(`[qqmusic-plugin] 音频窗口分析失败，按歌词情绪继续: ${err.message}`);
                return null;
            }),
            analyzeFullChorus(file),
        ]);
        if (!windowed && !(chorus && chorus.length))
            return null;
        return { ...(windowed || {}), chorus: chorus || [] };
    })
        .catch(() => null);
    return {
        ...meta,
        start: Math.max(0, Number(start) || 0),
        duration,
        audio,
        analysis,
        release: () => audio.release(),
    };
}
/** 详情/列表卡：同步等音频，必要时用起音做逐字对齐兜底，并用声学特征修正情绪 */
export async function prepareVideoAudio({ songmid, mediaId, userKey = '', start = 0, duration = 8, rawLyric = '', cfg = {}, }) {
    if (!songmid)
        return null;
    const began = Date.now();
    // QRC 歌词与音频下载互不依赖，并行省去串行等待（弱网/慢 API 上可省 2~3s）
    const [meta, file] = await Promise.all([
        prepareLyricMeta({ songmid, rawLyric }),
        resolveAudio({ songmid, mediaId, userKey, cfg }).catch((err) => {
            logWarn(`[qqmusic-plugin] 视频卡片音频准备失败，按无声视频生成: ${err.message}`);
            return null;
        }),
    ]);
    let features = null;
    let onsets = [];
    let intensity = null;
    let highPoints = [];
    if (file) {
        try {
            const analyzed = await analyzeAudioWindow(file, { start, duration, text: meta.text });
            onsets = analyzed.onsets;
            features = analyzed.features;
            intensity = analyzed.intensity;
            highPoints = analyzed.highPoints;
        }
        catch (err) {
            logWarn(`[qqmusic-plugin] 音频特征分析失败，按歌词情绪识别: ${err.message}`);
        }
    }
    let { words, timingMode, wordScope } = meta;
    if (!words && meta.rows.length && (onsets.length || meta.enhanced)) {
        try {
            const acoustic = buildWordTimings({
                rows: meta.rows,
                onsets,
                start: Math.max(0, Number(start) || 0),
                duration,
                enhanced: meta.enhanced,
            });
            // 纯起音启发式没有音素证据，自评置信度会虚高（实测字级中位误差 ~400ms 仍打出 0.9）；
            // 默认把声学逐字的可信度封顶在 0.5（低于前端 0.55 门槛），让低可信行回退整行高亮。
            // 显式字级歌词源（QRC / TTML / YRC / 增强 LRC）不经过这里，保持 confidence=1。
            words = applyAcousticConfidence(acoustic, { enhanced: meta.enhanced });
            timingMode = meta.enhanced ? 'enhanced' : onsets.length ? 'acoustic' : 'estimated';
            wordScope = 'page';
        }
        catch (err) {
            logWarn(`[qqmusic-plugin] 逐字对齐失败，按行级时间轴继续: ${err.message}`);
        }
    }
    const mood = features ? classifyMood({ text: meta.text, features, intensity, highPoints }) : meta.mood;
    return {
        file,
        start: Math.max(0, Number(start) || 0),
        words,
        mood,
        intensity,
        highPoints,
        timingMode,
        wordScope,
        elapsedMs: Date.now() - began,
        release: () => removeQuietly(file),
    };
}
//# sourceMappingURL=card-audio.js.map