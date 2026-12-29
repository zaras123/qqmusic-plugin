/**
 * Karin WebUI 配置 Schema
 *
 * 2026-09-23 重构：以前所有字段平铺在一页（30+ 项，找一项要往下滚半天）。
 * 现在用 `SOFT_GROUP_BEGIN`（与 R 插件的做法一致）分成**三大组**：
 *   ① 基础设置 / ② 界面与外观 / ③ 发送与下载
 * ⚠️ 分得太细反而更难找 —— 第一版拆了 7 组（接口、开关、音质、点歌、一起听…），
 *    用户反馈"太细了"，于是合并成上面三个。（分组粒度：能一眼扫完一屏为准。）
 * **字段本身一个没少、名字一个没改** —— 老用户打开后语义完全相同。
 *
 * 另有一个**隐藏分组**：`？？？`。它是 2.0 总开关，关着时：
 *   · 这里看不到任何平台相关分组（与老版本界面一致）
 *   · 机器人那边多平台命令不响应、帮助卡还是老那张（见 utils/v2.js）
 * 打开后平台分组才会出现，且**立刻生效**（schema 与判定都是现读配置，不用重启）。
 */
import Config from '../components/Config.js';
import { pullLoginMeta, normalizeApiBase, request } from '../utils/api.js';
import { QQMUSIC_QUALITY_LIST } from '../utils/quality.js';
import { resolvePublicAccount } from '../utils/account.js';
import { listThemeIds, loadManifest, darkPrefOf, imageFormatOf, cardOutputModeOf } from '../utils/theme.js';
import { PLATFORMS, VISIBLE_PLATFORMS, platformHasQualityChoice, platformQualities, platformAuthOf, platformCanQrLogin, platformCanCookie, platformQrOf, platformCookieOf, } from '../utils/platforms.js';
import { V2_FIELD, isV2Unlocked, platformEnabled, platformQualityPref, platformFillEnabled } from '../utils/v2.js';
/** 分组小工具（R 插件同款：SOFT_GROUP_BEGIN 之后到下一个 BEGIN 之间归本组）；
 *  subtitle 同时用于 Karin WebUI 手风琴副标题 —— 留空框架会显示「手风琴默认副标题」。
 *  副标题保持 ≤20 字、短句，手机窄屏也能一行或两行完整显示。 */
const group = (label, subtitle = '') => ({ label, subtitle, component: 'SOFT_GROUP_BEGIN' });
/** 平台分组副标题：一行说清免登录档位与登录方式，适配手机窄屏 */
const platformSubtitle = (p) => {
    const bits = [`免登录 ${p.quality || '标准'}`];
    if (platformCanQrLogin(p.id))
        bits.push('可扫码');
    else if (platformCanCookie(p.id))
        bits.push('粘贴凭据');
    return bits.join(' · ');
};
/** 仅用于保存、但不显示成独立配置项的历史字段 */
const EXTRA_SAVED_KEYS = [
    'qqmusicLibraryGroupPick',
    'songRequestMaxList',
    'resolveLinks',
    'resolveCards',
    'lastLoginUin',
    'lastLoginNick',
    'lastLoginUserKey',
    'lastLoginAt',
    'lastHasRefresh',
];
/** 平台字段由注册表生成，展示、归一化和保存白名单共用同一份，避免新增字段时漏改。 */
const PLATFORM_PERSISTED_FIELDS = ['enabled', 'maxList', 'fill', 'quality'];
const PLATFORM_UI_FIELDS = [...PLATFORM_PERSISTED_FIELDS, 'ck', 'ckClear'];
function platformFieldKeys(fields = PLATFORM_PERSISTED_FIELDS) {
    return PLATFORMS.filter((p) => !p.own).flatMap((p) => fields.map((field) => `platforms.${p.id}.${field}`));
}
/**
 * Karin 的组件 key 会进入 React Hook Form 路径。
 * 配置字段里的点号（platforms.x.y）必须编码，否则 Form 会把它拆成嵌套对象，
 * Karin 的 getComponentResult 无法还原。
 */
export function schemaUiKey(schema, index) {
    if (!schema?.field)
        return `qqmusic-ui-${index}`;
    const encoded = encodeURIComponent(String(schema.field)).replace(/\./g, '%2E');
    return `qqmusic-field-${encoded}`;
}
function hasOwn(object, key) {
    return Object.prototype.hasOwnProperty.call(object, key);
}
/** 同时兼容扁平点号键与 YAML 里的嵌套对象 */
export function configPathValue(data, field) {
    if (!data || !field)
        return undefined;
    if (hasOwn(data, field))
        return data[field];
    let node = data;
    for (const part of String(field).split('.')) {
        if (!node || typeof node !== 'object' || !hasOwn(node, part))
            return undefined;
        node = node[part];
    }
    return node;
}
/**
 * 把 Karin WebUI 实际提交的数据还原成配置字段。
 *
 * Karin 1.18 的 accordion 保存结果是分组的数组，例如：
 *   { "qqmusic-settings": [{ "qqmusic-field-apiBase": "..." }, ...] }
 * 它既不是 YAML 本身，也不是扁平对象。这里递归展开数组/嵌套对象，
 * 并把 UI 安全 key 映射回 `platforms.netease.enabled` 这类真实字段。
 */
export function normalizeWebConfigData(data) {
    const schemas = buildSchemas();
    const aliasToField = new Map();
    for (const [index, schema] of schemas.entries()) {
        if (schema.field)
            aliasToField.set(schemaUiKey(schema, index), schema.field);
    }
    const allowed = new Set([
        ...aliasToField.values(),
        ...EXTRA_SAVED_KEYS,
        ...platformFieldKeys(PLATFORM_UI_FIELDS),
    ]);
    const out = {};
    const put = (field, value) => {
        if (!allowed.has(field) || value === undefined)
            return;
        out[field] = value;
    };
    const visit = (value, path = []) => {
        if (value === undefined)
            return;
        if (Array.isArray(value)) {
            for (const item of value)
                visit(item, path);
            return;
        }
        if (value && typeof value === 'object') {
            for (const [rawKey, item] of Object.entries(value)) {
                const key = rawKey.startsWith('qqmusic.') ? rawKey.slice('qqmusic.'.length) : rawKey;
                if (aliasToField.has(key)) {
                    put(aliasToField.get(key), item);
                    continue;
                }
                if (allowed.has(key)) {
                    put(key, item);
                    continue;
                }
                const nextPath = [...path, key];
                const fullPath = nextPath.join('.');
                if (allowed.has(fullPath))
                    put(fullPath, item);
                else
                    visit(item, nextPath);
            }
            return;
        }
        if (path.length) {
            const fullPath = path.join('.');
            if (allowed.has(fullPath))
                put(fullPath, value);
        }
    };
    visit(data);
    return out;
}
/**
 * 平台页签里"凭据怎么配"那几行说明（扫码 / 粘贴 / 匿名，全按注册表生成）
 *
 * ⚠️ 这里只**说明**；真正能填的是下面的粘贴框（`platforms.<id>.ck`）—— 它是"上传动作"
 *    而不是配置项：值由 **API** 保管、**不进插件配置**（见 setConfigData 里那段）。
 *    凭据是**按人存的**（发命令那个 QQ 号），所以 Karin WebUI 里"一次配好"的语义只能是
 *    "配到主人槽位"，回执里会把槽位名说清楚，绝不假装"全站已配"。
 */
