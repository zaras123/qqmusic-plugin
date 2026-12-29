import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);
const SAMPLE_RATE = 16000;
const HOP = 160; // 10ms
const WINDOW = 320; // 20ms（能量/亮度）
const FFT_N = 512; // 32ms（频谱通量）
const TIME_TAG = /<(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?>/g;
/** 512 点原地基-2 FFT，用于计算带通加权的频谱通量 */
function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1)
            j ^= bit;
        j ^= bit;
        if (i < j) {
            const tr = re[i];
            re[i] = re[j];
            re[j] = tr;
            const ti = im[i];
            im[i] = im[j];
            im[j] = ti;
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const ang = (-2 * Math.PI) / len;
        const wr = Math.cos(ang);
        const wi = Math.sin(ang);
        for (let i = 0; i < n; i += len) {
            let cr = 1;
            let ci = 0;
            const half = len >> 1;
            for (let k = 0; k < half; k++) {
                const ur = re[i + k];
                const ui = im[i + k];
                const vr = re[i + k + half] * cr - im[i + k + half] * ci;
                const vi = re[i + k + half] * ci + im[i + k + half] * cr;
                re[i + k] = ur + vr;
                im[i + k] = ui + vi;
                re[i + k + half] = ur - vr;
                im[i + k + half] = ui - vi;
                const ncr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = ncr;
            }
        }
    }
}
const quantile = (arr, p) => {
    if (!arr || !arr.length)
        return 0;
    const sorted = Array.from(arr).sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] || 0;
};
const sigma = (v, center, radius) => Math.min(1, Math.max(-1, (v - center) / radius));
/** 12 音级色度向量的大/小三和弦倾向差（NeriPlayer 式 10），范围约 -0.4~0.33 */
function triadDifference(chroma) {
    const total = chroma.reduce((a, b) => a + b, 0);
    if (total <= 1e-9)
        return 0;
    let major = -Infinity;
    let minor = -Infinity;
    for (let p = 0; p < 12; p++) {
        major = Math.max(major, chroma[p] + chroma[(p + 4) % 12] + chroma[(p + 7) % 12]);
        minor = Math.max(minor, chroma[p] + chroma[(p + 3) % 12] + chroma[(p + 7) % 12]);
    }
    return (major - minor) / total;
}
/**
 * 从起音包络估计 BPM 与节拍规律性（NeriPlayer 4.4：自相关 + 120BPM 对数高斯偏好 + 倍频程合并）。
 * 只有 8 秒窗口，精度有限，主要用于给情绪的唤醒度/节拍线索定方向。
 */
function estimateTempo(env, hopSeconds) {
    const n = env.length;
    if (n < 40)
        return { bpm: null, regularity: -1 };
    const mean = env.reduce((a, b) => a + b, 0) / n;
    if (mean <= 1e-6)
        return { bpm: null, regularity: -1 };
    const x = env.map((v) => v - mean);
    const minLag = Math.max(2, Math.round(60 / 180 / hopSeconds));
    const maxLag = Math.min(Math.floor(n / 2), Math.round(60 / 60 / hopSeconds));
    let best = null;
    for (let lag = minLag; lag <= maxLag; lag++) {
        let dot = 0;
        let e1 = 0;
        let e2 = 0;
        for (let i = 0; i + lag < n; i++) {
            dot += x[i] * x[i + lag];
            e1 += x[i] * x[i];
            e2 += x[i + lag] * x[i + lag];
        }
        const corr = e1 > 0 && e2 > 0 ? dot / Math.sqrt(e1 * e2) : 0;
        const bpm = 60 / (lag * hopSeconds);
        const preference = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 1.4, 2));
        const score = corr * preference;
        if (!best || score > best.score)
            best = { lag, bpm, corr, score };
    }
    if (!best || best.corr < 0.12)
        return { bpm: null, regularity: sigma(best?.corr ?? 0, 0.25, 0.25) };
    // 相邻节拍层级相加，缓解倍频程误差（Ellis）
    let level = 0;
    let weight = 0;
    for (const mult of [0.5, 1, 2]) {
        const lag = Math.round(best.lag * mult);
        if (lag < minLag || lag >= maxLag)
            continue;
        let dot = 0;
        let e1 = 0;
        let e2 = 0;
        for (let i = 0; i + lag < n; i++) {
            dot += x[i] * x[i + lag];
            e1 += x[i] * x[i];
            e2 += x[i + lag] * x[i + lag];
        }
        const corr = e1 > 0 && e2 > 0 ? dot / Math.sqrt(e1 * e2) : 0;
        const w = Math.exp(-0.5 * Math.pow(Math.log2((60 / (lag * hopSeconds)) / 120) / 1.4, 2));
        level += Math.max(0, corr) * w;
        weight += w;
    }
    const bpm = 60 / (best.lag * hopSeconds);
    return { bpm: Math.round(bpm), regularity: sigma(best.corr, 0.25, 0.25), strength: weight > 0 ? level / weight : 0 };
}
/**
 * 音频变化门控（NeriPlayer 4.5，PR #992）：纯音、稳态噪声、静音不应被赋予情绪。
 * 短窗口下用响度动态范围、质心变化与起音包络三者共同判定。
 */
