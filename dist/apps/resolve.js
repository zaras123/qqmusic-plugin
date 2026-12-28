/**
 * QQ 音乐分享卡片 / 链接解析
 * 参考 rconsole-plugin apps/tools.js qqMusic
 */
import { isExternalMid } from '../utils/platforms.js';
import { loadPluginBase } from '../utils/plugin-base.js';
import https from 'node:https';
// 预加载插件基类（支持 ESM + top-level await）
await loadPluginBase();
import { parseQQMusicCard, parseQQMusicIds, searchSongs, songUrlBest, songDetail, parseQQMusicExtendedIds, albumSongs, songlistDetail, singerSongs, } from '../utils/api.js';
import { deliverSong } from '../utils/send.js';
import { songQuality } from '../utils/source-quality.js';
import { QUALITY_LABEL } from '../utils/quality.js';
import { setSession } from '../utils/session.js';
import { getCfg, isPluginCommandMsg } from '../utils/common.js';
import { detectExternalRef, isExternalMusicMessage, platformLabelOf, resolveExternalRef, } from '../utils/external-resolve.js';
import { logError, logInfo, logWarn } from '../utils/log.js';
import { collectMessageText, isQQMusicMessage } from '../utils/resolve-text.js';
const QM_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
/** QQ 音乐相关域名白名单（短链重定向仅允许这些 host，防 SSRF） */
const QQ_HOST_SUFFIXES = ['y.qq.com', 'qq.com', 'gtimg.cn', 'url.cn', 'qpic.cn'];
function isQqHost(hostname = '') {
    const host = String(hostname).trim().toLowerCase();
    if (!host)
        return false;
    return QQ_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}
