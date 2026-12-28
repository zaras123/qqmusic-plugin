export declare function availableMemoryMb(): any;
export declare function findEncoder(): Promise<any>;
export declare function effectiveVideoProfile(): string;
export declare function videoPreset(): any;
export declare function videoCrf(): any;
export declare function videoFps(): any;
export declare function videoEncoderOutputArgs(spec: any, crf: any, { threads, lookahead }?: {
    lookahead?: boolean;
    threads?: number;
}): any[];
/** 选择 H.264 编码器：优先当前平台可用的硬件编码，失败/不可用时回退 libx264。 */
export declare function selectVideoEncoder(exe: any, { autoHardware }?: {
    autoHardware?: boolean;
}): Promise<any>;
/**
 * 从歌词页数据构建 1:1 实时播放时间轴（3~8 秒、20fps），保证音频与歌词同步。
 * 超出窗口的歌词由页面分页负责；视频按真实秒数推进进度条、时间与逐字高亮。
 */
export declare function buildLyricTimeline(data: any, { fps, maxSeconds, minSeconds }?: {
    fps?: number;
    maxSeconds?: number;
    minSeconds?: number;
}): {
    lines: any[];
    words: any;
    mood: any;
    intensity: any;
    highPoints: any;
    chorus: any;
    start: number;
    end: number;
    total: number;
    duration: number;
    fps: number;
    frames: number;
};
export declare function audioInputArgs(audio: any, duration: any, videoMap?: string, audioIndex?: number): {
    args: any[];
    duration: any;
};
/** 有效 CPU 核数：考虑进程亲和性与 Docker/cgroup v2 配额（容器/Win 亲和性下 os.cpus() 往往是宿主机核数）。 */
export declare function effectiveCpuCount(): number;
/** 分段计划：开场段单独隔离，其余按固定步长切块，保证连续且完整覆盖 [0, frames)。 */
export declare function planFastChunks(frames: any, introFrames?: number, chunkFrames?: number): {
    f0: number;
    f1: number;
}[];
/**
 * 纯 ffmpeg 快速歌词视频：浏览器一次性预烘焙精灵 -> 关闭预烘焙 DOM -> ffmpeg 全帧合成 + libx264 + AAC。
 * 2C/2G 默认单 ffmpeg 进程（峰值 RSS 约 0.7GB）；高配机器按核数与可用内存自动并行最多 12 段。
 */
export declare function recordLyricVideoFast(page: any, target: any, data?: {}, { onStage }?: {
    onStage?: any;
}): Promise<any>;
/**
 * 歌词播放器卡：按歌词时间轴逐帧驱动进度条、时间、媒体动画与歌词逐字高亮。
 * 逐帧截图是主要耗时，因此把整首时间轴按帧区间分给多个独立浏览器 worker 并行渲染，
 * 每个 worker 连续渲染一段并直接管道送进自己的 FFmpeg 编码成分段，
 * 全部完成后再流拷贝拼接并混入预编码音频，避免分块同步等待与单管道写入瓶颈。
 */
export declare function recordLyricVideoBrowser(page: any, target: any, data?: {}, { launchWorker }?: {
    launchWorker?: any;
}): Promise<any>;
/** 列表/详情卡：用共享 media-motion.js 图集驱动唱片/磁带开合与旋转，编码为约 3 秒 MP4。 */
export declare function recordMotionVideo(page: any, target: any, data?: {}): Promise<any>;
export declare function recordLyricVideo(page: any, target: any, data?: {}, { launchWorker }?: {
    launchWorker?: any;
}): Promise<any>;
export declare function recordCardVideo(page: any, target: any, { card, data, launchWorker }?: {
    card?: string;
    data?: any;
    launchWorker?: any;
}): Promise<any>;
