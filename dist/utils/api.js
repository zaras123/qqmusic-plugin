/**
 * qqmusic-api-enhanced 客户端
 */
import axios from 'axios';
import { searchLibraryFields, keepSearchSource, playLibraryFields } from './library-compat.js';
import Config from '../components/Config.js';
import { QUALITY_LABEL, QUALITY_LADDER, summarizeFileSizes, platformQualityLabel, } from './quality.js';
import { logInfo, logWarn } from './log.js';
import { resolvePublicAccount } from './account.js';
import { PLATFORMS, platformCookieOf, platformIcon, platformIdOf, platformLabel, isExternalMid as isExternalPlatformMid, } from './platforms.js';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
/**
 * 归一化 apiBase：兼容用户手改配置文件时的常见写法问题，
 * 不再因格式问题抛裸的 Invalid URL：
 *  - 漏写协议头：域名自动补 https://；localhost / IP 直连仍补 http://
 *  - 中文输入法的全角冒号（http：//）→ 转半角
 *  - 复制粘贴带入的首尾引号、空格、零宽字符 / BOM → 清除
 */
export function normalizeApiBase(raw) {
    let s = String(raw ?? '')
        .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '') // 零宽字符 / BOM
        .replace(/^["'`]+|["'`]+$/g, '') // 首尾引号
        .replace(/：/g, ':') // 全角冒号 → 半角
        .trim();
    if (!s)
        return '';
    if (/^https?:\/\//i.test(s))
        return s.replace(/\/+$/, '');
    // 已写明的协议保持原样；裸域名默认 HTTPS，避免 HTTP 跳转导致 POST 正文丢失。
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
        s = s.replace(/^\/\//, '');
        const authority = s.split(/[/?#]/, 1)[0];
        const isDirectAddress = /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:.%]+\])(?::\d+)?$/i.test(authority);
        s = `${isDirectAddress ? 'http' : 'https'}://${s}`;
    }
    return s.replace(/\/+$/, '');
}
export function isDirectApiAddress(rawUrl = '') {
    try {
        const h = new URL(String(rawUrl)).hostname.toLowerCase();
        return h === 'localhost' || h === '::1' || h.startsWith('127.') || h.startsWith('192.168.') ||
            h.startsWith('10.') || /^172\.(1[6-9]|2\d|3[01])\./.test(h);
    }
    catch {
        return false;
    }
}
function getBase() {
    const cfg = Config.getConfig('qqmusic') || {};
    return normalizeApiBase(cfg.apiBase) || 'http://127.0.0.1:3300';
}
function getApiToken() {
    const cfg = Config.getConfig('qqmusic') || {};
    return String(cfg.apiToken || cfg.api_token || process.env.QQMUSIC_API_TOKEN || '').trim();
}
/**
 * 清洗 userKey 使其可作为 HTTP header 值。
 * Node.js 对 header 值要求严格：仅可打印 ASCII（0x20-0x7E），其它字符抛 ERR_INVALID_CHAR。
 * ICQQ 等场景下 e.user_id 可能带脏数据，故在此统一过滤；空则返回空串（调用方据此跳过 header）。
 */
function sanitizeForHeader(value) {
    return String(value)
        .replace(/[^\x20-\x7E]/g, '') // 去不可打印 / 非 ASCII
        .replace(/[\r\n\t]/g, '') // 再去 CR/LF/Tab（防御）
        .trim();
}
/**
 * 主人账号（配置键 publicAccount）：群友自己没登录时，播歌回落到主人已登录的账号（通常是主人的 VIP 号）。
 * 留空 = 自动取最近一次扫码登录的账号（lastLoginUserKey，备注 uin 兜底）—— 一般无需手填，
 * 多账号想固定用某一个时才手动填。
 * 回落只发生在「播歌 / 取数据」类接口 —— 登录状态、取 CK、刷新都仍只看请求者本人。
 */
function getPublicAccount() {
    const cfg = Config.getConfig('qqmusic') || {};
    // 回落口径唯一一份在 utils/account.js —— 别在这里再写一遍 || 链（历史上分叉过一次）
    return sanitizeForHeader(resolvePublicAccount(cfg));
}
/** 「一律走主人账号」开关：播歌/取数据不看请求者是谁，全按主人的 ck 走 */
function isForceMasterAccount() {
    const cfg = Config.getConfig('qqmusic') || {};
    return cfg.forceMasterAccount === true;
}
/** 登录管理类接口：就算开了「一律走主人账号」也只看请求者本人，不能被主人账号顶掉 */
/**
 * 「按请求者本人取槽位」的接口 —— 开了「一律走主人账号」也**不换**账号
 *
 * 凭据是**一人一号**（API 按 userKey 存）。如果把这些请求也换成主人账号，就等于
 * "大家传的 cookie 都写进主人那一槽、互相覆盖" —— Apple 与四家平台的 ck 通道当场废掉。
 * （2026-09-24 修：`#qqmappleck` 传上去的凭据会落到主人槽位，根因就是它不在这个名单里。）
 *
 * ⚠️ 路径**从平台注册表算**，别手抄：Apple 的字段叫 cookies、清除走 DELETE，
 *    历史上"手抄漏掉这个例外"已经踩过一次（见 platforms.js 顶部注释）。
 */
export function isPerUserScopePath(pathname) {
    const p = String(pathname || '');
    if (p === '/platforms' || PLATFORMS.some(plat => p.startsWith('/' + plat.id + '/login/')))
        return true;
    if (p.startsWith('/listening/') || p.startsWith('/login/') || p === '/user/refresh' || p === '/user/liked')
        return true;
    for (const plat of PLATFORMS) {
        const ck = platformCookieOf(plat.id);
        if (!ck)
            continue;
        if (p === ck.post || p === ck.clear.path || p === `/${plat.id}/status`)
            return true;
    }
    return p === '/apple/probe';
}
/**
 * 这个请求是不是「Apple 音源」的 —— 它**不参与**「一律走主人账号」
 *
 * 为什么 Apple 特殊（2026-09-24，需求："Apple 可以每人一个号一个 cookie"）：
 * Apple 的凭据是每人一份的 Netscape cookies（sidecar 按 userKey 存），而 sidecar 侧
 * 有**共享回落**（自己那份不在 → 用共享/default 那份）。所以按"发送者自己"走是安全的：
 * 有自己账号的人用自己的，没配的人自动回落到主人那份，两边都不坏。
 */
export function isAppleScopedRequest(pathname = '', params = {}) {
    const p = String(pathname || '');
    if (p.startsWith('/apple'))
        return true;
    if (p.startsWith('/resolve/apple'))
        return true;
    const mid = String((params && (params.id || params.mediaId || params.songmid)) || '');
    if (/^ap_/.test(mid))
        return true;
    return String((params && params.source) || '') === 'apple';
}
/**
 * 外部平台（酷狗/网易云/…)凭据类请求 —— 和 Apple 一样**不参与**「一律走主人账号」
 *
 * 外部平台凭据是「一人一号 + 共享回落」（API 侧 data/<平台>/<userKey>.json → env → data/<平台>.json）。
 * 若把搜索/取链的 userKey 改写成主人槽位，就会「某人扫码登录了酷狗，点歌查的却是另一个槽位」→ 未登录。
 * 保持请求者自己的 userKey，由 API 先找本人那份、没有就回落到共享那份。
 */
export function isExternalPlatformRequest(pathname = '', params = {}) {
    const p = String(pathname || '');
    const q = params && typeof params === 'object' ? params : {};
    if (p.startsWith('/music-platform'))
        return true;
    if (PLATFORMS.some(plat => plat.id !== 'qq' && (p === `/${plat.id}` || p.startsWith(`/${plat.id}/`))))
        return true;
    const src = String(q.source || '').trim().toLowerCase();
    if (src && src !== 'qq')
        return true;
    const srcs = String(q.sources || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (srcs.some(s => s !== 'qq'))
        return true;
    const mid = String(q.mediaId || q.media_id || q.songmid || q.id || '');
    return Boolean(mid) && isExternalPlatformMid(mid);
}
/** 登录/凭据接口是否支持共享作用域：/health 声明了 sharedLoginScope 才算（老 API 一律按自己那份） */
export async function apiSupportsSharedLogin() {
    try {
        const body = await request('/health', {}, 'get', '', { timeout: 4000 });
        return body?.sharedLoginScope === true || body?.caps?.sharedLoginScope === true;
    }
    catch {
        return false;
    }
}
/**
 * 平台扫码/CK 接口实际传给 API 的 userKey：
 * 主人 + API 支持共享 → ''（API 写/清全站共享那份）；其他人/老 API → 自己的 userKey。
 */
export async function loginScopeUserKey(userKey = '', isMaster = false) {
    if (isMaster !== true)
        return userKey;
    return (await apiSupportsSharedLogin()) ? '' : userKey;
}
/**
 * 播歌类请求实际生效的 userKey：
 * 开了「一律走主人账号」且配了主人账号 → 返回主人账号（主人的 ck）；否则原样返回请求者。
 * /song/file 直链（buildSongFileUrl）不经过 request()，调用方用它保证取链和下载用同一个账号。
 */
export function pickPlayUserKey(userKey = '', params = {}) {
    const publicAccount = getPublicAccount();
    if (!publicAccount || !isForceMasterAccount())
        return userKey;
    // Apple 音源按请求者自己那份走（sidecar 有共享回落兜底），见 isAppleScopedRequest
    if (isAppleScopedRequest('', params))
        return userKey;
    // 酷狗/网易云等外部平台同样按请求者自己的槽位走（API 侧有共享回落）
    if (isExternalPlatformRequest('', params))
        return userKey;
    return publicAccount;
}
let forceNoAccountWarned = false;
function emptyUrlResult(type, mediaId, extra = {}) {
    return {
        url: '',
        quality: type,
        mediaId,
        tip: '',
        retcode: undefined,
        hasLogin: undefined,
        pay: undefined,
        refreshed: undefined,
        refreshReason: undefined,
        triedChannels: undefined,
        tried: undefined,
        achieved: '',
        raw: undefined,
        ...extra,
    };
}
export async function request(pathname, params = {}, method = 'get', userKey = '', { timeout = 20000, asUser = false, maxRedirects = undefined } = {}) {
    const base = getBase();
    const url = `${base}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
    const publicAccount = getPublicAccount();
    const forceMaster = isForceMasterAccount();
    const localLibrary = Config.getConfig('qqmusic')?.localLibrary !== false;
    if (forceMaster && !publicAccount && !forceNoAccountWarned) {
        forceNoAccountWarned = true;
        logWarn('[qqmusic-plugin] 开了「一律走主人账号」但机器人还没有扫码登录记录，开关不生效（先 #qqm登录）');
    }
    // 一律走主人账号：播歌/取数据全按主人的 ck，不看请求者自己登录没有
    // （群友在别的机器人上扫码登录过也不影响）；登录管理类接口仍按请求者本人
    // 哪些接口按"请求者本人"取槽位：
    //   · 登录 / 凭据类 —— 凭据是一人一号（isPerUserScopePath）
    //   · Apple 音源     —— 每人一个号一个 cookie（isAppleScopedRequest）
    // asUser：调用方明确要求「按请求者本人」读取（例如平台侧个人勋章进度）。
    // 这类查询不能被「一律走主人账号」顶掉，否则群友看到的是主人的进度。
    const perUserScoped = asUser === true || isPerUserScopePath(pathname) || isAppleScopedRequest(pathname, params);
    // 外部平台凭据一人一号：同样不能被「一律走主人账号」顶掉（详见 isExternalPlatformRequest）
    const externalScoped = isExternalPlatformRequest(pathname, params);
    const effectiveUserKey = publicAccount && forceMaster && !perUserScoped && !externalScoped ? publicAccount : userKey;
    // 个人查询只能使用本人凭据；没有登录时也不能回退到主人账号。
    if (perUserScoped) {
        params = { ...params };
        delete params.publicUserKey;
        delete params.public_user_key;
    }
    // Guoba / WebUI 的「本地曲库」总开关必须覆盖所有会查本地库的入口，
    // 包括外部链接解析和取播放链；显式传 local 的调用也不能绕过这个总开关。
    if (!localLibrary && (pathname === '/search' || pathname === '/song/url' || pathname.startsWith('/resolve/'))) {
        params = { ...params, local: 0 };
    }
    // 多账号：带 userKey（机器人侧调用者标识，通常是 QQ 号）
    // 仅作为 query/body 参数传递；header 版见下方 sanitizeForHeader
    if (effectiveUserKey) {
        params = { ...params, userKey: effectiveUserKey };
    }
    const token = getApiToken();
    const headers = {};
    const safeUserKey = sanitizeForHeader(effectiveUserKey);
    if (safeUserKey)
        headers['x-qqmusic-user'] = safeUserKey;
    // 主人账号：带上就好，是否真的回落由 API 判断（请求者自己登录了就一直用他自己的）
    if (publicAccount && !perUserScoped && !String(pathname).startsWith('/listening/')) {
        params = { ...params, publicUserKey: publicAccount };
        headers['x-qqmusic-public-user'] = publicAccount;
    }
    if (token) {
        headers['x-api-token'] = token;
        headers.Authorization = `Bearer ${token}`;
    }
    try {
        const res = await axios({
            url,
            method,
            params: method === 'get' ? params : undefined,
            data: method === 'post' ? params : undefined,
            timeout,
            maxRedirects,
            // 本机/局域网 API 直连，避免系统 HTTP_PROXY（Clash/沙箱代理）串线或拒绝私网目标
            ...(isDirectApiAddress(url) ? { proxy: false } : {}),
            headers: Object.keys(headers).length ? headers : undefined,
            validateStatus: () => true,
        });
        const data = res.data;
        if (res.status === 401) {
            throw new Error(`API 鉴权失败（401）：请检查插件 apiToken 与 API 的 QQMUSIC_API_TOKEN 是否一致`);
        }
        if (res.status === 403) {
            throw new Error(`API 拒绝访问（403）：IP 可能不在白名单`);
        }
        if (res.status === 429) {
            throw new Error(`API 限流（429）：请求过于频繁`);
        }
        if (res.status >= 400) {
            const error = new Error(`HTTP ${res.status}`);
            error.code = res.status;
            throw error;
        }
        if (data?.result && data.result !== 100 && data.result !== 0) {
            const err = new Error(data.errMsg || `API result=${data.result}`);
            err.code = data.result;
            err.payload = data;
            err.pay = data.pay;
            err.retcode = data.retcode;
            err.tip = data.tip;
            // howto 是 API 给的"照着做就行"的分步清单（比如 Apple 的 sidecar 三步）——
            // 不带上它，调用方只能显示一句 errMsg，用户不知道该去哪儿改
            err.howto = data.howto;
            throw err;
        }
        return data;
    }
    catch (e) {
        if (e.code === 'ECONNREFUSED' || e?.cause?.code === 'ECONNREFUSED') {
            throw new Error(`无法连接 QQ 音乐 API（${base}），请先启动 qqmusic-api-enhanced`);
        }
        if (e.code === 'ERR_INVALID_URL' || e?.cause?.code === 'ERR_INVALID_URL' ||
            /invalid url/i.test(e.message || '')) {
            throw new Error(`API 地址无效，请检查配置里的 apiBase（域名用 https://域名，本机用 http://IP:端口）`);
        }
        throw e;
    }
}
/**
 * 仅取登录态元信息
 */
