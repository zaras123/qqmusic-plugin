import { buildHelpCardData, buildGuideCardData, buildCategoryHelpCardData } from './help-card.js';
import { isV2Unlocked } from './v2.js';
import fs from 'node:fs';
import path from 'node:path';
import { pluginPath } from './path.js';
const categories = JSON.parse(fs.readFileSync(path.join(pluginPath, 'help_catalog.json'), 'utf8')).categories;
const keys = categories.map(c => c.key).concat(['MCP', '平台任务']).join('|');
export const HELP_RE = new RegExp('^#?(?:qqm|qq音乐|qm)\\s*(?:(?:help|帮助)(?:\\s*(全部|完整|all|full|' + keys + '))?(?:\\s*(\\d+))?|(' + keys + ')帮助(?:\\s*(\\d+))?)$', 'i');
export function paginateHelp(data, page = 1, command = '#qqm帮助 全部') {
    const rows = data.sections.flatMap(s => s.items.map(i => ({ s, i })));
    const total = Math.max(1, Math.ceil(rows.length / 12));
    page = Math.max(1, Math.min(Number(page) || 1, total));
    const sections = [];
    for (const { s, i } of rows.slice((page - 1) * 12, page * 12)) {
        if (!sections.length || sections.at(-1).title !== s.title)
            sections.push({ title: s.title, tag: s.tag, items: [] });
        sections.at(-1).items.push(i);
    }
    return { ...data, sections, detail: true, full: true, statCommands: String(sections.reduce((n, s) => n + s.items.length, 0)), subtitle: `第 ${page}/${total} 页 · 共 ${rows.length} 项`, tip: `返回：#qqm帮助；翻页：${command} 页码。${rows.length ? '只读帮助不会自动执行操作。' : '此分类仅主人可用或尚未启用。'}` };
}
export function navigationData(e, cfg) {
    const m = HELP_RE.exec(String(e.msg || e.rawMessage || '').trim());
    if (!m)
        return null;
    let key = m[1] || m[3] || '';
    const page = m[2] || m[4] || 1;
    if (/^mcp$/i.test(key))
        key = 'AI';
    if (key === '平台任务')
        key = '刷歌';
    if (!key)
        return { ...(isV2Unlocked(cfg) ? buildGuideCardData(e) : buildHelpCardData(e)), title: 'QQ音乐总帮助', detail: true, tip: '完整手册：#qqm帮助 全部；可带页码。默认音源：#qqm源。分类用法：#qqm自建帮助 / #qqmAI帮助 / #qqm平台帮助。' };
    if (/^(全部|完整|all|full)$/i.test(key)) {
        const data = isV2Unlocked(cfg) ? buildGuideCardData(e, { full: true }) : buildHelpCardData(e, { full: true });
        return paginateHelp({ ...data, title: 'QQ音乐全部帮助' }, page);
    }
    const category = categories.find(c => c.key.toLowerCase() === key.toLowerCase());
    if (!category)
        return null;
    return paginateHelp(buildCategoryHelpCardData(e, category.key), page, '#qqm' + category.key + '帮助');
}
//# sourceMappingURL=help-navigation.js.map