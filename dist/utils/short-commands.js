// 从原规则派生 #短命令，保留权限、优先级和正则标志。仅匹配明确的 qqm 前缀。
const prefixes = ['(?:qqm|qq音乐|qm)', '(?:[qQ]{2}[mM]|[qQ]{2}音乐)', '[qQ]{2}[mM]', '(?:qq|QQ)m', '(qq|QQ)m', 'qqm'];
// 只扩展原规则的匹配范围，不增加路由，不改 fnc 或 permission。
export function expandRules(rules = []) {
    const patterns = new Map();
    for (const rule of rules) {
        if (!rule.reg || !rule.fnc)
            continue;
        const original = rule.reg instanceof RegExp ? rule.reg : new RegExp(rule.reg);
        let source = original.source;
        // #点歌 + 关键词已有专用入口，避免短命令扩展后重复派发。
        const short = rule.fnc === 'onSongCmd' && rules.some(r => r.fnc === 'pickSongDefault')
            ? '#(?!qqm|点歌.+)' : '#(?!qqm)';
        for (const prefix of prefixes) {
            const start = '^#?' + prefix;
            source = source.replaceAll(start, '^(?:#?' + prefix + '|' + short + ')');
        }
        if (source === original.source)
            continue;
        const list = patterns.get(rule.fnc) || [];
        list.push(original);
        patterns.set(rule.fnc, list);
        rule.reg = typeof rule.reg === 'string' ? source : new RegExp(source, original.flags);
    }
    return patterns;
}
// 仅在框架完成原规则的权限检查之后，为命令解析器补回 qqm。
export function prepareCommand(patterns, args, enabled) {
    const event = args[0];
    const msg = event?.msg;
    if (!patterns || typeof msg !== 'string' || !msg.startsWith('#'))
        return true;
    if (patterns.some(re => re.test(msg)))
        return true;
    const canonical = '#qqm' + msg.slice(1);
    if (!patterns.some(re => re.test(canonical)) || !enabled())
        return false;
    args[0] = Object.create(event, { msg: { value: canonical, writable: true, configurable: true } });
    return true;
}
//# sourceMappingURL=short-commands.js.map