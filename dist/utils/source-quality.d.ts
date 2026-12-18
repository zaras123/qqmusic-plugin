export declare const RE_QUALITY: RegExp;
export declare function songQuality(cfg: any, song: any): any;
export declare function qualityView(cfg: any, id: any, loggedIn: any, options?: any[]): {
    current: string;
    tiers: string;
    list: readonly {
        label: string;
        value: string;
    }[];
};
export declare function listSongView(cfg: any, song: any): any;
export declare function qualityCommand(msg: any, cfg: any): {
    message: string;
    patch?: undefined;
} | {
    patch: {
        quality: string;
        platforms?: undefined;
    } | {
        quality?: undefined;
        platforms: any;
    };
    message: string;
};