function variationGate({ db, centroid, env, rms }) {
    const audible = rms.filter((v) => v > 0.003);
    if (audible.length < Math.max(12, rms.length * 0.08))
        return false;
    const dbActive = [];
    const centActive = [];
    for (let i = 0; i < rms.length; i++) {
        if (rms[i] > 0.003) {
            dbActive.push(db[i]);
            centActive.push(centroid[i]);
        }
    }
    const d = quantile(dbActive, 0.9) - quantile(dbActive, 0.1);
    const c10 = quantile(centActive, 0.1);
    const c90 = quantile(centActive, 0.9);
    const onsetMean = env.reduce((a, b) => a + b, 0) / Math.max(1, env.length);
    if (d >= 1.0)
        return true;
    if (c90 <= 1.06 * c10)
        return false; // 音色几乎不变，排除纯音与稳态噪声
    return d >= 0.3 || onsetMean >= 0.003;
}
/** 由逐格强度曲线找出局部高光点（副歌/高潮的轻量近似），返回窗口相对秒数 */
function detectHighPoints(intensity, cellSeconds) {
    if (intensity.length < 6)
        return [];
    const mean = intensity.reduce((a, b) => a + b, 0) / intensity.length;
    const spread = Math.max(0.05, Math.max(...intensity) - Math.min(...intensity));
    const threshold = mean + 0.25 * spread;
    const peaks = [];
    for (let i = 1; i < intensity.length - 1; i++) {
        if (intensity[i] < threshold)
            continue;
        if (intensity[i] < intensity[i - 1] || intensity[i] < intensity[i + 1])
            continue;
        if (peaks.length && (i - peaks[peaks.length - 1].cell) * cellSeconds < 1.4) {
            if (intensity[i] > intensity[peaks[peaks.length - 1].cell])
                peaks[peaks.length - 1] = { cell: i, v: intensity[i] };
            continue;
        }
        peaks.push({ cell: i, v: intensity[i] });
    }
    return peaks.map((p) => ({
        start: Math.round(p.cell * cellSeconds * 100) / 100,
        peak: Math.round(p.cell * cellSeconds * 100) / 100,
        strength: Math.round(Math.min(1, Math.max(0, (p.v - mean) / spread)) * 100) / 100,
    }));
}
/** 从 PCM 提取逐帧能量、带通频谱通量、色度与音节起音（onset）峰值，以及情绪所需的全部声学线索 */
export function detectOnsets(pcm, sampleRate = SAMPLE_RATE) {
    const samples = Math.floor(pcm.length / 2);
    const frames = Math.floor((samples - FFT_N) / HOP);
    if (frames <= 0)
        return { onsets: [], features: null, intensity: [], highPoints: [] };
    const hopSeconds = HOP / sampleRate;
    const rms = new Float32Array(frames);
    const high = new Float32Array(frames);
    const flux = new Float32Array(frames);
    const centroid = new Float32Array(frames);
    const bass = new Float32Array(frames);
    const db = new Float32Array(frames);
    const env = new Float32Array(frames);
    const chromaFrames = new Array(frames);
    const hann = new Float64Array(FFT_N);
    for (let i = 0; i < FFT_N; i++)
        hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_N - 1));
    const bandWeight = new Float64Array(FFT_N / 2);
    const chromaBin = new Int32Array(FFT_N / 2);
    for (let b = 0; b < FFT_N / 2; b++) {
        const hz = (b * sampleRate) / FFT_N;
        // 抑制低频伴奏/底鼓，突出人声辅音与元音起音所在的 350Hz~3.8kHz
        bandWeight[b] = hz < 180 ? 0.12 : hz < 350 ? 0.5 : hz < 3800 ? 1 : hz < 6000 ? 0.5 : 0.15;
        chromaBin[b] = ((Math.round(69 + 12 * Math.log2(Math.max(1, hz) / 440)) % 12) + 12) % 12;
    }
    const prevMag = new Float64Array(FFT_N / 2);
    const re = new Float64Array(FFT_N);
    const im = new Float64Array(FFT_N);
    for (let f = 0; f < frames; f++) {
        const base = f * HOP;
        let sum = 0;
        let hsum = 0;
        for (let i = 0; i < FFT_N; i++) {
            const x = pcm.readInt16LE((base + i) * 2) / 32768;
            const prev = i > 0 ? pcm.readInt16LE((base + i - 1) * 2) / 32768 : 0;
            sum += x * x;
            const d = x - prev;
            hsum += d * d;
            re[i] = x * hann[i];
            im[i] = 0;
        }
        rms[f] = Math.sqrt(sum / FFT_N);
        high[f] = Math.sqrt(hsum / FFT_N);
        db[f] = 20 * Math.log10(rms[f] + 1e-5);
        fft(re, im);
        let flow = 0;
        let magSum = 0;
        let centroidSum = 0;
        let lowPower = 0;
        let totalPower = 0;
        const chroma = new Float32Array(12);
        for (let b = 0; b < FFT_N / 2; b++) {
            const mag = Math.hypot(re[b], im[b]);
            const hz = (b * sampleRate) / FFT_N;
            const power = mag * mag;
            magSum += mag;
            centroidSum += mag * hz;
            totalPower += power;
            if (hz < 200)
                lowPower += power;
            if (hz >= 80 && hz <= 2400)
                chroma[chromaBin[b]] += mag;
            const rise = Math.max(0, Math.log(1 + 18 * mag) - Math.log(1 + 18 * prevMag[b]));
            flow += bandWeight[b] * rise;
            prevMag[b] = mag;
        }
        flux[f] = flow;
        env[f] = flow;
        centroid[f] = magSum > 1e-9 ? centroidSum / magSum : 0;
        bass[f] = totalPower > 1e-12 ? lowPower / totalPower : 0;
        chromaFrames[f] = chroma;
    }
    const onsets = [];
    const minGap = Math.round(0.09 / hopSeconds); // 90ms，中文单音节的最小间隔
    for (let f = 2; f < frames - 2; f++) {
        const v = flux[f];
        if (v <= flux[f - 1] || v <= flux[f - 2] || v <= flux[f + 1] || v <= flux[f + 2])
            continue;
        // 自适应阈值：局部 ±0.3s 的均值与波动，避免高潮段过密或前奏段漏检
        let sum = 0;
        let count = 0;
        for (let k = Math.max(0, f - 15); k <= Math.min(frames - 1, f + 15); k++) {
            sum += flux[k];
            count++;
        }
        const local = sum / count;
        if (v < Math.max(20, local * 1.55))
            continue;
        if (onsets.length && f - onsets[onsets.length - 1].f < minGap) {
            if (v > onsets[onsets.length - 1].v)
                onsets[onsets.length - 1] = { f, v };
            continue;
        }
        onsets.push({ f, v });
    }
    const maxStrength = onsets.reduce((m, o) => Math.max(m, o.v), 1);
    const normalized = onsets.map((o) => ({ t: o.f * hopSeconds, strength: Math.min(1, o.v / maxStrength) }));
    const mean = rms.reduce((a, b) => a + b, 0) / frames;
    const bright = mean > 0 ? high.reduce((a, b) => a + b, 0) / frames / mean : 0;
    const meanCentroid = centroid.reduce((a, b) => a + b, 0) / frames;
    const meanBass = bass.reduce((a, b) => a + b, 0) / frames;
    // 以 0.2s 为一格聚合强度曲线，驱动进度条真实 swell（对应 NeriPlayer 4.10.2 的简化强度曲线）
    const cellFrames = Math.max(1, Math.round(0.2 / hopSeconds));
    const cells = [];
    for (let i = 0; i < frames; i += cellFrames) {
        let loud = 0;
        let on = 0;
        let cent = 0;
        let base = 0;
        let count = 0;
        const c = new Float32Array(12);
        for (let k = i; k < Math.min(frames, i + cellFrames); k++) {
            loud += db[k];
            on += env[k];
            cent += centroid[k];
            base += (1 - bass[k]); // 中高频丰满度近似人声/伴奏密度
            for (let p = 0; p < 12; p++)
                c[p] += chromaFrames[k][p];
            count++;
        }
        if (!count)
            continue;
        cells.push({ loud: loud / count, on: on / count, cent: cent / count, base: base / count, chroma: c });
    }
    const z = (values, floor) => {
        const q15 = quantile(values, 0.15);
        const q50 = quantile(values, 0.5);
        const q85 = quantile(values, 0.85);
        const scale = Math.max(q85 - q15, floor);
        return values.map((v) => Math.min(1, Math.max(0, 0.5 + 0.5 * (v - q50) / scale)));
    };
    const zLoud = z(cells.map((c) => c.loud), 2.5);
    const zOn = z(cells.map((c) => c.on), 0.02);
    const zCent = z(cells.map((c) => c.cent), 180);
    const zBase = z(cells.map((c) => c.base), 0.05);
    const rawIntensity = cells.map((_, i) => 0.40 * zLoud[i] + 0.20 * zBase[i] + 0.28 * zOn[i] + 0.12 * zCent[i]);
    // 1.6s 滑动平均（NeriPlayer 4.10.2），让 swell 轮廓平滑而非逐格抖动
    const smoothRadius = Math.max(1, Math.round(0.8 / (cellFrames * hopSeconds)));
    const intensity = rawIntensity.map((_, i) => {
        let s = 0;
        let count = 0;
        for (let k = Math.max(0, i - smoothRadius); k <= Math.min(rawIntensity.length - 1, i + smoothRadius); k++) {
            s += rawIntensity[k];
            count++;
        }
        return Math.round((s / Math.max(1, count)) * 1000) / 1000;
    });
    const cellSeconds = cellFrames * hopSeconds;
    const highPoints = detectHighPoints(intensity, cellSeconds);
    const tempo = estimateTempo(env, hopSeconds);
    const meanTriad = cells.reduce((sum, c) => sum + triadDifference(c.chroma), 0) / Math.max(1, cells.length);
    const gate = variationGate({ db, centroid, env, rms });
    const spanDb = 20 * Math.log10((quantile(rms, 0.9) + 1e-5) / (quantile(rms, 0.1) + 1e-5));
    const envP90 = quantile(env, 0.9);
    const attack = sigma(envP90, 0.3, 0.3);
    const density = sigma(normalized.length / (frames * hopSeconds), 4, 2);
    const centroidN = sigma(meanCentroid, 1800, 1200);
    const bassN = sigma(meanBass, 0.3, 0.3);
    const width = sigma(clamp01(meanBass * 1.4 + bright * 0.5), 0.5, 0.35);
    const compression = sigma(6 - spanDb, 0, 6);
    const mode = sigma(meanTriad, 0, 0.05);
    const rough = sigma(bright, 0.35, 0.35); // 高频/差分能量占比高 → 更粗糙、更打击乐化
    return {
        onsets: normalized,
        intensity,
        highPoints,
        features: {
            mean,
            spanDb,
            bright,
            centroid: meanCentroid,
            bass: meanBass,
            onsetDensity: normalized.length / (frames * hopSeconds),
            seconds: frames * hopSeconds,
            // NeriPlayer 式线索
            attack,
            regularity: tempo.regularity,
            bpm: tempo.bpm,
            speed: tempo.bpm ? sigma(tempo.bpm, 100, 45) * Math.min(1, Math.max(0, (tempo.strength ?? 0.25) / 0.25)) : 0,
            density,
            brightCue: centroidN,
            rough,
            bassCue: bassN,
            width,
            compression,
            mode,
            triad: meanTriad,
            variationOk: gate,
        },
    };
}
const LINE_TAG = /^\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/;
function parseStamp(minutes, seconds, fraction = '0') {
    return Number(minutes) * 60 + Number(seconds) + Number('0.' + String(fraction).padEnd(3, '0'));
}
/** 读取 LRC 的 [offset:±ms]（非 QQ 音源常用它校准歌词与音频的偏差） */
export function lrcOffsetMs(raw) {
    const m = String(raw || '').match(/\[offset\s*[:：]\s*([+-]?\d+)\s*\]/i);
    if (!m)
        return 0;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : 0;
}
/** 把 [offset:±ms] 应用到行级/字级时间轴上 */
export function applyLrcOffset(rows, offsetMs) {
    const delta = Number(offsetMs) / 1000;
    if (!Number.isFinite(delta) || Math.abs(delta) < 1e-6)
        return rows;
    return rows.map((row) => ({
        ...row,
        time: Number.isFinite(Number(row.time)) ? Number(row.time) + delta : row.time,
        ...(Number.isFinite(Number(row.end)) ? { end: Number(row.end) + delta } : {}),
        ...(Array.isArray(row.chars) ? { chars: row.chars.map((c) => ({
                ...c,
                time: Number.isFinite(Number(c.time)) ? Number(c.time) + delta : c.time,
                ...(Number.isFinite(Number(c.end)) ? { end: Number(c.end) + delta } : {}),
            })) } : {}),
    }));
}
export function parseEnhancedLrc(raw) {
    const text = String(raw || '')
        .replace(/\ufeff/g, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\d+,\d+(?:,\d+)?>/g, '');
    const offset = lrcOffsetMs(text);
    TIME_TAG.lastIndex = 0;
    const rows = [];
    for (let line of text.split(/\r\n?|\n/)) {
        line = line.trim();
        const head = line.match(LINE_TAG);
        if (!head)
            continue;
        const time = parseStamp(head[1], head[2], head[3]);
        const body = line.slice(head[0].length);
        TIME_TAG.lastIndex = 0;
        const chars = [];
        let pending = time;
        let cursor = 0;
        let match;
        let total = '';
        while ((match = TIME_TAG.exec(body))) {
            const before = body.slice(cursor, match.index);
            for (const ch of Array.from(before)) {
                chars.push({ text: ch, time: pending });
                total += ch;
            }
            pending = parseStamp(match[1], match[2], match[3]);
            cursor = TIME_TAG.lastIndex;
        }
        for (const ch of Array.from(body.slice(cursor))) {
            chars.push({ text: ch, time: pending });
            total += ch;
        }
        if (!total.trim())
            continue;
        rows.push({ time, text: total.trim(), chars });
    }
    return {
        rows: applyLrcOffset(rows, offset),
        enhanced: rows.some((row) => row.chars.some((c) => c.text.trim() && Math.abs(c.time - row.time) > 1e-6)),
    };
}
/** 把音频解码为单声道 s16le PCM（默认 16kHz 取几秒；全曲高潮分析可传低采样率与长时长） */
export async function decodeAudioPcm(ffmpeg, file, start = 0, duration = 8, sampleRate = SAMPLE_RATE) {
    const { stdout } = await run(ffmpeg, [
        '-nostdin', '-v', 'error',
        '-ss', String(Math.max(0, start)), '-t', String(Math.max(0.5, duration)),
        '-i', file, '-ac', '1', '-ar', String(sampleRate), '-f', 's16le', 'pipe:1',
    ], { encoding: 'buffer', maxBuffer: 24 * 1024 * 1024, windowsHide: true, timeout: 30000 });
    return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || '');
}
/**
 * 全曲高潮检测（NeriPlayer 4.10.2 强度曲线的轻量版）：
 * 输入整首歌 8kHz 单声道 PCM，按 0.4s 一格算响度/起音/亮度/丰满度，各分量按全曲分位数
 * 归一化后加权平滑，取最突出的 1~3 处副歌峰。返回**全曲绝对秒数**，让进度条鼓包落在
 * 真正的副歌位置，而不是 8 秒窗口左段跟着播放头。
 */