export async function pullLoginMeta(userKey = '') {
    const st = await request('/login/status', {}, 'get', userKey);
    const d = st?.data || {};
    return {
        login: Boolean(d.login),
        userKey: d.userKey || userKey || 'default',
        uin: String(d.uin || '').replace(/\D/g, ''),
        nick: d.nick || '',
        hasKey: Boolean(d.hasKey),
        hasRefresh: Boolean(d.hasRefresh),
        loginType: d.login_type,
        tmeLoginType: d.tmeLoginType,
        keyAgeSec: d.keyAgeSec ?? null,
        // key 有效期（秒）与「登录时实测能否续期」—— 见 loginRenewHint
        keyExpiresIn: Number(d.keyExpiresIn) || 0,
        refreshable: d.refreshable === true,
        refreshChecked: Boolean(d.refreshChecked),
        refreshReason: d.refreshReason || '',
    };
}
/**
 * 加密曲目的「服务端下载并解密」地址（主逻辑在 API，插件只负责搬运明文）。
 * 抓包显示客户端下载 URL 上只有 vkey、没有 ekey，故两个都带上让 API 逐个试。
 */
export function buildSongFileUrl({ url = '', filename = '', ekey = '', vkey = '', userKey = '', local = false, decrypt = false } = {}) {
    const base = getBase();
    const params = new URLSearchParams();
    params.set('url', String(url));
    params.set('local', local ? '1' : '0');
    if (decrypt)
        params.set('decrypt', '1');
    if (filename)
        params.set('filename', String(filename));
    if (ekey)
        params.set('key', String(ekey));
    if (vkey)
        params.set('vkey', String(vkey));
    if (userKey)
        params.set('userKey', String(userKey));
    const token = getApiToken();
    if (token)
        params.set('token', token); // 下载器不方便加头，用 query token（API 支持）
    return `${base}/song/file?${params.toString()}`;
}
/** API 侧代传下载地址（自带 token / userKey，用于外源 CDN 403 或绑定出口 IP 时兜底） */
export function buildSongRelayUrl(songmid, { quality = 'auto', userKey = '' } = {}) {
    const qs = new URLSearchParams({ id: String(songmid || ''), quality: String(quality || 'auto'), local: '0' });
    const token = getApiToken();
    if (token)
        qs.set('token', token);
    if (userKey && userKey !== 'default')
        qs.set('userKey', String(userKey));
    return `${getBase()}/song/relay?${qs.toString()}`;
}
/** 下载目标指向本插件配置的 API 时附带鉴权头（防止 query token 缺失或被反代剥离） */
export function apiAuthHeadersFor(url = '') {
    const out = {};
    try {
        if (new URL(String(url)).origin === new URL(getBase()).origin) {
            const token = getApiToken();
            if (token) {
                out['x-api-token'] = token;
                out.Authorization = `Bearer ${token}`;
            }
        }
    }
    catch { /* ignore */ }
    return out;
}
/**
 * 登录续期状态的用户可见提示（导出以便单测）
 *
 * ⚠️ 不能只看「有没有 refresh 材料」：微信 PC 流程换到的会话**有 refresh_key 但续期实测被拒**
 * （所有形状都回 code=1000），而 App 扫码的会话能续期 —— 两者表面一样。
 * 所以以 API 登录时实测的结果 `refreshable` 为准；没实测过时才退回看材料。
 */
export function loginRenewHint(meta = {}) {
    if (!meta || !meta.login)
        return '';
    const days = Number(meta.keyExpiresIn) > 0 ? Math.round(Number(meta.keyExpiresIn) / 86400) : 0;
    const ttl = days > 0 ? `key 有效期约 ${days} 天` : '';
    const withTtl = (s) => (ttl ? `${s}（${ttl}）` : s);
    if (meta.refreshChecked && meta.refreshable === false) {
        return `⚠️ 该登录方式不支持自动续期（登录时实测被服务端拒绝），${ttl ? `${ttl}，` : ''}到期需重新扫码`;
    }
    if (meta.hasRefresh)
        return withTtl('含 refresh 材料，可自动续期');
    return withTtl('⚠️ 无 refresh，过期后需重新扫码');
}
export async function listAccounts() {
    const body = await request('/login/accounts');
    return body?.data?.accounts || [];
}
/**
 * 各家平台的**登录状态**（一次拿全，给"平台状态卡"用）
 *
 * API 侧聚合了 QQ / 网易云 / 酷狗 / 汽水 / 酷我 / Apple / 匿名音源 ——
 * 一次请求就够了（原来是 6 次：`/login/status` + 4 个 `/x/status` + `/apple/status`）。
 * 返回值里**没有凭据内容**，只有"配没配、从哪来、能不能扫码"。
 */
