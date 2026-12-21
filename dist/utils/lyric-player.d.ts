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
export declare function sendLyricPlayer(e: any, song: any, cfg: any): Promise<void>;
