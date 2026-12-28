import fs from 'node:fs';
import { request, normalizeSearchItem, searchPlatformSongs } from './api.js';
import { platformAliasPattern, platformOf } from './platforms.js';
import { effectiveProvider } from './primary-provider.js';
import { platformEnabled } from './v2.js';
import { setSession, pickSession } from './session.js';
import { downloadAudio, getTempDir } from './send.js';
export const ACTIONS = { '热搜': 'hot', '新歌': 'new', '日推': 'daily', '每日推荐': 'daily', '电台': 'radio',
    '推荐': 'recommend', '推荐歌单': 'recommend', '歌单': 'playlists', '歌单详情': 'playlist', '专辑': 'albums', '专辑详情': 'album',
    '歌手': 'artists', '歌手详情': 'artist', '我的歌单': 'user_playlists', '收藏': 'favorites', '评论': 'comments', 'MV': 'mv', '功能': 'help', '帮助': 'help', '登录': 'login', '登陆': 'login',
    '状态': 'status', '登录状态': 'status', '登陆状态': 'status', '登出': 'logout', '注销': 'logout', '解绑': 'logout',
    '刷新': 'refresh', '续期': 'refresh', 'refresh': 'refresh', '同步': 'sync', '拉取': 'sync', 'sync': 'sync', '推荐听': 'select', '听': 'select',
    '我的喜欢': 'favorites', '喜欢': 'like', '取消喜欢': 'unlike', '最近播放': 'recent' };
