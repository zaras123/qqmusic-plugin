import { loadPluginBase } from '../utils/plugin-base.js';
import { manageMcp } from '../utils/ai-host.js';
export class qqmusicMcp extends (await loadPluginBase()) {
    constructor() { super({ name: 'QQ音乐-MCP接入', dsc: 'MCP开关、诊断与AI插件对接', event: 'message', priority: 300, rule: [{ reg: '^#?(?:qq|QQ)m\\s*[Mm][Cc][Pp](?:\\s+(?:开启|关闭|状态|重连|对接)(?:\\s+(?:chatai|agents|chaite))?)?\\s*$', fnc: 'manage' }] }); }
    async manage(e) { return manageMcp(e); }
}
//# sourceMappingURL=mcp.js.map