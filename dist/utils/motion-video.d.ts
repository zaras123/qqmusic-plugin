export declare function availableMemoryMb(): any;
export declare function findEncoder(): Promise<any>;
export declare function effectiveVideoProfile(): string;
/**
 * 输出分辨率缩放：Android 手机默认缩小输出（像素面积按 S² 下降，滤镜与编码同步变快）——
 * 大核 ≥4 的机型（SD855/SD8xx）0.75，2 大核或读不到拓扑的低端机 0.7（如 SD7xx 的 Redmi K20）；
 * 普通 PC 保持 1.0 不变；QQM_VIDEO_SCALE=0.5~1 可显式覆盖（1 关闭缩放）。
 */
export declare function videoScale(): number;
/**
 * 背景是否静态（不漂移）：默认在弱手机（2 大核或读不到 cpu_capacity）自动静态，省掉逐帧全屏
 * crop + RGBA overlay（约 8% 滤镜 CPU，背景仍由封面模糊图驱动）；PC / 大核手机保留漂移。
 * QQM_VIDEO_BG_DRIFT=0/1 可显式覆盖。
 */
export declare function videoBgStatic(): boolean;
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
/** 把 CPU ID 列表压成 taskset 可识别的区间串，如 [4,5,6,7] -> "4-7"。 */
export declare function formatCpuList(ids: any): string;
/**
 * 从 cpu_capacity 选出大核簇（不写死任何 CPU 编号）：
 * 先取 capacity >= max/1.5 的核（可同时覆盖中核+大核，如 SD855 的 4-7）；
 * 若不足 2 核则放宽到 max/2；仍不足 2 核则不启用亲和性，避免把 ffmpeg 饿死在单核。
 */
export declare function selectBigCores(ids: any, capacityById: any): any;
export declare function detectAndroid(): any;
/** Linux CPU 拓扑：读取允许 CPU 列表与 cpu_capacity，识别 Android 真异构并推导大核簇。 */
export declare function cpuTopology(): {
    allowed: number;
    ids: any[];
    caps: {};
    bigIds: any[];
    bigList: string;
    capacityVerified: boolean;
    hetero: boolean;
    android: boolean;
    androidReason: string;
};
export declare function tasksetMode(): any;
/** 有效 CPU 核数：考虑进程亲和性与 Docker/cgroup v2 配额（容器/Win 亲和性下 os.cpus() 往往是宿主机核数）。 */
export declare function effectiveCpuCount(): number;
/** CPU 预算：默认留 1 核给系统/临时响应（≤2 核不预留，避免渲染饿死）；QQM_VIDEO_CPU_RESERVE 可调。 */
export declare function resolveCpuBudget(cores: any, reserve: any): {
    cores: number;
    reserve: number;
    usable: number;
};
/** 从全部允许核中按 cpu_capacity 从高到低选 usable 个核（优先大核，再中核/小核），不写死 CPU 编号。 */
export declare function selectRenderCores(ids: any, capacityById: any, usable: any): any[];
/**
 * 全核拉满 + 预留响应核：电脑与手机统一用「可用核 - 1」做亲和与线程预算。
 * - 默认（QQM_VIDEO_CPUS 未设 / auto）：Linux 下用 taskset 绑按容量排序的前 usable 个核
 *   （手机优先大核再小核，PC 全核参与），每核都拉满，剩余 1 核留给系统与临时响应。
 * - QQM_VIDEO_CPUS=4-7：显式覆盖（仍要求 Linux 真异构 + taskset 可用）；=0/off/none 关闭亲和。
 * - Windows/macOS 无 taskset，靠线程预算留核；任何条件不满足时安静回退（显式设置才打 warn）。
 */
export declare function resolveVideoCpus(): any;
/** 手机并发上限（保留旧纯函数供显式调优与回归测试；默认已改为按可用核全拉）。 */
export declare function mobileWorkerCap(bigCoreCount: any): number;
export declare function planFastWorkers(frameCount: any, { hardware }?: {
    hardware?: boolean;
}): {
    workers: any;
    ft: number;
    x264Threads: any;
    cores: number;
    reserve: any;
    usable: number;
    memMb: any;
    memReserveMb: any;
    workerMemMb: any;
};
/** 全核拉满默认不降 nice（电脑与手机同优先级）；需要让前台更流畅时可用 QQM_VIDEO_NICE=10 降优先级。 */
export declare function resolveNiceLevel(): any;
/**
 * 自适应分辨率探针：用同一套预烘焙素材跑 30 帧中段滤镜图（含 x264 编码，不写文件），
 * 实测单 worker 吞吐并推算整首耗时；超时就自动降 scale 重测，无需用户设置任何环境变量。
 * 只调整 scale（不碰 fps），因此不需要重新预烘焙，成本约 1~5 秒，可避免慢手机跑出 6 分钟。
 */
export declare function probeOptimalScale({ encoder, plan, workDir, tier, active, filterScriptOption, videoEncoder, initialScale, auto, budgetSec, }: {
    active: any;
    auto?: boolean;
    budgetSec?: number;
    encoder: any;
    filterScriptOption: any;
    initialScale: any;
    plan: any;
    tier: any;
    videoEncoder: any;
    workDir: any;
}): Promise<{
    scale: any;
    estSec: any;
    tested: any[];
}>;
/** 分段计划：开场段单独隔离，其余按固定步长切块，保证连续且完整覆盖 [0, frames)。 */
export declare function planFastChunks(frames: any, introFrames?: number, chunkFrames?: number): {
    f0: number;
    f1: number;
}[];
/**
 * 均分分段：把 [0, frames) 切成恰好 segments 段（每段帧数相差 ≤1）。
 * 段数 = worker 数的整数倍时所有 worker 同轮起跑、同轮结束，不会因尾段只剩 1 个 worker
 * 而白等一整段（实测 11 段分 10 worker 多等约 25%）。开场帧落在首段内由 ffmpeg 图自然处理。
 */
export declare function planBalancedChunks(frames: any, segments?: number): any[];
/**
 * 等待后台音频分析（下载 + 全曲 8kHz 高潮检测）并装配高潮带。
 * 旧版固定 2.5s race：手机上音频下载常需 3~10s，超时后 videoChorus 丢失，进度条高潮段就「经常看不到」；
 * 现在默认最多等 12s（QQM_VIDEO_ANALYSIS_WAIT_MS 可调），200ms 轮询，一就绪立刻进入预烘焙，
 * 且若全曲检测确实无峰/无音频，给一个歌词进度兜底高亮带，保证进度条始终有副歌标记。
 */
export declare function resolveVideoAudioEnrichment(data: any): Promise<any>;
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
