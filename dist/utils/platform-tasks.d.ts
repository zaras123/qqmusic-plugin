export declare const PLATFORM_TASK_HELP: {
    name: string;
    desc: string;
    example: string;
}[];
export declare function parsePlatformTaskCommand(tail: any): {
    action: string;
    message: any;
} | {
    action: string;
    operation?: undefined;
    platform?: undefined;
    scheduleTime?: undefined;
    mixsongid?: undefined;
    confirmed?: undefined;
} | {
    action: string;
    operation: any;
    platform: any;
    confirmed: boolean;
    scheduleTime?: undefined;
    mixsongid?: undefined;
} | {
    action: string;
    operation: any;
    id: string;
    confirmed: boolean;
    platform?: undefined;
    scheduleTime?: undefined;
    mixsongid?: undefined;
} | {
    action: string;
    operation: any;
    confirmed: boolean;
    platform?: undefined;
    scheduleTime?: undefined;
    mixsongid?: undefined;
} | {
    action: string;
    operation: string;
    platform: any;
    scheduleTime?: undefined;
    mixsongid?: undefined;
    confirmed?: undefined;
} | {
    action: string;
    operation: string;
    platform: any;
    scheduleTime: string;
    mixsongid: string;
    confirmed: true;
};
export declare function formatPlatformTaskRun(run: any): string;
export declare function executePlatformTask(command: any, context: any, invoke: any): Promise<string>;
