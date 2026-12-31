import fs from 'node:fs';
import path from 'node:path';
import { pluginPath } from './path.js';
/**
 * 帮助卡数据（按发送者身份动态渲染）
 *
 * 主人（e.isMaster）可见全部：登录/登出等 master 指令 + 「主人管理」整段；
 * 其他人只看到全员可用的条目，标了 master 的条目与整段直接不渲染，
 * 顶部「指令能力」数字也随之按实际渲染的条目数变化。
 */
import Config from '../components/Config.js';
import { apiHintFor } from './privacy.js';
// 版本徽标走 displayVersion：解锁显示 2.0 专属版，未解锁与 2.0 之前逐字一致
import { displayVersion } from './update.js';
import { logoUrl } from './path.js';
import { qualityView } from './source-quality.js';
import { enabledPlatforms } from './v2.js';
// 凭据通道（能扫码 / 只能粘贴）的事实来自注册表 —— 帮助卡里不许再手抄一份平台名单
import { platformCanQrLogin, platformCanOauthLogin, platformCanCookie, platformQrOf, platformCookieOf, platformOauthOf, platformAuthTag } from './platforms.js';
import { QUALITY_LABEL } from './quality.js';
import { LISTENING_TIP } from './listening.js';
/** 全部帮助条目；master: true = 仅主人渲染（与 rule 的 permission: 'master' 对应） */
const HELP_CATALOG = JSON.parse(fs.readFileSync(path.join(pluginPath, 'help_catalog.json'), 'utf8'));
const SECTIONS = HELP_CATALOG.sections;
/** 按身份筛出可见的段与条目（老帮助卡与 2.0 帮助卡**共用**，避免两处各筛一遍走样） */
function visibleSections(isMaster, base = SECTIONS) {
    return base
        .filter((s) => (isMaster || !s.master) && (!s.frameworks || s.frameworks.includes('node')))
        .map(({ master, items, ...section }) => ({
        ...section,
        items: items
            .filter((it) => (isMaster || !it.master) && (!it.frameworks || it.frameworks.includes('node')))
            .map(({ master: _m, ...item }) => item), // 不把内部标记带进模板
    }))
        .filter((s) => s.items.length > 0);
}
/** 主卡只列常用操作和分类入口；完整文案由各分类卡复用。 */
const HELP_CATEGORIES = HELP_CATALOG.categories;
// 已有专用处理器：刷歌、账号、演出；这里仅注册其余分类，避免同一条命令重复回复。
export const RE_CATEGORY_HELP = /^#?(?:[qQ]{2}[mM]|[qQ]{2}音乐)\s*(点歌|发现|平台|登录|解析|订阅|统计|一起听|管理)帮助$/i;
function primarySections(isMaster) {
    const available = HELP_CATEGORIES.filter(c => (!c.master || isMaster) && ['发现', '平台', '自建', 'AI'].includes(c.key));
    const sections = [{ title: '常用命令', items: visibleSections(isMaster).find(s => s.title === '点歌播放').items.slice(0, 4).map(i => ({ ...i, desc: '' })) },
        { title: '更多功能', items: available.map(c => ({ name: c.key, desc: '', example: '#qqm' + c.key + '帮助' })) }];
    if (isMaster)
        sections.push({ title: '主人', items: [{ name: '管理', desc: '', example: '#qqm管理帮助' }] });
    return sections;
}
export function formatHelpCardText(data) {
    return ['【' + (data.title || 'QQ音乐插件帮助') + '】', ...data.sections.flatMap(s => ['— ' + s.title + ' —', ...s.items.map(i => i.name + '：' + i.example + '\n' + i.desc)]), data.tip].filter(Boolean).join('\n\n');
}
export function buildCategoryHelpCardData(e, key) {
    const category = HELP_CATEGORIES.find(c => c.key === key);
    if (!category)
        return null;
    const base = buildHelpCardData(e);
    const all = ['平台', '登录'].includes(key) ? buildGuideCardData(e, { full: true }).sections : visibleSections(e?.isMaster === true);
    let sections = category.master && !e?.isMaster ? [] : all.filter(s => category.titles.includes(s.title));
    if (category.include || category.exclude)
        sections = sections.map(s => ({ ...s, items: s.items.filter(i => (!category.include || new RegExp(category.include).test(i.name)) && (!category.exclude || !new RegExp(category.exclude).test(i.name))) })).filter(s => s.items.length);
    if (key === '统计')
        sections = sections.map(s => ({ ...s, title: '统计与进度', items: s.items.filter(i => /统计|听歌榜|勋章/.test(i.name)) }));
    if (key === '一起听')
        sections = sections.map(s => ({ ...s, title: '一起听', items: s.items.filter(i => /一起听/.test(i.name)) }));
    return { ...base, title: key === '刷歌' ? '刷歌帮助' : category.name + '帮助', detail: true, subtitle: category.desc, sections,
        statCommands: String(sections.reduce((n, s) => n + s.items.length, 0)),
        tip: key === '刷歌' ? LISTENING_TIP : '返回主菜单：#qqm帮助；这里只显示当前身份可用的命令。',
    };
}
/**
 * @param {object} [e] 消息事件；e.isMaster 为真时渲染主人相关条目
 */
