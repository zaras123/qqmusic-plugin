export declare function playerPages(song: any, raw: any): {
    songName: any;
    singerName: any;
    albumName: any;
    cover: any;
    duration: string;
    left: any[];
    right: any[];
    countLabel: string;
    footer: string;
}[];
export declare function sendLyricPlayer(e: any, song: any, cfg: any): Promise<void>;