export async function platformsStatus(userKey = '') {
    const body = await request('/platforms', { appleStatus: 1, spotifyStatus: 1 }, 'get', userKey);
    return body?.data || { list: [], counts: {} };
}
export async function searchSongs(keyword, { pageNo = 1, pageSize = 10, userKey = '', fill = false, fillLimit = 5, fillSources = null, local = true } = {}) {
    // fill：让 API 在 QQ 结果尾部追加其它平台的免费可播曲（拿不到链的不会返回）。
    // 默认关 —— 只有点歌列表需要它；直接播放/歌词/链接解析只取首条，带了只是白等一轮
    const params = { key: keyword, t: 0, pageNo, pageSize, local: local ? 1 : 0 };
    if (fill) {
        params.fill = 1;
        params.fillLimit = fillLimit;
    }
    const body = await request('/search', params, 'get', userKey);
    const list = (body?.data?.list || []).map((item, idx) => normalizeSearchItem(item, idx)).filter(Boolean);
    /**
     * 2.0：按"这家参与跨平台补歌吗"过滤补充曲
     *
     * `fillSources` 为 null/未传 = **不过滤**（1.x 行为，一个字都不变）。
     * 传了数组 = 只保留这些来源的补充曲（QQ 本体没有 source 字段，永远保留）。
     * 过滤放在客户端：补歌是并行搜的，少一家不会更快，但能少打一次上游；
     * 真要省上游调用得在 API 侧加 fillSources 参数，那是下一步的事。
     */
    if (fill && Array.isArray(fillSources)) {
        const keep = new Set(fillSources.map((x) => String(x).toLowerCase()));
        return list.filter((s) => keepSearchSource(s, keep));
    }
    return list;
}
/**
 * **只搜某一个平台**（2.0：`#qqm网易云点歌` 这类指令用）
 *
 * 与 `searchSongs({fill:true})` 的区别：fill 是"QQ 为主 + 其它平台追加几条"，
 * 按平台筛完常常只剩 0~1 条；这里直接走 API 的 `?source=<平台>`，不进 QQ 搜索。
 *
 * API 侧会**先取链验证**再返回（"点了播不了"最伤体验），所以这里拿到的都是能播的候选。
 * 空结果时 API 会带 `unavailable`（"这家没配好" vs "这家真没有"），原样交给上层提示。
 *
 * @returns {Promise<{list:Array, source:string, label:string, unavailable:string, tried:string[], error:string}>}
 */
/**
 * 主动查询本地曲库并归一化为点歌条目。
 *
 * 为什么不能只依赖 `/search?source=xxx&local=1`：
 * 部分已部署 API 版本的单平台/多平台分支只返回在线结果（源码混排修复未进当时的热更包），
 * 切到网易云/酷狗后卡片就会丢本地曲库。插件侧显式拉 `/library/list` 合并，老 API 也能稳定出本地曲；
 * 若 `/library/list` 不可用，再退回 `/search` 混排结果里的本地项。
 */
function normalizeLocalLibraryItem(item, idx = 0) {
    if (!item || typeof item !== 'object')
        return null;
    const libraryId = String(item.id || item.libraryId || '');
    if (!libraryId || item.filePresent === false || ['missing', 'quarantined'].includes(String(item.status || '')))
        return null;
    if (!libraryId.startsWith('lib_') && item.filePresent === undefined && !item.file)
        return null;
    const source = String(item.source || 'library');
    if (['apple', 'subsonic'].includes(source.toLowerCase()))
        return null;
    // 旧条目的 duration 可能是 0（未验收时长），API 现在会带 expectedSeconds（原曲时长）兜底
    const rawDur = Number(item.interval || item.duration || item.expectedSeconds) || 0;
    const interval = rawDur > 3600 ? Math.round(rawDur / 1000) : Math.round(rawDur);
    return {
        index: idx + 1,
        songmid: item.songmid || item.mid || libraryId,
        songid: item.songid || 0,
        source,
        sourceLabel: '本地曲库',
        quality: item.quality || '',
        external: false,
        local: true,
        libraryId,
        version: String(item.version || ''),
        versionLabel: String(item.versionLabel || ''),
        channelKind: 'local',
        channelLabel: '本地音乐库',
        media_mid: item.songmid || item.media_mid || libraryId,
        songName: item.title || item.songName || item.songname || '未知歌曲',
        singerName: item.artist || item.singerName || item.singername || '',
        albumName: item.album || item.albumName || item.albumname || '',
        albummid: item.albummid || '',
        cover: item.cover || '',
        duration: interval > 0 ? `${String(Math.floor(interval / 60)).padStart(2, '0')}:${String(interval % 60).padStart(2, '0')}` : '',
        interval,
        durationSeconds: interval,
        payplay: 0,
        msgid: undefined,
        raw: item,
    };
}
export async function searchLocalLibrary(keyword, { pageSize = 5, userKey = '' } = {}) {
    const limit = Math.min(Math.max(1, Number(pageSize) || 5), 20);
    try {
        const body = await request('/library/list', { q: keyword, limit, offset: 0 }, 'get', userKey);
        const items = body?.data?.items;
        if (Array.isArray(items))
            return items.map((item, idx) => normalizeLocalLibraryItem(item, idx)).filter(Boolean).slice(0, limit);
        return [];
    }
    catch {
        // 旧 API 或凭据无 /library/list 权限时继续尝试下面两种只读入口
    }
    try {
        const body = await request('/library/search', { key: keyword, limit, offset: 0 }, 'get', userKey);
        const items = body?.data?.list || body?.data?.items;
        if (Array.isArray(items)) {
            return items.map((item, idx) => normalizeLocalLibraryItem(item, idx)).filter(Boolean).slice(0, limit);
        }
        return [];
    }
    catch {
        // 再退回 /search 混排里的本地项
    }
    try {
        const body = await request('/search', { key: keyword, t: 0, pageNo: 1, pageSize: Math.max(limit, 10), local: 1 }, 'get', userKey);
        return (body?.data?.list || []).map((item, idx) => normalizeSearchItem(item, idx)).filter((s) => s?.local);
    }
    catch {
        return [];
    }
}
/**
 * 本地曲置顶 + 在线结果补位；同 songmid 的在线重复项去重（本地优先），总数不超过 pageSize。
 * mode='platform' 时在线条目是当前主音源的正式结果，标 channelKind='platform'，不冒充“第三方填充”。
 */
function mergeLocalWithOnline(onlineSourceList, localRows, { pageSize, local, mode = 'platform', label = '' } = {}) {
    const size = Math.max(1, Number(pageSize) || 10);
    const localCap = Math.min(5, size);
    const localMerged = [];
    const localKeys = new Set();
    const localMids = new Set();
    const candidatesLocal = local ? [...(localRows || []), ...(onlineSourceList || []).filter((s) => s.local)] : [];
    for (const row of candidatesLocal) {
        const key = row.libraryId || row.songmid;
        if (!key || localKeys.has(key))
            continue;
        localKeys.add(key);
        if (row.songmid)
            localMids.add(String(row.songmid));
        localMerged.push({ ...row, local: true, channelKind: 'local' });
        if (localMerged.length >= localCap)
            break;
    }
    const online = [];
    const seen = new Set(localMids);
    for (const row of (onlineSourceList || []).filter((s) => !s.local)) {
        const mid = String(row.songmid || '');
        if (mid && seen.has(mid))
            continue;
        if (mid)
            seen.add(mid);
        if (mode === 'platform') {
            online.push({
                ...row,
                channelKind: 'platform',
                channelLabel: label || row.channelLabel || platformLabel(row.source),
                sourceLabel: label || row.sourceLabel || platformLabel(row.source),
            });
        }
        else {
            online.push(row);
        }
    }
    return [...localMerged, ...online].slice(0, size).map((s, i) => ({ ...s, index: i + 1 }));
}
export async function searchPlatformSongs(keyword, platform, { pageSize = 8, userKey = '', local = true } = {}) {
    // 平台名 → 真实 id（支持中文别名，如 "网易云"/"B站"）
    const id = platformIdOf(platform) || String(platform || '').trim().toLowerCase();
    const out = { list: [], source: id, label: platformLabel(id), unavailable: '', tried: [], error: '' };
    if (!id)
        return { ...out, error: '平台名不能为空' };
    const wantLocal = local && Config.getConfig('qqmusic')?.localLibrary !== false;
    // allSettled：本地与在线各自独立成败；也避免某些宿主 Promise 实现提前 reject 后留下浮动拒绝
    const settled = await Promise.allSettled([
        request('/search', { key: keyword, t: 0, source: id, limit: pageSize, local: wantLocal ? 1 : 0 }, 'get', userKey),
        wantLocal && id !== 'subsonic' ? searchLocalLibrary(keyword, { pageSize: Math.min(5, pageSize), userKey }) : Promise.resolve([]),
    ]);
    const extraLocal = settled[1].status === 'fulfilled' && Array.isArray(settled[1].value) ? settled[1].value : [];
    if (settled[0].status !== 'fulfilled') {
        const e = settled[0].reason || {};
        const msg = e?.payload?.errMsg || e?.response?.data?.errMsg || e.message || '请求失败';
        // 主音源在线失败不能连本地曲库命中一起吞掉：仍有本地结果时照常出列表
        return {
            ...out,
            error: extraLocal.length ? '' : msg,
            note: extraLocal.length ? `在线搜索失败（${msg}），先展示本地曲库结果` : '',
            list: mergeLocalWithOnline([], extraLocal, { pageSize, local: wantLocal, mode: 'platform', label: out.label }),
        };
    }
    const body = settled[0].value;
    if (id === 'subsonic' && body?.source !== 'subsonic')
        return { ...out, error: 'API未返回自建来源标记，请更新配套API' };
    const data = body?.data || {};
    const rawList = (data.list || []).map((item, idx) => normalizeSearchItem(item, idx)).filter(Boolean);
    if (id === 'subsonic' && rawList.some(s => s.source !== 'subsonic' || !String(s.songmid || '').startsWith('ss_')))
        return { ...out, error: 'API返回了不匹配的自建来源' };
    const label = data.sourceLabel || out.label;
    return {
        ...out,
        list: mergeLocalWithOnline(rawList, extraLocal, { pageSize, local: wantLocal, mode: 'platform', label }),
        label,
        unavailable: String(data.unavailable || ''),
        tried: Array.isArray(data.tried) ? data.tried : [],
    };
}
/**
 * **一次搜多家外部平台**（2.0：QQ 关掉 / QQ 搜不出来时，用免费曲顶列表）
 *
 * 走 API 的 `?sources=a,b,c`：服务端把这几个平台一起搜、去重、**逐条验证可播**，
 * 再按平台交错返回 —— 所以这里拿到的每一条都是能播的（点了不会空）。
 *
 * @param {string[]} sources 平台 id 数组（顺序即注册表顺序；空数组 = 直接放弃）
 */
