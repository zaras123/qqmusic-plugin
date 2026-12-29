/** 从 PCM 提取逐帧能量、带通频谱通量、色度与音节起音（onset）峰值，以及情绪所需的全部声学线索 */
export declare function detectOnsets(pcm: any, sampleRate?: number): {
    onsets: {
        t: number;
        strength: number;
    }[];
    intensity: number[];
    highPoints: {
        start: number;
        peak: number;
        strength: number;
    }[];
    features: {
        mean: number;
        spanDb: number;
        bright: number;
        centroid: number;
        bass: number;
        onsetDensity: number;
        seconds: number;
        attack: number;
        regularity: number;
        bpm: any;
        speed: number;
        density: number;
        brightCue: number;
        rough: number;
        bassCue: number;
        width: number;
        compression: number;
        mode: number;
        triad: number;
        variationOk: boolean;
    };
};
/** 读取 LRC 的 [offset:±ms]（非 QQ 音源常用它校准歌词与音频的偏差） */
export declare function lrcOffsetMs(raw: any): number;
/** 把 [offset:±ms] 应用到行级/字级时间轴上 */
export declare function applyLrcOffset(rows: any, offsetMs: any): any;
export declare function parseEnhancedLrc(raw: any): {
    rows: any;
    enhanced: boolean;
};
/** 把音频解码为单声道 s16le PCM（默认 16kHz 取几秒；全曲高潮分析可传低采样率与长时长） */
export declare function decodeAudioPcm(ffmpeg: any, file: any, start?: number, duration?: number, sampleRate?: number): Promise<Buffer<ArrayBuffer>>;
/**
 * 全曲高潮检测（NeriPlayer 4.10.2 强度曲线的轻量版）：
 * 输入整首歌 8kHz 单声道 PCM，按 0.4s 一格算响度/起音/亮度/丰满度，各分量按全曲分位数
 * 归一化后加权平滑，取最突出的 1~3 处副歌峰。返回**全曲绝对秒数**，让进度条鼓包落在
 * 真正的副歌位置，而不是 8 秒窗口左段跟着播放头。
 */
export declare function detectChorus(pcm: any, sampleRate?: number): any[];
/** 单行汉字的单调对齐：在起音序列里为每个字挑最贴合的峰，未命中的字按邻居插值 */
export declare function alignLineChars(row: any, onsets: any, relStart: any, relEnd: any, floor?: number): {
    text: unknown;
    time: any;
}[];
/** 从歌词行 + 音频构造逐字时间轴（绝对歌曲秒数）；每行附 confidence */
export declare function buildWordTimings({ rows, onsets, start, duration, enhanced }: {
    duration?: number;
    enhanced?: boolean;
    onsets?: any[];
    rows?: any[];
    start?: number;
}): {
    text: any;
    chars: any;
    time: any;
    confidence: number;
}[];
/**
 * 结合歌词词义与声学线索识别情绪。
 * 返回主情绪（向后兼容的 key/label/accent/accent2/glow/tempo）以及
 * 可并存的多种情绪 shares/chips（含百分比与五根音柱图形）。
 */
export declare function classifyMood({ text, features, intensity, highPoints, title }?: {
    features?: any;
    highPoints?: any;
    intensity?: any;
    text?: string;
    title?: string;
}): {
    key: string;
    label: string;
    accent: string;
    accent2: string;
    glow: number;
    tempo: number;
    valence: number;
    arousal: number;
    evidence: number;
    percent: number;
    bars: any[];
    glyph: any[];
    moods: {
        bars: any[];
        glyph: any[];
        key: string;
        label: string;
        weight: number;
        percent: number;
        accent: string;
        accent2: string;
        glow: number;
        tempo: number;
    }[];
    chips: {
        bars: any[];
        glyph: any[];
        key: string;
        label: string;
        weight: number;
        percent: number;
        accent: string;
        accent2: string;
        glow: number;
        tempo: number;
    }[];
    withheld: any;
    intensity: any;
    highPoints: any;
} | {
    key: string;
    label: any;
    accent: any;
    accent2: any;
    glow: any;
    tempo: any;
    valence: any;
    arousal: any;
    evidence: number;
    percent: number;
    bars: any[];
    glyph: any[];
    moods: {
        bars: any[];
        glyph: any[];
        key: string;
        label: any;
        weight: number;
        percent: number;
        accent: any;
        accent2: any;
        glow: any;
        tempo: any;
    }[];
    chips: {
        bars: any[];
        glyph: any[];
        key: string;
        label: any;
        weight: number;
        percent: number;
        accent: any;
        accent2: any;
        glow: any;
        tempo: any;
    }[];
    withheld: boolean;
    intensity: any;
    highPoints: any;
};
