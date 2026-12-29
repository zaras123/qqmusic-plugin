export declare function lyricRecords(raw: any): any[];
export declare function playerPages(song: any, raw: any): {
    songName: any;
    singerName: any;
    albumName: any;
    cover: any;
    duration: string;
    columns: any[];
    columnCount: number;
    cardWidth: number;
    lyricFontSize: number;
    left: any;
    right: any[];
    lines: any[];
    countLabel: string;
    footer: string;
}[];
/**
 * 把翻译行按时间对齐到歌词行，仅外语歌显示小字译文。
 * 用保持先后顺序的单调 DP 对齐（而非逐行贪心抢最近译文）：
 * 遇到重复前缀行（If I can / If I can give them all...）或某行缺译文时，
 * 不会抢走下一行的译文导致从该行往下全部错位。
 */
export declare function attachTranslations(pages: any, transRows: any, transOffsetMs?: number): void;
/**
 * 给播放器页补上视频卡片所需的时间边界（interval / pageStart / pageEnd）。
 * 只在发送播放器时附加，playerPages() 的输出保持与 Python lyric_layout.py 对拍测试一致。
 */
export declare function addTimelineBounds(pages: any, total: any): any;
/** 视频窗口起点：跳过开头的「歌名 - 歌手」标题行与作词/作曲/编曲等制作信息，从该页第一句真正唱的歌词开始 */
export declare function videoWindowStart(page: any, song?: {}): number;
/**
 * 歌词播放器卡：整首歌词视频。
 * sendGate：可选 Promise，渲染可与语音/文件投递并行，但 e.reply 等它 resolve 后再发，
 * 保证群里消息顺序仍是「详情卡 → 语音/文件 → 歌词视频」。
 */
export declare function sendLyricPlayer(e: any, song: any, cfg: any, { sendGate }?: {
    sendGate?: Promise<unknown> | null;
}): Promise<void>;