export async function searchMultiSongs(keyword, sources, { pageSize = 10, userKey = '', local = true } = {}) {
    const ids = [...new Set((Array.isArray(sources) ? sources : []).map((s) => platformIdOf(s) || String(s || '').trim().toLowerCase()).filter(Boolean))];
    const out = { list: [], sources: ids, unavailable: '', tried: [], error: '' };
    if (!ids.length)
        return { ...out, error: '没有可用的平台' };
    const wantLocal = local && Config.getConfig('qqmusic')?.localLibrary !== false;
    const settled = await Promise.allSettled([
        request('/search', { key: keyword, t: 0, sources: ids.join(','), limit: pageSize, local: wantLocal ? 1 : 0 }, 'get', userKey),
        wantLocal ? searchLocalLibrary(keyword, { pageSize: Math.min(5, pageSize), userKey }) : Promise.resolve([]),
    ]);
    const extraLocal = settled[1].status === 'fulfilled' && Array.isArray(settled[1].value) ? settled[1].value : [];
    if (settled[0].status !== 'fulfilled') {
        const e = settled[0].reason || {};
        const msg = e?.payload?.errMsg || e?.response?.data?.errMsg || e.message || '请求失败';
        return {
            ...out,
            error: extraLocal.length ? '' : msg,
            note: extraLocal.length ? `在线搜索失败（${msg}），先展示本地曲库结果` : '',
            list: mergeLocalWithOnline([], extraLocal, { pageSize, local: wantLocal, mode: 'fill' }),
        };
    }
    const body = settled[0].value;
    const data = body?.data || {};
    const apiList = (data.list || []).map((item, idx) => normalizeSearchItem(item, idx)).filter(Boolean);
    return {
        ...out,
        list: mergeLocalWithOnline(apiList, extraLocal, { pageSize, local: wantLocal, mode: 'fill' }),
        sources: Array.isArray(data.sources) && data.sources.length ? data.sources : ids,
        unavailable: String(data.unavailable || ''),
        tried: Array.isArray(data.tried) ? data.tried : [],
    };
}
/**
 * 外部平台来源 → 展示名 + 图标 + 颜色
 *
 * ⚠️ 定义已**搬到 utils/platforms.js**（单一事实来源，那里还带别名/音质/命令用正则片段）。
 * 这里保留同名导出，老调用方（卡片、Karin WebUI、解析）不用改。
 */
