export declare function loadStore(): {
    version: number;
    schedules: any;
    subs: any;
    lastSubScanAt: number;
};
/** 写失败必须向调用方报告，不能提示成功或继续发送未落盘的任务。 */
export declare function saveStore(data: any): {
    version: number;
    schedules: any;
    subs: any;
    lastSubScanAt: number;
    updatedAt: number;
};
/** 同一进程内同步读-改-写；网络请求必须在外面完成，再以最新状态提交。 */
export declare function updateStore(mutator: any): {
    version: number;
    schedules: any;
    subs: any;
    lastSubScanAt: number;
};
/** 生一个短 id（同一条命令里够用；不需要全局唯一） */
export declare function newId(prefix?: string): string;