const verbs = Object.keys(ACTIONS).sort((a, b) => b.length - a.length).join('|');
export const RE_PLATFORM_FEATURES = new RegExp(`^#?qqm\\s*(?:(${platformAliasPattern()})\\s*)?(${verbs})\\s*(.*)$`, 'i');
const HELP = '点歌 / 播放 / 歌词 / 音质 / 登录 / 状态 / 登出 / 排行榜 / 热搜 / 新歌 / 日推 / 电台 / 推荐歌单 / 歌单 关键词 / 歌单详情 ID / 专辑 关键词 / 专辑详情 ID / 歌手 关键词 / 歌手详情 ID / 我的歌单 UID / 收藏 UID / 评论 关键词或序号 / MV 关键词 / MV播放 序号 / MV下载 序号';
const QISHUI_HELP = [
    '汽水支持：',
    '· 点歌关键词（或 #qqm源 汽水 设为主音源）',
    '· 歌单 关键词（搜汽水歌单）→ 歌单详情 ID',
    '· 歌手详情 歌手ID（热门歌曲）',
    '· 我的歌单 / 我的喜欢（或收藏）/ 最近播放',
    '· 电台（场景推荐流）',
    '· 喜欢 [序号/ID]（不带参数=查看我的喜欢）/ 取消喜欢 序号/ID',
    '· 车机扫码登录：#qqm汽水车机登录（票证自动续期，个人曲库/写操作需先授权）',
    '· PC 登录（无损取流 Cookie）：#qqm汽水登录 / 私聊 #qqm汽水ck',
    '· 直接发汽水分享链接或分享文案可自动解析点歌/歌单',
].join('\n');
const unwrap = b => b?.data || b || {};
export async function platformQuery(source, action, arg, userKey, cfg) {
    const key = ['playlist', 'album', 'artist', 'user_playlists', 'favorites', 'comments', 'mv_url', 'radio'].includes(action) ? 'id' : 'keyword';
    const data = unwrap(await request('/music-platform', { source, action, [key]: arg, limit: Math.min(30, Number(cfg.maxList) || 10) }, 'get', userKey, { asUser: ['daily', 'radio', 'user_playlists', 'favorites', 'recent'].includes(action) || source === 'qishui' }));
    if (data.source !== source)
        throw Error('API_SOURCE_MISMATCH');
    return data;
}
export async function platformFeatures(e, cfg, presentList, accountAction) {
    const match = String(e.msg || '').match(RE_PLATFORM_FEATURES);
    if (!match || cfg.enable === false)
        return false;
    const verb = match[2].toUpperCase() === 'MV' ? 'MV' : match[2];
    let action = ACTIONS[verb] || ACTIONS[verb.toLowerCase()], arg = match[3].trim();
    if (action === 'help' && !match[1] && arg)
        return false;
    if (['login', 'status', 'logout'].includes(action) && arg)
        return false;
    let source, selectionSession;
    if (action === 'select') {
        selectionSession = (await pickSession(e.group_id || e.user_id, e.user_id)).session;
        if (selectionSession?.type !== 'providerEntities')
            return false;
        if (!match[1])
            source = selectionSession.source;
    }
    if (!match[1] && match[2].toUpperCase() === 'MV' && /^(播放|下载)\s*[1-9]\d?$/.test(match[3].trim())) {
        const { session } = await pickSession(e.group_id || e.user_id, e.user_id);
        if (session?.type === 'mvList' && ['netease', 'kugou', 'bilibili'].includes(session.source))
            source = session.source;
    }
    try {
        source = source || await effectiveProvider(e, cfg, match[1] || '');
    }
    catch {
        await e.reply('该音源未启用或主音源配置无效');
        return true;
    }
    if (!['netease', 'kugou', 'bilibili', 'qishui'].includes(source))
        return false;
    // like / unlike / recent 只有汽水走这套实现；其它平台遇这些词交回原有点歌/管理逻辑
    if (source !== 'qishui' && ['like', 'unlike', 'recent'].includes(action))
        return false;
    const label = platformOf(source)?.label || source;
    if (!platformEnabled(cfg, source)) {
        await e.reply('该音源已被停用，可在配置面板的「音源平台」里重新开启。');
        return true;
    }
    if (['login', 'logout', 'refresh', 'sync'].includes(action) && e.isMaster !== true) {
        await e.reply('账号操作仅限主人');
        return true;
    }
    if (['login', 'logout'].includes(action) && (e.isGroup || e.group_id)) {
        await e.reply('账号操作请在私聊使用，不会操作 QQ 登录态');
        return true;
    }
    if (['login', 'logout', 'status'].includes(action)) {
        try {
            if (typeof accountAction !== 'function')
                throw Error('ACCOUNT_ROUTER_MISSING');
            await accountAction(source, action);
        }
        catch {
            await e.reply(`${label}账号操作失败，请检查插件版本和该来源账号配置；不会操作 QQ 登录态`);
        }
        return true;
    }
    if (['refresh', 'sync'].includes(action)) {
        await e.reply(`${label}尚未接入独立的续期/同步流程，请用 #qqm登录 重新授权；不会操作 QQ 登录态`);
        return true;
    }
    if (source !== 'qishui' && ((verb === '歌单' && /^(新建|删除|加歌|删歌)/.test(arg)) || (verb === '收藏' && /^(歌单|专辑)/.test(arg)))) {
        await e.reply('当前音源未接入这项账号写操作，不会调用 QQ 写接口；本次入口仅用于读取和播放');
        return true;
    }
    // 汽水个人喜欢写操作：会改账号数据，仅主人可执行（读「我的喜欢」不带喜欢参数，走下面 favorites）
    if (source === 'qishui' && (action === 'like' || action === 'unlike') && arg) {
        if (e.isMaster !== true) {
            await e.reply('汽水喜欢 / 取消喜欢会修改账号曲库，仅限主人操作');
            return true;
        }
    }
    const scope = e.group_id || e.user_id, userKey = String(e.user_id || '');
    try {
        if (action === 'help') {
            await e.reply(source === 'qishui' ? QISHUI_HELP : label + '：' + (source === 'bilibili' ? '点歌 / 播放 / MV 关键词 / MV播放 序号 / MV下载 序号' : HELP));
            return true;
        }
        if (source === 'bilibili' && action !== 'mv') {
            await e.reply('B站仅接入点歌和 MV；其他音乐查询请切换网易云或酷狗');
            return true;
        }
        if (source === 'qishui') {
            // 汽水喜欢/取消喜欢（带参数）直接走 API 写接口；不带参数的「喜欢」= 查看我的喜欢
            if ((action === 'like' || action === 'unlike') && arg) {
                const liked = action === 'like';
                const trackId = await resolveQsTrackId(arg, scope, String(e.user_id || ''), userKey);
                await request('/qishui/like', { id: trackId, liked }, 'post', userKey, { asUser: true });
                await e.reply(`${liked ? '已喜欢' : '已取消喜欢'}汽水歌曲（ID ${trackId}）`);
                return true;
            }
            if (action === 'like' && !arg)
                action = 'favorites';
            const allowed = new Set(['playlists', 'playlist', 'artist', 'user_playlists', 'favorites', 'recent', 'radio', 'daily', 'recommend', 'select']);
            if (!allowed.has(action)) {
                await e.reply('汽水暂不支持这项浏览（支持：歌单 / 歌单详情 / 歌手详情 / 我的歌单 / 我的喜欢 / 最近播放 / 电台；发 #qqm汽水帮助 看全部用法）');
                return true;
            }
        }
        if (action === 'mv')
            return await videoCommand(e, cfg, source, arg);
        let value = arg;
        if (action === 'select') {
            if (selectionSession.source !== source || !/^[1-9]\d?$/.test(arg) || Number(arg) > selectionSession.data.length)
                throw Error('ENTITY_SESSION_MISMATCH');
            action = ({ playlist: 'playlist', album: 'album', artist: 'artist', radio: 'radio' })[selectionSession.kind];
            if (!action)
                throw Error('ENTITY_KIND_UNSUPPORTED');
            value = String(selectionSession.data[Number(arg) - 1].id || '');
        }
        if (action === 'comments') {
            if (/^\d{1,20}$/.test(arg)) {
                const { session } = await pickSession(scope, e.user_id), n = Number(arg);
                if (n >= 1 && n <= session?.data?.length) {
                    if (session.data[n - 1].source !== source)
                        throw Error('SOURCE_MISMATCH');
                    value = String(session.data[n - 1].songid || '');
                }
            }
            else {
                const found = await searchPlatformSongs(arg, source, { pageSize: 1, userKey, local: false });
                if (!found.list.length)
                    throw Error('NO_SONG');
                value = String(found.list[0].songid || '');
            }
        }
        const data = await platformQuery(source, action, value, userKey, cfg);
        if (data.songs?.length) {
            const prefix = ({ netease: 'ne_', kugou: 'ku_', qishui: 'qs_' })[source] || 'ku_';
            if (data.songs.some(s => s.source !== source || !String(s.songmid || '').startsWith(prefix)))
                throw Error('API_SONG_SOURCE_MISMATCH');
            const list = data.songs.map(normalizeSearchItem).filter(Boolean);
            return await presentList({ keyword: label + ' · ' + verb, title: label + ' · ' + verb, list, cfg });
        }
        if (['playlist', 'album', 'artist', 'radio'].includes(data.kind))
            await setSession(scope, { type: 'providerEntities', source, kind: data.kind, data: data.items || [], user_id: e.user_id });
        const lines = (data.items || []).map((x, i) => `${i + 1}. ${x.name || ''}${x.id ? ' · ID ' + x.id : ''}${x.content ? '：' + x.content : ''}`);
        await e.reply(`${label} · ${verb}\n${lines.join('\n') || '该接口未返回结果，请检查账号权益或查询条件'}${data.note ? '\n' + data.note : ''}${['playlist', 'album', 'artist'].includes(data.kind) ? '\n使用对应「歌单详情 / 专辑详情 / 歌手详情 ID」生成可选曲列表' : ''}`);
    }
    catch (err) {
        const reason = String(err?.message || '').replace(/\s+/g, ' ').trim().slice(0, 120);
        await e.reply(`${label}查询失败${reason ? `：${reason}` : ''}；请检查配套 API 版本、该音源登录态和参数；不会改用 QQ 接口`);
    }
    return true;
}
/** 解析「喜欢/取消喜欢」的目标：当前歌单会话序号、qs_ 前缀 ID、纯数字 ID 或汽水分享链接 → 汽水 track id */
async function resolveQsTrackId(arg, scope, userId, userKey) {
    const s = String(arg || '').trim();
    if (/^[1-9]\d?$/.test(s)) {
        const { session } = await pickSession(scope, userId);
        const n = Number(s);
        const item = session?.data?.[n - 1];
        const mid = String(item?.songmid || item?.mid || '');
        if (!mid.startsWith('qs_'))
            throw Error('序号不在当前汽水歌曲列表中（请先列出汽水歌曲，或直接给 qs_ ID / 链接）');
        return mid.slice(3);
    }
    const mId = s.match(/^(?:qs_)?(\d{6,30})$/i);
    if (mId)
        return mId[1];
    if (/^https?:\/\//i.test(s)) {
        const r = unwrap(await request('/qishui/resolve', { url: s }, 'get', userKey));
        if (r.type === 'playlist')
            throw Error('这是汽水歌单链接，不能直接喜欢单曲，请先 #qqm汽水歌单详情 ' + r.id);
        if (r.type === 'track' && r.id)
            return String(r.id);
    }
    throw Error('无法识别目标歌曲：请给当前列表序号、qs_ 歌曲 ID 或汽水单曲链接');
}
async function videoCommand(e, cfg, source, arg) {
    const m = arg.match(/^(播放|下载|搜索)\s*(.*)$/), verb = m?.[1] || '搜索', value = (m ? m[2] : arg).trim();
    const scope = e.group_id || e.user_id, userKey = String(e.user_id || ''), label = platformOf(source)?.label || source;
    if (verb === '搜索') {
        if (!value)
            throw Error('KEYWORD_REQUIRED');
        const items = source === 'bilibili'
            ? (await searchPlatformSongs(value, source, { pageSize: 10, userKey, local: false })).list.map(s => ({ id: s.songmid, name: s.songName, source }))
            : (await platformQuery(source, 'mv', value, userKey, cfg)).items || [];
        if (source === 'bilibili' && items.some(s => !String(s.id || '').startsWith('bi_')))
            throw Error('API_VIDEO_SOURCE_MISMATCH');
        await setSession(scope, { type: 'mvList', source, data: items, user_id: e.user_id });
        await e.reply(`${label} MV\n${items.map((x, i) => `${i + 1}. ${x.name}`).join('\n') || '没有找到 MV'}\n#qqm${label}MV播放 序号 / MV下载 序号`);
        return true;
    }
    const { session } = await pickSession(scope, e.user_id);
    let item;
    if (/^[1-9]\d?$/.test(value)) {
        if (session?.type !== 'mvList' || session.source !== source || Number(value) > session.data.length)
            throw Error('MV_SESSION_MISMATCH');
        item = session.data[Number(value) - 1];
    }
    else if (value)
        item = { id: value, name: label + ' MV' };
    else
        throw Error('MV_ID_REQUIRED');
    const play = source === 'bilibili' ? unwrap(await request('/music-platform/bilibili-mv', { id: item.id }, 'get', userKey)) : await platformQuery(source, 'mv_url', item.id, userKey, cfg);
    if (play.source !== source || !play.url)
        throw Error('MV_URL_MISSING');
    let local;
    try {
        local = (await downloadAudio(play.url, getTempDir(), 'platform_mv', Number(cfg.downloadTimeout) || 120000, 'video')).filePath;
        const fh = await fs.promises.open(local, 'r');
        const head = Buffer.alloc(12);
        try {
            await fh.read(head, 0, 12, 0);
        }
        finally {
            await fh.close();
        }
        if (head.subarray(4, 8).toString() !== 'ftyp')
            throw Error('MV_NOT_MP4');
        const seg = global.segment;
        const message = verb === '下载' && seg?.file ? seg.file(local, item.name + '.mp4') : seg?.video?.(local, item.name + '.mp4');
        if (!message || await e.reply(message) === false)
            throw Error('MV_DELIVERY_FAILED');
    }
    finally {
        if (local) {
            const timer = setTimeout(() => { try {
                fs.unlinkSync(local);
            }
            catch { } }, Math.max(1, Number(cfg.keepFileSec) || 60) * 1000);
            timer.unref?.();
        }
    }
    return true;
}
//# sourceMappingURL=platform-features.js.map