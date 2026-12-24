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
/**
 * 从 QQ 音乐公开接口获取 QRC 逐字歌词（无需登录 Cookie）。
 * 失败/超时/无版权时返回 null，由调用方回退到普通 LRC + 声学对齐。
 */
export declare function fetchQrc(songmid: any, { timeout }?: {
    timeout?: number;
}): Promise<any>;
export declare function clearQrcCache(): void;
