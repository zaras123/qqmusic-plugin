/** ffmpeg 候选：官方插件 → 官方 .env → PATH 里的 ffmpeg（找带 libx264 的那个用） */
export declare function ffmpegCandidates(): Promise<string[]>;
/** 解析到的 ffmpeg 路径；没有官方来源时就是 'ffmpeg'（交给 PATH） */
export declare function ffmpegBin(): Promise<string>;
/** 解析到的 ffprobe 路径；没有官方来源时就是 'ffprobe'（交给 PATH） */
export declare function ffprobeBin(): Promise<string>;
/** 测试用：清掉官方插件路径的解析缓存 */
export declare function resetFfmpegPathCache(): void;
