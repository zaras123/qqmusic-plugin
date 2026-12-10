/** 启动滴答器（幂等；index.js 在应用加载完后调一次） */
export declare function startScheduler(): void;
/** 停止滴答器并等待进行中的一跳结束（幂等；测试/插件卸载时统一清理）。 */
export declare function stopScheduler(): Promise<void>;
