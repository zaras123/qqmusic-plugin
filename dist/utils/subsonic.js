import { request, normalizeSearchItem } from './api.js';
import { enabledPlatforms } from './v2.js';
export const RE_SUBSONIC = /^#?qqm\s*(?:自建|Navidrome|OpenSubsonic|subsonic)\s*(?:(状态|歌手|专辑详情|专辑|歌单详情|歌单|随机|收藏)\s*(.*))?$/i;
const names = { '状态': 'status', '歌手': 'artists', '专辑': 'albums', '专辑详情': 'album', '歌单': 'playlists', '歌单详情': 'playlist', '随机': 'random', '收藏': 'favorites' };
export async function querySubsonic(e, action, args, cfg) {
    if (!Object.values(names).includes(action) || cfg.enable === false || !enabledPlatforms(cfg).some(p => p.id === 'subsonic'))
        throw new Error('自建音乐源未启用或操作不支持');
    const body = await request('/subsonic/' + action, args, 'get', String(e.user_id || e.userId || ''));
    if (body?.source !== 'subsonic')
        throw new Error('API未提供自建音乐接口，请同步更新后端');
    const data = body.data || {};
    if ((data.songs || []).some(s => s?.source !== 'subsonic' || !String(s.songmid || '').startsWith('ss_')))
        throw new Error('自建音乐歌曲来源不匹配');
    return { ...data, ...(data.songs ? { songs: data.songs.map(normalizeSearchItem).filter(Boolean) } : {}) };
}
export async function subsonicCommand(e, cfg) {
    const m = String(e.msg || '').match(RE_SUBSONIC), action = names[m?.[1] || '状态'], arg = String(m?.[2] || '').trim(), args = { limit: 20 };
    if (['album', 'playlist'].includes(action))
        args.id = arg;
    else if (arg)
        args.query = arg;
    try {
        const data = await querySubsonic(e, action, args, cfg);
        if (data.songs?.length) {
            const { qqmusicSong } = await import('../apps/song.js');
            return await new qqmusicSong().presentList(e, { keyword: '自建音乐服务器', list: data.songs, cfg, title: '自建音乐服务器', sourceLabel: 'Navidrome/OpenSubsonic' });
        }
        if (action === 'status')
            await e.reply(`自建音乐：${data.connected ? '已连接' : '未配置或未连接'}；凭据仅在配套API配置`);
        else {
            const rows = data.artists || data.albums || data.playlists || [];
            await e.reply('自建音乐查询\n' + rows.map(r => `${r.name || ''} · ${r.id || ''}`).join('\n') + '\n专辑/歌单详情会生成可选曲列表');
        }
    }
    catch {
        await e.reply('自建音乐查询失败，请检查音源开关、后端配置及接口支持');
    }
    return true;
}
//# sourceMappingURL=subsonic.js.map