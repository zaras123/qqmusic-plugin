export declare const PROVIDER_LABELS: Readonly<{
    [k: string]: string;
}>;
export declare const RE_PRIMARY: RegExp;
export declare const RE_CHART: RegExp;
export declare function providerId(value: any): any;
export declare function validateProvider(cfg: any, source: any): any;
export declare function configuredProvider(cfg: any): any;
export declare function currentSourceOf(e: any, cfg: any): Promise<{
    p: {
        id: string;
        label: string;
        aliases: string[];
        icon: string;
        color: string;
        quality: string;
        own: boolean;
        auth: {
            mode: string;
            qr: {
                app: string;
            };
            deeplink: boolean;
            cookie?: undefined;
            note?: undefined;
        };
        qualities?: undefined;
        short?: undefined;
        needsCredential?: undefined;
        prefix?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        icon: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            mode: string;
            qr?: undefined;
            cookie?: undefined;
            note?: undefined;
        };
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        icon: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            mode: string;
            qr: {
                app: string;
            };
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            note?: undefined;
        };
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        icon: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            mode: string;
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            qr?: undefined;
            note?: undefined;
        };
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        icon: string;
        color: string;
        quality: string;
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential: boolean;
        auth: {
            deeplink?: undefined;
            mode: string;
            qr: {
                app: string;
            };
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            note?: undefined;
        };
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            mode: string;
            qr: {
                app: string;
            };
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            note?: undefined;
        };
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential: boolean;
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        qualities?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            qr?: undefined;
            mode: string;
            note: string;
            cookie?: undefined;
        };
        needsCredential?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        qualities?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        color: string;
        quality: string;
        needsCredential: boolean;
        auth: {
            deeplink?: undefined;
            qr?: undefined;
            mode: string;
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            note: string;
        };
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        qualities?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        color: string;
        quality: string;
        needsCredential: boolean;
        auth: {
            deeplink?: undefined;
            qr?: undefined;
            mode: string;
            cookie: {
                where: string;
                keys: string;
                file: boolean;
                field: string;
                clear: {
                    path: string;
                    method: string;
                };
            };
            note?: undefined;
        };
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        qualities?: undefined;
        short?: undefined;
        needsCredential?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        color: string;
        quality: string;
        hidden: boolean;
        auth: {
            deeplink?: undefined;
            qr?: undefined;
            cookie?: undefined;
            mode: string;
            note: string;
        };
    };
    scope: string;
    own: boolean;
    global: boolean;
} | {
    global?: undefined;
    p: {
        id: string;
        label: string;
        aliases: string[];
        icon: string;
        color: string;
        quality: string;
        own: boolean;
        auth: {
            mode: string;
            qr: {
                app: string;
            };
            deeplink: boolean;
            cookie?: undefined;
            note?: undefined;
        };
        qualities?: undefined;
        short?: undefined;
        needsCredential?: undefined;
        prefix?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        icon: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            mode: string;
            qr?: undefined;
            cookie?: undefined;
            note?: undefined;
        };
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        icon: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            mode: string;
            qr: {
                app: string;
            };
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            note?: undefined;
        };
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        icon: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            mode: string;
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            qr?: undefined;
            note?: undefined;
        };
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        icon: string;
        color: string;
        quality: string;
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential: boolean;
        auth: {
            deeplink?: undefined;
            mode: string;
            qr: {
                app: string;
            };
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            note?: undefined;
        };
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            mode: string;
            qr: {
                app: string;
            };
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            note?: undefined;
        };
        qualities: {
            value: string;
            label: string;
        }[];
        needsCredential: boolean;
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        qualities?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        color: string;
        quality: string;
        auth: {
            deeplink?: undefined;
            qr?: undefined;
            mode: string;
            note: string;
            cookie?: undefined;
        };
        needsCredential?: undefined;
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        qualities?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        color: string;
        quality: string;
        needsCredential: boolean;
        auth: {
            deeplink?: undefined;
            qr?: undefined;
            mode: string;
            cookie: {
                where: string;
                keys: string;
                file?: undefined;
                field?: undefined;
                clear?: undefined;
            };
            note: string;
        };
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        qualities?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        short: string;
        color: string;
        quality: string;
        needsCredential: boolean;
        auth: {
            deeplink?: undefined;
            qr?: undefined;
            mode: string;
            cookie: {
                where: string;
                keys: string;
                file: boolean;
                field: string;
                clear: {
                    path: string;
                    method: string;
                };
            };
            note?: undefined;
        };
        hidden?: undefined;
    } | {
        own?: undefined;
        icon?: undefined;
        qualities?: undefined;
        short?: undefined;
        needsCredential?: undefined;
        id: string;
        prefix: string;
        label: string;
        aliases: string[];
        color: string;
        quality: string;
        hidden: boolean;
        auth: {
            deeplink?: undefined;
            qr?: undefined;
            cookie?: undefined;
            mode: string;
            note: string;
        };
    };
    scope: string;
    own: boolean;
}>;
export declare function effectiveProvider(e: any, cfg: any, explicit?: string): Promise<any>;
export declare function switchProvider(e: any, cfg: any, provider: string, confirm: boolean, save: any): Promise<{
    ok: boolean;
    provider: any;
    label: string;
    available: Readonly<{
        [k: string]: string;
    }>;
    can_switch: boolean;
    code?: undefined;
    changed?: undefined;
    message?: undefined;
} | {
    available?: undefined;
    can_switch?: undefined;
    ok: boolean;
    code: string;
    message: string;
    changed?: undefined;
    provider?: undefined;
    label?: undefined;
} | {
    available?: undefined;
    can_switch?: undefined;
    code?: undefined;
    ok: boolean;
    changed: boolean;
    provider: any;
    label: string;
    message: string;
}>;
export declare function primaryProviderCommand(e: any, cfg: any, save: any): Promise<boolean>;