export function detectChorus(pcm, sampleRate = 8000) {
    const samples = Math.floor(pcm.length / 2);
    const cellSamples = Math.round(0.4 * sampleRate);
    const cells = Math.floor(samples / cellSamples);
    if (cells < 12)
        return [];
    const loud = new Float32Array(cells);
    const onset = new Float32Array(cells);
    const bright = new Float32Array(cells);
    const full = new Float32Array(cells);
    for (let c = 0; c < cells; c++) {
        const base = c * cellSamples;
        let sum = 0;
        let diff = 0;
        let prev = 0;
        let loudFrames = 0;
        for (let i = 0; i < cellSamples; i++) {
            const x = pcm.readInt16LE((base + i) * 2) / 32768;
            sum += x * x;
            if (i % 4 === 0) {
                diff += Math.abs(x - prev);
                prev = x;
                loudFrames++;
            }
        }
        const rms = Math.sqrt(sum / cellSamples);
        loud[c] = 20 * Math.log10(rms + 1e-5);
        onset[c] = diff / Math.max(1, loudFrames);
        // 高频差分能量相对 RMS 的比值近似音色明亮度；RMS 本身近似编曲丰满度
        bright[c] = rms > 1e-4 ? diff / Math.max(1, loudFrames) / rms : 0;
        full[c] = rms;
    }
    const z = (arr, floor) => {
        const q15 = quantile(arr, 0.15);
        const q50 = quantile(arr, 0.5);
        const q85 = quantile(arr, 0.85);
        const scale = Math.max(q85 - q15, floor);
        return arr.map((v) => Math.min(1, Math.max(0, 0.5 + 0.5 * (v - q50) / scale)));
    };
    const zLoud = z(loud, 2.5);
    const zOnset = z(onset, 0.002);
    const zBright = z(bright, 0.05);
    const zFull = z(full, 0.01);
    const raw = cells >= 0
        ? Array.from({ length: cells }, (_, i) => 0.44 * zLoud[i] + 0.24 * zOnset[i] + 0.14 * zBright[i] + 0.18 * zFull[i])
        : [];
    // 1.6s 滑动平均，抹平鼓点抖动，保留副歌段的整体隆起
    const radius = Math.max(1, Math.round(0.8 / 0.4));
    const curve = raw.map((_, i) => {
        let s = 0;
        let count = 0;
        for (let k = Math.max(0, i - radius); k <= Math.min(cells - 1, i + radius); k++) {
            s += raw[k];
            count++;
        }
        return s / Math.max(1, count);
    });
    const cellSec = cellSamples / sampleRate;
    const mean = curve.reduce((a, b) => a + b, 0) / cells;
    // 用分位数而非 max-min，避免片头/片尾静音把动态范围撑大、抬高阈值
    const spread = Math.max(0.05, quantile(curve, 0.9) - quantile(curve, 0.1));
    const threshold = mean + 0.30 * spread;
    // 高潮段范围：从峰值向两侧扩到强度回落到低阈值处，限制在 14~36s，供进度条画情绪色高亮带
    const spanFloor = mean + 0.12 * spread;
    const spanOf = (i) => {
        let a = i;
        let b = i;
        while (a > 0 && curve[a - 1] >= spanFloor)
            a--;
        while (b < cells - 1 && curve[b + 1] >= spanFloor)
            b++;
        const peakAt = i * cellSec;
        let start = a * cellSec;
        let end = (b + 1) * cellSec;
        if (end - start > 36) {
            start = peakAt - 18;
            end = peakAt + 18;
        }
        if (end - start < 14) {
            start = peakAt - 7;
            end = peakAt + 7;
        }
        const maxAt = cells * cellSec;
        start = Math.round(Math.max(0, start) * 10) / 10;
        end = Math.round(Math.min(maxAt, end) * 10) / 10;
        return { start, end };
    };
    const peaks = [];
    for (let i = 1; i < cells - 1; i++) {
        const at = i * cellSec;
        if (at < 20)
            continue; // 前奏/制作信息段不算副歌高潮
        if (curve[i] < threshold)
            continue;
        if (curve[i] < curve[i - 1] || curve[i] < curve[i + 1])
            continue;
        const strength = Math.round(clamp01((curve[i] - mean) / spread) * 100) / 100;
        const record = { ...spanOf(i), peak: at, strength };
        if (peaks.length && at - peaks[peaks.length - 1].peak < 12) {
            if (strength > peaks[peaks.length - 1].strength)
                peaks[peaks.length - 1] = record;
            continue;
        }
        peaks.push(record);
    }
    // 最多保留 3 处，按强度排序并拉开间距
    peaks.sort((a, b) => b.strength - a.strength);
    return peaks.slice(0, 3).sort((a, b) => a.peak - b.peak);
}
const ALIGNABLE = /[\p{Script=Han}A-Za-z0-9]/u;
function isSyllable(ch) {
    return ALIGNABLE.test(ch);
}
/** 单行汉字的单调对齐：在起音序列里为每个字挑最贴合的峰，未命中的字按邻居插值 */
export function alignLineChars(row, onsets, relStart, relEnd, floor = -Infinity) {
    const chars = Array.from(row.text || '');
    const target = chars.map((ch, i) => ({ ch, i })).filter((item) => isSyllable(item.ch));
    const n = target.length;
    if (!n)
        return chars.map((text) => ({ text, time: relStart }));
    // LRC 行时间戳常比开口早/晚 0.2~0.3s，向前放宽到 0.35s，但不越过上一行末尾
    const lower = Math.max(floor, relStart - 0.35);
    const peers = onsets.filter((o) => o.t >= lower && o.t <= relEnd + 0.02);
    const times = new Array(n).fill(null);
    if (peers.length) {
        const span = Math.max(0.2, relEnd - relStart);
        // 短语间的停顿会让字距不均匀：给空格/标点后的短语预留小间隔，避免把停顿均摊到字上
        const weights = [];
        let boundary = false;
        for (let k = 0; k < n; k++) {
            if (boundary)
                weights.push(0.35);
            weights.push(1);
            boundary = false;
            if (k + 1 < n) {
                const between = chars.slice(target[k].i + 1, target[k + 1].i).join('');
                if (/[\s\p{P}\p{S}]/u.test(between))
                    boundary = true;
            }
        }
        const totalWeight = weights.reduce((a, b) => a + b, 0) || n;
        let acc = 0;
        const expectedWeight = new Array(n);
        for (let k = 0; k < n; k++) {
            acc += weights[k] || 1;
            expectedWeight[k] = acc - (weights[k] || 1) * 0.5;
        }
        const expected = (k) => relStart + (expectedWeight[k] / totalWeight) * span;
        // dp[i][j]: 前 i 个字匹配前 j 个起音的最小代价；允许字不匹配（线性位置兜底）
        const cols = peers.length + 1;
        const dp = Array.from({ length: n + 1 }, () => new Float32Array(cols).fill(1e9));
        const prev = Array.from({ length: n + 1 }, () => new Int32Array(cols).fill(-1));
        dp[0][0] = 0;
        for (let i = 0; i <= n; i++) {
            for (let j = 0; j <= peers.length; j++) {
                const cost = dp[i][j];
                if (cost >= 1e8)
                    continue;
                // 跳过当前字（用插值时间）
                if (i < n && cost + 0.45 < dp[i + 1][j]) {
                    dp[i + 1][j] = cost + 0.45;
                    prev[i + 1][j] = -2;
                }
                // 跳过当前起音
                if (j < peers.length && cost < dp[i][j + 1]) {
                    dp[i][j + 1] = cost;
                    prev[i][j + 1] = -3;
                }
                // 匹配第 i 个字到第 j 个起音：优先贴真实起音，预期位置只做轻度约束
                if (i < n && j < peers.length) {
                    const gap = Math.abs(peers[j].t - expected(i));
                    const score = 0.25 * gap - 0.06 * peers[j].strength;
                    if (cost + score < dp[i + 1][j + 1]) {
                        dp[i + 1][j + 1] = cost + score;
                        prev[i + 1][j + 1] = j;
                    }
                }
            }
        }
        let i = n;
        let j = peers.length;
        while (i > 0 && j >= 0) {
            const p = prev[i][j];
            if (p === -1)
                break;
            if (p === -2)
                i--; // 该字未匹配
            else if (p === -3)
                j--; // 该起音未用
            else {
                times[i - 1] = peers[p].t;
                i--;
                j--;
            }
        }
    }
    // 未匹配的字在前后已匹配字之间插值
    let lastIdx = -1;
    for (let k = 0; k < n; k++) {
        if (times[k] !== null) {
            if (lastIdx < 0) {
                const gap = Math.max(0.05, times[k] - relStart) / (k + 1);
                for (let p = 0; p < k; p++)
                    times[p] = relStart + gap * (p + 0.5);
            }
            else {
                const gap = (times[k] - times[lastIdx]) / (k - lastIdx);
                for (let p = lastIdx + 1; p < k; p++)
                    times[p] = times[lastIdx] + gap * (p - lastIdx);
            }
            lastIdx = k;
        }
    }
    if (lastIdx < 0) {
        const gap = (relEnd - relStart) / n;
        for (let k = 0; k < n; k++)
            times[k] = relStart + gap * (k + 0.5);
    }
    else if (lastIdx < n - 1) {
        const gap = Math.max(0.05, relEnd - times[lastIdx]) / (n - lastIdx);
        for (let k = lastIdx + 1; k < n; k++)
            times[k] = times[lastIdx] + gap * (k - lastIdx);
    }
    // 单行字时间不得越过下一行边界，避免抢到下一句的起音
    for (let k = 0; k < n; k++)
        times[k] = Math.min(times[k], relEnd);
    // 保证单调递增，避免逐字高亮倒退
    for (let k = 1; k < n; k++)
        if (times[k] <= times[k - 1])
            times[k] = times[k - 1] + 0.01;
    let s = 0;
    return chars.map((text) => {
        if (!isSyllable(text))
            return { text, time: s >= 0 ? times[Math.max(0, s - 1)] : relStart };
        const t = times[s++];
        return { text, time: t };
    });
}
/**
 * 估计算法对齐的单行置信度（0~1），用于低置信度时退化为整行高亮而非逐字错位。
 * 参考 NeriPlayer「错误显示比不显示更糟」：字与起音贴合度高、起音数与该行字数相符才可信。
 */
