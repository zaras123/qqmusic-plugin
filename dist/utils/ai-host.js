/** Managed official-SDK MCP transport. Native event is supplied by an AI extension, never a model. */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import Config from '../components/Config.js';
import { pluginPath, pluginDataPath } from './path.js';
import { getCfg } from './common.js';
import { mcpBridge, mcpCatalog, validateArguments } from './mcp-bridge.js';
import { ownerOf } from './mcp-tools.js';
const fail = code => ({ ok: false, code, message: '未确认执行成功，请检查 #qqmMCP 状态；不要自动重试或承诺稍后播放。' });
export function publicTool(tool) { const schema = structuredClone(tool.inputSchema); delete schema.properties._context; schema.required = schema.required.filter(k => k !== '_context'); return { name: tool.name, description: tool.description, inputSchema: schema }; }
export class MCPHost {
    constructor({ config = getCfg, save = p => Config.mergeConfig('qqmusic', p), bridge = mcpBridge, python, spawnProcess = spawn, clientPath = path.join(pluginPath, 'mcp_service/client.py') } = {}) { this.spawnProcess = spawnProcess; this.config = config; this.save = save; this.bridge = bridge; this.python = python; this.clientPath = clientPath; this.child = null; this.connected = false; this.ready = null; this.pending = new Map(); this.calls = 0; this.error = ''; this.lastCall = '尚未调用'; this.adapted = []; }
    async start() {
        if (!this.config().mcpEnable || this.config().enable === false)
            throw Error('MCP_DISABLED');
        if (this.ready)
            return this.ready;
        const ready = this.connect().catch(async () => { if (this.ready === ready) {
            this.error = 'MCP_CLIENT_START_FAILED';
            await this.close();
        } throw Error('MCP_CLIENT_START_FAILED'); });
        this.ready = ready;
        return this.ready;
    }
    async connect() {
        if (!this.config().mcpToken)
            await this.save({ mcpToken: randomBytes(48).toString('base64url') });
        await this.bridge.start();
        const address = this.bridge.server.address();
        const child = this.spawnProcess(this.python || this.config().mcpPython || 'python', [this.clientPath], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, QQMUSIC_BRIDGE_URL: `http://127.0.0.1:${address.port}`, QQMUSIC_MCP_TOKEN: this.config().mcpToken, PYTHONIOENCODING: 'utf-8' } });
        this.child = child;
        child.stdin.on('error', () => { });
        child.unref();
        child.stdin.unref?.();
        child.stdout.unref?.();
        child.stderr.unref?.();
        child.stderr.on('data', () => { });
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(Error('START_TIMEOUT')), 20000);
            const done = error => { clearTimeout(timer); error ? reject(error) : resolve(); };
            const reader = createInterface({ input: child.stdout });
            reader.on('line', line => { if (this.child !== child)
                return; try {
                if (line.length > 4194304)
                    throw Error('OUTPUT_TOO_LARGE');
                const v = JSON.parse(line);
                if (v.type === 'ready') {
                    if (!Array.isArray(v.names) || new Set(v.names).size !== mcpCatalog.length || v.names.length !== mcpCatalog.length || v.names.some(n => !mcpCatalog.some(t => t.name === n)))
                        throw Error('CATALOG_MISMATCH');
                    this.error = '';
                    this.connected = true;
                    done();
                    return;
                }
                if (v.type === 'failed') {
                    done(Error('MCP_CLIENT_START_FAILED'));
                    return;
                }
                const p = this.pending.get(v.id);
                if (p) {
                    this.pending.delete(v.id);
                    clearTimeout(p.timer);
                    this.lastCall = v.result?.ok === true ? '阶段：MCP返回；结果：成功' : '阶段：MCP返回；结果：失败';
                    p.resolve(v.result);
                }
            }
            catch {
                done(Error('PROTOCOL_ERROR'));
            } });
            child.once('error', () => done(Error('SPAWN_FAILED')));
            child.once('exit', () => { if (this.child !== child) {
                done(Error('MCP_DISCONNECTED'));
                return;
            } this.child = null; this.connected = false; this.ready = null; this.error = 'MCP_DISCONNECTED'; done(Error('MCP_DISCONNECTED')); for (const p of this.pending.values()) {
                clearTimeout(p.timer);
                p.resolve(fail('DISCONNECTED_NO_RETRY'));
            } this.pending.clear(); });
        });
    }
    failure(stage, code) { this.lastCall = `阶段：${stage}；结果：${code}`; return fail(code); }
    async call(event, name, args = {}) {
        try {
            ownerOf(event);
        }
        catch {
            return this.failure('校验当前会话', 'CONTEXT_REQUIRED');
        }
        const tool = mcpCatalog.find(t => t.name === name);
        if (!tool || !validateArguments(tool, args))
            return this.failure('参数检查', 'INVALID_ARGUMENT');
        try {
            await this.start();
        }
        catch {
            return this.failure('启动客户端', 'MCP_NOT_READY');
        }
        if (!this.config().mcpEnable || this.config().enable === false)
            return fail('DISABLED');
        if (!this.child || !this.connected)
            return fail('DISCONNECTED_NO_RETRY');
        const id = randomUUID();
        let argumentsWithContext;
        try {
            argumentsWithContext = { ...args, _context: this.bridge.issueContext(event, name) };
        }
        catch {
            return this.failure('绑定当前会话', 'CONTEXT_REQUIRED');
        }
        this.calls++;
        this.lastCall = '阶段：MCP传输；结果：等待返回';
        return new Promise(resolve => { const timer = setTimeout(() => { this.pending.delete(id); resolve(this.failure('等待返回', 'TIMEOUT_NO_RETRY')); }, 130000); this.pending.set(id, { resolve, timer }); const failed = () => { clearTimeout(timer); this.pending.delete(id); this.error = 'WRITE_FAILED_NO_RETRY'; resolve(this.failure('写入管道', 'WRITE_FAILED_NO_RETRY')); }; try {
            this.child.stdin.write(JSON.stringify({ id, name, arguments: argumentsWithContext }) + '\n', error => { if (error)
                failed(); });
        }
        catch {
            failed();
        } });
    }
    async close() { const child = this.child; this.child = null; this.connected = false; this.ready = null; for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.resolve(fail('DISABLED'));
    } this.pending.clear(); if (child) {
        await new Promise(resolve => { const timer = setTimeout(() => { child.kill(); resolve(); }, 7000); child.once('exit', () => { clearTimeout(timer); resolve(); }); child.stdin.end(); });
    } }
    status() { return `MCP：${this.config().mcpEnable ? '开' : '关'}；客户端：${this.connected && !this.error ? '就绪' : '未就绪'}；目录：${mcpCatalog.length}项；MCP发送尝试：${this.calls}次；${this.lastCall}；已写接入：${this.adapted.join('/') || '未对接AI插件'}${this.error ? '；错误：' + this.error : ''}`; }
}
export const mcpHost = new MCPHost();
export async function callFromContext(kind, name, args, ctx) {
    const event = kind === 'agents' ? ctx?.e : kind === 'chaite' ? ctx?.getEvent?.() : ctx?.getEvent?.() || ctx?.context?.event;
    return mcpHost.call(event, name, args);
}
const marker = '// qqmusic-mcp-adapter v1';
export function adapterSources(kind, moduleUrl = pathToFileURL(path.join(pluginPath, fs.existsSync(path.join(pluginPath, 'dist/utils/ai-host.js')) ? 'dist/utils/ai-host.js' : 'utils/ai-host.js')).href) {
    if (!['chatai', 'agents', 'chaite'].includes(kind))
        throw Error('UNSUPPORTED_AI');
    const pre = marker + '\nimport {callFromContext} from ' + JSON.stringify(moduleUrl) + '\n';
    const specs = mcpCatalog.map(publicTool);
    if (kind === 'agents')
        return { 'qqmusic-mcp.js': pre + 'export default ' + JSON.stringify(specs) + ' .map(t=>({name:t.name,description:t.description,parameters:t.inputSchema,category:"query",meta:{interactive:true},execute:(args,ctx)=>callFromContext("agents",t.name,args,ctx)}))\n' };
    return Object.fromEntries(specs.map(t => [t.name + '.js', pre + (kind === 'chatai' ? `export default {...${JSON.stringify(t)},run:async(args,ctx)=>callFromContext("chatai",${JSON.stringify(t.name)},args,ctx)}\n` : `export default {name:${JSON.stringify(t.name)},type:"function",function:${JSON.stringify({ name: t.name, description: t.description, parameters: t.inputSchema })},run:async(args,ctx)=>JSON.stringify(await callFromContext("chaite",${JSON.stringify(t.name)},args,ctx))}\n`)]));
}
export function installAdapterFiles(kind, targetDir) {
    const sources = adapterSources(kind);
    fs.mkdirSync(targetDir, { recursive: true });
    const root = fs.realpathSync(targetDir);
    for (const [name, source] of Object.entries(sources)) {
        const dest = path.join(root, name);
        if (fs.existsSync(dest) && (fs.lstatSync(dest).isSymbolicLink() || !fs.readFileSync(dest, 'utf8').startsWith(marker)))
            throw Error('FOREIGN_FILE_CONFLICT');
    }
    const backup = path.join(root, '.qqmusic-backups', Date.now() + '-' + randomUUID());
    const previous = Object.keys(sources).filter(name => fs.existsSync(path.join(root, name)));
    if (previous.length) {
        fs.mkdirSync(backup, { recursive: true });
        for (const name of previous)
            fs.copyFileSync(path.join(root, name), path.join(backup, name), fs.constants.COPYFILE_EXCL);
    }
    for (const [name, source] of Object.entries(sources)) {
        const dest = path.join(root, name), tmp = dest + '.tmp-' + randomUUID();
        fs.writeFileSync(tmp, source, { flag: 'wx' });
        fs.renameSync(tmp, dest);
    }
    return Object.keys(sources).length;
}
export async function installKnownAdapter(kind) {
    if (kind === 'chaite') {
        const req = createRequire(path.join(pluginPath, 'package.json'));
        const paths = [path.join(path.dirname(pluginPath), 'karin-plugin-chaite')];
        try {
            paths.unshift(path.dirname(req.resolve('karin-plugin-chaite')));
        }
        catch { }
        ;
        paths.push(pluginPath);
        const url = pathToFileURL(req.resolve('chaite', { paths })).href;
        const core = await import(url);
        const manager = await core.ToolManager.getInstance();
        if (!manager)
            throw Error('CHAITE_NOT_INITIALIZED');
        const sources = adapterSources(kind);
        const existing = await manager.listInstances();
        for (const [filename, code] of Object.entries(sources)) {
            const name = filename.slice(0, -3), old = existing.find(t => t.name === name);
            if (old && !String(old.code || '').startsWith(marker))
                throw Error('FOREIGN_TOOL_CONFLICT');
        }
        const previous = existing.filter(t => Object.keys(sources).includes(t.name + '.js')).map(t => ({ name: t.name, code: t.code, status: t.status, permission: t.permission }));
        if (previous.length) {
            const backup = path.join(pluginDataPath, 'ai-adapter-backups');
            fs.mkdirSync(backup, { recursive: true });
            fs.writeFileSync(path.join(backup, Date.now() + '-' + randomUUID() + '.json'), JSON.stringify(previous, null, 2), { flag: 'wx' });
        }
        for (const [filename, code] of Object.entries(sources)) {
            const name = filename.slice(0, -3), old = existing.find(t => t.name === name);
            await manager.addInstance(new core.ToolDTO({ ...old, name, code, status: old?.status || 'enabled', permission: old?.permission || 'public' }));
        }
        return 'Chaite工具已加入。请在Chaite预设/工具组中启用qqmusic_*，不能把写入工具当作预设已启用。';
    }
    const names = kind === 'chatai' ? ['chatai-plugin'] : kind === 'agents' ? ['agents-plugin', 'trss-agent-plugin', 'yunzai-agent-plugin'] : [];
    const parent = path.dirname(pluginPath);
    const root = names.map(n => path.join(parent, n)).find(p => fs.existsSync(path.join(p, 'package.json')));
    if (!root)
        throw Error('AI_PLUGIN_NOT_FOUND');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (!String(pkg.name || '').includes(kind === 'chatai' ? 'chatai' : 'agent'))
        throw Error('AI_PLUGIN_ID_MISMATCH');
    installAdapterFiles(kind, path.join(root, kind === 'chatai' ? 'data/tools' : 'tools'));
    return '接入文件已写入。请按AI插件说明重载工具；模型须支持工具调用，工具仍受该插件预设/权限设置约束。';
}
export async function manageMcp(e) {
    const text = String(e.msg || e.rawMessage || '').trim();
    const m = /[Mm][Cc][Pp](?:\s+(开启|关闭|状态|重连|对接)(?:\s+(chatai|agents|chaite))?)?\s*$/.exec(text);
    if (!m)
        return false;
    const action = m[1] || '状态';
    if (action !== '状态' && e.isMaster !== true) {
        await e.reply('仅主人可修改MCP接入');
        return true;
    }
    try {
        if (action === '关闭') {
            Config.mergeConfig('qqmusic', { mcpEnable: false });
            await mcpHost.close();
            await mcpBridge.close();
        }
        if (['开启', '重连', '对接'].includes(action)) {
            if (!getCfg().mcpEnable)
                Config.mergeConfig('qqmusic', { mcpEnable: true });
            if (action === '重连') {
                await mcpHost.close();
                await mcpBridge.close();
            }
            await mcpHost.start();
        }
        if (action === '对接') {
            if (!m[2]) {
                await e.reply('用法：#qqmMCP 对接 chatai / agents / chaite');
                return true;
            }
            const result = await installKnownAdapter(m[2]);
            if (!mcpHost.adapted.includes(m[2]))
                mcpHost.adapted.push(m[2]);
            await e.reply(result);
        }
    }
    catch {
        await e.reply('MCP接入未完成。检查Python3.12+/MCP依赖、已安装AI插件及 #qqmMCP 状态；不输出凭据或内部异常。');
    }
    await e.reply(mcpHost.status());
    return true;
}
//# sourceMappingURL=ai-host.js.map