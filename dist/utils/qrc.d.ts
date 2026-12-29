/** 解密 QRC 密文（hex 字符串或 Buffer），返回解密后的 XML/QRC 文本 */
export declare function decryptQrc(input: any): string;
export declare function decodeEntities(raw: any): string;
/**
 * 解析 QRC 正文：行 [起始ms,时长ms]字(起始ms,时长ms)…
 * 返回 { rows: [{ time, end, text, chars: [{ text, time, end }] }], enhanced: true }
 */
export declare function parseQrc(input: any): {
    rows: any[];
    enhanced: boolean;
};
/** 解析 base64 编码的行级 LRC 翻译，返回 [{ time, text }]；失败返回 null */
export declare function parseTransLrc(input: any): any[];
/** 解析明文 LRC 翻译（网易云 / 酷狗 / LRCLib 等外部音源），也兼容 base64 */
export declare function parseTransLrcPlain(input: any): any[];
/**
 * 从 QQ 音乐公开接口获取 QRC 逐字歌词（无需登录 Cookie）。
 * 优先内存 → 落盘缓存（默认 7 天）→ 网络（失败重试一次）→ 过期缓存兜底。
 * 全部失败返回 null，由调用方回退到其它字级歌词源或行级时间轴。
 */
export declare function fetchQrc(songmid: any, { timeout, retries, diskCache }?: {
    diskCache?: boolean;
    retries?: number;
    timeout?: number;
}): Promise<any>;
export declare function clearQrcCache({ disk }?: {
    disk?: boolean;
}): void;