/** 跟随 c6.y.qq.com 短链重定向（SSRF 白名单内），拿最终 songDetail 链接；失败回退原链接 */
function followQqRedirect(url, maxRedirects = 5) {
    return new Promise((resolve, reject) => {
        const tryGet = (target, redirects) => {
            let current;
            try {
                current = new URL(target);
            }
            catch (err) {
                reject(new Error(`重定向目标 URL 非法: ${err.message}`));
                return;
            }
            if (!isQqHost(current.hostname)) {
                reject(new Error(`重定向目标不在 QQ 音乐白名单内: ${current.hostname}`));
                return;
            }
            const req = https.request(current, { method: 'GET', headers: { 'User-Agent': QM_UA } }, (res) => {
                if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
                    const location = res.headers.location;
                    res.resume();
                    if (!location) {
                        resolve(target);
                        return;
                    }
                    const nextUrl = new URL(location, current).toString();
                    if (redirects >= maxRedirects) {
                        // 最后一跳也校验 host，避免把非白名单 URL 交回上层解析
                        try {
                            if (!isQqHost(new URL(nextUrl).hostname)) {
                                reject(new Error('重定向目标不在 QQ 音乐白名单内'));
                                return;
                            }
                        }
                        catch (err) {
                            reject(new Error(`重定向目标 URL 非法: ${err.message}`));
                            return;
                        }
                        resolve(nextUrl);
                        return;
                    }
                    tryGet(nextUrl, redirects + 1);
                    return;
                }
                res.resume();
                resolve(target);
            });
            req.setTimeout(10000, () => req.destroy(new Error('重定向请求超时')));
            req.on('error', reject);
            req.end();
        };
        tryGet(url, 0);
    });
}
export class qqmusicResolve extends (await loadPluginBase()) {
    constructor() {
        super({
            name: 'QQ音乐-解析',
            desc: '解析 QQ 音乐分享卡片与链接',
            event: 'message',
            // 数值越小越先匹配。R 插件 qqMusic 常为 500~1500，这里用 50 抢先处理
            priority: 50,
            rule: [
                {
                    // 尽量只匹配 QQ 音乐相关，避免全量 .* 抢其它命令
                    // 末尾的空消息分支专门接 Karin 的结构化 JSON/XML 卡片：
                    // Karin 不执行 Yunzai 的 accept 前置钩子，且这类消息的 e.msg 为空，
                    // 具体是不是 QQ 音乐分享由 resolve() 读取 e.elements 后再判断。
                    reg: '^(?!#?\\s*(?:qqm|qms|QQ状态)).*?(?:y\\.qq\\.com|c6\\.y\\.qq\\.com|i\\.y\\.qq\\.com|qqmusic|QQ音乐|100497308|music\\.lua|structmsg|songmid|sdkshare_music|open\\.spotify\\.com|spotify:(track|album|playlist):|music\\.apple\\.com|itunes\\.apple\\.com|qishui\\.com|qishui\\.douyin\\.com|music\\.douyin\\.com/qishui)|^$',
                    fnc: 'resolve',
                    log: false,
                },
            ],
        });
    }
    cfg() {
        return getCfg();
    }
    /**
     * accept 在 rule 之前执行（loader 优先 accept）。
     * 识别到 QQ 音乐分享时：本插件处理，并标记 e 阻止后续插件重复解析。
     */
    async accept(e) {
        const cfg = this.cfg();
        if (!cfg.enable || cfg.enableResolve === false)
            return;
        const text = collectMessageText(e);
        if (!isQQMusicMessage(text) && !isExternalMusicMessage(text))
            return;
        if (isPluginCommandMsg(e.msg))
            return;
        try {
            const ok = await this.handle(e, text, cfg);
            if (ok) {
                e.msg = `#qqmusic_resolved_${Date.now()}`;
                e._qqmusicResolved = true;
                return 'return';
            }
        }
        catch (err) {
            logError(`accept 解析失败: ${err.message}`);
        }
    }
    async resolve(e) {
        if (e._qqmusicResolved)
            return true;
        const cfg = this.cfg();
        if (!cfg.enable || cfg.enableResolve === false)
            return false;
        const text = collectMessageText(e);
        if (!isQQMusicMessage(text) && !isExternalMusicMessage(text))
            return false;
        if (isPluginCommandMsg(e.msg))
            return false;
        try {
            return await this.handle(e, text, cfg);
        }
        catch (err) {
            logError(`解析失败: ${err.message}`);
            return false;
        }
    }
    async handle(e, text, cfg) {
        // B站卡片也可能带 structmsg；必须在 QQ 卡片解析前放行，避免占用其它插件。
        if (detectExternalRef(text)?.platform === 'bilibili')
            return false;
        const userKey = String(e.user_id || '');
        let song = null;
        let fromCard = false;
        let external = null;
        if (!song && cfg.resolveLinks !== false && cfg.resolveExternal !== false) {
            const ref = detectExternalRef(text);
            if (ref) {
                const label = platformLabelOf(ref.platform);
                try {
                    logInfo(`识别${label}链接: ${ref.kind}`);
                    const result = await resolveExternalRef(ref, { userKey, local: cfg.localLibrary !== false });
                    if (!result.songs.length) {
                        const reason = result.note ? `：${result.note}` : '';
                        await e.reply(`${label}链接未匹配到可用音源${reason}`);
                        return true;
                    }
                    // 用 API 解析后的 kind（汽水分享短链可能是 track 也可能是 playlist，ref 初值只有 link）
                    const resolvedKind = result.kind || ref.kind;
                    if (resolvedKind !== 'track') {
                        const kindLabel = resolvedKind === 'playlist'
                            ? '歌单'
                            : resolvedKind === 'album'
                                ? '专辑'
                                : resolvedKind === 'video'
                                    ? '视频'
                                    : '链接';
                        const title = result.title ||
                            result.songs[0]?.albumName ||
                            result.songs[0]?.songName ||
                            `${label}${kindLabel}`;
                        const scope = e.group_id || e.user_id;
                        await setSession(scope, {
                            type: resolvedKind,
                            preferLocal: true,
                            data: result.songs,
                            user_id: e.user_id,
                            title,
                        });
                        const limited = result.truncated ? `，本次解析前${result.songs.length}首` : '';
                        await e.reply(`识别到${label}${kindLabel}「${title}」，已匹配${result.matched}/${result.total}首${limited}。发送 #qqm听序号 播放`);
                        return true;
                    }
                    song = result.songs[0];
                    external = ref;
                }
                catch (err) {
                    const message = String(err?.message || '外部链接解析失败').slice(0, 240);
                    await e.reply(`${label}链接解析失败：${message}`);
                    return true;
                }
            }
        }
        if (cfg.resolveCards !== false) {
            const card = parseQQMusicCard(text);
            if (card) {
                fromCard = true;
                logInfo(`识别卡片: ${card.title} - ${card.desc}`);
                song = await this.cardToSong(card, userKey);
            }
        }
        if (!song && cfg.resolveLinks !== false) {
            // 排除中文标点，避免把链接后的「，很好听」之类吞入（rconsole 同款）
            const urlMatch = text.match(/https?:\/\/(?:[a-z0-9-]+\.)?(?:y\.qq\.com|c6\.y\.qq\.com)[^\s，。；：！？、（）【】《》»"“”'`一-龥]*/i);
            if (urlMatch) {
                let url = urlMatch[0];
                logInfo(`识别链接: ${url}`);
                // c6.y.qq.com 短链（移动端分享形态）跟随重定向，拿最终 songDetail 链接
                if (/c6\.y\.qq\.com\/base\/fcgi-bin\/u\?/i.test(url) || /[?&]__=/.test(url)) {
                    try {
                        const finalUrl = await followQqRedirect(url);
                        if (finalUrl && finalUrl !== url) {
                            url = finalUrl;
                            logInfo(`短链跟随: ${url}`);
                        }
                    }
                    catch (err) {
                        logWarn(`短链跟随失败: ${err.message}`);
                    }
                }
                // 优先识别专辑/歌单/歌手链接
                const extIds = parseQQMusicExtendedIds(url);
                if (extIds.albummid) {
                    try {
                        const result = await albumSongs(extIds.albummid, { userKey });
                        const songs = (result.list || []).map((item, idx) => ({
                            songmid: item.songmid || item.mid || '',
                            songid: item.songid || item.id || 0,
                            media_mid: item.media_mid || item.songmid || '',
                            songName: item.songname || item.title || item.name || '',
                            singerName: Array.isArray(item.singer) ? item.singer.map(s => s.name).join(' / ') : item.singername || '',
                            albumName: item.albumname || item.album?.name || '',
                            albummid: extIds.albummid,
                            cover: `https://y.gtimg.cn/music/photo_new/T002R300x300M000${extIds.albummid}.jpg`,
                        }));
                        if (songs.length) {
                            const scope = e.group_id || e.user_id;
                            await setSession(scope, { type: 'album', preferLocal: true, data: songs, user_id: e.user_id, title: '专辑' });
                            await e.reply(`识别到专辑链接，共${songs.length}首。发送 #qqm听序号 播放`);
                            return true;
                        }
                    }
                    catch (err) {
                        logWarn(`专辑解析失败: ${err.message}`);
                    }
                }
                if (extIds.disstid) {
                    try {
                        const detail = await songlistDetail(extIds.disstid, userKey);
                        // songlistDetail 已用 normalizeSearchItem 归一化，无需再手动映射
                        const songs = detail.songlist || [];
                        if (songs.length) {
                            const scope = e.group_id || e.user_id;
                            const title = detail.dissname || detail.title || '歌单';
                            await setSession(scope, { type: 'playlist', preferLocal: true, data: songs, user_id: e.user_id, title });
                            await e.reply(`识别到歌单「${title}」，共${songs.length}首。发送 #qqm听序号 播放`);
                            return true;
                        }
                    }
                    catch (err) {
                        logWarn(`歌单解析失败: ${err.message}`);
                    }
                }
                if (extIds.singermid) {
                    try {
                        const result = await singerSongs(extIds.singermid, { pageSize: 30, userKey });
                        if (result.list?.length) {
                            const scope = e.group_id || e.user_id;
                            const title = '歌手热门歌曲';
                            await setSession(scope, { type: 'singer', preferLocal: true, data: result.list, user_id: e.user_id, title });
                            await e.reply(`识别到歌手链接，热门歌曲${result.list.length}首。发送 #qqm听序号 播放`);
                            return true;
                        }
                    }
                    catch (err) {
                        logWarn(`歌手解析失败: ${err.message}`);
                    }
                }
                // 原有：单曲链接解析
                const ids = parseQQMusicIds(url);
                song = await this.idsToSong(ids, text, userKey);
            }
        }
        if (!song) {
            if (fromCard) {
                await e.reply('识别到 QQ 音乐分享，但未能提取歌曲信息');
                return true;
            }
            return false;
        }
        // 取最高可用音质并下载发送
        const quality = songQuality(cfg, song);
        let play = {
            url: '',
            quality,
            qualityLabel: QUALITY_LABEL[quality] || quality,
        };
        if (song.songmid) {
            try {
                // 详情补 media_mid（仅当来自卡片/链接且没查过详情时；idsToSong 已填充则不重复请求）
                if (!song._detailFetched && (!song.media_mid || song.media_mid === song.songmid)) {
                    try {
                        const detail = await songDetail(song.songmid, userKey);
                        const file = detail?.track_info?.file || {};
                        if (file.media_mid)
                            song.media_mid = file.media_mid;
                        if (!song.songid && detail?.track_info?.id)
                            song.songid = detail.track_info.id;
                        if (!song.albummid && detail?.track_info?.album?.mid) {
                            song.albummid = detail.track_info.album.mid;
                        }
                    }
                    catch {
                        /* ignore */
                    }
                }
                play = await songUrlBest(song.songmid, {
                    quality,
                    // External CDNs may reject QQ preflight requests. Validate the real download.
                    probe: !song.external && !isExternalMid(song.songmid),
                    mediaId: song.media_mid || song.songmid,
                    fallback: cfg.qualityFallback !== false,
                    userKey,
                    local: cfg.localLibrary !== false,
                });
            }
            catch (err) {
                logWarn(`播放链: ${err.message}`);
                play.error = err.message;
            }
        }
        else {
            play.error = '未能从分享中提取歌曲 songmid，无法取播放链';
        }
        // 尝试渲染详情卡片，失败则纯文本
        const qLabel = play.qualityLabel || QUALITY_LABEL[play.quality] || play.quality || '';
        const prefix = cfg.identifyPrefix || '识别：';
        let failHint = '';
        if (!play.url) {
            const errText = String(play.error || '').slice(0, 220);
            const pay = play.raw?.pay || play.pay;
            if (errText) {
                failHint = `⚠ ${errText}`;
            }
            else if (!external && pay && Number(pay.pay_play) === 1) {
                failHint = '⚠ 该曲需会员播放，请 #qqm登录';
            }
            else {
                failHint = external
                    ? '⚠ 已匹配歌曲，但当前没有可用的本地或在线音源'
                    : '⚠ 未获取到播放链（请 #qqm登录 重新扫码；或 #qqm刷新 后重试）';
            }
        }
        // 渲染详情卡片
        let detailSent = false;
        try {
            const { buildDetailCardData } = await import('../utils/card-data.js');
            const { renderDetailCard } = await import('../utils/render.js');
            const cardData = buildDetailCardData(song, {
                qualityLabel: qLabel,
                payplay: Boolean(song.payplay),
                source: song.channelLabel || (external ? `${platformLabelOf(external.platform)}链接` : fromCard ? '卡片' : '链接'),
                hasUrl: Boolean(play.url),
                degradeNote: play.degradeNote || '',
                error: play.error || '',
                cfg,
            });
            if (!play.url && failHint)
                cardData.tip = failHint;
            const img = await renderDetailCard(e, cardData);
            if (img) {
                await e.reply(img);
                detailSent = true;
            }
            else {
                // 卡片渲染失败，纯文本兜底
                const { formatDetailText } = await import('../utils/card-data.js');
                await e.reply([
                    `${prefix}${external ? platformLabelOf(external.platform) : 'QQ音乐'} · 解析完成`,
                    formatDetailText(song, { qualityLabel: qLabel, hasUrl: Boolean(play.url) }),
                    play.degradeNote ? `音质说明：${play.degradeNote}` : '',
                    failHint,
                ].filter(Boolean).join('\n'));
            }
        }
        catch {
            // 纯文本兜底
            const { formatDetailText } = await import('../utils/card-data.js');
            await e.reply([
                `${prefix}${external ? platformLabelOf(external.platform) : 'QQ音乐'} · 解析完成`,
                formatDetailText(song, { qualityLabel: qLabel, hasUrl: Boolean(play.url) }),
                play.degradeNote ? `音质说明：${play.degradeNote}` : '',
                failHint,
            ].filter(Boolean).join('\n'));
        }
        // 根据用户配置递送音乐（语音 / 群文件 / 原生卡 / 自定义卡）
        // 文本已由详情卡展示，跳过 deliverSong 内的纯文本；卡片/语音/文件按 cfg.sendNativeCard 等正常生效
        const receipt = await deliverSong(e, song, play, { skipTextInfo: true });
        if (receipt?.reason === 'send_fail')
            await e.reply('音频发送失败，请检查适配器日志和文件大小限制。');
        if (detailSent && cfg.renderPlayerCard !== false) {
            try {
                const { sendLyricPlayer } = await import('../utils/lyric-player.js');
                await sendLyricPlayer(e, song, cfg);
            }
            catch { /* 附加卡失败不影响已发送的音频 */ }
        }
        return true;
    }
    async cardToSong(card, userKey = '') {
        if (card.songmid) {
            return this.idsToSong(card, '', userKey);
        }
        if (card.keyword || card.title) {
            const kw = (card.keyword || `${card.title} ${card.desc}`).trim();
            const list = await searchSongs(kw, { pageSize: 5, userKey });
            if (list.length) {
                const hit = list.find((s) => card.title &&
                    (s.songName.includes(card.title.slice(0, 8)) ||
                        card.title.includes(s.songName.slice(0, 8)))) || list[0];
                if (card.cover)
                    hit.cover = card.cover;
                return hit;
            }
        }
        return {
            songmid: card.songmid || '',
            songid: card.songid || 0,
            media_mid: card.media_mid || '',
            songName: card.title || '未知',
            singerName: card.desc || '',
            cover: card.cover || '',
            albumName: '',
            albummid: card.albummid || '',
        };
    }
    async idsToSong(ids, fallbackText = '', userKey = '') {
        const songmid = ids.songmid || '';
        let songid = ids.songid || 0;
        let media_mid = ids.media_mid || '';
        let albummid = ids.albummid || '';
        if (songmid) {
            try {
                const detail = await songDetail(songmid, userKey);
                const track = detail?.track_info || detail?.info || detail;
                const name = track?.name || track?.title || detail?.name || songmid;
                const singers = track?.singer?.map((s) => s.name).join(' / ') || track?.singername || '';
                albummid = albummid || track?.album?.mid || '';
                media_mid = media_mid || track?.file?.media_mid || track?.media_mid || songmid;
                songid = songid || track?.id || 0;
                return {
                    songmid,
                    songid,
                    media_mid,
                    songName: name,
                    singerName: singers,
                    albumName: track?.album?.name || '',
                    interval: Number(track?.interval || track?.songTime || 0),
                    albummid,
                    cover: albummid
                        ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albummid}.jpg`
                        : '',
                    _detailFetched: true, // 详情已查过，handle 不再重复请求 songDetail
                };
            }
            catch (err) {
                logWarn(`详情失败: ${err.message}`);
            }
        }
        const prefix = String(fallbackText)
            .replace(/https?:\/\/\S+/g, '')
            .replace(/@\S+/g, '')
            .replace(/[《》]/g, ' ')
            .trim();
        if (prefix) {
            const list = await searchSongs(prefix, { pageSize: 3, userKey });
            if (list.length)
                return list[0];
        }
        if (songid && !songmid) {
            return {
                songmid: '',
                songid,
                media_mid: '',
                songName: `歌曲${songid}`,
                singerName: '',
                albumName: '',
                albummid: '',
                cover: '',
            };
        }
        return null;
    }
}
//# sourceMappingURL=resolve.js.map