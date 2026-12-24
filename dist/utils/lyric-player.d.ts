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
/** 把翻译行按时间对齐到歌词行，仅外语歌显示小字译文 */
export declare function attachTranslations(pages: any, transRows: any): void;
/**
 * 给播放器页补上视频卡片所需的时间边界（interval / pageStart / pageEnd）。
 * 只在发送播放器时附加，playerPages() 的输出保持与 Python lyric_layout.py 对拍测试一致。
 */
export declare function addTimelineBounds(pages: any, total: any): any;
/** 视频窗口起点：跳过开头的「歌名 - 歌手」标题行与作词/作曲/编曲等制作信息，从该页第一句真正唱的歌词开始 */
export declare function videoWindowStart(page: any, song?: {}): number;
export declare function sendLyricPlayer(e: any, song: any, cfg: any): Promise<void>;
