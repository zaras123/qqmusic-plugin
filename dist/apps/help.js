import { loadPluginBase } from '../utils/plugin-base.js';
import { getCfg, replyCardOrText } from '../utils/common.js';
import { HELP_RE, navigationData } from '../utils/help-navigation.js';
import { formatHelpCardText } from '../utils/help-card.js';
import { renderHelpCard } from '../utils/render.js';
export class qqmusicHelp extends (await loadPluginBase()) {
    constructor() { super({ name: 'QQ音乐-帮助中心', dsc: '总帮助、完整分页和全部分类帮助', event: 'message', priority: 290, rule: [{ reg: HELP_RE, fnc: 'help' }] }); }
    async help(e) { const cfg = getCfg(); if (cfg.enable === false)
        return false; const data = navigationData(e, cfg); if (!data)
        return false; await replyCardOrText(e, { render: renderHelpCard, data, onFallback: () => e.reply(formatHelpCardText(data)), tag: '帮助中心' }); return true; }
}
//# sourceMappingURL=help.js.map