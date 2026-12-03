import { getPref } from './pref.js';
import { isV2Unlocked, platformEnabled, qqSourceEnabled } from './v2.js';
import { platformOf } from './platforms.js';
export const PROVIDER_LABELS = { qq: 'QQ音乐', netease: '网易云音乐', kugou: '酷狗音乐', subsonic: '自建音乐（Navidrome/OpenSubsonic）' };
const aliases = { qq: 'qq', 'qq音乐': 'qq', netease: 'netease', '网易': 'netease', '网易云': 'netease', '网易云音乐': 'netease', '163': 'netease', kugou: 'kugou', '酷狗': 'kugou', '酷狗音乐': 'kugou', subsonic: 'subsonic', navidrome: 'subsonic', opensubsonic: 'subsonic', '自建': 'subsonic', '自建音乐': 'subsonic' };
export const RE_PRIMARY = /^#?qqm\s*(?:源(?:音源)?|主提供商|主平台)\s*(.*)$/i;
export const RE_CHART = /^#?qqm\s*(?:(QQ音乐|QQ|网易云音乐|网易云|网易|netease|163|酷狗音乐|酷狗|kugou)\s*)?(?:排行榜|排行|榜单)\s*(.*)$/i;
export const providerId = value => aliases[String(value || '').trim().toLowerCase()] || '';
export function validateProvider(cfg, source) {
    if (!PROVIDER_LABELS[source])
        throw new Error('不支持该主音源');
    if (source === 'qq' && !qqSourceEnabled(cfg))
        throw new Error('QQ音乐主音源未启用');
    if (source !== 'qq' && (!isV2Unlocked(cfg) || !platformEnabled(cfg, source)))
        throw new Error(`${PROVIDER_LABELS[source]}未启用，请先配置多平台音源`);
    return source;
}
export function configuredProvider(cfg) {
    if (!cfg.primaryProvider)
        return '';
    const source = providerId(cfg.primaryProvider);
    if (!source)
        throw new Error('主音源配置无效');
    return validateProvider(cfg, source);
}
export async function currentSourceOf(e, cfg) {
    const global = configuredProvider(cfg);
    if (global)
        return global === 'qq' ? null : { p: platformOf(global), scope: 'global', own: false, global: true };
    if (!isV2Unlocked(cfg))
        return null;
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
            throw new Error('不支持该主音源');
        return validateProvider(cfg, source);
    }
    return configuredProvider(cfg) || (await currentSourceOf(e, cfg))?.p.id || 'qq';
}
export async function switchProvider(e, cfg, provider = '', confirm = false, save) {
    try {
        const current = providerId(cfg.primaryProvider);
        if (!provider)
            return { ok: true, provider: current || 'legacy', label: PROVIDER_LABELS[current] || '兼容旧偏好（默认QQ音乐）', available: PROVIDER_LABELS, can_switch: e.isMaster === true };
        if (e.isMaster !== true)
            return { ok: false, code: 'FORBIDDEN', message: '仅主人可切换全局音源' };
        if (confirm !== true)
            return { ok: false, code: 'CONFIRM_REQUIRED', message: '切换影响所有群私聊，需要主人明确要求并确认' };
        const value = String(provider).trim(), source = /^(兼容|legacy)$/i.test(value) ? '' : /^(默认|恢复|重置)$/i.test(value) ? 'qq' : providerId(value);
        if (!source && !/^(兼容|legacy)$/i.test(value))
            return { ok: false, code: 'INVALID_SOURCE', message: '支持QQ音乐、网易云、酷狗、Navidrome/OpenSubsonic' };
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
            return { ok: false, code: 'SAVE_FAILED', message: '配置保存失败，未切换音源' };
        }
        return { ok: true, changed: current !== source, provider: source || 'legacy', label: PROVIDER_LABELS[source] || '兼容旧偏好', message: '全局音源已更新；原选曲引用保留渠道' };
    }
    catch {
        return { ok: false, code: 'SOURCE_DISABLED', message: '音源未启用或配置无效，请检查插件配置' };
    }
}
export async function primaryProviderCommand(e, cfg, save) {
    const arg = String(String(e.msg || '').match(RE_PRIMARY)?.[1] || '').trim();
    const result = await switchProvider(e, cfg, arg, true, save);
    await e.reply(result.ok ? `${arg ? '已切换全局音源' : '当前全局音源'}：${result.label}\n#qqm源 QQ音乐 / 网易云 / 酷狗 / Navidrome；#qqm源 兼容 恢复旧偏好` : result.message);
    return true;
}
//# sourceMappingURL=primary-provider.js.map