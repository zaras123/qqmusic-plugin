/** 网易云 YRC：[mm:ss.xx]字(相对ms,时长ms)字(...) */
export declare function parseYrc(raw: any): {
    rows: any[];
    enhanced: boolean;
    source: string;
};
/** TTML（NeriPlayer / Apple）：<p begin="..." end="..."><span begin="..." end="...">字</span></p> */
export declare function parseTtml(raw: any): {
    rows: any[];
    enhanced: boolean;
    source: string;
};
/**
 * 从任意歌词文本中解析字级时间；无字级时间时返回行级 rows 与 enhanced=false。
 * 识别顺序：QRC → TTML → YRC → 增强 LRC → 普通 LRC。
 */
export declare function parseWordLevelLyric(raw: any): {
    rows: any[];
    enhanced: boolean;
    source: string;
};
