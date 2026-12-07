import { spawn } from 'node:child_process';
import { getCfg } from './common.js';
export declare function publicTool(tool: any): {
    name: any;
    description: any;
    inputSchema: any;
};
export declare class MCPHost {
    constructor({ config, save, bridge, python, spawnProcess, clientPath }?: {
        bridge?: {
            issueContext: (event: any, name: any) => string;
            dispatch: (payload: any) => Promise<any>;
            start: () => Promise<any>;
            close: () => Promise<void>;
            readonly server: any;
        };
        clientPath?: string;
        config?: typeof getCfg;
        save?: (p: any) => any;
        spawnProcess?: typeof spawn;
    });
    start(): Promise<any>;
    connect(): Promise<void>;
    failure(stage: any, code: any): {
        ok: boolean;
        code: any;
        message: string;
    };
    call(event: any, name: any, args?: {}): Promise<unknown>;
    close(): Promise<void>;
    status(): string;
}
export declare const mcpHost: MCPHost;
export declare function callFromContext(kind: any, name: any, args: any, ctx: any): Promise<unknown>;
export declare function adapterSources(kind: any, moduleUrl?: string): {
    [k: string]: any;
};
export declare function installAdapterFiles(kind: any, targetDir: any): number;
export declare function installKnownAdapter(kind: any): Promise<"Chaite工具已加入。请在Chaite预设/工具组中启用qqmusic_*，不能把写入工具当作预设已启用。" | "接入文件已写入。请按AI插件说明重载工具；模型须支持工具调用，工具仍受该插件预设/权限设置约束。">;
export declare function manageMcp(e: any): Promise<boolean>;
