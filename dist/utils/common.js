import { detectAdapter } from './adapter.js';
/**
 * 插件公共小工具：配置、命令识别、卡片「图失败→文本」回退
 */
import Config from '../components/Config.js';
import { logWarn } from './log.js';
import { formatSongList } from './format.js';
// QQ 官方命令按钮。多维键盘最多五行、每行五个，保留一行导航。
export async function replyWithButtons(e, message, count = 0, recommend = false) {
    if (!message || e.qqmusicMcpCapture || e.qqmusicMcpFallback || detectAdapter(e).kind !== 'qqbot') {
        return e.reply(message);
    }
    const prefix = getCfg().defaultPickSong === true ? '#' : '#qqm';
    const button = (text, command) => ({ text, data: prefix + command, enter: true, style: 1 });
    const rows = [];
    for (let i = 0; i < Math.min(count, 20); i += 5) {
        rows.push(Array.from({ length: Math.min(5, count - i) }, (_, j) => {
            const n = i + j + 1;
            return recommend ? button('歌单' + n, '推荐听' + n) : button('听' + n, '听' + n);
        }));
    }
    rows.push(['热搜', '新歌', '排行榜', '推荐', count ? '帮助' : '点歌帮助'].map(label => button(label, label)));
    const keyboard = { type: 'keyboard', rows };
    try {
        const result = await e.reply([...(Array.isArray(message) ? message : [message]), keyboard]);
        if (result !== false)
            return result;
    }
    catch {
        logWarn('QQBot 按钮发送失败，回退原消息');
    }
    return e.reply(message);
}
/**
 * 点歌后的「音质」键盘：点一下就用该档重播这首歌。
 *
 * 按钮命令是 `#qqm听N <value>`（`#听N` 也行）；只列 `available !== false` 的档位
 * （`/song/quality` 的元数据结论），`auto` 不是具体档位不放按钮。
 * 非 QQBot 适配器没有官方按钮：静默跳过（文字用户可自己发 `#qqm听N 母带`）。
 */
export async function replyQualityButtons(e, { n, options = [], current = '' } = {}) {
    if (!n || e.qqmusicMcpCapture || e.qqmusicMcpFallback || detectAdapter(e).kind !== 'qqbot')
        return false;
    const SHORT = {
        atmos_master: '母带4.0', master: '母带', atmos: '全景声', hires: 'Hi-Res',
        flac: '无损', ape: 'APE', '320': '320K', m4a: 'M4A', '128': '128K',
    };
    const list = (Array.isArray(options) ? options : [])
        .filter((o) => o && o.value && o.value !== 'auto' && o.available !== false)
        .slice(0, 10);
    if (!list.length)
        return false;
    const prefix = getCfg().defaultPickSong === true ? '#' : '#qqm';
    const buttons = list.map((o) => ({
        text: (String(o.value) === String(current) ? '✓' : '') + (SHORT[o.value] || String(o.label || o.value).slice(0, 8)),
        data: `${prefix}听${n} ${o.value}`,
        enter: true,
        style: 1,
    }));
    const rows = [];
    for (let i = 0; i < buttons.length; i += 5)
        rows.push(buttons.slice(i, i + 5));
    try {
        const result = await e.reply(['换音质重听（点下面按钮）：', { type: 'keyboard', rows }]);
        return result !== false;
    }
    catch {
        logWarn('音质按钮发送失败');
        return false;
    }
}
export function getCfg() {
    return Config.getConfig('qqmusic') || {};
}
/** 点歌/登录/管理等指令，解析模块应放行 */
export function isPluginCommandMsg(msg = '') {
    // #qms / #QMS 与 #QQ状态 也是本插件命令，但都不满足 `m\b`（后面跟的是字母/中文边界不同），
    // 必须单独列出来 —— 漏掉的话解析守卫会把它们当普通消息去抽链接
    return /^#?(qq|QQ)m\b|^#?(qq|QQ)音乐|^#?(qq|QQ)状态$|^#?(qms|QMS)$|^#听\s*[1-9]|^#qm帮助/i.test(String(msg || '').trim());
}
/**
 * 优先渲染图片卡；失败则 formatText / 自定义 onFallback
 * @returns {Promise<boolean>} 是否已成功回复（图或文）
 */
export async function replyCardOrText(e, { render, data, formatText, onFallback, buttonCount = null, recommend = false, tag = '卡片' }) {
    const reply = msg => buttonCount == null ? e.reply(msg) : replyWithButtons(e, msg, buttonCount, recommend);
    if (typeof e?.qqmusicMcpCapture === 'function' && typeof formatText === 'function') {
        try {
            e.qqmusicMcpCapture(formatText(data));
        }
        catch { /* capture must not break delivery */ }
    }
    else if (typeof e?.qqmusicMcpFallback === 'function' && typeof onFallback === 'function') {
        try {
            await e.qqmusicMcpFallback(onFallback);
        }
        catch { /* capture must not break delivery */ }
    }
    try {
        if (typeof render === 'function' && data) {
            const img = await render(e, data);
            if (img) {
                await reply(img);
                return true;
            }
        }
    }
    catch (err) {
        logWarn(`${tag}渲染失败，回退文本: ${err.message}`);
    }
    try {
        if (typeof formatText === 'function' && data) {
            await reply(formatText(data));
            return true;
        }
        if (typeof onFallback === 'function') {
            await onFallback();
            return true;
        }
    }
    catch (err) {
        logWarn(`${tag}文本回退失败: ${err.message}`);
    }
    return false;
}
/**
 * 列表卡（歌手 / 专辑 / 歌单 / 排行 / 新歌 / 点歌结果）的统一出口
 *
 * 收在这里的原因：这段「动态 import 卡片数据 + 渲染 → replyCardOrText → 文本兜底」
 * 原本在 6 个命令里各抄了一遍，差量只有标题、卡片选项和兜底文案。
 *
 * ⚠️ 卡片模块必须**动态 import**：utils/card-data.js 与 utils/render.js 会把
 *    art-template / Puppeteer 一并拉起来，不能在插件启动时就加载。
 * ⚠️ 热搜卡（buildHotCardData/renderHotCard）与评论卡（buildCommentCardData/
 *    renderCommentCard）虽然同样挂在 `renderListCard !== false` 闸门后面，
 *    但用的**不是**列表卡 —— 别顺手收进来。
 *
 * @param {object} e 消息事件
 * @param {{title: string, list: Array, options?: object, formatText?: Function, tag?: string}} args
 *   title 同时用作卡片标题与默认文本标题；options 透传给 buildListCardData
 * @returns {Promise<boolean>} 是否已回复（图或文）
 */
export async function replyListCardOrText(e, { title, list, options = {}, formatText, tag = '列表卡片' } = {}) {
    const { buildListCardData } = await import('./card-data.js');
    const { renderListCard } = await import('./render.js');
    return replyCardOrText(e, {
        render: renderListCard,
        buttonCount: list.length,
        data: buildListCardData(title, list, options),
        formatText: formatText || (() => formatSongList(list, title)),
        tag,
    });
}
//# sourceMappingURL=common.js.map