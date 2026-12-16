import { loadPluginBase } from '../utils/plugin-base.js';
import { manageMcp } from '../utils/ai-host.js';
import { executeMcpTool } from '../utils/mcp-tools.js';
import { getCfg } from '../utils/common.js';
export class qqmusicMcp extends (await loadPluginBase()) {
    constructor() { super({ name: 'QQ音乐-MCP接入', dsc: 'MCP开关、诊断与AI插件对接', event: 'message', priority: 300, rule: [{ reg: '^#?(?:qq|QQ)m\\s*(?:AI|ai)?翻唱\\s*.+$', fnc: 'sing' }, { reg: '^#?(?:qq|QQ)m\\s*[Mm][Cc][Pp](?:\\s+(?:开启|关闭|状态|重连|对接)(?:\\s+(?:chatai|agents|chaite))?)?\\s*$', fnc: 'manage' }] }); }
    async sing(e) {
        const keyword = String(e.msg || '').replace(/^#?qqm\s*(?:ai)?翻唱\s*/i, '').trim();
        let result;
        try {
            result = await executeMcpTool(e, { operation: 'singDirect' }, { keyword }, getCfg());
        }
        catch {
            result = { message: '翻唱请求失败，请检查配置和音源。' };
        }
        await e.reply(result.message || (result.code === 'NO_SONG' ? '没有找到歌曲。' : '请检查点歌和翻唱配置。'));
        return true;
    }
    async manage(e) { return manageMcp(e); }
}
//# sourceMappingURL=mcp.js.map