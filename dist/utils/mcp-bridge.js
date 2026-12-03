/** Authenticated loopback business bridge for the shared official-SDK MCP process. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pluginPath } from './path.js';
import { getCfg } from './common.js';
import { executeMcpTool, ownerOf } from './mcp-tools.js';
export const mcpCatalog = JSON.parse(fs.readFileSync(path.join(pluginPath, 'mcp_service/tools.json'), 'utf8'));
const catalog = new Map(mcpCatalog.map(t => [t.name, t]));
export function validateArguments(tool, args) {
    if (!args || Array.isArray(args) || typeof args !== 'object')
        return false;
    const schema = tool.inputSchema;
    if (schema.required.some(k => !(k in args)))
        return false;
    return Object.entries(args).every(([k, v]) => {
        const s = schema.properties[k];
        if (!s || k === '_context')
            return false;
        if (s.enum && !s.enum.includes(v))
            return false;
        if (s.type === 'boolean')
            return typeof v === 'boolean';
        if (s.type === 'integer')
            return Number.isInteger(v) && v >= s.minimum && v <= s.maximum;
        return typeof v === 'string' && v.length <= s.maxLength && v.length >= (s.minLength || 0) && !/[\r\n\x00]/.test(v);
    });
}
export function createMcpBridge({ config = getCfg, execute = executeMcpTool, now = Date.now } = {}) {
    const contexts = new Map();
    const active = new Set();
    let server = null;
    const issueContext = (event, name) => {
        if (!config().mcpEnable || !catalog.has(name))
            throw new Error('MCP_DISABLED');
        ownerOf(event); // fail closed for synthetic or unidentified events
        for (const [k, v] of contexts)
            if (v.expires <= now())
                contexts.delete(k);
        if (contexts.size >= 128)
            contexts.delete(contexts.keys().next().value);
        const key = randomBytes(32).toString('base64url');
        contexts.set(key, { event, name, expires: now() + 120000 });
        return key;
    };
    const dispatch = async (payload) => {
        const cfg = config();
        if (!cfg.mcpEnable || cfg.enable === false)
            return { ok: false, code: 'DISABLED' };
        if (!payload || Object.keys(payload).sort().join() !== 'arguments,context,name')
            return { ok: false, code: 'INVALID_ARGUMENT' };
        const { name, arguments: args, context } = payload;
        const tool = catalog.get(name);
        if (!tool || !validateArguments(tool, args) || typeof context !== 'string')
            return { ok: false, code: 'INVALID_ARGUMENT' };
        const entry = contexts.get(context);
        contexts.delete(context);
        if (!entry || entry.expires <= now() || entry.name !== name)
            return { ok: false, code: 'CONTEXT_EXPIRED' };
        const owner = ownerOf(entry.event);
        if (active.has(owner))
            return { ok: false, code: 'BUSY', message: '本用户会话有调用正在进行，请勿重复投递。' };
        active.add(owner);
        try {
            return await execute(entry.event, tool, args, cfg);
        }
        catch {
            return { ok: false, code: 'REQUEST_FAILED', message: '执行失败，可能已有部分消息投递，请勿自动重试。' };
        }
        finally {
            active.delete(owner);
        }
    };
    const start = async () => {
        if (server || !config().mcpEnable)
            return server;
        const token = String(config().mcpToken || '');
        const port = config().mcpPort ?? 37891;
        if (token.length < 32 || !Number.isInteger(port) || port < 0 || port > 65535)
            throw new Error('MCP_CONFIG_INVALID');
        const instance = http.createServer((req, res) => {
            const reply = (status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
            const expected = Buffer.from('Bearer ' + String(config().mcpToken || ''));
            const actual = Buffer.from(req.headers.authorization || '');
            if (String(config().mcpToken || '').length < 32 || expected.length !== actual.length || !timingSafeEqual(expected, actual))
                return reply(401, { ok: false, code: 'UNAUTHORIZED' });
            if (req.headers.origin)
                return reply(403, { ok: false, code: 'ORIGIN_DENIED' });
            if (req.method !== 'POST' || req.url !== '/call')
                return reply(404, { ok: false });
            req.setEncoding('utf8');
            let body = '', size = 0;
            req.on('data', chunk => {
                size += Buffer.byteLength(chunk);
                if (size > 65536) {
                    reply(413, { ok: false, code: 'TOO_LARGE' });
                    req.destroy();
                }
                else
                    body += chunk;
            });
            req.on('end', () => {
                const run = async () => {
                    let payload;
                    try {
                        payload = JSON.parse(body);
                    }
                    catch {
                        return reply(400, { ok: false, code: 'INVALID_ARGUMENT' });
                    }
                    reply(200, await dispatch(payload));
                };
                void run().catch(() => { if (!res.headersSent)
                    reply(500, { ok: false, code: 'REQUEST_FAILED' }); });
            });
        });
        instance.requestTimeout = 130000;
        instance.headersTimeout = 10000;
        await new Promise((resolve, reject) => { instance.once('error', reject); instance.listen(port, '127.0.0.1', resolve); });
        server = instance;
        instance.unref();
        return server;
    };
    const close = async () => {
        contexts.clear();
        if (server) {
            const instance = server;
            server = null;
            instance.closeIdleConnections();
            await new Promise(resolve => instance.close(resolve));
        }
    };
    return { issueContext, dispatch, start, close, get server() { return server; } };
}
export const mcpBridge = createMcpBridge();
/** Call inside the AI plugin's real message/tool hook, never with model-provided identity. */
export function mcpArguments(event, name, args = {}) {
    return { ...args, _context: mcpBridge.issueContext(event, name) };
}
export async function startMcpBridge() {
    try {
        return await mcpBridge.start();
    }
    catch {
        (global.logger || console).warn('[qqmusic] MCP 桥启动失败，请检查独立 Token/端口；普通指令不受影响。');
        return null;
    }
}
//# sourceMappingURL=mcp-bridge.js.map