function credentialHints(p) {
    const qr = platformQrOf(p.id);
    const ck = platformCookieOf(p.id);
    const out = [];
    // ⚠️ **别在这里复述"从哪拿"**（2026-09-24 瘦身）：那段文字以前既出现在这一行、
    //    又出现在粘贴框的 bottomHelpMessage 里 —— 同一句话看两遍，整页就显得杂乱。
    //    现在这一行只说**命令**，出处只写在粘贴框那一处（一个平台页签的说明文字从 ~7 行降到 ~3 行）。
    //    扫码与粘贴也合成**一行**：两者都是"这家怎么配凭据"，分两行只是把页签拉长。
    const parts = [];
    if (qr)
        parts.push(`${qr.command} 扫码（主人，用「${qr.app}」）`);
    if (ck)
        parts.push(`${ck.command} ${ck.file ? '<整份 cookies 文件>' : '<cookie>'} 私聊粘贴`);
    if (parts.length)
        out.push(`凭据：${parts.join('　·　')}`);
    if (!qr && !ck)
        out.push('不用配凭据（匿名音源，免登录直接搜/播）');
    return out;
}
/**
 * 粘贴框里的**占位提示**：用这家自己的关键字段举例
 *
 * ⚠️ 以前所有平台都写死 `MUSIC_U=xxx; __csrf=yyy`（那是网易云的字段）——
 *    于是 B站 / 酷狗 / 汽水 / YouTube 的页签里都摆着一个**错的**示例，
 *    用户照着填只会更迷糊（2026-09-24 从 Karin WebUI 截图里抓到的）。
 *
 * @param {object} ck platformCookieOf(p.id) 的结果
 */
