import { getPref } from './pref.js';
import { platformEnabled, qqSourceEnabled } from './v2.js';
import { platformOf, platformIdOf, VISIBLE_PLATFORMS } from './platforms.js';
export const PROVIDER_LABELS = Object.freeze(Object.fromEntries(VISIBLE_PLATFORMS.map(p => [p.id, ({ netease: '网易云音乐', kugou: '酷狗音乐', subsonic: '自建音乐（Navidrome/OpenSubsonic）' })[p.id] || p.label])));
const choices = 'QQ / 网易云(wyy) / 酷狗(kg) / B站(b) / 汽水(qs) / 酷我(kw) / 咪咕(mg) / yt / am / 自建(ss)';
export const RE_PRIMARY = /^#?qqm\s*(?:源(?:音源)?|(?:切换)?音源(?!状态)|切换源|主提供商|主平台)\s*(.*)$/i;
export const RE_CHART = /^#?qqm\s*(?:(QQ音乐|QQ|网易云音乐|网易云|网易|netease|163|酷狗音乐|酷狗|kugou)\s*)?(?:排行榜|排行|榜单)\s*(.*)$/i;
export function providerId(value) {
    const id = platformIdOf(value);
    return Object.hasOwn(PROVIDER_LABELS, id) ? id : '';
}
export function validateProvider(cfg, source) {
    if (!PROVIDER_LABELS[source])
        throw new Error('暂不支持这个音源');
    if (source === 'qq' && !qqSourceEnabled(cfg))
        throw new Error('QQ 音源当前已关闭，可在配置面板中重新开启');
    if (source !== 'qq' && !platformEnabled(cfg, source)) {
        throw new Error(`${PROVIDER_LABELS[source]} 已停用，可在配置面板的「音源平台」里重新启用`);
    }
    return source;
}
export function configuredProvider(cfg) {
    if (!cfg?.primaryProvider)
        return '';
    const source = providerId(cfg.primaryProvider);
    if (!source)
        throw new Error('主音源配置无法识别，请在配置面板里重新选择');
    return validateProvider(cfg, source);
}
export async function currentSourceOf(e, cfg) {
    const global = configuredProvider(cfg);
    if (global)
        return global === 'qq' ? null : { p: platformOf(global), scope: 'global', own: false, global: true };
    const group = String(e?.group_id || e?.groupId || ''), user = String(e?.user_id || e?.userId || '');
    const scopes = group ? [user ? `${group}:u:${user}` : '', group].filter(Boolean) : [user].filter(Boolean);
    for (const scope of scopes) {
        const pref = await getPref(scope), p = platformOf(pref?.source || '');
        if (p && !p.own && platformEnabled(cfg, p.id))
            return { p, scope, own: scope !== group };
    }
    return null;
}
export async function effectiveProvider(e, cfg, explicit = '') {
    if (explicit) {
        const source = providerId(explicit);
        if (!source)
            throw new Error('暂不支持这个音源');
        return validateProvider(cfg, source);
    }
    return configuredProvider(cfg) || (await currentSourceOf(e, cfg))?.p.id || 'qq';
}
export async function switchProvider(e, cfg, provider = '', confirm = false, save) {
    try {
        const current = providerId(cfg.primaryProvider);
        if (!provider)
            return { ok: true, provider: current || 'legacy', label: PROVIDER_LABELS[current] || '默认（QQ音乐）', available: PROVIDER_LABELS, can_switch: e.isMaster === true };
        if (e.isMaster !== true)
            return { ok: false, code: 'FORBIDDEN', message: '只有机器人主人可以切换全局默认音源' };
        if (confirm !== true)
            return { ok: false, code: 'CONFIRM_REQUIRED', message: '这个设置会对所有群和私聊生效，需要主人确认后再切换' };
        const value = String(provider).trim(), source = /^(兼容|legacy)$/i.test(value) ? '' : /^(默认|恢复|重置)$/i.test(value) ? 'qq' : providerId(value);
        if (!source && !/^(兼容|legacy)$/i.test(value))
            return { ok: false, code: 'INVALID_SOURCE', message: '可选音源：' + choices };
        if (source)
            validateProvider(cfg, source);
        const old = cfg.primaryProvider, existed = Object.hasOwn(cfg, 'primaryProvider');
        try {
            await save({ primaryProvider: source });
        }
        catch {
            if (existed)
                cfg.primaryProvider = old;
            else
                delete cfg.primaryProvider;
            return { ok: false, code: 'SAVE_FAILED', message: '配置保存失败，已保持原音源不变' };
        }
        return { ok: true, changed: current !== source, provider: source || 'legacy', label: PROVIDER_LABELS[source] || '兼容旧偏好', message: '全局默认音源已更新，点歌与播放会跟随这个音源' };
    }
    catch (err) {
        return { ok: false, code: 'SOURCE_DISABLED', message: err?.message || '切换失败，请检查音源配置' };
    }
}
export async function primaryProviderCommand(e, cfg, save) {
    const arg = String(String(e.msg || '').match(RE_PRIMARY)?.[1] || '').trim();
    const result = await switchProvider(e, cfg, arg, true, save);
    await e.reply(result.ok ? `${arg ? '已切换全局默认音源' : '当前全局默认音源'}：${result.label}\n可切换：${choices}\n（发送 #qqm源 默认 切回 QQ 音乐）` : result.message);
    return true;
}
//# sourceMappingURL=primary-provider.js.map