export function buildHelpCardData(e, { full = false } = {}) {
    const cfg = Config.getConfig('qqmusic') || {};
    const quality = (cfg.quality || 'flac').toUpperCase();
    const songOn = cfg.enableSongRequest !== false;
    const resolveOn = cfg.enableResolve !== false;
    const isMaster = e?.isMaster === true;
    const sections = full ? visibleSections(isMaster) : primarySections(isMaster);
    const cmdCount = sections.reduce((n, s) => n + s.items.length, 0);
    return {
        title: 'QQ音乐帮助',
        subtitle: '常用功能 · 分类帮助',
        version: displayVersion(cfg),
        logo: logoUrl,
        statCommands: `${cmdCount}+`,
        statQuality: quality,
        statMode: songOn && resolveOn ? '全开' : songOn ? '点歌' : resolveOn ? '解析' : '待机',
        apiHint: apiHintFor(),
        isMaster,
        tip: '列表优先展示本地曲库和主音源结果，勾选补全音源会在结果不足时补齐。发送 #qqm分类帮助 查看用法；主人可在锅巴 / WebUI 关闭本地曲库。',
        sections,
    };
}
/**
 * 2.0 帮助卡数据（**只在解锁时用**，见 apps/song.js 的 help）
 *
 * 与老卡的差别：
 *   · 第一段是**动态的多平台清单**（当前开着哪几家、各自的命令与免登录档位）
 *   · 头部统计换成"平台数 / 最高音质 / 运行模式"，让一眼看出 2.0 在跑
 *   · 默认只放主要功能和分类入口；full=true 保留完整分组清单
 */
