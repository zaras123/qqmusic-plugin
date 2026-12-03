import { getCfg } from './common.js';
import { executeMcpTool } from './mcp-tools.js';
export declare const mcpCatalog: any;
export declare function validateArguments(tool: any, args: any): boolean;
export declare function createMcpBridge({ config, execute, now }?: {
    config?: typeof getCfg;
    execute?: typeof executeMcpTool;
    now?: () => number;
}): {
    issueContext: (event: any, name: any) => string;
    dispatch: (payload: any) => Promise<any>;
    start: () => Promise<any>;
    close: () => Promise<void>;
    readonly server: any;
};
export declare const mcpBridge: {
    issueContext: (event: any, name: any) => string;
    dispatch: (payload: any) => Promise<any>;
    start: () => Promise<any>;
    close: () => Promise<void>;
    readonly server: any;
};
/** Call inside the AI plugin's real message/tool hook, never with model-provided identity. */
export declare function mcpArguments(event: any, name: any, args?: {}): {
    _context: string;
};
export declare function startMcpBridge(): Promise<any>;
