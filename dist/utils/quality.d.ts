/**
 * QQ 音乐音质档位（标签与阶梯顺序）
 *
 * ⚠️ 这里**只保留标签和阶梯顺序**（界面展示、请求档位排序用）。
 * 「这首歌到底有没有这一档」的元数据判定（size_* / size_new）已收归 API：
 *   qqmusic-api-enhanced/util/quality.js → qualitySizeOk()
 *
 * 插件侧原先那份 isQualitySizeOk / pickBestAvailableQuality 是旧实现，语义已与 API 分叉
 * —— 少了「元数据里连一个 size 字段都没有就不拦」这层守卫，会把整首歌逐档误杀成
 * 「没音质可选」。已于 2026-09 删除；需要判档请调 API，别在这里再加一份。
 */
export declare const QQMUSIC_QUALITY_LIST: readonly {
    label: string;
    value: string;
}[];
/** 从高到低完整阶梯（与 API 侧 util/quality.js 的 LADDER 保持一致，已核对） */
export declare const QUALITY_LADDER: readonly string[];
export declare const QUALITY_LABEL: Readonly<{
    auto: "自动适配";
}>;
/**
 * 音质名按**这个平台自己的口径**（QQ 只是结构参考，不是通用叫法）
 *
 * 优先级：API 回的 `qualityLabel`（各平台原生名，如「网易云 无损」「B站 FLAC 无损」）
 * → `qualityOptions` 里按 value 匹配出的 label → `QUALITY_LABEL`（QQ 官方表，最后兜底）
 * → 原样回显。别拿 QQ 表去套外部平台：会把 lossless 显示成英文、把酷狗 flac 显示成「无损 FLAC」。
 *
 * @param play /song/url 的响应（或其 raw）
 * @returns 展示用音质名（空串=没信息）
 */
export declare function platformQualityLabel(play: any): any;
/** 调试：摘要 size_new 与经典字段（仅用于日志） */
export declare function summarizeFileSizes(file?: {}): {
    flac?: undefined;
    hires?: undefined;
    dolby?: undefined;
    s320?: undefined;
    s128?: undefined;
    new0?: undefined;
    new2?: undefined;
    new10?: undefined;
} | {
    flac: number;
    hires: number;
    dolby: number;
    s320: number;
    s128: number;
    new0: any;
    new2: any;
    new10: any;
};