export { SOURCE_META, SOURCE_LABEL } from './platforms.js';
/** 取来源图标 URL（未知来源返回空串；模板据此走文字标签） */
export function sourceIconOf(source) {
    return platformIcon(source);
}
/** 过滤误当成歌名/歌手/专辑的 CDN 直链（部分外部音源缺元数据时会回 https://...） */
function cleanSongText(raw) {
    const s = String(raw || '').trim();
    if (!s || /^https?:\/\//i.test(s) || /^www\./i.test(s) || /\.(mp3|flac|m4a|wav|ogg)(?:\?|$)/i.test(s))
        return '';
    return s;
}
/** 统一歌曲对象归一化：兼容 /data 包裹、/track_info 包裹、扁平结构 */
export function normalizeSearchItem(item, idx = 0) {
    // 兼容多种 API 返回结构：/data 包裹、/track_info 包裹、扁平结构
    const raw = item?.data || item?.track_info || item;
    if (!raw)
        return null;
    const singer = Array.isArray(raw.singer)
        ? raw.singer.map((s) => s.name || s.title).filter(Boolean).join(' / ')
        : raw.singername || raw.singerName || raw.singer || '';
    const albummid = raw.albummid || raw.album?.mid || raw.albumMID || '';
    // 封面：专辑图 → 外部平台自带图 → 专辑 pic → 歌手图（翻唱/UGC 条目常没有专辑 mid）
    const singerMid = Array.isArray(raw.singer)
        ? raw.singer[0]?.mid || ''
        : raw.singermid || raw.singerMid || '';
    const cover = albummid
        ? coverUrl(albummid)
        : raw.cover || raw.album?.pic || raw.album?.cover || singerCoverUrl(singerMid);
    // 时长：QQ 给秒（interval），外部 provider 统一给毫秒（duration）
    const interval = Number(raw.interval || raw.songTime || (raw.duration ? Math.round(Number(raw.duration) / 1000) : 0));
    const duration = interval > 0
        ? `${String(Math.floor(interval / 60)).padStart(2, '0')}:${String(interval % 60).padStart(2, '0')}`
        : '';
    return {
        index: idx + 1,
        songmid: raw.songmid || raw.mid || '',
        songid: raw.songid || raw.id || 0,
        // 外部平台补充曲：带 source 前缀的 songmid 交给 API 自动路由，播放链路无需特殊处理
        source: raw.source || '',
        // 档位由 API 按平台给出（B站 192k 比网易云/酷我 128k 好），缺失时按 128k 兜底
        quality: raw.quality || '',
        external: Boolean(raw.external),
        ...searchLibraryFields(raw),
        media_mid: raw.media_mid || raw.strMediaMid || raw.songmid || '',
        songName: cleanSongText(raw.songname ||
            raw.songName ||
            raw.songname_hilight?.replace(/<[^>]+>/g, '') ||
            raw.name ||
            raw.title ||
            ''),
        singerName: cleanSongText(singer),
        albumName: cleanSongText(raw.albumname || raw.albumName || raw.album?.name || ''),
        albummid,
        cover,
        duration,
        interval,
        durationSeconds: Number(raw.durationSeconds || raw.expectedSeconds) || interval,
        payplay: raw.pay?.payplay ?? raw.pay?.pay_play ?? raw.payplay,
        msgid: raw.msgid,
        raw: item,
    };
}
export async function songDetail(songmid, userKey = '') {
    const body = await request('/song', { songmid }, 'get', userKey);
    return body?.data;
}
/**
 * 档位菜单（`/song/quality`）：一次曲目详情、零 vkey 请求。
 * 回 `{ top, options }`；options 里每项带 available/size/bitrate/label/value。
 * 失败不抛（菜单只是增强，不能影响点歌）。
 */
export async function songQualityOptions(songmid, { userKey = '' } = {}) {
    try {
        const body = await request('/song/quality', { id: String(songmid || '') }, 'get', userKey);
        const d = body?.data || {};
        return {
            top: String(d.top || ''),
            options: Array.isArray(d.qualityOptions) ? d.qualityOptions : [],
        };
    }
    catch (e) {
        logWarn('档位菜单获取失败：' + (e?.message || e));
        return { top: '', options: [] };
    }
}
function mapSongUrlBody(body, type, realMedia) {
    let url = '';
    if (typeof body?.data === 'string')
        url = body.data;
    else if (body?.data?.url)
        url = body.data.url;
    if (url) {
        const d = body?.data && typeof body.data === 'object' ? body.data : {};
        const library = playLibraryFields(body, d);
        return {
            url,
            relayUrl: d.relayUrl || body.relayUrl || '',
            downloadHeaders: d.downloadHeaders || undefined,
            file: body.file || d.file,
            domain: body.domain || d.domain,
            purl: body.purl || d.purl,
            // API 的 QQ 阶梯把 quality 放在响应顶层；外部平台补充曲放在 data 里 —— 两处都认
            quality: d.quality || body.quality || (library.local ? 'unknown' : type),
            tried: d.tried || body.tried || undefined, // API 侧音质阶梯的逐档记录
            // 外部平台补充曲带回来的标记：来源与档位要能显示出来（别谎报 FLAC）
            qualityLabel: d.qualityLabel || '',
            // 原曲完整时长（秒）：交付前用它校验音频完整性，30/45s 试听片段会被拒绝发送
            durationSeconds: Number(d.durationSeconds ?? body.durationSeconds) || 0,
            qualityOptions: Array.isArray(d.qualityOptions) ? d.qualityOptions : [],
            qualityNote: d.qualityNote || '',
            source: d.source || '',
            external: Boolean(d.external),
            ...library,
            mediaId: body.mediaId || d.mediaId || realMedia,
            pay: body.pay || d.pay,
            refreshed: body.refreshed,
            audioRevision: body.audioRevision || d.audioRevision || '',
            playChannel: body.playChannel || d.playChannel,
            // 加密文件（.mflac/.mgg）：API 会一并下发 ekey / purl 里的 vkey。
            // 解密（含密钥候选与魔数校验）在 **API 侧**完成（util/drm.js），
            // 插件只把这两个值回传给 /song/file 让它去下载+解密
            ekey: body.ekey || d.ekey || '',
            vkey: body.vkey || d.vkey || '',
            encrypted: Boolean(body.encrypted || d.encrypted),
        };
    }
    return emptyUrlResult(type, body?.mediaId || realMedia, {
        raw: body,
        tip: body?.tip || body?.errMsg || '',
        retcode: body?.retcode,
        hasLogin: body?.hasLogin,
        pay: body?.pay,
        refreshed: body?.refreshed,
        refreshReason: body?.refreshReason,
        triedChannels: body?.triedChannels,
    });
}
/** 菜单选中的本地记录：按 ID 取文件，避免重新匹配到另一版本或音质。 */
export async function libraryItemPlay(id, { userKey = '' } = {}) {
    if (Config.getConfig('qqmusic')?.localLibrary === false)
        throw new Error('本地曲库已关闭');
    if (!id)
        throw new Error('本地曲库记录缺少 ID，请重新点歌');
    const body = await request('/library/item', { id }, 'get', userKey);
    const item = body?.data;
    if (!item?.fileUrl || item.id !== id)
        throw new Error('本地曲库记录不可用，请重新点歌');
    return mapSongUrlBody({ data: item.fileUrl, local: true, libraryId: item.id,
        source: item.source, quality: item.quality || 'unknown', ext: item.ext,
        playChannel: 'library', channelKind: 'local', matchedSongmid: item.songmid,
        durationSeconds: Number(item.expectedSeconds || item.duration) || 0,
    }, item.quality || 'unknown', item.songmid);
}
/** 单次指定音质 */
export async function prepareLibraryFallback(id, { songmid = '', badSha256 = '', userKey = '' } = {}) {
    const body = await request('/library/fallback/prepare', { id, songmid, badSha256 }, 'post', userKey, { timeout: 180000 });
    const data = body?.data;
    if (!data?.play || !data?.ticket)
        throw new Error(body?.errMsg || 'local recovery unavailable');
    return { ...data, play: mapSongUrlBody(data.play, 'auto', data.song?.songmid || songmid) };
}
export async function commitLibraryFallback(ticket, sha256, userKey = '') {
    const body = await request('/library/fallback/commit', { ticket, sha256 }, 'post', userKey);
    return body?.data;
}
export async function songUrl(songmid, { type = '128', quality = '', fallback = 0, mediaId, channel = 'auto', userKey = '', local = true, fresh = false, timeout } = {}) {
    const realMedia = mediaId || songmid;
    // quality + fallback 交给 API 侧的音质阶梯（一次请求内部逐级下探）
    const params = { id: songmid, mediaId: realMedia, channel, local: local ? 1 : 0 };
    if (fresh) {
        params.fresh = 1;
        params.archive = 0;
    }
    if (quality)
        params.quality = quality;
    else
        params.type = type;
    if (Number(fallback) === 1)
        params.fallback = 1;
    try {
        // 取链是只读请求；参数放 query，避免 301/302/303 将 POST 改成 GET 时丢失正文。
        // Token 仍由 request() 放在鉴权 header 中。
        const body = await request('/song/url', params, 'get', userKey, { timeout });
        return mapSongUrlBody(body, quality || type, realMedia);
    }
    catch (e) {
        const p = e.payload || {};
        return emptyUrlResult(quality || type, p.mediaId || realMedia, {
            raw: p,
            tip: p.errMsg || p.tip || e.message || '',
            retcode: p.retcode ?? e.retcode,
            hasLogin: p.hasLogin,
            pay: p.pay || e.pay,
            refreshed: p.refreshed,
            refreshReason: p.refreshReason,
            triedChannels: p.triedChannels,
            tried: Array.isArray(p.tried) ? p.tried : undefined, // 阶梯逐档记录
            achieved: p.achieved || '',
            error: e.message,
        });
    }
}
export async function refreshLogin(userKey = '') {
    try {
        return await request('/login/refresh', {}, 'post', userKey);
    }
    catch {
        return request('/user/refresh', {}, 'get', userKey);
    }
}
async function probeUrlAlive(url, timeout = 6000) {
    if (!url)
        return false;
    const host = new URL(url).hostname;
    const origin = /(^|\.)music\.126\.net$/i.test(host) ? 'https://music.163.com' : 'https://y.qq.com';
    const headers = { 'User-Agent': UA, Referer: origin + '/', Origin: origin };
    let headOk = false;
    try {
        const head = await axios.head(url, {
            timeout,
            maxRedirects: 3,
            headers,
            validateStatus: () => true,
        });
        if (head.status > 0 && head.status < 400)
            headOk = true;
        // 注意：HEAD 失败不能直接判死 —— 有些 CDN（如 B站 bilivideo）根本不支持 HEAD，
        // 一律回 404，但 Range GET 是好的。所以这里继续往下试 GET。
    }
    catch {
        /* HEAD 不支持/被拒 → 试 GET */
    }
    if (headOk)
        return true;
    try {
        const g = await axios.get(url, {
            timeout,
            maxRedirects: 3,
            responseType: 'arraybuffer',
            headers: { ...headers, Range: 'bytes=0-1023' },
            validateStatus: () => true,
        });
        if (g.status >= 400)
            return false;
        const buf = Buffer.from(g.data || []);
        if (buf.length < 16)
            return false;
        const head = buf.slice(0, 32).toString('utf8').toLowerCase();
        if (head.includes('<html') || head.includes('<!doctype'))
            return false;
        return true;
    }
    catch {
        return false;
    }
}
/** 生成降级说明：显式请求的高音质没拿到时，向用户解释原因（多为需绿钻会员） */
function buildDegradeNote(preferred, achieved, tried) {
    const req = String(preferred || '');
    if (!req || req === 'auto' || !achieved || req === achieved)
        return '';
    const hi = QUALITY_LADDER.indexOf(req);
    const lo = QUALITY_LADDER.indexOf(achieved);
    if (hi < 0 || lo < 0 || lo <= hi)
        return ''; // 未降级（auto / 相同 / 更高）不提示
    const entry = tried.find((t) => t.startsWith(`${req}:`)) || '';
    let reason = '获取失败（该音质通常需绿钻会员）';
    if (entry.endsWith(':skip-size'))
        reason = '该歌曲未提供此音质';
    else if (entry.endsWith(':cdn-dead'))
        reason = '播放链接不可用';
    else if (entry.endsWith(':no-url'))
        reason = 'API 未返回链接（通常需绿钻会员）';
    return `已请求${QUALITY_LABEL[req] || req}，实际${QUALITY_LABEL[achieved] || achieved}（${reason}）`;
}
/**
 * 最高音质 + 自适配降级
 */
/** 音质阶梯里比 q 低一档（用于客户端探活失败后继续下探）；没有更低档返回 '' */
function nextQualityBelow(q) {
    const i = QUALITY_LADDER.indexOf(String(q));
    if (i < 0 || i + 1 >= QUALITY_LADDER.length)
        return '';
    return QUALITY_LADDER[i + 1];
}
/**
 * 组装「拿不到播放链」的用户可见文案（导出以便单测）
 *
 * DRM 曲目要省略「该曲需会员播放，请 #qqm登录」那句：API 已说明该曲**只提供加密文件**，
 * 登录/会员都解决不了 —— 再追加会员提示是自相矛盾，会把用户往错方向带（实测踩过）。
 */
export function buildPlayFailMessage(payload = {}, pay = null, tried = [], detailFallback = '') {
    const hint = tried.length ? ` 已尝试: ${tried.join(', ')}` : '';
    const text = String(payload.errMsg || payload.tip || '');
    const isDrm = Boolean(payload.drm) || /加密文件|加密\(DRM\)|DRM/i.test(text);
    const payHint = pay && Number(pay.pay_play) === 1 && !isDrm ? ' 该曲需会员播放，请 #qqm登录' : '';
    const detail = text || detailFallback || '';
    return detail
        ? `${detail}${payHint}${hint}`
        : `所有音质均无可用链接（可 #qqm登录 重新扫码）${payHint}${hint}`;
}
export async function songUrlBest(songmid, { quality = 'flac', mediaId, fallback = true, probe = true, userKey = '', local = true, fresh = false } = {}) {
    const preferred = String(quality || 'flac').toLowerCase();
    let realMedia = mediaId || songmid;
    let mvVid = '';
    // 补充曲（ne_/kw_/bi_/qs_/ku_/mg_/yt_/ap_/js_ 前缀）走外部平台：没有 QQ 的音质阶梯
    // ⚠️ 前缀判断走注册表（platforms.js），别再手写 `^(ne|kw|bi)_` —— 那会漏掉汽水/酷狗/咪咕/
    //    YouTube/Apple，漏了的后果是外源曲被当 QQ 曲处理（多一次详情请求 + 套错档位阶梯）
    const isExternalMid = isExternalPlatformMid(songmid);
    if (!isExternalMid) {
        try {
            const detail = await songDetail(songmid, userKey);
            const file = detail?.track_info?.file || detail?.file || {};
            realMedia = mediaId || file.media_mid || file.master_tape_media_mid || songmid;
            mvVid = detail?.track_info?.mv?.vid || '';
            const sz = summarizeFileSizes(file);
            logInfo(`音质自适配: 上限=${preferred}（逐档下探交由 API）sizes(flac=${sz.flac},hires=${sz.hires},dolby=${sz.dolby},new0=${sz.new0},new2=${sz.new2},new10=${sz.new10})`);
        }
        catch {
            logInfo(`音质自适配: 上限=${preferred}（无详情 size，交由 API 阶梯判断）`);
        }
    }
    const tried = [];
    let askFrom = preferred;
    let lastResult = null;
    let lastErr = null;
    let cdnRetryUsed = false;
    // 音质阶梯已挪到 API：一次请求内部就从请求档位逐级下探到可用档。
    // 插件只按「客户端探活」结果继续下探 —— 下载发生在机器人主机，
    // 那条链能不能下只有这里知道（API 那边看不到机器人的网络）。
    // 最多 5 轮：与阶梯长度对齐，避免探活连续失败时够不到 m4a/128 这两档
    for (let round = 0; round < 5; round++) {
        let r = null;
        try {
            r = await songUrl(songmid, {
                quality: askFrom,
                fallback: fallback !== false ? 1 : 0,
                mediaId: realMedia,
                userKey,
                local,
                fresh,
            });
        }
        catch (e) {
            lastErr = e;
            if (e?.payload?.pay)
                lastErr.pay = e.payload.pay;
            if (Array.isArray(e?.payload?.tried))
                tried.push(...e.payload.tried);
            break;
        }
        lastResult = r;
        if (Array.isArray(r?.tried) && r.tried.length)
            tried.push(...r.tried);
        if (!r?.url) {
            const pl = r?.raw || r || {};
            lastErr = new Error(pl.errMsg || pl.tip || '获取播放链接失败');
            lastErr.payload = pl;
            if (pl.pay)
                lastErr.pay = pl.pay;
            break;
        }
        const isExt = Boolean(r.external);
        if (probe !== false) {
            let ok = await probeUrlAlive(r.url);
            if (!ok && !cdnRetryUsed && !isExt && !isExternalMid && !r.local && QUALITY_LADDER.includes(r.quality)) {
                // Cached links and short CDN outages are not evidence that the current quality is unavailable.
                cdnRetryUsed = true;
                const freshLink = await songUrl(songmid, {
                    quality: r.quality, fallback: 0, mediaId: r.mediaId || realMedia, userKey,
                    local: false, fresh: true, timeout: 4000,
                }).catch(() => null);
                if (freshLink?.url && !freshLink.local && !freshLink.external && freshLink.quality === r.quality
                    && await probeUrlAlive(freshLink.url, 2500)) {
                    r = freshLink;
                    lastResult = r;
                    ok = true;
                    logInfo('QQ CDN 同档重取成功：' + r.quality);
                }
            }
            if (!ok) {
                tried.push(`${r.quality}:cdn-dead`);
                logWarn(`${r.quality} 链接不可用${isExt ? '' : '，继续下探…'}`);
                // 外部平台补充曲没有音质阶梯：探活失败即失败，不再下探
                const next = isExt ? '' : nextQualityBelow(r.quality);
                if (!next || fallback === false) {
                    lastErr = new Error(`${r.quality} CDN 不可用`);
                    lastErr.payload = r.raw || r;
                    break;
                }
                askFrom = next;
                continue;
            }
        }
        tried.push(`${r.quality}:ok`);
        logInfo(`音质选定: ${isExt ? r.qualityLabel || r.source : r.quality} ch=${r.playChannel || 'auto'} [${tried.join(', ')}]`);
        return {
            ...r,
            quality: r.quality,
            qualityLabel: isExt
                ? platformQualityLabel(r) || '未知档位'
                : r.qualityLabel || QUALITY_LABEL[r.quality] || r.quality,
            mediaId: r.mediaId || realMedia,
            adaptedFrom: preferred,
            tried,
            mvVid: r.mvVid || mvVid,
            degradeNote: isExt ? r.qualityNote || '' : r.local ? '' : buildDegradeNote(preferred, r.quality, tried),
        };
    }
    const payload = lastErr?.payload || lastResult?.raw || lastResult || {};
    const pay = payload.pay || lastErr?.pay;
    const hint = tried.length ? ` 已尝试: ${tried.join(', ')}` : '';
    const msg = buildPlayFailMessage(payload, pay, tried, lastErr?.message || '');
    const err = lastErr || new Error(msg);
    if (!err.message || err.message === 'Error')
        err.message = msg;
    else if (hint && !String(err.message).includes('已尝试'))
        err.message = `${err.message}${hint}`;
    if (pay)
        err.pay = pay;
    err.payload = payload;
    err.tried = tried;
    throw err;
}
export async function lyric(songmid, userKey = '', extra = {}) {
    const body = await request('/lyric', { songmid, ...extra }, 'get', userKey);
    return body?.data || body;
}
export async function hotKeys(userKey = '') {
    const body = await request('/search/hot', {}, 'get', userKey);
    return body?.data || [];
}
export function parseQQMusicIds(text = '') {
    const s = String(text);
    const out = { songmid: '', songid: '', albummid: '', media_mid: '' };
    // songmid / song_mid / songMid / mid 参数变体，或 /songDetail|/song|/playsong.html 路径
    const mid = s.match(/[?&](?:songmid|song_mid|songMid|mid)=([A-Za-z0-9]{5,})/i) ||
        s.match(/\/(?:songDetail|song|playsong\.html)\/?[?#]*([A-Za-z0-9]{10,})/i) ||
        s.match(/\/song\/([A-Za-z0-9]{14})/i);
    if (mid)
        out.songmid = mid[1];
    const id = s.match(/[?&]songid=(\d+)/i) || s.match(/[?&]id=(\d{5,})/i);
    if (id)
        out.songid = id[1];
    const album = s.match(/[?&]albummid=([A-Za-z0-9]+)/i);
    if (album)
        out.albummid = album[1];
    // media_mid / mediaMid / mediaid 参数变体
    const media = s.match(/[?&](?:media_mid|mediaMid|mediaid)=([A-Za-z0-9]+)/i);
    if (media)
        out.media_mid = media[1];
    return out;
}
function tryParseJsonLoose(text) {
    if (!text || typeof text !== 'string')
        return null;
    const t = text.trim();
    if (!t.startsWith('{'))
        return null;
    try {
        return JSON.parse(t);
    }
    catch {
        try {
            return JSON.parse(t.replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
        }
        catch {
            return null;
        }
    }
}
export function parseQQMusicCard(msg) {
    const text = typeof msg === 'string' ? msg : '';
    const json = tryParseJsonLoose(text);
    if (!json || typeof json !== 'object')
        return null;
    const app = String(json.app || '');
    const blob = () => JSON.stringify(json);
    const looksQQMusic = app.includes('structmsg') ||
        app.includes('music.lua') ||
        app.includes('tencent.qqmusic') ||
        json.meta?.music != null ||
        json.meta?.news != null ||
        blob().includes('100497308') ||
        blob().includes('y.qq.com');
    if (!looksQQMusic)
        return null;
    const news = json.meta?.news || {};
    const music = json.meta?.music || {};
    const title = news.title || music.title || json.prompt || '';
    const desc = news.desc || music.desc || music.tag || '';
    const jumpUrl = news.jumpUrl || music.jumpUrl || music.musicUrl || '';
    const preview = news.preview || music.preview || music.picture || '';
    const ids = parseQQMusicIds(jumpUrl || blob());
    return {
        title: String(title).replace(/…/g, '').trim(),
        desc: String(desc).trim(),
        jumpUrl,
        cover: preview,
        keyword: [title, desc]
            .filter(Boolean)
            .join(' ')
            .replace(/[《》【】\[\]]/g, ' ')
            .trim(),
        ...ids,
        raw: json,
    };
}
export function coverUrl(albummid, size = 300) {
    if (!albummid)
        return '';
    return `https://y.gtimg.cn/music/photo_new/T002R${size}x${size}M000${albummid}.jpg`;
}
/** 歌手头像：无专辑图时的兜底（翻唱/上传/UGC 条目常没有专辑 mid，但有歌手 mid） */
export function singerCoverUrl(singermid, size = 300) {
    if (!singermid)
        return '';
    return `https://y.gtimg.cn/music/photo_new/T001R${size}x${size}M000${singermid}.jpg`;
}
// ──────────── 排行榜 ────────────
export async function topCategory(userKey = '', source = 'qq') {
    const body = await request('/top/category', source === 'qq' ? {} : { source }, 'get', userKey);
    if (source !== 'qq' && body?.source !== source)
        throw new Error('API 未返回请求的榜单来源，请同步更新后端；不会改用QQ排行榜');
    return body?.data || [];
}
export async function topDetail(id, { pageNo = 1, pageSize = 100, period, userKey = '', source = 'qq' } = {}) {
    const body = await request('/top', { id, pageNo, pageSize, ...(period ? { period } : {}), ...(source !== 'qq' ? { source } : {}) }, 'get', userKey);
    if (source !== 'qq' && body?.source !== source)
        throw new Error('API 未返回请求的榜单来源，请同步更新后端；不会改用QQ排行榜');
    return body?.data || body;
}
// ──────────── 推荐 ────────────
export async function recommendHot(userKey = '') {
    const body = await request('/recommend/playlist/u', {}, 'get', userKey);
    return body?.data?.list || [];
}
// ──────────── 搜索扩展 ────────────
export async function searchSingers(keyword, { pageNo = 1, pageSize = 20, userKey = '' } = {}) {
    const body = await request('/search', { key: keyword, t: 9, pageNo, pageSize }, 'get', userKey);
    return (body?.data?.list || []).map((item, idx) => ({
        index: idx + 1,
        singermid: item.singerMID || item.singermid || item.mid || '',
        singerName: item.singerName || item.name || item.singer || '',
        songNum: item.songNum || item.songnum || 0,
        albumNum: item.albumNum || item.albumnum || 0,
        cover: item.singerMID ? `https://y.gtimg.cn/music/photo_new/T001R300x300M000${item.singerMID || item.singermid || item.mid}.jpg` : '',
        raw: item,
    }));
}
export async function searchAlbums(keyword, { pageNo = 1, pageSize = 20, userKey = '' } = {}) {
    const body = await request('/search', { key: keyword, t: 8, pageNo, pageSize }, 'get', userKey);
    return (body?.data?.list || []).map((item, idx) => ({
        index: idx + 1,
        albummid: item.albumMID || item.albummid || item.mid || '',
        albumName: item.albumName || item.name || '',
        singerName: item.singerName || item.singer || '',
        songCount: item.song_count || item.songCount || 0,
        publicTime: item.publicTime || item.publish_date || '',
        cover: item.albumMID || item.albummid ? coverUrl(item.albumMID || item.albummid) : '',
        raw: item,
    }));
}
export async function searchSonglists(keyword, { pageNo = 1, pageSize = 20, userKey = '' } = {}) {
    const body = await request('/search', { key: keyword, t: 2, pageNo, pageSize }, 'get', userKey);
    return (body?.data?.list || []).map((item, idx) => ({
        index: idx + 1,
        disstid: item.dissid || item.disstid || item.id || '',
        dissname: item.dissname || item.title || item.name || '',
        creator: item.creator?.nick || item.creator?.nickname || item.nickname || '',
        songCount: item.song_count || item.songCount || item.songnum || 0,
        listenNum: item.listennum || item.listen_count || 0,
        cover: item.imgurl || item.logo || '',
        raw: item,
    }));
}
// ──────────── 歌手 ────────────
export async function singerSongs(singermid, { pageNo = 1, pageSize = 50, order = 1, userKey = '' } = {}) {
    const body = await request('/singer/songs', { singermid, pageNo, pageSize, order }, 'get', userKey);
    const d = body?.data || {};
    const list = d.list || [];
    return {
        list: list.map((item, idx) => {
            // 歌手歌曲接口返回的是 { songInfo: {...} } 结构
            const raw = item?.songInfo || item;
            return normalizeSearchItem(raw, idx);
        }).filter(Boolean),
        total: d.total || 0,
        pageNo: d.pageNo || pageNo,
        singermid,
    };
}
export async function singerDesc(singermid, userKey = '') {
    const body = await request('/singer/desc', { singermid }, 'get', userKey);
    return body?.data || body;
}
// ──────────── 专辑 ────────────
export async function albumSongs(albummid, { begin = 0, num = 999, userKey = '' } = {}) {
    const body = await request('/album/songs', { albummid, begin, num }, 'get', userKey);
    const d = body?.data || {};
    const list = Array.isArray(d.list) ? d.list : (Array.isArray(d.songs) ? d.songs : []);
    return {
        list: list.map((item, idx) => normalizeSearchItem(item, idx)).filter(Boolean),
        total: d.total || 0,
        albummid,
    };
}
// ──────────── 歌单 ────────────
export async function songlistDetail(disstid, userKey = '') {
    const body = await request('/songlist', { id: disstid }, 'get', userKey);
    const d = body?.data || body || {};
    const raw = d.songlist || d.songs || d.list || [];
    const songs = (Array.isArray(raw) ? raw : [])
        .map((item, idx) => normalizeSearchItem(item, idx))
        .filter(Boolean)
        .filter((s) => s.songmid);
    return {
        dissname: d.dissname || d.title || d.name || '',
        songCount: d.song_count || d.songCount || songs.length,
        listenNum: d.listennum || d.listenNum || 0,
        disstid,
        creator: d.creator?.nick || d.creator?.nickname || d.nickname || '',
        songlist: songs,
        raw: d,
    };
}
// ──────────── 评论 ────────────
export async function comment(id, { pageNo = 1, pageSize = 20, biztype = 1, userKey = '' } = {}) {
    const body = await request('/comment', { id, pageNo, pageSize, biztype }, 'get', userKey);
    return body?.data || body;
}
// ──────────── 链接 ID 提取（扩展专辑/歌单/歌手） ────────────
export function parseQQMusicExtendedIds(text = '') {
    const s = String(text);
    const out = { ...parseQQMusicIds(s) };
    // 专辑：PC 端标准分享链接是 /n/ryqq/albumDetail/<mid>（与 songDetail/playlist/singer 同族路由），
    // 漏掉 albumDetail 会导致最常见的那种专辑链接解析为空、整个专辑解析功能静默失效
    const albumMid = s.match(/\/(?:albumDetail|album)\/([A-Za-z0-9]+)/i) ||
        s.match(/[?&]albummid=([A-Za-z0-9]+)/i);
    if (albumMid)
        out.albummid = out.albummid || albumMid[1];
    // 歌单
    const dissid = s.match(/\/playlist\/(\d+)/i) ||
        s.match(/disstid[=:](\d+)/i);
    if (dissid)
        out.disstid = dissid[1];
    // 歌手
    const singerMid = s.match(/\/singer\/([A-Za-z0-9]+)/i) ||
        s.match(/[?&]singermid=([A-Za-z0-9]+)/i);
    if (singerMid)
        out.singermid = singerMid[1];
    return out;
}
// ──────────── 推荐歌曲（随机一首） ────────────
export async function recommendFeed(userKey = '') {
    try {
        const body = await request('/cgi', {
            module: 'recommend.RecommendFeedServer',
            method: 'get_recommend_feed',
            param: JSON.stringify({ direction: 1, page: 1, v_cache: [], v_uniq: [], s_num: 0 }),
        }, 'get', userKey);
        const v_shelf = body?.data?.data?.v_shelf || body?.data?.v_shelf || [];
        const playlists = [];
        for (const shelf of v_shelf) {
            if (shelf.style === 1 || true) {
                for (const niche of shelf.v_niche || []) {
                    for (const card of niche.v_card || []) {
                        if (card.id && card.type === 500) {
                            playlists.push({
                                disstid: card.id,
                                dissname: card.title || '',
                                cover: card.cover || '',
                                listenNum: card.cnt || 0,
                            });
                        }
                    }
                }
            }
        }
        if (!playlists.length)
            return [];
        // 随机选一个歌单，获取其歌曲
        const pl = playlists[Math.floor(Math.random() * playlists.length)];
        try {
            const detail = await songlistDetail(pl.disstid, userKey);
            return detail.songlist || [];
        }
        catch {
            return [];
        }
    }
    catch (e) {
        logWarn(`recommendFeed failed: ${e.message}`);
        return [];
    }
}
// ──────────── 个性电台 ────────────
export async function personalRadio(count = 5, userKey = '') {
    const body = await request('/cgi', {
        module: 'pc_track_radio_svr',
        method: 'get_radio_track',
        param: JSON.stringify({ id: 99, num: count }),
    }, 'get', userKey);
    const tracks = body?.data?.data?.tracks || body?.data?.tracks || [];
    return tracks.map((item, idx) => normalizeRadioTrack(item, idx));
}
function normalizeRadioTrack(item, idx = 0) {
    if (!item)
        return null;
    // 电台返回的是扁平结构，直接用 item 而非 item.data
    const singer = Array.isArray(item.singer)
        ? item.singer.map((s) => s.name || s.title).filter(Boolean).join(' / ')
        : item.singername || item.singerName || item.singer || '';
    const albummid = item.albummid || item.album?.mid || '';
    const interval = Number(item.interval || 0);
    const duration = interval > 0
        ? `${String(Math.floor(interval / 60)).padStart(2, '0')}:${String(interval % 60).padStart(2, '0')}`
        : '';
    return {
        index: idx + 1,
        songmid: item.mid || item.songmid || '',
        songid: item.id || item.songid || 0,
        media_mid: item.file?.media_mid || item.media_mid || item.mid || '',
        songName: item.name || item.title || item.songname || '',
        singerName: singer,
        albumName: item.album?.name || item.albumname || item.title || '',
        albummid,
        cover: albummid ? `https://y.gtimg.cn/music/photo_new/T002R300x300M000${albummid}.jpg` : (item.album?.cover || ''),
        duration,
        interval,
        payplay: item.pay?.pay_play ?? item.payplay,
        raw: item,
    };
}
// ──────────── 每日推荐 / 收藏（走 API 专用端点，替代 /cgi 裸透传） ────────────
/** 通用：把 API 返回的 { list, title, desc } 转成插件侧 { songs, title, desc } */
function dissPayload(body) {
    const d = body?.data || {};
    const list = Array.isArray(d.list) ? d.list : [];
    return {
        songs: list.map((item, idx) => normalizeSearchItem(item, idx)).filter(Boolean),
        title: d.title || '',
        desc: d.desc || '',
    };
}
export async function dailyRecommend({ songBegin = 0, songNum = 30, userKey = '' } = {}) {
    const body = await request('/recommend/daily', { songBegin, num: songNum }, 'get', userKey);
    return dissPayload(body);
}
export async function userFavorites({ songBegin = 0, songNum = 30, userKey = '' } = {}) {
    const body = await request('/user/liked', { songBegin, num: songNum }, 'get', userKey);
    return dissPayload(body);
}
// ──────────── MV 浏览 / 搜索（API 新增端点） ────────────
/** 规范化 MV 对象：兼容 /mv/tag（vid/mvtitle/singer_name/picurl）与 /search t=12（v_id/mv_name/mv_pic_url/play_count）两组字段 */
function normalizeMvItem(item, idx = 0) {
    if (!item || typeof item !== 'object')
        return null;
    const vid = item.vid || item.v_id || '';
    const title = item.mv_name || item.mvname || item.name || item.mvtitle || item.title || item.songname || '';
    if (!vid && !title)
        return null;
    const singer = Array.isArray(item.singer)
        ? item.singer.map((s) => s.name || s.title).filter(Boolean).join(' / ')
        : item.singer_name || item.singername || item.singer || '';
    return {
        index: idx + 1,
        vid,
        mvtitle: title,
        name: title,
        singerName: singer,
        cover: item.mv_pic_url || item.pic || item.picurl || item.cover || '',
        pubdate: item.publish_date || item.pubdate || item.pub_date || item.publictime || '',
        listennum: Number(item.play_count || item.listennum || item.listenNum || item.playcnt || item.cnt || 0),
        duration: Number(item.duration || item.durationSec || item.mv_duration || 0), // 秒
        raw: item,
    };
}
export async function mvCategory(userKey = '') {
    const body = await request('/mv/category', {}, 'get', userKey);
    const d = body?.data || {};
    return { area: d.area || [], version: d.version || [], list: d.list || [] };
}
export async function mvByTag(tagId, { pageNo = 1, pageSize = 20, userKey = '' } = {}) {
    const body = await request('/mv/tag', { tagId, pageNo, pageSize }, 'get', userKey);
    const raw = body?.data?.list || body?.data?.mvlist || [];
    return { list: raw.map(normalizeMvItem).filter(Boolean), total: body?.data?.total || 0 };
}
/** 搜索 MV（/search t=12） */
export async function searchMv(keyword, { pageNo = 1, pageSize = 10, userKey = '' } = {}) {
    const body = await request('/search', { key: keyword, t: 12, pageNo, pageSize }, 'get', userKey);
    return (body?.data?.list || []).map(normalizeMvItem).filter(Boolean);
}
/** 取 MV 视频流 URL（/mv/url 返回 mp4 变体数组），失败返回空串 */
export async function mvUrl(vid, userKey = '') {
    if (!vid)
        return '';
    const body = await request('/mv/url', { id: vid }, 'get', userKey);
    const d = body?.data;
    const mp4s = Array.isArray(d?.mp4) ? d.mp4 : [];
    // 仅取 code=0（可用）条目；倒序优先取体积小的（filetype 大 = 码率低），提高机器人发送成功率
    const usable = mp4s.filter((m) => m && typeof m === 'object' && Number(m.code) === 0);
    let src = '';
    for (const m of usable.reverse()) {
        src =
            (Array.isArray(m.freeflow_url) && m.freeflow_url.find((u) => typeof u === 'string' && u.trim())) ||
                (Array.isArray(m.comm_url) && m.comm_url.find((u) => typeof u === 'string' && u.trim())) || '';
        if (src)
            break;
        const base = (Array.isArray(m.url) && m.url.find((u) => typeof u === 'string' && u.trim())) || '';
        if (base && m.urlPath) {
            src = `${base.replace(/\/+$/, '')}${String(m.urlPath).startsWith('/') ? m.urlPath : `/${m.urlPath}`}`;
            break;
        }
        if (base && base.length > 10) {
            src = base;
            break;
        }
    }
    const url = String(src || '').trim();
    return url ? url.replace(/^http:\/\//, 'https://') : '';
}
// ──────────── 新歌速递 ────────────
export async function newSongs(type = 5, { num = 20, userKey = '' } = {}) {
    const body = await request('/song/new', { type, num }, 'get', userKey);
    const list = body?.data?.list || [];
    return list.map((item, idx) => normalizeSearchItem(item, idx)).filter(Boolean);
}
// ──────────── 批量详情 ────────────
export async function songInfoBatch(ids = [], { userKey = '' } = {}) {
    if (!ids.length)
        return [];
    const body = await request('/song/info', { ids: ids.join(',') }, 'get', userKey);
    return (body?.data?.list || [])
        .map((item, idx) => {
        const n = normalizeSearchItem(item, idx) || {};
        n.mvVid = item?.mv?.vid || ''; // track_info.mv.vid，供列表卡打 🎬 徽标
        return n;
    })
        .filter(Boolean);
}
// ──────────── 账号写操作（qqmusic-api-enhanced 2026-10 新增 24 个写接口） ────────────
//
// 纪律：
//   · 每个写接口都**带 confirm=1**（API 侧 needConfirm 的硬门槛，少一个直接被打回）
//   · 全部按**请求者本人**取账号槽位（asUser: true）—— 写操作绝不能被「一律走主人账号」
//     顶成主人的账号，否则群友一顿操作全写进主人的账号。
//   · 返回值统一透传 API 的 data，失败交给 request() 抛 err（含 errMsg / code）。
//   · 歌单/歌曲参数用 API 认的 `songId:songType` 串，多个用英文逗号。
/** 写操作统一走这里：强制 confirm=1 + asUser + post */
function write(body, userKey = '') {
    return request(body.path, { ...body.params, confirm: 1 }, 'post', userKey, { asUser: true });
}
/** 歌单：新建（POST /songlist/create） */
export async function songlistCreate(name, userKey = '') {
    return write({ path: '/songlist/create', params: { name } }, userKey);
}
/** 歌单：删除（POST /songlist/delete，dirId 必填） */
export async function songlistDelete(dirId, userKey = '') {
    return write({ path: '/songlist/delete', params: { dirId } }, userKey);
}
/**
 * 歌单：加歌 / 删歌（POST /songlist/addSongs | /delSongs）
 * @param {Array<string>|string} songs `songId:songType` 数组或已经拼好的串
 */
export async function songlistAddSongs(dirId, songs, { tid = 0, userKey = '' } = {}) {
    return write({ path: '/songlist/addSongs', params: { dirId, songs: joinSongs(songs), tid } }, userKey);
}
export async function songlistDelSongs(dirId, songs, { tid = 0, userKey = '' } = {}) {
    return write({ path: '/songlist/delSongs', params: { dirId, songs: joinSongs(songs), tid } }, userKey);
}
/** 「我喜欢」收藏 / 取消（POST /songlist/like | /unlike，API 内部固定 dirId=201） */
export async function songlistLike(songs, userKey = '') {
    return write({ path: '/songlist/like', params: { songs: joinSongs(songs) } }, userKey);
}
export async function songlistUnlike(songs, userKey = '') {
    return write({ path: '/songlist/unlike', params: { songs: joinSongs(songs) } }, userKey);
}
/** 外部歌单收藏 / 取消收藏（POST /user/favSonglistWrite | /unfavSonglistWrite） */
export async function userFavSonglistWrite(playlistIds, userKey = '') {
    return write({ path: '/user/favSonglistWrite', params: { playlistId: joinIds(playlistIds) } }, userKey);
}
export async function userUnfavSonglistWrite(playlistIds, userKey = '') {
    return write({ path: '/user/unfavSonglistWrite', params: { playlistId: joinIds(playlistIds) } }, userKey);
}
/** 专辑收藏 / 取消收藏（POST /user/favAlbumWrite | /unfavAlbumWrite） */
export async function userFavAlbumWrite(albumIds, userKey = '') {
    return write({ path: '/user/favAlbumWrite', params: { albumId: joinIds(albumIds) } }, userKey);
}
export async function userUnfavAlbumWrite(albumIds, userKey = '') {
    return write({ path: '/user/unfavAlbumWrite', params: { albumId: joinIds(albumIds) } }, userKey);
}
/**
 * 不喜欢：添加 / 取消 / 清空（POST /user/addDislike | /cancelDislike | /cancelAllDislike）
 * @param {1|2|3} type 1=歌曲 2=歌手 3=风格
 */
export async function userAddDislike(type, values, userKey = '') {
    return write({ path: '/user/addDislike', params: { type, values: joinIds(values) } }, userKey);
}
export async function userCancelDislike(type, values, userKey = '') {
    return write({ path: '/user/cancelDislike', params: { type, values: joinIds(values) } }, userKey);
}
export async function userCancelAllDislike(userKey = '') {
    return write({ path: '/user/cancelAllDislike', params: {} }, userKey);
}
/** 评论：发布 / 删除（POST /comment/add | /comment/delete） */
export async function commentAdd(id, content, { biztype = 1, replyCmId = '', bizSubType = '', userKey = '' } = {}) {
    const params = { id, content, biztype };
    if (replyCmId)
        params.replyCmId = replyCmId;
    if (bizSubType !== '' && bizSubType != null)
        params.bizSubType = bizSubType;
    return write({ path: '/comment/add', params }, userKey);
}
export async function commentDelete(cmId, userKey = '') {
    return write({ path: '/comment/delete', params: { cmId } }, userKey);
}
/** 音响力（好友听歌榜）：点赞 / 取消点赞 / 隐私（POST /soundpower/like | /privacy） */
export async function soundpowerLike(uin, { cancel = false, userKey = '' } = {}) {
    const params = { uin };
    if (cancel)
        params.cancel = 1;
    return write({ path: '/soundpower/like', params }, userKey);
}
export async function soundpowerPrivacy(status, userKey = '') {
    return write({ path: '/soundpower/privacy', params: { status } }, userKey);
}
/** 私信：发送（POST /privatemessage/send，starSend=1 走明星超级私信） */
export async function privateMsgSend(userId, msgType, text, { sessionId = '', starSend = 0, userKey = '' } = {}) {
    const params = { userId, msgType, userInput: text };
    if (sessionId)
        params.sessionId = sessionId;
    if (starSend)
        params.starSend = 1;
    return write({ path: '/privatemessage/send', params }, userKey);
}
export async function privateMsgDeleteSession(sessionId, userKey = '') {
    return write({ path: '/privatemessage/deleteSession', params: { sessionId } }, userKey);
}
export async function privateMsgDeleteMessage(sessionId, msgId, userKey = '') {
    return write({ path: '/privatemessage/deleteMessage', params: { sessionId, msgId } }, userKey);
}
export async function privateMsgClearSession(sessionId, userKey = '') {
    return write({ path: '/privatemessage/clearSession', params: { sessionId } }, userKey);
}
export async function privateMsgSetConfig(configType, configValue, userKey = '') {
    return write({ path: '/privatemessage/setConfig', params: { configType, configValue } }, userKey);
}
export async function privateMsgMarkAllRead(encryptUin, { cmdFlag = 1, userKey = '' } = {}) {
    return write({ path: '/privatemessage/markAllRead', params: { encryptUin, cmdFlag } }, userKey);
}
export async function privateMsgCardAction(targetUserId, msgType, msgId, { value = 1, userKey = '' } = {}) {
    return write({ path: '/privatemessage/cardAction', params: { targetUserId, msgType, msgId, value } }, userKey);
}
/** `songId:songType` 数组/串 → API 认的逗号串 */
function joinSongs(songs) {
    const list = Array.isArray(songs) ? songs : String(songs ?? '').split(',');
    return list.map((s) => String(s).trim()).filter(Boolean).join(',');
}
function joinIds(ids) {
    const list = Array.isArray(ids) ? ids : String(ids ?? '').split(',');
    return list.map((s) => String(s).trim()).filter(Boolean).join(',');
}
export default {
    searchSongs,
    searchPlatformSongs,
    searchMultiSongs,
    songDetail,
    songUrl,
    songUrlBest,
    lyric,
    hotKeys,
    parseQQMusicIds,
    parseQQMusicCard,
    coverUrl,
    request,
    pullLoginMeta,
    refreshLogin,
    topCategory,
    topDetail,
    recommendHot,
    searchSingers,
    searchAlbums,
    searchSonglists,
    singerSongs,
    singerDesc,
    albumSongs,
    songlistDetail,
    comment,
    parseQQMusicExtendedIds,
    recommendFeed,
    personalRadio,
    dailyRecommend,
    userFavorites,
    // 新增端点 wrapper
    mvCategory,
    mvByTag,
    mvUrl,
    searchMv,
    newSongs,
    songInfoBatch,
};
//# sourceMappingURL=api.js.map