export function buildGuideCardData(e, { currentSource = '', full = false } = {}) {
    const cfg = Config.getConfig('qqmusic') || {};
    const isMaster = e?.isMaster === true;
    const plats = enabledPlatforms(cfg);
    // 凭据通道：这家能扫码吗、只能粘贴吗 —— 全按注册表算（别再手抄"网易云/酷狗/汽水"）
    const qrPlats = plats.filter((p) => platformCanQrLogin(p.id));
    const oauthPlats = plats.filter((p) => platformCanOauthLogin(p.id));
    const ckPlats = plats.filter((p) => platformCanCookie(p.id));
    // "自动" 别再 toUpperCase 成 "AUTO"（用户看到的应该是一个看得懂的档位）
    const q = String(cfg.quality || 'auto').toLowerCase();
    const quality = q === 'auto' || !q ? '自动' : QUALITY_LABEL[q] || q.toUpperCase();
    const songOn = cfg.enableSongRequest !== false;
    const resolveOn = cfg.enableResolve !== false;
    const multiPlatform = {
        title: '多平台音源',
        tag: plats.length ? `${plats.length} 家` : '未启用',
        /**
         * classic/apple 主题的 2.0 帮助卡把这一段渲染成**彩色平台条**
         * （label + 品牌色 + 档位 + 凭据小标）
         *
         * `authTag` 回答的正是用户会问的那句"哪几家能扫码、哪几家不行"——
         * 值是 `platformAuthTag()` 算出来的（可扫码 / 仅粘贴 / 免凭据），
         * 别再在模板或文案里手抄平台名单（抄一次漏一次，kugou 就漏过）。
         */
        platforms: plats.map((p) => ({
            id: p.id,
            label: p.label,
            color: p.color,
            quality: qualityView(cfg, p.id).current,
            ...platformAuthTag(p.id),
        })),
        items: plats.length
            ? [
                { name: '跨平台补歌', desc: 'QQ 结果尾部自动追加这些平台的可播曲（哪几家参与由 Karin WebUI 决定）', example: '#qqm点歌 关键词' },
                ...plats.map((p) => ({
                    name: `${p.label} 点歌 / 播放`,
                    desc: `只在 ${p.label} 里搜（偏好 ${qualityView(cfg, p.id).current}）`,
                    // 给**最短写法**：动词可以省（平台名 + 空格 + 关键词）
                    example: `#qqm${p.short || p.label} 关键词`,
                })),
                { name: '全局音源', desc: '仅主人切换，全部群私聊共用；支持简称 b / wyy / kg / qs / ss', example: '#qqm源 b' },
                { name: '平台音质', desc: '主人设置；不写平台则修改全局音源的偏好', example: '#qqm网易音质 无损' },
                { name: '平台清单', desc: '列出现在开着的平台与最短写法', example: '#qqm平台' },
                { name: '平台登录状态', desc: '各家配没配、什么来源、下一步该做什么（一张卡看全）', example: '#qqm平台状态' },
            ]
            : [
                { name: '没有开启外部平台', desc: 'Karin WebUI → 音源平台 里打开后，这一段会列出各自的命令', example: '#qqm点歌 关键词' },
            ],
    };
    /**
     * 凭据通道**必须自己成段**，不能塞进「多平台音源」那段的 items 里 ——
     * 第 0 段在所有主题里都被当成"平台彩条"渲染（classic/apple/星云/多平台 都是
     * `{{if index === 0}}` 走平台清单、`{{else}}` 才渲染 items），塞进去等于**四个主题全看不见**：
     * 最难的那一步（配凭据）恰恰在帮助卡上隐身。
     *
     * 两条通道：能扫的列扫码，能粘贴的列粘贴（两种都有的平台两条都出现）。
     * 扫码限主人（rule 上就是 permission: master），所以条目标 master 只给主人看；
     * 粘贴反过来 —— 它必须**私聊**发，成员也能配自己那份。
     */
    const credentialItems = [
        ...(qrPlats.length
            ? [
                {
                    name: '扫码登录（主人）',
                    master: true,
                    desc: `用手机 App 扫，凭据按你的槽位存（想让全站共用 → 开「一律走主人账号」）。支持：${qrPlats.map((p) => p.label).join(' / ')}`,
                    example: platformQrOf(qrPlats[0].id).command,
                },
            ]
            : []),
        ...(oauthPlats.length
            ? [
                {
                    name: '浏览器授权登录（私聊）',
                    desc: `没有扫码直登，走浏览器授权（支持 Google/Facebook 账号、长期免登）。支持：${oauthPlats.map((p) => p.label).join(' / ')}`,
                    example: platformOauthOf(oauthPlats[0].id).command,
                },
            ]
            : []),
        ...(ckPlats.length
            ? [
                {
                    name: '粘贴 cookie（私聊）',
                    desc: `不能扫码、或扫码被上游风控挡住时走这条（凭据按人存，只对你自己生效）。支持：${ckPlats.map((p) => p.label).join(' / ')}`,
                    example: `${platformCookieOf(ckPlats[0].id).command} <cookie>`,
                },
            ]
            : []),
    ];
    const credentialSection = {
        title: '平台凭据',
        // tag 由注册表计数拼：几家的凭据是"扫出来的"、几家只能"粘"
        tag: [qrPlats.length ? `${qrPlats.length} 家可扫` : '', oauthPlats.length ? `${oauthPlats.length} 家可授权` : '', ckPlats.length ? `${ckPlats.length} 家可粘` : '']
            .filter(Boolean)
            .join(' / '),
        /**
         * 这一段在**两列网格**的主题（apple）里横跨整行渲染。
         *
         * 原因是这段的 desc 和其它段不是一个量级：别段是"按关键词搜索并展示列表"这种**短语**，
         * 这两条却是**成句的操作说明**（凭据存哪、怎么全站共用、谁能看见）。
         * 半列只有 269px、一行连 12 个字都放不下，截断掉就正好把最关键的半句藏了
         * （2026-09-30 用户截图："帮助渲染不全"）。
         * 标记只对用网格的主题有意义；classic / 星云 / 多平台的条目本来就一行一条，无影响。
         */
        wide: true,
        items: credentialItems,
    };
    // 两段自定义段（多平台 / 平台凭据）也过一遍同一套身份过滤：以前第一段是直接塞进
    // sections 的，一旦给里面的条目标 master（扫码就是主人专属），标记会漏给成员。
    // 过完滤再丢掉空段 —— 成员看不到扫码那条时，"平台凭据"整段可能只剩粘贴一条（或彻底为空）
    const sections = [
        ...visibleSections(isMaster, [multiPlatform]),
        ...(full ? [...visibleSections(isMaster, [credentialSection]), ...visibleSections(isMaster)] : primarySections(isMaster)),
    ];
    const cmdCount = sections.reduce((n, s) => n + s.items.length, 0);
    return {
        version: displayVersion(cfg),
        logo: logoUrl,
        title: 'QQ音乐帮助',
        subtitle: plats.length ? `${plats.length} 家音源 · 点歌 / 解析 / 卡片` : '点歌 / 解析 / 卡片',
        /**
         * 音源清单（「多平台」主题的帮助卡"一行一个平台"用它）
         * ⚠️ 与 `sections[0].platforms` 是同一份数据的两种形状：老主题（classic/apple）
         * 吃的是 sections 里的那个数组，这里单独给一份带 needsCredential/short 的，
         * 免得为了新主题去改老模板的取值路径。
         */
        sources: plats.map((p) => ({
            id: p.id,
            label: p.label,
            short: p.short || p.label,
            color: p.color,
            quality: qualityView(cfg, p.id).current,
            needsCredential: p.needsCredential === true,
            // 凭据小标（可扫码 / 仅粘贴 / 免凭据）—— 与上面 platforms[] 同一份事实
            ...platformAuthTag(p.id),
        })),
        statPlatformsTotal: String(plats.length + 1), // 含 QQ 本体（老模板的 statPlatforms 仍是"外源家数"）
        platformsText: plats.length ? `${plats.length} 家` : '未启用',
        currentSource,
        /**
         * 是否展开全部条目
         *   false（默认）：主要功能 + 分类帮助目录，每组不超过 6 个入口。
         *   true（`#qqm帮助 全部`）：完整清单，给需要"查手册"的人。
         */
        full: full === true,
        statCommands: `${cmdCount}+`,
        statQuality: quality,
        statPlatforms: String(plats.length),
        statMode: songOn && resolveOn ? '全开' : songOn ? '点歌' : resolveOn ? '解析' : '待机',
        apiHint: apiHintFor(),
        isMaster,
        tip: '外源曲免登录可直接播（档位看标签）；QQ 音乐付费曲仍需主人扫码登录。',
        sections,
    };
}
/**
 * 账号写操作专用卡片。
 *
 * 复用 2.0 guide 模板（四套主题都已具备），只把第一段从"多平台音源"切换成
 * "账号操作"：模板靠 `kind === 'manage'` 跳过平台彩条与统计栏。
 *
 * 为什么不新增一个 card 名：`qqmusic-guide` 的 data 形状本来就是
 * `sections[] / items[]`，账号操作正好是同一类内容；复用可以少维护 4 份模板。
 */
export function buildManageCardData(e = null) {
    const base = buildGuideCardData(e, { full: true });
    const accountSection = visibleSections(e?.isMaster === true).find((s) => s.title === '账号操作');
    return {
        ...base,
        kind: 'manage',
        title: '账号操作',
        subtitle: '24 个接口 · 末尾带「确认」才执行',
        sources: [],
        sections: accountSection ? [accountSection] : [],
        tip: '仅主人可用；按主人账号执行。未带「确认」时只回用法，不会调用 API。这些操作会真实改动 QQ 音乐账号数据，请确认后再发。',
    };
}
/**
 * 2.0 帮助的纯文本兜底（渲染失败时用）
 *
 * ⚠️ 只在解锁后才会被调用 —— 未解锁走的是老的那段文本，别把两段混起来。
 */
export function formatGuideText(e) {
    return formatHelpCardText(buildGuideCardData(e)) + '\n当前默认音源：#qqm源；切换全局源仅主人可用。';
}
/** Shared help template, filtered to this task's commands. */
export function buildListeningHelpCardData(e) {
    return buildCategoryHelpCardData(e, '刷歌');
}
//# sourceMappingURL=help-card.js.map