import { QQMUSIC_QUALITY_LIST } from './quality.js';
import { platformAliasPattern, platformOf, platformOfMid, platformQualities } from './platforms.js';
import { platformEnabled, platformQualityPref } from './v2.js';
export const RE_QUALITY = new RegExp('^#?qqm\\s*(?:(' + platformAliasPattern({ includeOwn: true }) + ')\\s*)?音质\\s*(\\S*)$', 'i');
export function songQuality(cfg, song) {
    const id = platformOfMid(song.songmid)?.id || platformOf(song.source)?.id;
    return id && id !== 'qq' ? platformQualityPref(cfg, id) : cfg.quality || 'flac';
}
const aliases = {
    '自动': ['auto'], '最高': ['auto'], '标准': ['128', 'standard', '96'],
    '较高': ['160', 'm4a'], '极高': ['320', 'exhigh'],
    '128': ['standard'], '160': ['160'], '320': ['exhigh'], '无损': ['flac', 'lossless'],
    flac: ['lossless'], lossless: ['flac'], '杜比': ['dolby'], '母带': ['master', 'hires'],
};
export function qualityView(cfg, id, loggedIn, options = []) {
    const qq = id === 'qq';
    const list = qq ? QQMUSIC_QUALITY_LIST : platformQualities(id);
    const pref = qq ? String(cfg.quality || 'flac') : platformQualityPref(cfg, id);
    const current = list.find(x => x.value === pref)?.label.split('（')[0] || pref;
    // API availability is an account prerequisite, not proof of a track or subscriber entitlement.
    const values = list.filter(x => {
        const reported = options.find(o => o.value === x.value);
        if (typeof reported?.available === 'boolean')
            return reported.available;
        return loggedIn || !/要账号|要会员|要大会员/.test(x.label);
    }).map(x => x.label.split('（')[0].replace(/^(标准|极高) /, '').replace('无损 FLAC', '无损'));
    return { current, tiers: list.length > 1 ? values.join(' / ') : '', list };
}
// 搜索尚未取流，API 给的是平台默认值而非曲目实际音质。
export function listSongView(cfg, song) {
    const p = platformOfMid(song.songmid) || platformOf(song.source);
    if (song.local || !p || p.own || !p.qualities?.length)
        return song;
    return { ...song, quality: '偏好 ' + qualityView(cfg, p.id).current };
}
export function qualityCommand(msg, cfg) {
    const match = String(msg).trim().match(RE_QUALITY);
    if (!match)
        return null;
    const p = platformOf(match[1] || cfg.primaryProvider || 'qq');
    if (!p)
        return { message: '暂不支持这个平台' };
    if (!p.own && !platformEnabled(cfg, p.id)) {
        return { message: `${p.label} 音源已被停用，可在锅巴「音源平台」页签里重新开启。` };
    }
    const { current, list } = qualityView(cfg, p.id);
    const raw = match[2].toLowerCase().replace(/^(\d+)k$/, '$1').replace('hi-res', 'hires');
    const item = list.find(x => x.value.toLowerCase() === raw) ||
        list.find(x => Object.hasOwn(aliases, raw) && aliases[raw].includes(x.value));
    const choices = list.map(x => x.value + ' ' + x.label.split('（')[0]).join(' / ');
    if (!item)
        return { message: p.label + (raw ? ' 不支持此档位' : ' 当前偏好：' + current) + '\n可选：' + choices };
    const quality = item.value;
    // mergeConfig is shallow. Never overwrite siblings or this platform's enabled/fill/maxList.
    const patch = p.own ? { quality } : {
        platforms: { ...cfg.platforms, [p.id]: { ...cfg.platforms?.[p.id], quality } },
    };
    return { patch, message: p.label + ' 音质偏好已设为 ' + item.label + '\n实际档位取决于账号权益和曲目，拿不到时按可用档播放。' };
}
//# sourceMappingURL=source-quality.js.map