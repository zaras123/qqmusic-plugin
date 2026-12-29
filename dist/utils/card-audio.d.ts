/** 纯起音逐字的可信度上限：默认低于前端 0.55 门槛，低可信行回退整行高亮 */
export declare function acousticConfidenceCap(): number;
export declare function applyAcousticConfidence(words: any, { enhanced }?: {
    enhanced?: boolean;
}): any;
/** 只依赖歌词的快速部分：QRC / YRC 逐字时间 + 纯歌词情绪（不碰网络音频） */
export declare function prepareLyricMeta({ songmid, rawLyric, transLyric, yrc }: {
    rawLyric?: string;
    songmid: any;
    transLyric?: string;
    yrc?: string;
}): Promise<{
    rows: any;
    enhanced: any;
    words: any;
    transRows: any;
    mood: {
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
    timingMode: string;
    wordScope: string;
    text: any;
}>;
/** 从已下载的音频窗口提取声学线索、强度曲线与高潮点，并据此修正情绪 */
export declare function analyzeAudioWindow(file: any, { start, duration, text, title }?: {
    duration?: number;
    start?: number;
    text?: string;
    title?: string;
}): Promise<{
    mood: {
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
    intensity: number[];
    highPoints: {
        start: number;
        peak: number;
        strength: number;
    }[];
    onsets: {
        t: number;
        strength: number;
    }[];
}>;
/** 整首歌解码为 8kHz 单声道 PCM 做全曲高潮检测，返回全曲绝对秒数的副歌峰 */
export declare function analyzeFullChorus(file: any): Promise<any[]>;
/** 歌词播放器卡：QRC/歌词情绪先返回，音频在后台准备，渲染帧时并行下载 */
export declare function prepareLyricVideo({ songmid, mediaId, userKey, start, duration, rawLyric, transLyric, yrc, cfg, }: {
    cfg?: {};
    duration?: number;
    mediaId: any;
    rawLyric?: string;
    songmid: any;
    start?: number;
    transLyric?: string;
    userKey?: string;
    yrc?: string;
}): Promise<{
    rows: any;
    enhanced: any;
    words: any;
    transRows: any;
    mood: {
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
    timingMode: string;
    wordScope: string;
    text: any;
    start: number;
    duration: number;
    audio: {
        ready: any;
        release: () => Promise<void>;
    };
    analysis: Promise<any>;
    release: () => Promise<void>;
}>;
/** 详情/列表卡：同步等音频，必要时用起音做逐字对齐兜底，并用声学特征修正情绪 */
export declare function prepareVideoAudio({ songmid, mediaId, userKey, start, duration, rawLyric, cfg, }: {
    cfg?: {};
    duration?: number;
    mediaId: any;
    rawLyric?: string;
    songmid: any;
    start?: number;
    userKey?: string;
}): Promise<{
    file: any;
    start: number;
    words: any;
    mood: {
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
    intensity: any;
    highPoints: any[];
    timingMode: string;
    wordScope: string;
    elapsedMs: number;
    release: () => void;
}>;