function ckPlaceholder(ck) {
    if (!ck)
        return '';
    const keys = String(ck.keys || '')
        .split(/[/、,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    if (!keys.length)
        return '从这里粘贴凭据';
    // file 型（Apple）：**先给"只贴那一个值"的例子** —— 那是最省事的路径，
    // 整份文件当然也行（API 两种都收）
    if (ck.file)
        return `${keys[0]}=xxx（只贴这一个也行）`;
    // 通配型的字段名（酷我的 Hm_Iuvt_*）直接举例，别写成 `Hm_Iuvt_*=xxx`
    if (keys[0].endsWith('*'))
        return `${keys[0].slice(0, -1)}xxx=yyy`;
    if (keys.length >= 2)
        return `${keys[0]}=xxx; ${keys[1]}=yyy`;
    return `${keys[0]}=xxx`;
}
/**
 * 凭据上传/清除落到哪个槽位 = **主人的请求实际会用的那个账号**
 * （与 utils/api.js 的 publicAccount 同一口径：一律走主人账号时，所有请求都按它取凭据）
 */
function masterCredSlot(cfg = {}) {
    return resolvePublicAccount(cfg);
}
/** 卡片主题下拉项：直接扫 resources/themes/，丢个主题目录进去（重启 Karin WebUI 后）就会出现在这里 */
const UI_THEME_OPTIONS = (() => {
    const ids = listThemeIds();
    return (ids.length ? ids : ['classic']).map((id) => {
        const m = loadManifest(id);
        return { label: `${m?.name || id}${m?.dark ? '（支持深色）' : ''}`, value: id };
    });
})();
/**
 * 构建 schema（**每次调用现读配置**）
 *
 * ⚠️ 必须是函数而不是模块级常量：Karin WebUI 打开面板时会调 web.config 配置加载，
 * 那时才决定"要不要显示 2.0 的平台分组"。写成常量的话，改完开关得重启机器人
 * 才能看到变化 —— 需求要的是"打开开关，新功能就显现"。
 */
export function buildSchemas() {
    const cfg = Config.getConfig('qqmusic') || {};
    const unlocked = isV2Unlocked(cfg);
    // 分组说明里要列"哪几家能扫码 / 哪几家只能粘贴"—— 由注册表算，别手抄（加一家必漏）
    const visibleOthers = VISIBLE_PLATFORMS.filter((p) => !p.own);
    const qrNames = visibleOthers.filter((p) => platformCanQrLogin(p.id)).map((p) => p.label).join('/');
    const ckNames = visibleOthers.filter((p) => platformCanCookie(p.id)).map((p) => p.label).join('/');
    return [
        group('① 基础设置', '接口、Token、默认音源与音质'),
        // ── 接口与登录 ──
        {
            field: 'apiBase',
            label: 'API 地址',
            bottomHelpMessage: 'qqmusic-api-enhanced 服务地址；裸域名自动补 HTTPS，本机/IP 直连保留 HTTP',
            component: 'Input',
            required: true,
            componentProps: {
                placeholder: 'http://127.0.0.1:3300',
            },
        },
        {
            field: 'apiToken',
            label: 'API Token',
            bottomHelpMessage: '与 API 端配置的 Token 一致',
            component: 'InputPassword',
            componentProps: {
                placeholder: 'API Token',
            },
        },
        {
            field: 'primaryProvider', label: '全局音源（#qqm源）', component: 'Select',
            bottomHelpMessage: '群聊、私聊与 MCP 默认音源，可直接切网易云/酷狗等平台（无需开启隐藏开关）。排行榜支持 QQ、网易云与酷狗。',
            componentProps: { options: [{ label: '兼容旧音源偏好（默认QQ）', value: '' }, ...VISIBLE_PLATFORMS.map(p => ({ label: p.id === 'subsonic' ? '自建音乐（Navidrome/OpenSubsonic）' : p.label, value: p.id }))] },
        },
        ...(unlocked ? visibleOthers.filter(p => platformHasQualityChoice(p.id))
            .sort((a, b) => Number(b.id === cfg.primaryProvider) - Number(a.id === cfg.primaryProvider))
            .map(p => ({
            field: `platforms.${p.id}.quality`,
            label: `${p.label} · 音质`,
            bottomHelpMessage: '按歌曲所属平台独立保存。实际音质取决于账号权益和曲目。',
            component: 'Select',
            componentProps: { options: platformQualities(p.id), placeholder: '默认自动' },
        })) : []),
        {
            field: 'quality',
            label: 'QQ 音乐 · 最高音质',
            bottomHelpMessage: '推荐选「自动」：按歌曲实际文件选最高可用音质',
            component: 'Select',
            componentProps: {
                options: QQMUSIC_QUALITY_LIST,
                placeholder: '请选择最高音质或自动',
            },
        },
        { "field": "aiSingEnabled", "label": "AI 翻唱 · 开启 #qqm翻唱 与 MCP 演唱（第三方可能计费）", "component": "Switch" },
        { "field": "aiSingAdminOnly", "label": "AI 翻唱 · 仅管理员", "component": "Switch" },
        { "field": "aiSingProvider", "label": "AI 翻唱 · 服务：本地 RVC / 翻唱网关 / MiMo 演唱 / 兼容语音朗读", "component": "Select", "componentProps": { "options": [{ "label": "rvc", "value": "rvc" }, { "label": "gateway", "value": "gateway" }, { "label": "mimo", "value": "mimo" }, { "label": "speech", "value": "speech" }] } },
        { "field": "aiSingModel", "label": "AI 翻唱 · 模型 ID 或 RVC 权重文件名，如 singer.pth", "component": "Input" },
        { "field": "aiSingVoice", "label": "AI 翻唱 · 第三方音色 ID", "component": "Input" },
        { "field": "aiSingBase", "label": "AI 翻唱 · 第三方 API 根地址（含 /v1，HTTPS 或本机 HTTP）", "component": "Input" },
        { "field": "aiSingKey", "label": "AI 翻唱 · 第三方 API Key", "component": "InputPassword" },
        { "field": "aiSingMediaOrigin", "label": "AI 翻唱 · 额外允许的网关音频源，例如 https://cdn.example.org", "component": "Input" },
        { "field": "aiSingStyle", "label": "AI 翻唱 · MiMo 演唱指导", "component": "Input" },
        { "field": "aiSingPitch", "label": "AI 翻唱 · 本地 RVC 升降调（-12 至 12 半音）", "component": "InputNumber" },
        { "field": "aiSingStart", "label": "AI 翻唱 · RVC / 网关起点秒数（0–3600）", "component": "InputNumber" },
        { "field": "aiSingSeconds", "label": "AI 翻唱 · 最长成品秒数（5–600）", "component": "InputNumber" },
        { "field": "aiSingCooldown", "label": "AI 翻唱 · 每用户冷却秒数（至少 5）", "component": "InputNumber" },
        {
            field: 'mcpEnable', label: 'MCP 总开关（AI 工具调用）', component: 'Switch',
            bottomHelpMessage: '默认关闭；仅控制框架 AI 经 MCP 调用，不影响点歌。启用后重载生效。',
        },
        {
            field: 'mcpToken', label: 'MCP 独立 Token', component: 'InputPassword',
            bottomHelpMessage: '至少32字符的独立随机值；不要复用API Token，不要发到聊天中。',
        },
        { field: 'mcpPython', label: 'MCP Python解释器', component: 'Input', componentProps: { placeholder: 'python 或已安装mcp的Python3.12+绝对路径' } },
        {
            field: 'mcpPort', label: 'MCP 桥端口', component: 'InputNumber',
            componentProps: { min: 1, max: 65535 }, bottomHelpMessage: '默认37891；多实例使用不同端口，修改后重载。',
        },
        {
            field: 'mcpAllowPlay', label: '允许 MCP 发送歌曲与 MV', component: 'Switch',
            bottomHelpMessage: '关闭仍可查询；只允许发到真实事件所在的当前私聊/群聊。',
        },
        // ── 本地曲库 WebUI 点歌（用保存动作触发，不额外占一组页签）──
        {
            field: 'qqmusicLibraryQuery',
            label: '本地曲库关键词',
            bottomHelpMessage: '留空 = 最新入库；操作选「搜索曲库」并保存后回执会列出前 10 首',
            component: 'Input',
            componentProps: {
                placeholder: '歌名 / 歌手 / 专辑 / songmid',
            },
        },
        {
            field: 'qqmusicLibraryPick',
            label: '发送第几首',
            bottomHelpMessage: '对应搜索回执里的序号，从 1 开始',
            component: 'InputNumber',
            componentProps: {
                min: 1,
                max: 200,
                placeholder: '1',
            },
        },
        {
            field: 'qqmusicLibraryGroups',
            label: '目标群号',
            bottomHelpMessage: '逗号/空格/换行分隔；跨适配器写 适配器|账号|群号；保存时读取',
            component: 'InputTextArea',
            componentProps: {
                height: 86,
                placeholder: '例如：123456789 或 onebot:10001|123456789',
            },
        },
        {
            field: 'qqmusicLibraryAction',
            label: '曲库操作',
            bottomHelpMessage: '选好后点页面底部「保存」执行；发送在后台跑，可再选「查看进度」并保存查看',
            component: 'Select',
            componentProps: {
                options: [
                    { label: '不执行', value: 'none' },
                    { label: '搜索曲库', value: 'search' },
                    { label: '发送到群', value: 'send' },
                    { label: '查看进度', value: 'status' },
                ],
                placeholder: '不执行',
            },
        },
        {
            component: 'Divider',
            label: '本地曲库用法：操作选「搜索曲库」→ 保存看序号；填序号和群号，操作选「发送到群」→ 保存；再选「查看进度」→ 保存看结果。',
        },
        {
            field: 'pullLoginMeta',
            label: '从 API 查询登录态',
            bottomHelpMessage: '打开并保存：查询 API 当前登录的 uin/昵称回填到下方备注',
            component: 'Switch',
        },
        {
            field: 'lastLoginUin',
            label: '最近登录 uin（备注）',
            bottomHelpMessage: '扫码成功后自动填写',
            component: 'Input',
            componentProps: {
                disabled: true,
                placeholder: '未登录',
            },
        },
        {
            field: 'lastLoginNick',
            label: '最近登录昵称（备注）',
            component: 'Input',
            componentProps: {
                disabled: true,
                placeholder: '未登录',
            },
        },
        {
            field: 'forceMasterAccount',
            label: '一律走主人账号',
            bottomHelpMessage: '开启后所有人点歌都按主人账号（主人的 ck）取播放链，不看请求者自己有没有登录过（群友在自己机器人上登录过也不影响）。主人账号自动取最近扫码登录的账号，无需手填；登录状态/收藏/刷新仍按请求者本人',
            component: 'Switch',
        },
        {
            field: 'publicAccount',
            label: '主人账号（可选）',
            bottomHelpMessage: '留空 = 自动取最近一次扫码登录的账号；多账号需要固定某一位时再填 QQ 音乐 uin',
            component: 'Input',
            componentProps: {
                placeholder: '留空 = 自动',
            },
        },
        // ── 功能开关（同属"基础设置"）──
        {
            field: 'enable',
            label: '启用插件',
            component: 'Switch',
        },
        {
            field: 'enableSongRequest',
            label: '开启点歌',
            bottomHelpMessage: '#qqm点歌 / #qqm听 / #qqm播放',
            component: 'Switch',
        },
        {
            field: 'enableResolve',
            label: '开启卡片/链接解析',
            bottomHelpMessage: '识别 QQ 音乐、Spotify、Apple Music 分享链接；不接管 B站消息',
            component: 'Switch',
        },
        {
            field: 'resolveExternal',
            label: '外部平台链接解析',
            bottomHelpMessage: 'Spotify / Apple Music：先查本地曲库，再尝试同曲匹配',
            component: 'Switch',
        },
        {
            field: 'renderPlayerCard',
            label: '歌词播放器卡片',
            bottomHelpMessage: '点歌、直接播放或解析后，在详情卡之后追加封面、播放器和歌词长图',
            component: 'Switch',
        },
        {
            field: 'renderListCard',
            label: '点歌结果图片卡片',
            bottomHelpMessage: '开启：返回图片列表卡；关闭：回退纯文本列表',
            component: 'Switch',
        },
        {
            field: 'qrLoginEnable',
            label: '允许扫码登录命令',
            bottomHelpMessage: '#qqm登录',
            component: 'Switch',
        },
        // ── 音质 / 点歌 / 一起听：都属于"基础设置"，不再各分一组（分组太细反而难找）──
        {
            field: 'qualityFallback',
            label: '音质自动降级',
            bottomHelpMessage: '开启：从最高档向下尝试，直到可播',
            component: 'Switch',
        },
        {
            field: 'localLibrary',
            label: '本地曲库',
            bottomHelpMessage: '默认开启：点歌菜单同时展示本地与官方渠道，按所选条目播放，不自动切到本地；链接解析仍优先本地。关闭后搜索、播放和链接解析都不读取本地曲库',
            component: 'Switch',
        },
        {
            field: 'defaultPickSong',
            label: '去掉 qqm 前缀',
            bottomHelpMessage: '开启后，所有 #qqm 命令都可省略 qqm，例如 #点歌 晴天、#歌词 晴天、#帮助。原写法仍可用，权限不变。默认关闭，避免与其他插件冲突。',
            component: 'Switch',
        },
        {
            field: 'extraSources',
            label: '其它平台补充曲',
            bottomHelpMessage: '开启后：点歌列表尾部追加其它平台的补充曲（不重复当前主音源）。' +
                '补歌来源由各平台配置决定（每家的「参与跨平台补歌」）。默认开启',
            component: 'Switch',
        },
        // 「QQ 音源开关」是 2.0 的设定（"QQ 不是主营"）——没解锁时它既不显示也不生效，
        // 否则老用户会看到一个拨了没反应的开关，等于告诉他"这里藏了东西"
        ...(unlocked
            ? [
                {
                    field: 'qqEnabled',
                    label: '启用 QQ 音乐音源',
                    bottomHelpMessage: '默认开启。关掉后本机器人**只用其它平台**：#qqm点歌 会直接搜索已启用的来源（免费曲），' +
                        '不再打 QQ 曲库；QQ 账号相关功能（收藏/日推/无损）自然也就用不上',
                    component: 'Switch',
                },
            ]
            : []),
        {
            field: 'togetherEnable',
            label: '启用一起听（未维护，勿开）',
            bottomHelpMessage: '⚠️ 未维护，请勿开启（2026-09-21）：加歌会被服务端拒（10003 tmem error），而同一账号在真 QQ 客户端里能加。包体/顺序/参数/账号/签名都排查过，差异只在 icqq 拼的 SSO 信封上。等接入 NTQQ 系协议端（NapCat / SnowLuma）验证后再说',
            component: 'Switch',
        },
        {
            field: 'togetherAuto',
            label: '点歌后自动同步（未维护，勿开）',
            bottomHelpMessage: '⚠️ 依赖加歌链路，同上未维护（手动 #qqm一起听 N 不受此开关影响）',
            component: 'Switch',
        },
        // ── 试听 / 订阅 / 定时点歌：同样归"基础设置"（都是行为开关与数量上限）──
        {
            field: 'previewSec',
            label: '试听片段秒数',
            bottomHelpMessage: '#qqm试听 关键词 截取的副歌片段长度（10-60 秒，默认 30）',
            component: 'InputNumber',
            componentProps: { min: 10, max: 60, placeholder: '30' },
        },
        {
            field: 'subScanHours',
            label: '订阅扫描间隔（小时）',
            bottomHelpMessage: '#qqm订阅 歌手名 后，每隔多少小时扫一次歌手歌曲列表（默认 6，0 = 不扫；新歌推送到订阅的群）',
            component: 'InputNumber',
            componentProps: { min: 0, max: 48, placeholder: '6' },
        },
        {
            field: 'subMaxPerGroup',
            label: '每群订阅上限',
            bottomHelpMessage: '每个群最多订阅几个歌手（默认 10）',
            component: 'InputNumber',
            componentProps: { min: 1, max: 50, placeholder: '10' },
        },
        {
            field: 'scheduleMaxPerGroup',
            label: '每群定时点歌上限',
            bottomHelpMessage: '每个群最多几条「#qqm定时 8:30 歌名」（默认 10）',
            component: 'InputNumber',
            componentProps: { min: 1, max: 50, placeholder: '10' },
        },
        // ── 听歌时长统计（本地记账，与平台账号无关）──
        {
            field: 'statsEnable',
            label: '本地点播统计',
            bottomHelpMessage: '按成功发歌与歌曲时长估算点播时长/首数/连续天数，不代表实际收听或平台入账，也不向平台上报。' +
                '打开后：#qqm听歌 看自己、#qqm听歌榜 看本群排行',
            component: 'Switch',
        },
        {
            field: 'statsKeepDays',
            label: '统计保留天数',
            bottomHelpMessage: '每个人的日粒度记录保留多少天（默认 60；越久文件越大）',
            component: 'InputNumber',
            componentProps: { min: 1, max: 3650, placeholder: '60' },
        },
        {
            field: 'statsMaxUsersPerGroup',
            label: '统计人数上限',
            bottomHelpMessage: '每个账本最多统计多少人，超了先丢最久没点歌的（默认 100）',
            component: 'InputNumber',
            componentProps: { min: 1, max: 5000, placeholder: '100' },
        },
        // ── 勋章进度（只读，走平台接口）──
        {
            field: 'medalEnable',
            label: '勋章进度（只读）',
            bottomHelpMessage: '#qqm勋章 查**平台侧**的听歌时长与勋章任务进度。只读：不签到、不领奖、不上报、不发心跳。' +
                '按请求者本人的 QQ 音乐账号读（需先 #qqm登录）；没登录时只回「需要登录」。' +
                '登录正常也可能被上游拒绝（如 code=10007），那是本次查询被拒，不是没登录',
            component: 'Switch',
        },
        {
            field: 'medalActID',
            label: '勋章活动 ID',
            bottomHelpMessage: '勋章任务按平台**当期活动**查，ID 会随活动轮换。留空 = 改用「播放页任务」只读兜底（不需要 ID）。' +
                '拿法：进 QQ 音乐 App 的勋章活动页，从请求里抓 actID（是活动参数，不是账号凭据）',
            component: 'Input',
            componentProps: { placeholder: '留空 = 播放页任务兜底' },
        },
        group('② 界面与外观', '主题、卡片与歌词播放器'),
        {
            field: 'pickMediaStyle',
            label: '卡片播放设备',
            bottomHelpMessage: '三选一，应用于点歌列表、歌曲详情和歌词播放器。',
            component: 'Select',
            componentProps: {
                options: [
                    { label: '黑胶唱片', value: 'vinyl' },
                    { label: 'CD 光盘', value: 'cd' },
                    { label: '磁带', value: 'cassette' },
                ],
            },
        },
        {
            field: 'cardOutputMode',
            label: '卡片输出方式',
            bottomHelpMessage: '只影响歌词播放器卡：静态图片（只发截图）、实况照片（播放器卡带媒体动效，JPEG + MP4 实况）、歌词视频（播放器输出带音频的 MP4：情绪标签、情绪色进度条、全曲副歌高亮带、逐字高亮、外语翻译）；其他卡片（点歌列表、解析卡、状态卡等）始终为静态图片。动态输出需要 Chromium 和支持 libx264 的 FFmpeg；失败回退静态图片，聊天平台压缩可能丢失动效。',
            component: 'Select',
            defaultValue: 'static',
            componentProps: {
                options: [
                    { label: '静态图片', value: 'static' },
                    { label: '实况照片', value: 'motion' },
                    { label: 'MP4 视频', value: 'video' },
                ],
            },
        },
        {
            field: 'uiTheme',
            label: '卡片主题',
            bottomHelpMessage: 'resources/themes/ 下的目录名；丢一个目录进去就能加自己的主题（缺哪张卡会自动回落到 classic）。换主题与改模板都是热更新，不用重启',
            component: 'Select',
            componentProps: {
                options: UI_THEME_OPTIONS,
                placeholder: '请选择卡片主题',
            },
        },
        // 2.0 主题：只在解锁后出现（没解锁时用不上，省得一页里放两个"主题"让人懵）
        ...(unlocked
            ? [
                {
                    field: 'uiThemeV2',
                    label: '卡片主题（2.0）',
                    bottomHelpMessage: '当前模式使用这套主题（默认「多平台」：每首歌/每个平台都带来源色标）。想在新版里继续用老皮肤就选 classic / apple',
                    component: 'Select',
                    componentProps: {
                        options: UI_THEME_OPTIONS,
                        placeholder: '默认：星云',
                    },
                },
            ]
            : []),
        {
            field: 'uiDark',
            label: '深浅色',
            bottomHelpMessage: '「跟随时间」= 夜晚（20:00-5:00）自动切深色。只对声明支持深色的主题生效（apple 支持；classic 是浅色专用）',
            component: 'Select',
            componentProps: {
                options: [
                    { label: '浅色', value: 'light' },
                    { label: '深色', value: 'dark' },
                    { label: '跟随时间（夜晚自动深色）', value: 'auto' },
                ],
                placeholder: '请选择深浅色',
            },
        },
        {
            field: 'uiTimeColor',
            label: '底色跟随时段',
            bottomHelpMessage: '清晨 5-8 / 白天 8-17 / 黄昏 17-20 / 夜晚 20-5 各一套底色（需要主题声明了时段配色，apple 有）',
            component: 'Switch',
        },
        {
            field: 'imageFormat',
            label: '静态照片格式',
            bottomHelpMessage: '推荐 JPEG，PNG 体积更大。实况照片固定为 JPG。',
            component: 'Select',
            componentProps: {
                options: [
                    { label: 'jpeg（小 & 快，推荐）', value: 'jpeg' },
                    { label: 'png（无损，体积大）', value: 'png' },
                ],
                placeholder: '默认 jpeg',
            },
        },
        {
            field: 'uiBgEnable',
            label: '自定义卡片背景',
            bottomHelpMessage: '开启后卡片切成 iOS 液态玻璃（半透明+高光）。**只有 apple 主题支持**，其余主题会忽略。背景图取不到时会自动回落主题自带底色，不影响发卡',
            component: 'Switch',
        },
        {
            field: 'uiBgValue',
            label: '背景来源',
            bottomHelpMessage: '本地路径（Windows D:\\图片\\a.jpg / Linux /root/pics/a.jpg）、图片直链、或图片 API（返回 JSON 里有图片地址，或直接返回图片）—— 自动识别，不用选类型',
            component: 'Input',
            componentProps: {
                placeholder: 'D:\\图片\\a.jpg  或  https://example.com/a.jpg',
            },
        },
        {
            field: 'uiBgCacheMin',
            label: '远端背景缓存(分钟)',
            bottomHelpMessage: '0 = 每次渲染都重新取（随机图 API 想换得勤就填 0）；本地路径不受此项影响',
            component: 'InputNumber',
            componentProps: {
                min: 0,
                max: 1440,
            },
        },
        group('③ 发送与下载', '语音/文件投递与本地曲库'),
        {
            field: 'sendVocal',
            label: '发送群语音',
            bottomHelpMessage: '下载完整音频后以语音发送',
            component: 'Switch',
        },
        {
            field: 'disableHighQualityVocal',
            label: '禁用高清语音',
            bottomHelpMessage: 'PC QQ 无法播放高清语音时开启：语音改发 mono16k 低音质，PC 可正常播放',
            component: 'Switch',
        },
        {
            field: 'uploadFile',
            label: '上传群文件',
            component: 'Switch',
        },
        {
            field: 'sendNativeCard',
            label: '发送原生 QQ 音乐卡',
            component: 'Switch',
        },
        {
            field: 'sendCustomCard',
            label: '发送自定义音乐卡',
            component: 'Switch',
        },
        {
            field: 'sendTextInfo',
            label: '发送文本识别信息',
            component: 'Switch',
        },
        {
            field: 'maxList',
            label: '点歌列表数量',
            component: 'InputNumber',
            componentProps: {
                min: 1,
                max: 20,
            },
        },
        {
            field: 'identifyPrefix',
            label: '识别前缀',
            component: 'Input',
            componentProps: {
                placeholder: '识别：',
            },
        },
        {
            field: 'tempDir',
            label: '临时下载目录',
            bottomHelpMessage: '相对 Karin 临时目录',
            component: 'Input',
        },
        {
            field: 'downloadTimeout',
            label: '下载超时(ms)',
            component: 'InputNumber',
            componentProps: {
                min: 10000,
                max: 300000,
                step: 5000,
            },
        },
        {
            field: 'keepFileSec',
            label: '本地文件保留秒数',
            component: 'InputNumber',
            componentProps: {
                min: 0,
                max: 3600,
            },
        },
        /* ── ？？？：2.0 总开关（隐藏分组）─────────────────────────────────
         * 名字就叫「？？？」，不写任何说明 —— 需求原文如此。
         * 打开后：下面会多出「音源平台」分组，机器人侧多平台点歌/新帮助 UI 一起生效；
         * 关着时：这里看一眼和 1.x 没有任何区别。
         * ⚠️ 判定逻辑**只有** utils/v2.js 一处（isV2Unlocked），这里只负责显示。
         */
        group('？？？', '隐藏开关 · 解锁多平台音源'),
        {
            field: V2_FIELD,
            label: '？？？',
            bottomHelpMessage: '🎁 惊喜彩蛋，打开并保存试试。',
            component: 'Switch',
        },
        /* ── 2.0 平台分组：**仅在 ？？？ 打开后出现** ───────────────────── */
        ...(unlocked
            ? [
                // ── **按平台分页签**（与 R 插件同款：B站 / 抖音 / 油管 / 网易云 各占一个页签）──
                //
                // ⚠️ 走过的两条弯路，别再回去：
                //   1) 全部平台塞在一页（每家一个开关 + 一个条数 = 16 行）→ 用户："太细了"
                //   2) 收成一个多选下拉 → 用户要的是**按平台分页签**（见 R 插件的 Karin WebUI 截图）
                // 现在：一家一个页签，页签里就是"这家自己的开关 + 条数 + 用法"，互不干扰。
                {
                    component: 'Divider',
                    // 一行说清三件事：叫什么、免登录什么档、要不要先配凭据
                    // （平台自己的说明 `auth.note` 太长了不往这儿塞 —— 它留给命令回执与状态卡）
                    label: '一个平台一个页签：#qqm<平台> 关键词 点歌 · #qqm<平台>登录 扫码 · #qqm<平台>ck 粘贴凭据 · ' +
                        `#qqm源 设默认音源 · #qqm平台状态 看各家状态（能扫码：${qrNames}；能粘贴：${ckNames}）`,
                },
                ...VISIBLE_PLATFORMS.filter((p) => !p.own).flatMap((p) => {
                    // 这家能粘贴凭据吗（决定页签里要不要出现粘贴框）
                    const ck = platformCookieOf(p.id);
                    return [
                        group(p.label, platformSubtitle(p)),
                        {
                            component: 'Divider',
                            // ⚠️ 平台自己的说明（`auth.note`）也要露在页签上：像 YouTube 那种
                            //    "卡的是代理不是凭据"的事实，光看"免登录 128k"根本看不出来
                            label: `${p.label} · 免登录 ${p.quality}${p.needsCredential ? ' · ⚠️ 需要 API 侧先配好凭据' : ''}${platformAuthOf(p.id).note ? ` · ${platformAuthOf(p.id).note}` : ''}`,
                        },
                        {
                            field: `platforms.${p.id}.enabled`,
                            label: `启用 ${p.label}`,
                            bottomHelpMessage: '关掉后这一家完全不出现（命令不响应，帮助卡与 Karin WebUI 里也是）',
                            component: 'Switch',
                        },
                        // ── 这家平台**自己的功能**（不是每家都一样的通用开关）──
                        {
                            field: `platforms.${p.id}.fill`,
                            label: '参与「跨平台补歌」',
                            bottomHelpMessage: '开启：点歌结果尾部补上这家的免费曲；关闭：只在自己页签里出现',
                            component: 'Switch',
                        },
                        {
                            field: `platforms.${p.id}.maxList`,
                            label: '列表条数',
                            bottomHelpMessage: '留空 = 跟随「① 基础设置」里的点歌列表数量',
                            component: 'InputNumber',
                            componentProps: { min: 1, max: 20, placeholder: '留空 = 跟随全局' },
                        },
                        {
                            component: 'Divider',
                            label: `#qqm${p.short || p.label} 关键词 · 点歌 · 播放 · 歌词`,
                        },
                        // ── 凭据通道（与 #qqm<平台>登录 / #qqm<平台>ck 同一份事实，全部由注册表生成）──
                        ...credentialHints(p).map((label) => ({ component: 'Divider', label })),
                        ...(ck
                            ? [
                                {
                                    field: `platforms.${p.id}.ck`,
                                    // Apple 那种 file 型**不是"必须整份文件"**：API 也认 media-user-token 的值
                                    // （2026-09-25 用户问"这个凭证我怎么拿"，提示写窄了等于逼人去装导出扩展）
                                    label: ck.file ? `粘贴凭据（${ck.keys} 的值，或整份文件）` : '粘贴凭据（cookie 整串）',
                                    // 凭据**从哪拿**只写在这里一处（别在别的行上再复述一遍 —— 那正是以前"看着杂乱"的主因）
                                    bottomHelpMessage: `${ck.where}。关键字段：${ck.keys}（由 API 保管，不入库、不回显）`,
                                    component: ck.file ? 'InputTextArea' : 'InputPassword',
                                    componentProps: {
                                        placeholder: ckPlaceholder(ck),
                                    },
                                },
                                {
                                    field: `platforms.${p.id}.ckClear`,
                                    label: '清除已保存的凭据',
                                    bottomHelpMessage: '打开后点「保存」即清掉这一份（共享那份与别人的都不动）',
                                    component: 'Switch',
                                },
                            ]
                            : []),
                    ];
                }),
            ]
            : []),
    ];
}
export function getConfigData() {
    const c = Config.getConfig('qqmusic');
    return {
        ...c,
        aiSingKey: '',
        aiSingPython: undefined, aiSingRvcRoot: undefined, aiSingIndex: undefined,
        aiSingAdminOnly: c.aiSingAdminOnly !== false,
        // 带默认值的开关：配置里没有该键时也给界面一个明确布尔值，
        // 否则 Karin WebUI 显示"关"、实际却是"开"，对不上
        extraSources: c.extraSources !== false,
        defaultPickSong: c.defaultPickSong === true,
        forceMasterAccount: c.forceMasterAccount === true,
        publicAccount: String(c.publicAccount ?? '').trim(),
        togetherEnable: c.togetherEnable === true,
        togetherAuto: c.togetherAuto === true,
        cardOutputMode: cardOutputModeOf(c),
        pickMediaStyle: ['vinyl', 'cd', 'cassette'].includes(c.pickMediaStyle) ? c.pickMediaStyle : 'vinyl',
        uiTheme: String(c.uiTheme || 'classic'),
        // 2.0 主题：？？？打开后用它（默认「星云·鎏光」；老主题仍可显式选）
        // ⚠️ 这里的默认值必须与 utils/theme.js 的 DEFAULT_THEME_V2 一致 ——
        //    两边写不一样的话，Karin WebUI 显示的主题和实际渲染的主题会不是一个（踩过）
        uiThemeV2: String(c.uiThemeV2 || 'nebula'),
        uiDark: darkPrefOf(c.uiDark),
        uiTimeColor: c.uiTimeColor !== false,
        // 卡片图片格式：缺省 = jpeg（老配置没这个键 → 直接享受新默认；显式 png 的保持 png）
        // 归一函数只有一份（utils/theme.js），别再在这儿手写一遍判断
        imageFormat: imageFormatOf(c),
        uiBgEnable: c.uiBgEnable === true,
        uiBgValue: String(c.uiBgValue || ''),
        uiBgCacheMin: c.uiBgCacheMin === undefined || c.uiBgCacheMin === '' ? 10 : Number(c.uiBgCacheMin) || 0,
        songRequestMaxList: c.maxList ?? c.songRequestMaxList ?? 10,
        // 试听片段：缺省 30（与 default_config 一致）；Karin WebUI 里填了非法值也先兜住
        previewSec: Math.max(10, Math.min(60, Number(c.previewSec) || 30)),
        // 订阅扫描间隔：缺省 6 小时，0 = 关闭
        subScanHours: c.subScanHours === undefined || c.subScanHours === '' ? 6 : Math.max(0, Number(c.subScanHours) || 0),
        subMaxPerGroup: Math.max(1, Number(c.subMaxPerGroup) || 10),
        scheduleMaxPerGroup: Math.max(1, Number(c.scheduleMaxPerGroup) || 10),
        // 听歌统计：缺省 = 开（老配置没这个键 → 装完就能用）；数值先把非法输入兜住
        statsEnable: c.statsEnable !== false,
        statsKeepDays: Math.max(1, Number(c.statsKeepDays) || 60),
        statsMaxUsersPerGroup: Math.max(1, Number(c.statsMaxUsersPerGroup) || 100),
        // 勋章进度：缺省 = 开（老配置没这个键 → 装完就能用）；活动 ID 缺省为空串
        medalEnable: c.medalEnable !== false,
        medalActID: String(c.medalActID ?? '').trim(),
        // 本地曲库点歌是 WebUI 操作区，不写回插件配置
        qqmusicLibraryQuery: '',
        qqmusicLibraryPick: 1,
        qqmusicLibraryGroups: '',
        qqmusicLibraryAction: 'none',
        pullLoginMeta: false,
        // QQ 音源开关：缺省=开（老配置没有这个键 → 与 1.x 完全一致）
        qqEnabled: c.qqEnabled !== false,
        // 2.0 开关：**必须给出明确布尔值**（否则 Karin WebUI 显示"关"、实际 undefined 也算关，
        // 但用户点一下"保存"会把整个 platforms 段写成字符串，见 setConfigData 的 setPath）
        [V2_FIELD]: isV2Unlocked(c),
        // 平台段：给界面补全每一家的默认值（缺省=开；条数留空=跟随全局 maxList）
        // —— 每个平台一个页签，页签里读的就是这里的值
        platforms: Object.fromEntries(PLATFORMS.filter((p) => !p.own).map((p) => [
            p.id,
            {
                enabled: platformEnabled(c, p.id),
                fill: platformFillEnabled(c, p.id),
                quality: platformQualityPref(c, p.id),
                maxList: c?.platforms?.[p.id]?.maxList ?? '',
                // 凭据输入框**不落盘**（它是"上传动作"，值由 API 保管）：给界面一个明确的
                // 空串/关状态，免得 Karin WebUI 把 undefined 显示成一半开一半关的样子
                ck: '',
                ckClear: false,
            },
        ])),
    };
}
export async function setConfigData(data, { Result } = {}) {
    try {
        const cur = Config.getConfig('qqmusic');
        const next = { ...cur };
        const incoming = normalizeWebConfigData(data || {});
        /**
         * 按点号路径写入（`platforms.netease.enabled` 这种嵌套字段）
         *
         * ⚠️ 以前是把 key 当成**平铺字段**直接 `next[k] = v`，加了嵌套字段之后
         * 会写出一个字面量键 `"platforms.netease.enabled"` —— 开关保存后看着"弹回去"，
         * 而配置文件里多了一条谁都不认识的键。
         */
        const setPath = (target, pathStr, value) => {
            const parts = String(pathStr).split('.');
            let node = target;
            for (let i = 0; i < parts.length - 1; i += 1) {
                const seg = parts[i];
                if (typeof node[seg] !== 'object' || node[seg] === null || Array.isArray(node[seg])) {
                    node[seg] = {};
                }
                node = node[seg];
            }
            const leaf = parts[parts.length - 1];
            // undefined = 删除该键（平台条数留空时用它清掉，别留一个空串在配置里）
            if (value === undefined)
                delete node[leaf];
            else
                node[leaf] = value;
        };
        const pickValue = (k) => incoming[k];
        // 白名单直接由 schema 推导 —— 以前是手写数组，加了新开关忘了同步这里，
        // Karin WebUI 保存时会被静默丢弃（表现：开关一打开就弹回原状）
        const UI_ONLY_FIELDS = new Set([
            'pullLoginMeta',
            'qqmusicLibraryQuery',
            'qqmusicLibraryPick',
            'qqmusicLibraryGroups',
            'qqmusicLibraryGroupPick',
            'qqmusicLibraryAction',
        ]); // 仅界面用，不落盘
        // 平台凭据输入框同理（**绝不落盘**）：它是"上传动作"，值由 API 保管 ——
        // 落进插件配置就等于把 cookie 明文写进 yaml（还会跟着配置备份到处跑）
        const UI_ONLY_FIELD_RE = /^platforms\.[^.]+\.(ck|ckClear)$/;
        // schema 现在由函数生成（2.0 未解锁时不含平台分组）：**两种形态都要收集键**，
        // 否则"关掉 ？？？ 之后保存"会把平台段整个丢掉
        const keys = [
            ...new Set([
                ...buildSchemas()
                    .map((s) => s.field)
                    .filter((f) => f && !UI_ONLY_FIELDS.has(f) && !UI_ONLY_FIELD_RE.test(f)),
                ...platformFieldKeys(),
                ...EXTRA_SAVED_KEYS,
            ]),
        ];
        // ── 平台凭据（每个平台页签里的粘贴框）：**只走 API，绝不落盘** ──
        //
        // 它是"上传动作"而不是配置项：填了内容 + 点保存 = 上传一次（配置里不留明文，
        // 所以 ck/ckClear 也不进上面的 keys 白名单）。槽位固定为**主人的账号槽** ——
        // Karin WebUI 里没有"谁在保存"这个信息，而凭据在 API 侧是按槽位存的（见 masterCredSlot）。
        const credMsgs = [];
        const credSlot = masterCredSlot(cur);
        const isOn = (v) => v === true || v === 1 || v === '1' || v === 'true';
        for (const p of PLATFORMS.filter((x) => !x.own)) {
            const ck = platformCookieOf(p.id);
            if (!ck)
                continue;
            const raw = String(pickValue(`platforms.${p.id}.ck`) ?? '').trim();
            const wantClear = isOn(pickValue(`platforms.${p.id}.ckClear`));
            if (raw) {
                try {
                    // eslint-disable-next-line no-await-in-loop
                    const body = await request(ck.post, { [ck.field]: raw }, 'post', credSlot);
                    const d = body?.data || body || {};
                    credMsgs.push(`【${p.label}】凭据已上传${d.note ? `：${d.note}` : ''}`);
                }
                catch (e) {
                    /**
                     * ⚠️ 2026-09-25 用户撞到的回执长这样：「⚠️ 【Apple Music】凭据上传失败：未配置 Apple
                     * 取流 sidecar；保存成功」—— 一边说失败一边说保存成功，而且**没说凭据到底存没存**。
                     * 这里改成三件事说清楚：① 明确"没传上去"（不是在说配置保存失败）
                     * ② 带上 API 给的 tip/howto（可照做）③ 提醒**粘贴框不会保留内容**，改好后要重新粘一次。
                     */
                    const steps = Array.isArray(e.howto) ? `；${e.howto.join('；')}` : '';
                    credMsgs.push(`❌ 【${p.label}】凭据**没传上去**：${e.message}${e.tip ? `；${e.tip}` : ''}${steps}` +
                        '（粘贴框不保留内容：修好后要重新粘一次）');
                }
            }
            else if (wantClear) {
                try {
                    // eslint-disable-next-line no-await-in-loop
                    const body = await request(ck.clear.path, {}, ck.clear.method, credSlot);
                    const d = body?.data || body || {};
                    credMsgs.push(`【${p.label}】已清除凭据${d.note ? `：${d.note}` : ''}`);
                }
                catch (e) {
                    credMsgs.push(`⚠️ 【${p.label}】清除凭据失败：${e.message}`);
                }
            }
        }
        // 槽位为空 = 没人登录过 QQ、也没填「主人账号」：这时凭据会落到 API 的 default 槽，
        // 而机器人的请求都带自己的 userKey —— 谁也读不到它。必须说清楚，否则表现是"传了没用"
        if (!credSlot && credMsgs.length) {
            credMsgs.push('⚠️ 还没登录过 QQ（也没填「主人账号」）：这份凭据落在 API 的默认槽位，正常点歌读不到它 —— 先 #qqm登录 一次再传');
        }
        for (const k of keys) {
            const v = pickValue(k);
            if (v === undefined)
                continue;
            // 兼容旧版布尔开关（true = 实况照片）与历史枚举值
            if (k === 'cardOutputMode') {
                next.cardOutputMode = cardOutputModeOf({ cardOutputMode: isOn(v) ? 'motion' : v });
                continue;
            }
            if (k === 'pickMediaStyle' && !['vinyl', 'cd', 'cassette'].includes(v))
                continue;
            // 平台条数留空 = 跟随全局（写成空串会让 API 侧算不出条数）
            if (/^platforms\..+\.maxList$/.test(k) && (v === '' || v === null)) {
                setPath(next, k, undefined);
                continue;
            }
            // 档位选「自动」= 不落盘（保持配置干净；读取侧 platformQualityPref 也会兜成 auto）
            if (/^platforms\..+\.quality$/.test(k) && ['', 'auto'].includes(String(v).toLowerCase())) {
                setPath(next, k, undefined);
                continue;
            }
            setPath(next, k, v);
        }
        const allowed = new Set(QQMUSIC_QUALITY_LIST.map((i) => i.value));
        if (next.quality && !allowed.has(String(next.quality))) {
            const map = {
                lossless: 'flac',
                exhigh: '320',
                standard: '128',
                higher: 'm4a',
                jymaster: 'master',
                dolby: 'atmos',
            };
            next.quality = map[next.quality] || 'flac';
        }
        if (next.songRequestMaxList != null && next.maxList == null) {
            next.maxList = next.songRequestMaxList;
        }
        if (next.maxList != null)
            next.maxList = Number(next.maxList) || 10;
        if (next.apiBase)
            next.apiBase = normalizeApiBase(next.apiBase);
        const wantPull = incoming.pullLoginMeta === true ||
            incoming.pullLoginMeta === 1 ||
            incoming.pullLoginMeta === '1';
        let pullMsg = '';
        if (wantPull) {
            try {
                const meta = await pullLoginMeta();
                if (meta.login && meta.hasKey) {
                    next.lastLoginUin = meta.uin || next.lastLoginUin || '';
                    // 登录会话在 API 侧按 userKey 存；主人账号自动模式靠它定位，备注 uin 可能与会话键不同
                    if (meta.userKey && meta.userKey !== 'default')
                        next.lastLoginUserKey = meta.userKey;
                    next.lastLoginNick = meta.nick || next.lastLoginNick || '';
                    next.lastLoginAt = Date.now();
                    next.lastHasRefresh = meta.hasRefresh;
                    pullMsg = `已查到登录态（uin=${meta.uin || '-'}）`;
                }
                else {
                    pullMsg = 'API 当前未登录';
                }
            }
            catch (e) {
                pullMsg = `查询失败：${e.message}`;
            }
        }
        Config.setConfig('qqmusic', next);
        // 凭据结果放最前（它最可能是用户这次点保存的目的），再是登录态查询、保存成功
        const okMsg = [...credMsgs, pullMsg, '保存成功'].filter(Boolean).join('；');
        if (Result?.ok)
            return Result.ok({}, okMsg);
        return { success: true, message: okMsg };
    }
    catch (e) {
        if (Result?.error)
            return Result.error(e.message || String(e));
        return { success: false, message: e.message };
    }
}
//# sourceMappingURL=schemas.js.map