function lineConfidence(row, onsets, relStart, relEnd, aligned) {
    const chars = aligned.filter((c) => isSyllable(c.text));
    const n = chars.length;
    if (!n)
        return 0;
    const lower = Math.max(0, relStart - 0.35);
    const peers = onsets.filter((o) => o.t >= lower && o.t <= relEnd + 0.02);
    if (!peers.length)
        return 0;
    const hit = (t) => peers.some((o) => Math.abs(o.t - t) <= 0.11);
    const alignRatio = chars.filter((c) => hit(c.time)).length / n;
    // 起音数量与音节数相差过大，说明这段多半是鼓点/伴奏而非逐字起音
    const densityRatio = Math.min(1, peers.length / n, n / Math.max(1, peers.length));
    // alignLineChars 会把字时间贴到最近 onset，命中率高会自证；
    // 再对照「按行时长均分」的基线，只有明显偏离均分才算拿到了有效声学证据
    const span = Math.max(0.2, relEnd - Math.max(0, relStart));
    const gain = chars.reduce((sum, c, k) => sum + Math.abs(c.time - (relStart + span * (k + 0.5) / n)), 0) / n;
    const gainScore = clamp01(gain / 0.12);
    // 中文字间隔落在 0.10~0.60s 才符合正常演唱节奏
    const gaps = chars.slice(1).map((c, k) => c.time - chars[k].time).sort((a, b) => a - b);
    const medGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
    const gapScore = medGap >= 0.10 && medGap <= 0.60 ? 1 : 0.25;
    return Math.round(clamp01(0.25 * alignRatio + 0.30 * densityRatio + 0.30 * gainScore + 0.15 * gapScore) * 100) / 100;
}
/** 从歌词行 + 音频构造逐字时间轴（绝对歌曲秒数）；每行附 confidence */
export function buildWordTimings({ rows = [], onsets = [], start = 0, duration = 8, enhanced = false }) {
    const relEnd = Math.max(0.2, duration);
    let prevEnd = -Infinity;
    return rows.map((row, index) => {
        const rel = row.time - start;
        const next = index + 1 < rows.length ? rows[index + 1].time - start : relEnd;
        const lineEnd = next > rel ? Math.min(relEnd, next) : relEnd;
        if (enhanced && Array.isArray(row.chars) && row.chars.length) {
            return {
                text: row.text,
                chars: row.chars.map((c) => ({ text: c.text, time: c.time })),
                time: row.time,
                confidence: 1,
            };
        }
        const aligned = alignLineChars(row, onsets, Math.max(0, rel), Math.max(0, lineEnd), prevEnd);
        const confidence = lineConfidence(row, onsets, Math.max(0, rel), Math.max(0, lineEnd), aligned);
        prevEnd = Math.max(0, lineEnd);
        return {
            text: row.text,
            chars: aligned.map((c) => ({ text: c.text, time: start + c.time })),
            time: row.time,
            confidence,
        };
    });
}
// 情绪识别（参考 NeriPlayer 的「效价 × 唤醒度」平面 + 词义证据 + 声学线索）。
// 17 种情绪各自对应平面上的一个点，歌词先整体拉动效价，再推高具体情绪；
// 声学特征只作用在说得通的邻域里，几个伤感的词不会把一首快歌判成悲伤。
const MOOD_DEFS = {
    happy: {
        v: 0.8, a: 0.62, label: '欢快', accent: '#ffd166', accent2: '#fff1b8', glow: 1.0, tempo: 1.15,
        phrases: ['开心', '快樂', '快乐', '高兴', '高興', '幸福', '欢笑', '歡笑', '笑容', '微笑', '喜悦', '喜悅', '欢喜', '歡喜', '欢快', '歡快', '欢乐', '歡樂', '愉快', '大笑', '笑声', '笑聲', '欢呼', '歡呼', '欣喜', '笑开怀', '笑開懷', '心花怒放', '欢聚', '歡聚', '欢歌', '歡歌', '笑嘻嘻', '乐开怀', '樂開懷', '美好', 'happy', 'smile', 'smiles', 'smiling', 'joy', 'joyful', 'cheerful', 'sunshine', 'laughter', 'laugh', 'celebrate', 'delight', 'wonderful', 'merry', 'glad'],
    },
    energetic: {
        v: 0.64, a: 0.78, label: '活力', accent: '#ff9a5b', accent2: '#ffd19c', glow: 1.15, tempo: 1.35,
        phrases: ['跳舞', '起舞', '奔跑', '飞奔', '飛奔', '跳跃', '跳躍', '跳起来', '跳起來', '出发', '出發', '动感', '動感', '活力', '活力四射', '充满活力', '充滿活力', '摇摆', '搖擺', '尽情', '盡情', '向前冲', '向前衝', '跑起来', '跑起來', '蹦蹦跳跳', '跃动', '躍動', '全速前进', '全速前進', '奔跑', 'run', 'running', 'jump', 'jumping', 'move', 'alive', 'energetic', 'upbeat', 'lively', 'bounce'],
    },
    euphoric: {
        v: 0.66, a: 0.9, label: '热烈', accent: '#ff6b8a', accent2: '#ffc19e', glow: 1.25, tempo: 1.45,
        phrases: ['狂欢', '狂歡', '派对', '派對', '尖叫', '沸腾', '沸騰', '嗨起来', '嗨起來', '兴奋', '興奮', '亢奋', '亢奮', '狂热', '狂熱', '狂野', '舞池', '热闹', '熱鬧', '不醉不归', '不醉不歸', '放声高歌', '放聲高歌', '一起嗨', 'party', 'dance', 'dancing', 'clubbing', 'euphoric', 'ecstatic', 'excited', 'celebration', 'go wild', 'hands up'],
    },
    passionate: {
        v: 0.5, a: 0.8, label: '激昂', accent: '#ff7b54', accent2: '#ffbf9c', glow: 1.2, tempo: 1.35,
        phrases: ['勇气', '勇氣', '热情', '熱情', '奋斗', '奮鬥', '拼搏', '燃烧', '燃燒', '热血', '熱血', '勇敢', '不放弃', '不放棄', '逆风', '逆風', '斗志', '鬥志', '激昂', '激情', '坚持到底', '堅持到底', '不认输', '不認輸', '不后退', '不後退', '不低头', '不低頭', '不怕输', '不怕輸', '不投降', '不退缩', '不退縮', '不屈服', '勇往直前', '乘风破浪', '乘風破浪', '披荆斩棘', '披荊斬棘', '永不言败', '永不言敗', '战斗', '戰鬥', '冲破', '衝破', 'never give up', 'never give in', 'never surrender', 'fight', 'fighting', 'rise', 'fire', 'burning', 'brave', 'passion', 'passionate', 'courage', 'warrior', 'victory', 'overcome'],
    },
    confident: {
        v: 0.55, a: 0.7, label: '自信', accent: '#c58cff', accent2: '#ead9ff', glow: 1.1, tempo: 1.25,
        phrases: ['自信', '胜利', '勝利', '骄傲', '驕傲', '自豪', '无敌', '無敵', '王者', '巅峰', '巔峰', '无所畏惧', '無所畏懼', '我相信自己', '我能做到', '谁怕谁', '誰怕誰', '势不可挡', '勢不可擋', '无人能挡', '無人能擋', '昂首挺胸', '战胜自己', '戰勝自己', '信心满满', '信心滿滿', '不服', '称霸', '稱霸', 'confident', 'confidence', 'fearless', 'invincible', 'proud', 'winner', 'champion', 'king', 'queen', 'boss', 'legend', 'i can', 'i know i can', "i'm the best", 'believe in myself'],
    },
    sweet: {
        v: 0.76, a: 0.46, label: '甜蜜', accent: '#ff9ec4', accent2: '#ffe0ec', glow: 0.9, tempo: 1.0,
        phrases: ['甜蜜', '甜甜', '甜美', '可爱', '可愛', '宝贝', '寶貝', '羞涩', '羞澀', '害羞', '脸红', '臉紅', '撒娇', '撒嬌', '小鹿乱撞', '小鹿亂撞', '心跳加速', '初恋', '初戀', '亲亲', '親親', '宠爱', '寵愛', '疼爱', '疼愛', '小甜心', '心里甜', '心裡甜', '甜言蜜语', '甜言蜜語', 'sweet', 'honey', 'sugar', 'darling', 'cute', 'sweetheart', 'adorable', 'sweetness', 'darlin', 'dearest', 'tenderness'],
    },
    romantic: {
        v: 0.6, a: 0.42, label: '浪漫', accent: '#ff7fa8', accent2: '#ffd6e2', glow: 0.95, tempo: 1.0,
        phrases: ['浪漫', '爱上你', '愛上你', '我爱你', '我愛你', '喜欢你', '喜歡你', '心动', '心動', '拥抱', '擁抱', '亲吻', '親吻', '牵手', '牽手', '相爱', '相愛', '深情', '柔情', '依偎', '爱着你', '愛著你', '相恋', '相戀', '恋爱', '戀愛', '深爱', '深愛', '真爱', '真愛', '吻你', '情话', '情話', '爱恋', '愛戀', '爱慕', '愛慕', '情深', '相依相偎', '永远爱你', '永遠愛你', '白头偕老', '白頭偕老', '心上人', '一生一世', '相拥', '相擁', '亲爱的', '親愛的', '爱你', '愛你', 'love you', 'in love', 'hold me', 'loving you', 'be mine', 'true love', 'romance', 'lover', 'kiss', 'kisses', 'romantic', 'beloved', 'adore', 'lovers'],
    },
    healing: {
        v: 0.6, a: 0.34, label: '治愈', accent: '#7fd9c0', accent2: '#d5f5ea', glow: 0.8, tempo: 0.85,
        phrases: ['温暖', '溫暖', '治愈', '治癒', '陪伴', '安慰', '温柔', '溫柔', '别怕', '別怕', '别哭', '別哭', '不要哭', '安心', '守护', '守護', '阳光', '陽光', '会好的', '會好的', '别担心', '別擔心', '别害怕', '別害怕', '雨过天晴', '雨過天晴', '抚慰', '撫慰', '抚平', '撫平', '暖心', '暖暖', '陪着你', '陪著你', '在你身边', '在你身邊', '别难过', '別難過', '不要伤心', '不要傷心', '祝福', 'heal', 'healing', 'hope', 'warm', 'warmth', 'comfort', 'comforting', 'soothing', 'gentle', 'gently', 'shelter', "you're not alone", 'there for you', 'better days', 'safe and sound'],
    },
    relaxed: {
        v: 0.64, a: 0.28, label: '惬意', accent: '#8fd4e8', accent2: '#dcf3fa', glow: 0.75, tempo: 0.82,
        phrases: ['轻松', '輕鬆', '悠闲', '悠閒', '放松', '放鬆', '惬意', '愜意', '微风', '微風', '午后', '午後', '散步', '自由自在', '慵懒', '慵懶', '慢慢来', '慢慢來', '慢悠悠', '无拘无束', '無拘無束', '无忧无虑', '無憂無慮', '逍遥', '逍遙', '舒服', '清风', '清風', '轻风', '輕風', '悠哉', '悠然', '闲暇', '閒暇', 'relax', 'relaxed', 'relaxing', 'chill', 'lazy', 'breeze', 'carefree', 'unwind', 'take it easy', 'laid back', 'leisurely'],
    },
    calm: {
        v: 0.5, a: 0.14, label: '平静', accent: '#9bb8e8', accent2: '#d9e6ff', glow: 0.65, tempo: 0.72,
        phrases: ['宁静', '寧靜', '平静', '平靜', '安静', '安靜', '安宁', '安寧', '恬静', '恬靜', '静谧', '靜謐', '心安', '平和', '安然', '安详', '安詳', '静悄悄', '靜悄悄', '寂静', '寂靜', '万籁俱寂', '萬籟俱寂', '风平浪静', '風平浪靜', '心如止水', '平心静气', '平心靜氣', 'calm', 'peace', 'peaceful', 'quiet', 'quietly', 'silence', 'silent', 'stillness', 'tranquil', 'serene', 'serenity', 'lullaby', 'hush'],
    },
    dreamy: {
        v: 0.46, a: 0.32, label: '梦幻', accent: '#b9a6ff', accent2: '#e4dbff', glow: 0.9, tempo: 0.85,
        phrases: ['梦幻', '夢幻', '星空', '星光', '月光', '月色', '梦境', '夢境', '幻想', '云端', '雲端', '银河', '銀河', '如梦', '如夢', '美梦', '美夢', '夜空', '繁星', '星海', '迷离', '迷離', '朦胧', '朦朧', '入梦', '入夢', '梦游', '夢遊', '好梦', '好夢', '梦乡', '夢鄉', '仙境', '流星', '星辰', '星河', '宇宙', 'dream', 'dreams', 'dreaming', 'dreamy', 'stars', 'galaxy', 'moonlight', 'starlight', 'daydream', 'fantasy', 'twilight', 'wonderland'],
    },
    longing: {
        v: 0.34, a: 0.36, label: '思念', accent: '#d59ad8', accent2: '#f3dcf5', glow: 0.75, tempo: 0.82,
        phrases: ['想念', '思念', '想你', '回忆', '回憶', '怀念', '懷念', '难忘', '難忘', '牵挂', '牽掛', '眷恋', '眷戀', '从前', '從前', '那年', '当年', '當年', '怀旧', '懷舊', '留恋', '留戀', '忘不了', '舍不得', '捨不得', '想见你', '想見你', '想起你', '旧时', '舊時', '旧日', '舊日', '旧梦', '舊夢', '旧情', '舊情', '回想', '回首', '惦记', '惦記', '挂念', '掛念', '相思', '乡愁', '鄉愁', '念念不忘', 'miss', 'missing', 'remember', 'memories', 'memory', 'yesterday', 'longing', 'yearning', 'nostalgia', 'nostalgic', 'homesick', 'think of you', 'come back to me'],
    },
    lonely: {
        v: 0.24, a: 0.26, label: '孤独', accent: '#8c9fe0', accent2: '#d2daf5', glow: 0.65, tempo: 0.75,
        phrases: ['孤独', '孤獨', '孤单', '孤單', '寂寞', '落寞', '孤寂', '无人', '無人', '只剩下我', '孤零零', '冷清', '没人懂', '沒人懂', '无人懂', '無人懂', '只剩自己', '形单影只', '形單影隻', '独自一人', '獨自一人', '只剩自己', 'lonely', 'alone', 'lonesome', 'loneliness', 'solitude', 'isolated', 'abandoned', 'all by myself', 'no one cares', 'no one there'],
    },
    sad: {
        v: 0.2, a: 0.34, label: '忧伤', accent: '#7e9fd4', accent2: '#c9d9f5', glow: 0.7, tempo: 0.78,
        phrases: ['难过', '難過', '悲伤', '悲傷', '伤心', '傷心', '眼泪', '眼淚', '流泪', '流淚', '哭泣', '遗憾', '遺憾', '心酸', '伤感', '傷感', '痛哭', '泪流', '淚流', '落泪', '落淚', '含泪', '含淚', '泪光', '淚光', '泪痕', '淚痕', '泪珠', '淚珠', '泪滴', '淚滴', '哭了', '哭着', '哭著', '哭声', '哭聲', '心疼', '受伤', '受傷', '难受', '難受', '辛酸', '悲凉', '悲涼', '哽咽', '哀愁', 'sad', 'sorrow', 'sorrowful', 'cry', 'crying', 'tears', 'weep', 'grief', 'unhappy', 'sadness', 'tearful', 'misery', 'cries'],
    },
    heartbroken: {
        v: 0.2, a: 0.46, label: '心碎', accent: '#e0708f', accent2: '#f5c2d0', glow: 0.75, tempo: 0.8,
        phrases: ['心碎', '分开', '分開', '失去', '伤痕', '傷痕', '绝情', '絕情', '不再爱', '不再愛', '心如刀绞', '心如刀絞', '分手', '失恋', '失戀', '背叛', '辜负', '辜負', '离开我', '離開我', '忘了我', '不爱我', '不愛我', '伤透', '傷透', '心已碎', '各奔东西', '各奔東西', '一刀两断', '一刀兩斷', '变心', '變心', '你走以后', '你走以後', '撕心裂肺', '破镜难圆', '破鏡難圓', '心如刀割', '失去你', 'heartbreak', 'heartbroken', 'broken', 'breakup', 'heartache', 'betrayed', 'betrayal', 'farewell', 'goodbye', 'lost you', 'walked away', 'broke my heart', 'break my heart', 'love is gone'],
    },
    melancholy: {
        v: 0.15, a: 0.26, label: '忧郁', accent: '#8f86b8', accent2: '#d8d2ec', glow: 0.6, tempo: 0.7,
        phrases: ['忧伤', '憂傷', '失落', '失意', '失望', '忧愁', '憂愁', '迷茫', '烦恼', '煩惱', '苦恼', '苦惱', '凄凉', '淒涼', '迷失', '沮丧', '沮喪', '失眠', '无奈', '無奈', '低落', '心累', '压抑', '壓抑', '悲观', '悲觀', '绝望', '絕望', '崩溃', '崩潰', '麻木', '厌倦', '厭倦', '忧郁', '憂鬱', '惆怅', '惆悵', '空虚', '空虛', '无助', '無助', '心灰意冷', '消沉', '迷惘', 'melancholy', 'numb', 'hopeless', 'drowning', 'depressed', 'empty', 'despair', 'gloomy', 'emptiness', 'helpless', 'desperate', 'gloom', 'depression'],
    },
    tense: {
        v: 0.22, a: 0.78, label: '紧张', accent: '#c9c45a', accent2: '#f0eab0', glow: 1.05, tempo: 1.3,
        phrases: ['害怕', '生气', '生氣', '恨你', '颤抖', '顫抖', '心慌', '慌张', '慌張', '惊吓', '驚嚇', '惊醒', '驚醒', '恐怖', '怒火', '愤恨', '憤恨', '煎熬', '忐忑', '心神不宁', '心神不寧', '噩梦', '噩夢', '惊惶', '驚惶', '慌乱', '慌亂', '愤怒', '憤怒', '惊慌', '驚慌', '战栗', '戰慄', '不寒而栗', '惊恐', '驚恐', '危险', '危險', '逃离', '逃離', '深渊', '深淵', '恐惧', '恐懼', '紧张', '緊張', '恐慌', '焦虑', '焦慮', '暴躁', '仇恨', '怨恨', '憎恨', '怒吼', '嘶吼', '惊悚', '驚悚', '惶恐', '心惊胆战', '心驚膽戰', '惴惴不安', 'danger', 'kill', 'demon', 'hell', 'scream', 'nightmare', 'afraid', 'scared', 'panic', 'anxious', 'fear', 'anger', 'rage', 'terrified', 'angry', 'frightened', 'terror', 'hate', 'hatred', 'murder', 'violence', 'fury', 'furious', 'horror', 'chaos', 'dread', 'threat', 'revenge'],
    },
};
// 补充四语词条（中/日/英/韩），与 NeriPlayer 1390 词条思路对齐；合并去重，不改变坐标与配色
const EXTRA_PHRASES = {
    happy: ['欢喜', '欣喜', '乐呵呵', '笑眯眯', '笑謎謎', '乐不可支', '喜出望外', '兴高采烈', '興高采烈', '手舞足蹈', '眉开眼笑', '眉開眼笑', '无忧', '無憂', '畅快', '暢快', '痛快', '舒心', '雀跃', '雀躍', '嬉笑', '欢腾', '歡騰', '喜气', '喜氣', 'happiness', 'bliss', 'blissful', 'cheery', 'jolly', 'gladness', 'beaming', 'grin', 'grinning', 'delighted', 'thrilled', 'upbeat', 'smile again', 'bright side', '嬉しい', 'うれしい', '楽しい', '행복', '기쁨'],
    energetic: ['带劲', '帶勁', '给力', '給力', '热舞', '熱舞', '劲爆', '勁爆', '飞驰', '飛馳', '冲刺', '衝刺', '摇摆起来', '动起来', '動起來', '沸腾起来', '燃起来', '燃起來', '电音', '電音', '节奏', '節奏', '鼓点', '鼓點', 'speed', 'groove', 'groovy', 'rhythm', 'rhythmic', 'pump', 'pumping', 'work out', 'workout', 'sprint', 'dash', 'dash away', '夢中', '元気', 'げんき', '활력', '신나'],
    euphoric: ['狂欢夜', '不眠夜', '通宵', '点缀', '点亮', '點亮', '放肆', '疯狂', '瘋狂', '失控', '尖叫声', '欢呼声', '歡呼聲', '一起跳', '跳起来吧', '火力全开', '火力全開', '燃爆', '炸场', '炸場', 'electrifying', 'thrilling', 'wild', 'untamed', 'on fire', 'turn it up', 'let loose', 'all night', 'party time', 'festival', 'euphoria', 'adrenaline', '盛り上がる', '興奮', '흥분', '파티'],
    passionate: ['笃定', '篤定', '矢志不渝', '坚持不懈', '堅持不懈', '百折不挠', '百折不撓', '迎难而上', '迎難而上', '破釜沉舟', '背水一战', '背水一戰', '赤子心', '一腔热血', '一腔熱血', '燃烧吧', '追梦', '追夢', '逐梦', '逐夢', '展翅', '展翅高飞', '展翅高飛', 'determined', 'determination', 'resilient', 'persevere', 'perseverance', 'unstoppable', 'relentless', 'defiant', 'defy', 'conquer', 'conquest', 'strive', 'striving', 'aspire', 'ambition', 'grit', '熱い', '情熱', '열정', '도전'],
    confident: ['笃信', '篤信', '从容', '從容', '淡定', '气场', '氣場', '霸气', '霸氣', '舍我其谁', '捨我其誰', '独领风骚', '獨領風騷', '遥遥领先', '遙遙領先', '稳操胜券', '穩操勝券', '胸有成竹', '所向披靡', '傲视', '傲視', 'assertive', 'self-assured', 'bold', 'fearlessly', 'invincibly', 'dominant', 'superior', 'unbeatable', 'on top', 'stand tall', 'hold my own', 'believe', '自信', '強い', '自分を信じる', '자신감'],
    sweet: ['甜滋滋', '甜丝丝', '甜絲絲', '软软', '軟軟', '黏人', '腻歪', '膩歪', '小确幸', '小確幸', '心甜', '泡芙', '糖果', '棉花糖', '奶茶', '蜜糖', '撒个娇', '撒個嬌', '腻在一起', '膩在一起', 'candy', 'lollipop', 'cupcake', 'marshmallow', 'cuddly', 'cuddle', 'snuggle', 'affection', 'affectionate', 'fond', 'sweetheart', 'baby', 'babe', 'sweetness', '甘い', 'かわいい', '달콤', '귀여'],
    romantic: ['情意', '情愫', '情愫', '绵绵', '綿綿', '缱绻', '繾綣', '相守', '相知', '相惜', '执子之手', '執子之手', '与子偕老', '與子偕老', '海誓山盟', '天长地久', '天長地久', '花前月下', '两情相悦', '兩情相悅', '一眼万年', '一見鍾情', '一见钟情', '心有灵犀', '心有靈犀', '情有独钟', '情有獨鍾', 'charming', 'enchanting', 'captivate', 'devotion', 'devoted', 'tender', 'tenderness', 'affection', 'passion', 'amour', 'sweetheart', 'my love', 'falling for you', '恋しい', '愛しい', 'ロマンス', '사랑', '연인'],
    healing: ['抚慰', '慰籍', '慰藉', '宽慰', '寬慰', '释怀', '釋懷', '放下', '和解', '原谅', '原諒', '包容', '体谅', '體諒', '分担', '分擔', '撑过去', '撐過去', '会过去', '會過去', '一切会好', '一切會好', '重拾', '重新出发', '重新出發', '新生', '希望', '曙光', '灯火', '燈火', '避风港', '避風港', 'reassure', 'reassuring', 'embrace', 'support', 'supportive', 'care', 'caring', 'kindness', 'grace', 'mercy', 'forgive', 'let go', 'move on', 'new beginning', '癒し', '優しい', '安心', '치유', '위로'],
    relaxed: ['慵懒午后', '闲适', '閒適', '小憩', '打盹', '躺平', '放空', '慢下来', '慢下來', '走走停停', '漫无目的', '漫無目的', '随性', '隨性', '洒脱', '灑脫', '望海', '看云', '看雲', '晒太阳', '曬太陽', '吹吹风', '吹吹風', 'serene', 'unhurried', 'easygoing', 'tranquil', 'calm down', 'slow down', 'drift', 'floating', 'breeze', 'hammock', 'vacation', 'holiday', 'のんびり', 'ゆるり', '느긋', '여유'],
    calm: ['澄澈', '澄明', '空灵', '空靈', '素净', '素淨', '淡然', '淡泊', '静好', '靜好', '岁月静好', '歲月靜好', '无声', '無聲', '沉静', '沉靜', '舒缓', '舒緩', '平稳', '平穩', '屏息', '呼吸', '静下心', '靜下心', 'still', 'gentle', 'mellow', 'soft', 'hushed', 'serenity', 'composure', 'equilibrium', 'meditation', 'meditative', 'quietude', '静か', '穏やか', '차분', '고요'],
    dreamy: ['缥缈', '縹緲', '恍惚', '朦胧美', '朦朧美', '星尘', '星塵', '星轨', '星軌', '极光', '極光', '晨雾', '晨霧', '云海', '雲海', '蜃楼', '蜃樓', '浮光', '掠影', '梦境般', '夢境般', '如幻', '似梦', '似夢', 'ethereal', 'mystical', 'cosmic', 'astral', 'nebula', 'aurora', 'mist', 'mirage', 'floating', 'weightless', 'surreal', 'hypnotic', '夢みる', '幻想的', '몽환', '꿈'],
    longing: ['牵挂着', '牽掛著', '朝思暮想', '魂牵梦绕', '魂牽夢繞', '望穿秋水', '相思成疾', '旧时光', '舊時光', '故人', '故地', '故乡', '故鄉', '乡愁', '鄉愁', '回不去', '再也回不去', '如果当时', '如果當時', '多想见你', '多想見你', '等你回来', '等你回來', 'wistful', 'pining', 'yearn', 'yearning', 'homesick', 'missing you', 'wish you were here', 'if only', 'used to', '懐かしい', '恋しい', '그리움', '추억'],
    lonely: ['孤身', '孤影', '形影相吊', '孑然一身', '无人相伴', '無人相伴', '空荡', '空盪', '空房间', '空房間', '一个人的夜', '一個人的夜', '独自', '獨自', '落单', '落單', '被遗忘', '被遺忘', '没人陪', '沒人陪', '与世隔绝', '與世隔絕', 'isolated', 'solitary', 'desolate', 'forlorn', 'by myself', 'nobody', 'empty room', 'alone again', '寂しい', 'ひとり', '외로움', '혼자'],
    sad: ['心酸酸的', '鼻酸', '哽住', '难过得', '難過得', '痛彻心扉', '痛徹心扉', '黯然', '黯然神伤', '黯然神傷', '愁容', '愁绪', '愁緒', '凄美', '淒美', '苦涩', '苦澀', '落寞', '悲从中来', '悲從中來', '强忍泪水', '強忍淚水', 'sorrow', 'melancholic', 'woeful', 'doleful', 'heartache', 'ache', 'hurt', 'hurting', 'pain', 'painful', 'grieving', 'mourn', 'tearful', '悲しい', 'かなしい', '슬픔', '눈물'],
    heartbroken: ['痛不欲生', '生不如死', '撕心裂肺', '肝肠寸断', '肝腸寸斷', '万念俱灰', '萬念俱灰', '爱而不得', '愛而不得', '有缘无分', '有緣無分', '黯然分手', '彻底失去', '徹底失去', '再也不见', '再也不見', '尘封', '塵封', '旧爱', '舊愛', 'devastated', 'crushed', 'shattered', 'brokenhearted', 'lost love', 'left me', 'said goodbye', 'no more us', '過ぎた恋', '失恋', '이별', '상처'],
    melancholy: ['怅惘', '悵惘', '寥落', '萧瑟', '蕭瑟', '凄清', '淒清', '黯淡', '沉郁', '沉鬱', '郁结', '鬱結', '烦闷', '煩悶', '百无聊赖', '百無聊賴', '无所适从', '無所適從', '灰暗', '灰蒙蒙', '灰濛濛', '无望', '無望', '丧气', '喪氣', 'gloomy', 'somber', 'somber', 'dreary', 'bleak', 'despondent', 'dejected', 'downcast', 'forlorn', 'weary', 'jaded', 'numbness', '憂鬱', '物悲しい', '우울', '침울'],
    tense: ['惊心动魄', '驚心動魄', '千钧一发', '千鈞一髮', '命悬一线', '命懸一線', '危机四伏', '危機四伏', '步步惊心', '步步驚心', '喘不过气', '喘不過氣', '屏住呼吸', '坐立不安', '如临大敌', '如臨大敵', '剑拔弩张', '劍拔弩張', '一触即发', '一觸即發', '忍无可忍', '忍無可忍', '怒不可遏', '火冒三丈', '毛骨悚然', '不寒而慄', '心惊肉跳', '心驚肉跳', 'terror', 'dreadful', 'menacing', 'sinister', 'ominous', 'frantic', 'frenzied', 'fearful', 'furious', 'out of control', 'on edge', 'heart racing', '恐ろしい', 'こわい', '무서움', '긴장'],
};
for (const [key, extra] of Object.entries(EXTRA_PHRASES)) {
    const base = MOOD_DEFS[key];
    if (!base)
        continue;
    const seen = new Set(base.phrases);
    for (const phrase of extra) {
        const clean = phrase.trim();
        if (clean && !seen.has(clean)) {
            base.phrases.push(clean);
            seen.add(clean);
        }
    }
}
const SWELL = {
    surge: { rise: 0.22, crest: 2.4, height: 1.0 },
    bloom: { rise: 0.42, crest: 1.7, height: 0.9 },
    drift: { rise: 0.5, crest: 1.2, height: 0.7 },
    ebb: { rise: 0.28, crest: 1.0, height: 0.84 },
};
const SWELL_OF = {
    energetic: 'surge', euphoric: 'surge', passionate: 'surge', confident: 'surge', tense: 'surge',
    calm: 'drift', relaxed: 'drift', healing: 'drift', dreamy: 'drift',
    sad: 'ebb', lonely: 'ebb', heartbroken: 'ebb', melancholy: 'ebb', longing: 'ebb',
    happy: 'bloom', sweet: 'bloom', romantic: 'bloom',
};
const smoothStep = (x) => x * x * (3 - 2 * x);
function swellLift(position, { rise, crest, height }) {
    if (position <= 0 || position >= 1)
        return 0;
    const slope = position < rise ? position / rise : (1 - position) / (1 - rise);
    return (1 - Math.pow(1 - smoothStep(Math.min(1, Math.max(0, slope))), crest)) * height;
}
function glyphOf(key) {
    const shape = SWELL[SWELL_OF[key] || 'bloom'];
    const bars = [];
    const glyph = [];
    for (let i = 0; i < 5; i++) {
        const lift = swellLift((i + 0.5) / 5, shape);
        const h = 0.15 + 0.85 * lift;
        bars.push(Math.round(h * 100) / 100);
        const half = 4.8 * h;
        glyph.push({
            x: Math.round((1.4 + i * 3.05) * 100) / 100,
            y1: Math.round((6 - half) * 100) / 100,
            y2: Math.round((6 + half) * 100) / 100,
        });
    }
    return { bars, glyph };
}
const ASCII_WORD = /^[a-z0-9']+$/;
const WORD_SPLIT = /[a-z0-9_']+/g;
const NEGATORS_CN = ['不是', '不得', '没有', '沒有', '未曾', '无法', '無法', '并非', '並非', '不要', '不曾', '不准', '不必', '不用', '无需', '無需', '不', '没', '沒', '未', '非', '别', '別', '无', '無'];
const COMPOUND_BIE = '离離告分道送惜永久诀訣辞辭临臨作特';
const NEGATORS_EN = new Set(['not', 'no', 'never', 'neither', 'nor', 'without', 'cannot']);
const MODIFIERS_EN = new Set(['at', 'all', 'so', 'very', 'quite', 'too', 'really', 'even', 'more', 'longer', 'ever', 'that', 'as', 'feel', 'feeling', 'be', 'been', 'seem']);
function isWordChar(ch) {
    return !!ch && /[a-z0-9_']/i.test(ch);
}
/** 匹配位置前是否紧邻否定词（中文看前 4 字，英文看前 4 个词） */
function negatedBefore(line, start) {
    if (start <= 0)
        return false;
    // 英文：被匹配的词以 ASCII 字母开头，向前找修饰/否定词
    if (isWordChar(line[start])) {
        let end = start;
        const parts = [];
        for (let n = 0; n < 4 && end > 0; n++) {
            while (end > 0 && /\s/.test(line[end - 1]))
                end--;
            let begin = end;
            while (begin > 0 && isWordChar(line[begin - 1]))
                begin--;
            if (begin === end)
                break;
            parts.push(line.slice(begin, end));
            end = begin;
        }
        let negated = false;
        for (const part of parts) {
            if (NEGATORS_EN.has(part) || part.endsWith("n't"))
                negated = !negated;
            else if (!MODIFIERS_EN.has(part))
                break;
        }
        return negated;
    }
    // 中文：向前跳过常见副词/助词，再看否定词
    let end = start;
    let negated = false;
    for (let n = 0; n < 4 && end > 0; n++) {
        const two = line.slice(Math.max(0, end - 2), end);
        if (two === '那么' || two === '那麼' || two === '这么' || two === '這麼' || two === '怎么' || two === '怎麼' || two === '真的' || two === '觉得' || two === '覺得' || two === '感到' || two === '感觉' || two === '感覺' || two === '特别' || two === '特別') {
            end -= 2;
            continue;
        }
        const ch = line[end - 1];
        if ('很太再够夠会會能想'.includes(ch)) {
            end -= 1;
            continue;
        }
        const neg = NEGATORS_CN.find((w) => line.slice(end - w.length, end) === w);
        if (neg) {
            if (neg === '别' || neg === '別') {
                const prev = line[end - 2];
                if (prev && COMPOUND_BIE.includes(prev))
                    return negated;
            }
            negated = !negated;
            end -= neg.length;
            continue;
        }
        break;
    }
    return negated;
}
function affirmedPhrase(line, phrase, start) {
    const end = start + phrase.length;
    // 英文短语要求词边界，避免 glad 命中 gladiator
    if (/^[a-z0-9]/.test(phrase)) {
        if (isWordChar(line[start - 1]) || isWordChar(line[end]))
            return false;
    }
    // 以否定字开头的固定表达（不放弃、别难过…）本身就算肯定
    const fixedNegative = /^[不没沒别別无無未非]/.test(phrase);
    if (!fixedNegative && negatedBefore(line, start))
        return false;
    return true;
}
function moodEvidence(text) {
    const raw = String(text || '');
    if (!raw.trim())
        return { evidence: {}, total: 0 };
    const lines = new Map();
    for (const line of raw.split(/\r?\n/)) {
        const norm = line.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'").replace(/[ \t]+/g, ' ').trim();
        if (!norm)
            continue;
        lines.set(norm, Math.min(2, (lines.get(norm) || 0) + 1));
    }
    const hits = {};
    for (const [line, weight] of lines) {
        const counts = {};
        const words = line.match(WORD_SPLIT) || [];
        for (const [key, def] of Object.entries(MOOD_DEFS)) {
            let found = 0;
            for (const phrase of def.phrases) {
                if (found >= 2)
                    break;
                if (ASCII_WORD.test(phrase))
                    continue;
                let from = 0;
                while (found < 2) {
                    const at = line.indexOf(phrase, from);
                    if (at < 0)
                        break;
                    if (affirmedPhrase(line, phrase, at))
                        found++;
                    from = at + phrase.length;
                }
            }
            // 英文单词（整词匹配）
            const enSet = new Set(def.phrases.filter((p) => ASCII_WORD.test(p) && !p.includes(' ')));
            if (enSet.size && words.length) {
                const seen = new Set();
                for (let i = 0; i < words.length && found < 2; i++) {
                    const word = words[i];
                    if (!enSet.has(word) || seen.has(word))
                        continue;
                    seen.add(word);
                    const at = line.indexOf(word);
                    if (!negatedBefore(line, at))
                        found++;
                }
            }
            // 英文多词短语
            if (found < 2) {
                for (const phrase of def.phrases) {
                    if (!phrase.includes(' ') || !ASCII_WORD.test(phrase.split(' ')[0]))
                        continue;
                    let at = line.indexOf(phrase);
                    while (at >= 0 && found < 2) {
                        if (affirmedPhrase(line, phrase, at))
                            found++;
                        at = line.indexOf(phrase, at + phrase.length);
                    }
                }
            }
            if (found)
                counts[key] = Math.min(2, found);
        }
        for (const [key, count] of Object.entries(counts)) {
            hits[key] = (hits[key] || 0) + weight * count;
        }
    }
    const evidence = {};
    let total = 0;
    for (const [key, hit] of Object.entries(hits)) {
        const strength = 1 - Math.exp(-hit / 3.2);
        evidence[key] = strength;
        total += strength;
    }
    return { evidence, total };
}
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const clampN = (x) => Math.min(1, Math.max(-1, x));
function acousticCues(features) {
    if (!features)
        return { valence: 0.5, arousal: 0.5 };
    // 新管线直接带 NeriPlayer 式 10 个线索；旧测试/旧特征对象按原始统计量降级构造
    const hasCues = Number.isFinite(features.attack) && Number.isFinite(features.brightCue);
    const attack = hasCues ? features.attack : sigma(Number(features.onsetDensity) || 0, 3, 2);
    const regularity = hasCues ? features.regularity : 0;
    const speed = hasCues ? features.speed : 0;
    const density = hasCues ? features.density : sigma(Number(features.onsetDensity) || 0, 4, 2);
    const bright = hasCues
        ? features.brightCue
        : (Number(features.centroid) > 0
            ? sigma(Number(features.centroid), 1800, 1200)
            : sigma(Number(features.bright) || 0, 0.35, 0.3));
    const rough = hasCues ? features.rough : sigma(Number(features.bright) || 0, 0.35, 0.35);
    const bass = hasCues ? features.bassCue : sigma(Number(features.bass) || 0, 0.3, 0.25);
    const width = hasCues ? features.width : sigma(Number(features.spanDb) || 0, 14, 9);
    const compression = hasCues ? features.compression : sigma(6 - (Number(features.spanDb) || 0), 0, 6);
    const mode = hasCues ? features.mode : 0;
    // NeriPlayer 式 (11)：唤醒度用除 mode 外的九个线索
    const A = 0.47 + 0.15 * bright + 0.06 * (width + compression + rough) +
        0.04 * bass + 0.05 * (speed + density) + 0.04 * regularity + 0.02 * attack;
    // NeriPlayer 式 (12)：效价 = 基调 + 节拍项 - 张力项
    const T = 0.46 + 0.13 * attack + 0.09 * width + 0.06 * compression + 0.06 * bright + 0.10 * mode;
    const pos = (x) => Math.max(0, x);
    const beatConfidence = 0.25 + 0.25 * regularity;
    const K = pos(bright) * pos(density) * (1 - Math.max(pos(attack), pos(regularity), pos(mode)));
    const V = 0.5 + 0.90 * (T - 0.5) + 0.09 * regularity * clamp01(beatConfidence / 0.08) - 0.20 * K;
    return { valence: clamp01(V), arousal: clamp01(A) };
}
/**
 * 结合歌词词义与声学线索识别情绪。
 * 返回主情绪（向后兼容的 key/label/accent/accent2/glow/tempo）以及
 * 可并存的多种情绪 shares/chips（含百分比与五根音柱图形）。
 */
export function classifyMood({ text = '', features = null, intensity = null, highPoints = null, title = '' } = {}) {
    const withheld = features && features.variationOk === false;
    const { evidence, total } = moodEvidence(text);
    const makeNeutral = (withheldFlag) => {
        const def = MOOD_DEFS.calm;
        const only = {
            key: 'calm', label: def.label, weight: 1, percent: 100,
            accent: def.accent, accent2: def.accent2, glow: def.glow, tempo: def.tempo,
            ...glyphOf('calm'),
        };
        return {
            key: only.key, label: only.label, accent: only.accent, accent2: only.accent2,
            glow: only.glow, tempo: only.tempo, valence: 0.5, arousal: 0.5, evidence: 0,
            percent: 100, bars: only.bars, glyph: only.glyph, moods: [only], chips: [only],
            withheld: withheldFlag, intensity: withheldFlag ? null : intensity, highPoints: withheldFlag ? [] : (highPoints || []),
        };
    };
    // 纯音、稳态噪声、静音：无论歌词如何都不给情绪（NeriPlayer 4.5 门控不可被歌词绕过）
    if (withheld)
        return makeNeutral(true);
    let lex = { evidence, total };
    if (total === 0 && title) {
        // 只有标题时按 0.5 权重给弱证据（NeriPlayer 4.8.4）
        const titleLex = moodEvidence(title);
        lex = {
            evidence: Object.fromEntries(Object.entries(titleLex.evidence).map(([k, v]) => [k, v * 0.5])),
            total: titleLex.total * 0.5,
        };
    }
    if (lex.total === 0 && !features)
        return makeNeutral(false);
    const evMap = lex.evidence;
    const evTotal = lex.total;
    const cues = acousticCues(features);
    // 歌词命中的情绪坐标本身就带有效价与唤醒度：给每条证据加权，得到歌词在两轴上的倾向。
    // 这样没有音频（无声 QRC 视频 / 分析超时）时，唤醒度不再瞎成 0.5，
    // 「平静」和「狂欢」能被正确区分；有音频时再与声学线索融合。
    const lyricAxis = (axis) => {
        if (evTotal <= 0)
            return 0.5;
        let sum = 0;
        for (const [key, weight] of Object.entries(evMap))
            sum += (MOOD_DEFS[key][axis] - 0.5) * weight;
        return clamp01(0.5 + sum / Math.max(1, evTotal));
    };
    const lyricValence = lyricAxis('v');
    const lyricArousal = lyricAxis('a');
    // 证据已饱和在 0~1，再乘系数会过度压低歌词话语权；无音频时让证据直接主导坐标
    const confidence = clamp01(evTotal / 0.55);
    const hasAudio = Boolean(features && features.variationOk !== false);
    let valence;
    let arousal;
    if (hasAudio) {
        // 8 秒声学窗口短且易受前奏/间奏干扰：唤醒度以声学为主，但歌词证据强时拉一把
        const wLyric = 0.5 * confidence;
        valence = clamp01(cues.valence + 0.44 * (lyricValence - 0.5) * confidence);
        arousal = clamp01((1 - wLyric) * cues.arousal + wLyric * lyricArousal);
    }
    else {
        // 无音频：完全由歌词坐标驱动，证据不足时向中性 0.5 收缩
        valence = 0.5 + (lyricValence - 0.5) * confidence;
        arousal = 0.5 + (lyricArousal - 0.5) * confidence;
    }
    const scored = Object.entries(MOOD_DEFS).map(([key, def]) => {
        const ev = evMap[key] || 0;
        const dv = ((valence - def.v) / 0.2) * (1 - ev);
        const da = (arousal - def.a) / 0.2;
        const base = Math.exp(-0.5 * (dv * dv + da * da));
        const textWeight = ev > 0 ? 1 + 3 * ev : key === 'romantic' || key === 'confident' ? 0.85 : 1;
        return { key, score: base * textWeight };
    }).sort((a, b) => b.score - a.score);
    const strongest = scored[0]?.score || 0;
    const kept = scored.filter((item, index) => index < 4 && item.score >= strongest * 0.5).slice(0, 4);
    const sum = kept.reduce((n, item) => n + item.score, 0) || 1;
    const moods = kept.map((item) => {
        const def = MOOD_DEFS[item.key];
        const weight = item.score / sum;
        return {
            key: item.key,
            label: def.label,
            weight,
            percent: Math.round(weight * 100),
            accent: def.accent,
            accent2: def.accent2,
            glow: def.glow,
            tempo: def.tempo,
            ...glyphOf(item.key),
        };
    });
    const main = moods[0];
    const chips = moods.filter((m, i) => i === 0 || m.weight >= 0.16).slice(0, 3);
    return {
        key: main.key,
        label: main.label,
        accent: main.accent,
        accent2: main.accent2,
        glow: main.glow,
        tempo: main.tempo,
        valence,
        arousal,
        evidence: evTotal,
        percent: main.percent,
        bars: main.bars,
        glyph: main.glyph,
        moods,
        chips,
        withheld: false,
        intensity: intensity || null,
        highPoints: highPoints || [],
    };
}
//# sourceMappingURL=lyric-align.js.map