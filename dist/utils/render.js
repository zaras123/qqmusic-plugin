/**
 * 卡片渲染（主题化）
 * - 模板来自 resources/themes/<主题>/，主题与配置由 utils/theme.js 解析
 * - 优先 puppeteer 直连截图，失败后走 node-karin render
 * - 热更新：模板文件 mtime 变了就让 art-template 重新编译（见 renderHtmlFile）
 */
import fs from 'node:fs';
import os from 'node:os';
import { animatePhoto } from './motion-photo.js';
import { availableMemoryMb, recordCardVideo } from './motion-video.js';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { pluginName, pluginPath, karinPath, tempPath } from './path.js';
import { getCfg } from './common.js';
import { logInfo, logWarn } from './log.js';
import { ensureSegment } from './adapter.js';
import { DEFAULT_THEME, resolveTheme, templateFile, pageBgOf, viewportWidthOf, fileChanged, invalidateAll as invalidateThemeCache, 
// 图片格式与 theme.js 同一处定义（三个常量/归一函数在文件下方转发导出）
IMAGE_QUALITY, imageFormatOf, cardOutputModeFor, } from './theme.js';
// 以插件自身为解析基准，再按 Karin / 插件根目录逐级尝试。
const require = createRequire(path.join(pluginPath, 'package.json'));
/**
 * Karin 自带 art-template（`node-karin/template` 转发的是 @karinjs/art-template 分支）。
 * 离线预览时拿不到 node-karin，再走 require('art-template')。
 */
let karinTemplate = null;
if (karinPath) {
    try {
        const mod = await import('node-karin/template');
        karinTemplate = mod.default || mod;
    }
    catch {
        try {
            const mod = await import(pathToFileURL(path.join(karinPath, 'node_modules/node-karin/dist/module/art-template.mjs')).href);
            karinTemplate = mod.default || mod;
        }
        catch {
            karinTemplate = null;
        }
    }
}
/**
 * Karin 的渲染管理器（`node-karin.render`）。
 * 真正截图由用户在插件市场装的渲染器（如 @karinjs/plugin-puppeteer）提供；
 * 没装渲染器时 renderHtml 会抛错，由调用方回落。
 */
let karinRenderCache;
async function loadKarinRender() {
    if (karinRenderCache !== undefined)
        return karinRenderCache;
    karinRenderCache = null;
    try {
        const mod = await import('node-karin');
        const cache = mod.render;
        if (cache && typeof cache.renderHtml === 'function')
            karinRenderCache = cache;
    }
    catch {
        /* 非 Karin 宿主或解析不到 node-karin：保持 null */
    }
    return karinRenderCache;
}
let karinRenderCountFn;
/** 宿主已注册的渲染器数量（0 = 还没装 @karinjs/plugin-puppeteer 之类，官方 render 会抛错） */
async function karinRenderCount() {
    try {
        if (karinRenderCountFn === undefined) {
            const mod = await import('node-karin');
            karinRenderCountFn = typeof mod.getRenderCount === 'function' ? mod.getRenderCount : null;
        }
        return karinRenderCountFn ? Number(karinRenderCountFn()) || 0 : 0;
    }
    catch {
        return 0;
    }
}
function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}
let fontProbeLogged = false;
/**
 * 字体自检只报一次：卡片字体栈里**这台机器真的装了**的是哪几个
 *
 * 为什么需要（2026-09-24 用户反馈"2.0 主题字体残缺不全"）：浏览器**不会**告诉你
 * 它最后用了哪个字体 —— 主机少装字体时会悄悄回落到别的字（甚至是衬线/合成粗体），
 * 小字号中文的细横笔画就会被糊掉或撑没。这里主动探一次写进日志，排障一眼看清。
 */
function logFontProbeOnce(probe) {
    if (fontProbeLogged || !probe)
        return;
    fontProbeLogged = true;
    const hit = Array.isArray(probe.hit) ? probe.hit : [];
    if (hit.length) {
        logInfo(`[qqmusic-plugin] 卡片字体：命中 ${hit[0]}${hit.length > 1 ? `（本机可用：${hit.join('、')}）` : ''}`);
    }
    else {
        logWarn(`[qqmusic-plugin] 卡片字体：字体栈里一个都没装 → 会回落到系统默认字体（"残缺/发虚"多半就是这么来的）。\n` +
            `  修法（Linux 容器最常见）：Debian/Ubuntu 容器里` +
            ` apt-get install -y fonts-noto-cjk fonts-wqy-microhei fonts-noto-color-emoji；` +
            `RHEL/CentOS 用 dnf install -y google-noto-sans-cjk-fonts google-noto-emoji-color-fonts。` +
            `装完重启机器人即可（emoji 字体也要装：卡片上的 🔒/✅ 这类符号同样靠它）。\n` +
            `  栈：${probe.stack}`);
    }
}
function loadArtTemplate() {
    // Karin 宿主：直接用框架自带的那份，省一次「没装 art-template」的误报
    if (typeof karinTemplate === 'function')
        return karinTemplate;
    const tries = [
        () => require('art-template'),
        () => require(path.join(pluginPath, 'node_modules/art-template')),
    ];
    let last;
    for (const fn of tries) {
        try {
            const mod = fn();
            const art = mod?.default || mod;
            if (typeof art === 'function')
                return art;
            last = new TypeError('art-template 未导出渲染函数');
        }
        catch (e) {
            last = e;
        }
    }
    throw new Error(`无法加载 art-template: ${last?.message || ''}`);
}
/**
 * puppeteer 模块的可用形态归一：CJS 导出 / ESM 命名空间（.default）/ 带 __esModule 的互操作对象。
 * 统一取出真正的模块对象，调用方只看 `.launch`。
 */
let cachedPuppeteer = null;
function unwrapPuppeteer(mod) {
    if (!mod)
        return null;
    const cands = [mod, mod.default, mod.default?.default];
    for (const c of cands) {
        if (c && typeof c.launch === 'function')
            return c;
    }
    return null;
}
/**
 * 所有可能装着 puppeteer 的「宿主根目录」：Karin 根、插件根，以及宿主 .pnpm 里的实际包目录。
 * pnpm 严格隔离下，插件目录解析不到宿主的 puppeteer，但它的确在宿主 .pnpm 里躺着。
 */
function puppeteerRoots() {
    const out = [];
    const push = (p) => {
        const r = path.resolve(p);
        if (!out.includes(r))
            out.push(r);
    };
    if (karinPath)
        push(karinPath);
    push(pluginPath);
    for (const root of [...out]) {
        const pnpm = path.join(root, 'node_modules/.pnpm');
        let entries = [];
        try {
            entries = fs.readdirSync(pnpm);
        }
        catch {
            continue;
        }
        for (const dir of entries) {
            if (!/^(?:puppeteer|puppeteer-core|@karinjs\+plugin-puppeteer)@/.test(dir))
                continue;
            // pnpm 目录里实际包都在 node_modules/<pkg>（含 @karinjs/plugin-puppeteer 的依赖树）
            const base = path.join(pnpm, dir, 'node_modules');
            push(base);
            if (dir.startsWith('@karinjs+plugin-puppeteer@')) {
                push(path.join(base, '@karinjs', 'plugin-puppeteer'));
                push(path.join(base, 'puppeteer'));
                push(path.join(base, 'puppeteer-core'));
            }
        }
    }
    return out;
}
/**
 * 同步加载 puppeteer（`require`）：插件自身或宿主已装 CJS 入口时最快。
 * Karin 宿主里 puppeteer 是原生 ESM（package.json type=module），require 会抛
 * ERR_REQUIRE_ESM —— 这种情况返回 null，由 loadPuppeteerAsync 的 import() 兜底。
 */
export function loadPuppeteer() {
    const roots = puppeteerRoots();
    const tries = [];
    for (const root of roots) {
        for (const name of ['puppeteer', 'puppeteer-core']) {
            // 只对根目录里有 package.json 的目录 resolve，避免在随机目录里乱找
            const base = path.join(root, 'package.json');
            if (!fs.existsSync(base))
                continue;
            tries.push(() => createRequire(base)(name));
        }
    }
    tries.push(() => require('puppeteer'));
    if (resolveExecutablePath())
        tries.push(() => require('puppeteer-core'));
    for (const fn of tries) {
        try {
            const mod = unwrapPuppeteer(fn());
            if (mod) {
                cachedPuppeteer = mod;
                return mod;
            }
        }
        catch {
            /* next */
        }
    }
    return null;
}
/** 完整版 puppeteer 自带 executablePath()，可直接拿到已下载的 Chromium */
function rememberExecutablePath(mod) {
    if (cachedExecutablePath !== undefined || typeof mod?.executablePath !== 'function')
        return;
    try {
        const p = mod.executablePath();
        if (p && fs.existsSync(p))
            cachedExecutablePath = p;
    }
    catch {
        /* ignore */
    }
}
/**
 * 异步加载 puppeteer：优先同步 require，失败则逐宿主根动态 import() 真正的 ESM 入口。
 * 这是 Karin 下歌词视频能出卡的保底路径（宿主 puppeteer 25.x 是纯 ESM）。
 */
export async function loadPuppeteerAsync() {
    if (cachedPuppeteer?.launch) {
        rememberExecutablePath(cachedPuppeteer);
        return cachedPuppeteer;
    }
    const sync = loadPuppeteer();
    if (sync) {
        rememberExecutablePath(sync);
        return sync;
    }
    const roots = puppeteerRoots();
    // 候选入口：先按宿主 package.json 解析真实入口（pnpm 链接 / 嵌套依赖都能找到），
    // 再试两种固定布局（puppeteer 25.x lib/puppeteer、旧版 lib/esm）。
    const primary = [];
    const fallback = [];
    const add = (list, f) => {
        try {
            if (fs.existsSync(f) && !list.includes(f) && !primary.includes(f))
                list.push(f);
        }
        catch {
            /* ignore */
        }
    };
    for (const root of roots) {
        const pkgFile = path.join(root, 'package.json');
        if (!fs.existsSync(pkgFile))
            continue;
        for (const name of ['puppeteer', 'puppeteer-core']) {
            try {
                const resolved = createRequire(pkgFile).resolve(name);
                if (resolved && /\.(?:m?js|cjs)$/.test(resolved))
                    add(primary, resolved);
            }
            catch {
                /* 该根没有这个包 */
            }
        }
    }
    for (const root of roots) {
        for (const name of ['puppeteer', 'puppeteer-core']) {
            add(fallback, path.join(root, 'node_modules', name, 'lib', 'puppeteer', 'puppeteer.js'));
            add(fallback, path.join(root, 'node_modules', name, 'lib', 'esm', 'puppeteer', 'puppeteer.js'));
        }
    }
    const entries = [...primary, ...fallback];
    for (const entry of entries) {
        try {
            const mod = await import(pathToFileURL(entry).href);
            const p = unwrapPuppeteer(mod);
            if (p) {
                cachedPuppeteer = p;
                rememberExecutablePath(p);
                logInfo(`[qqmusic-plugin] 已通过 ESM 加载 puppeteer: ${entry}`);
                return p;
            }
        }
        catch {
            /* 换下一个入口 */
        }
    }
    return null;
}
/**
 * 编译模板并落盘成可直接截图的 HTML
 * 导出给 scripts/preview-cards.mjs 复用 —— 本地预览必须走**同一条**路径变换，
 * 否则预览看到的和真机发出去的会不一致。
 * @returns {{outFile:string, tpl:{file:string, from:string, fallback:boolean}}}
 */
export function renderHtmlFile(data, card, theme, { bgUrl = '' } = {}) {
    const art = loadArtTemplate();
    const tpl = templateFile(theme, card);
    if (!tpl.file) {
        throw new Error(`模板不存在: ${card}（主题 ${theme.id} 与 ${DEFAULT_THEME} 下都没有）`);
    }
    // 热更新：文件改过就让 art-template 丢掉这份编译缓存。
    // 它默认按文件名永久缓存编译结果（compile/index.js:58,127），不失效的话
    // 改了模板必须重启机器人 —— 这就是「热更新」要解决的那件事。
    if (fileChanged(tpl.file))
        art.defaults?.caches?.set?.(tpl.file, undefined);
    const html = art(tpl.file, { data });
    const outDir = path.join(tempPath, 'html', pluginName, theme.id);
    ensureDir(outDir);
    const outFile = path.join(outDir, `${card}.html`);
    const resUrl = pathToFileURL(path.join(pluginPath, 'resources')).href + '/';
    const mode = theme.dark ? 'dark' : 'light';
    const hasBg = Boolean(bgUrl);
    let absHtml = html
        // 主题 / 明暗 / 时段（/ 是否有自定义背景）挂在 <html> 上：模板与 CSS 据此切样式
        //（不依赖 prefers-color-scheme，结果确定）。放在这里而不是 page.evaluate，
        // 是为了所有回退路径都吃得到。
        .replace(/<html\b([^>]*)>/, `<html$1 data-theme="${theme.id}" data-mode="${mode}" data-time="${theme.period || 'day'}"${hasBg ? ' data-bg="1"' : ''}>`)
        .replace(/src="(\.\/)?resources\//g, `src="${resUrl}`)
        // 主题的共享样式用 <link href="resources/themes/<id>/_base.css"> 引入，这条同样要改写
        .replace(/href="(\.\/)?resources\//g, `href="${resUrl}`)
        .replace(/url\((['"]?)(\.\/)?resources\//g, `url($1${resUrl}`);
    // 背景图地址随配置变，没法写进静态主题 CSS —— 渲染时内联一个变量进去
    if (hasBg) {
        absHtml = absHtml.replace(/<\/head>/i, `<style>:root{--bg-image:url("${bgUrl}")}</style></head>`);
    }
    fs.writeFileSync(outFile, absHtml, 'utf8');
    return { outFile, tpl };
}
/**
 * 通用卡片渲染：直连 puppeteer → Karin 宿主渲染器
 * @param {object} e
 * @param {object} data 模板数据
 * @param {string} tplName 模板目录名（与 html 文件同名）
 */
export async function renderCard(e, data, card = 'qqmusic-status') {
    const cfg = getCfg();
    if (card === 'qqmusic-list' || card === 'qqmusic-detail' || card === 'qqmusic-player') {
        data = { ...data, pickMediaStyle: cfg.pickMediaStyle || 'vinyl' };
    }
    const theme = resolveTheme(cfg);
    if (theme.fallback) {
        logWarn(`[qqmusic-plugin] 主题「${theme.requested}」不存在，已回落 ${DEFAULT_THEME}（可用主题见 #qqm界面）`);
    }
    const tpl = templateFile(theme, card);
    // 自定义背景：只有声明了 bg 能力的主题（apple / nebula / multi）才接管；取不到就回落主题自带底色。
    // 整段包起来 —— 背景是锦上添花，绝不能因为它让卡片发不出去。
    let bg = null;
    if (theme.manifest?.bg === true) {
        try {
            const { resolveBackground } = await import('./background.js');
            bg = await resolveBackground(cfg);
        }
        catch (err) {
            logWarn(`[qqmusic-plugin] 背景解析异常：${err.message}`);
        }
    }
    const bgUrl = bg?.url || '';
    const vw = card === 'qqmusic-player' ? Math.max(920, Math.min(1760, Number(data.cardWidth) || 920)) : viewportWidthOf(theme, card);
    // 格式跟着配置走（默认 jpeg：实测同样一张卡 4.98s/9.75MB → 0.56s/1.44MB）
    // 输出方式：static 静态图片 / motion 实况照片 / video 歌词视频，且只允许影响歌词播放器卡
    // （qqmusic-player）。列表/详情/解析/状态等一律静态图片——按 card 名直接兜底，
    // 不依赖 theme.js 的版本（旧 theme.js 叠加增量热更时，详情卡也不会再被渲染成视频/实况）。
    const outputMode = card === 'qqmusic-player' ? cardOutputModeFor(card, cfg) : 'static';
    const videoMode = outputMode === 'video';
    const motionMode = outputMode === 'motion';
    const format = videoMode || motionMode ? 'jpeg' : imageFormatOf(cfg);
    const videoFile = videoMode ? makeVideoPath(theme, card) : '';
    let outFile = '';
    try {
        ;
        ({ outFile } = renderHtmlFile(data, card, theme, { bgUrl }));
    }
    catch (err) {
        logWarn(`[qqmusic-plugin] ${card} 模板渲染失败: ${err.message}`);
        return null;
    }
    // 静态卡优先走 Karin 官方渲染（node-karin 的 render 管理器 + 宿主装的
    // @karinjs/plugin-puppeteer 等渲染器）；没有渲染器或出图失败再走下面的直连截图。
    if (!videoMode && !motionMode) {
        try {
            const img = await screenshotViaKarin(outFile, { viewportWidth: vw, format });
            if (img) {
                logInfo(`[qqmusic-plugin] ${card} 截图成功 (karin · ${format} · 主题 ${theme.id}${theme.dark ? '·深色' : ''})`);
                return img;
            }
        }
        catch (err) {
            logWarn(`[qqmusic-plugin] karin 渲染失败 (${card}): ${err.message}`);
        }
    }
    // 直连 puppeteer：实况照片 / 歌词视频只能走这里；静态卡在官方渲染不可用时兜底。
    try {
        const buf = await screenshotDirect(outFile, {
            viewportWidth: vw,
            pageBg: pageBgOf(theme),
            format,
            motion: motionMode,
            video: videoMode ? { card, data, target: videoFile } : null,
        });
        if (videoFile && fs.existsSync(videoFile) && fs.statSync(videoFile).size > 0) {
            const videoSeg = await toSegmentVideo(videoFile, videoTitle(data, card));
            if (videoSeg) {
                scheduleVideoCleanup(videoFile, cfg);
                logInfo(`[qqmusic-plugin] ${card} 视频生成成功 (video · 主题 ${theme.id}${theme.dark ? '·深色' : ''}${bg ? `·背景${bg.source === 'file' ? '本地' : `远端/${bg.from}`}` : ''}) ${(fs.statSync(videoFile).size / 1024).toFixed(1)}KB`);
                return videoSeg;
            }
            try {
                fs.unlinkSync(videoFile);
            }
            catch {
                /* ignore */
            }
        }
        // ⚠️ 扩展名要跟着格式走：把 JPEG 字节写进 `.png` 文件是骗人的（谁打开都会以为文件坏了）
        const motionSuffix = motionMode && buf.subarray(0, 2048).includes('Camera:MotionPhoto=') ? '.MP' : '';
        const shotFile = path.join(tempPath, `${theme.id}-${card}${motionSuffix}.${format === 'png' ? 'png' : 'jpg'}`);
        ensureDir(path.dirname(shotFile));
        fs.writeFileSync(shotFile, buf);
        logInfo(`[qqmusic-plugin] ${card} 截图成功 (direct · ${format} · 主题 ${theme.id}${theme.dark ? '·深色' : ''}${bg ? `·背景${bg.source === 'file' ? '本地' : `远端/${bg.from}`}` : ''}) ${(buf.length / 1024).toFixed(1)}KB`);
        return await toSegmentImage(buf);
    }
    catch (err) {
        logWarn(`[qqmusic-plugin] direct 截图失败 (${card}): ${err.message}`);
    }
    return null;
}
/**
 * Karin 官方渲染器出图：node-karin 的 render 管理器（宿主装了 @karinjs/plugin-puppeteer 等）。
 * 复用已落盘的 HTML；参数对齐直连路径：视口宽、3x DPR、.page 元素、jpeg 质量、waitUntil load。
 * 没有注册任何渲染器时返回 null（不抛错），由调用方回落到直连截图。
 */
async function screenshotViaKarin(outFile, { viewportWidth = 640, format = 'jpeg', quality = IMAGE_QUALITY } = {}) {
    const cache = await loadKarinRender();
    if (!cache || typeof cache.render !== 'function')
        return null;
    if ((await karinRenderCount()) <= 0)
        return null;
    const type = format === 'png' ? 'png' : 'jpeg';
    const result = await cache.render({
        file: outFile,
        name: 'qqmusic',
        selector: '.page',
        type,
        ...(type === 'jpeg' ? { quality: Math.min(100, Math.max(60, Number(quality) || IMAGE_QUALITY)) } : {}),
        setViewport: { width: viewportWidth, height: 2200, deviceScaleFactor: 3 },
        pageGotoParams: { waitUntil: 'load' },
    });
    const b64 = Array.isArray(result) ? result[0] : result;
    if (!b64)
        return null;
    return await toSegmentImageFromBase64(b64);
}
/**
 * 清掉全部模板编译缓存 + 主题缓存（#qqm界面 重载）
 * 平时靠 mtime 自动失效；这条用于一次改了一批文件后强制重来。
 */
export function reloadTemplates() {
    invalidateThemeCache();
    clearGuideCache(); // 帮助卡缓存也一起丢（它存的是**图片**，模板改了必须重截）
    try {
        loadArtTemplate().defaults?.caches?.reset?.();
    }
    catch {
        /* art-template 不可用时无所谓 */
    }
}
/** 底色是不是深色（决定把 prefers-color-scheme 模拟成哪边） */
function isDarkBg(color) {
    const m = String(color || '').match(/^#?([0-9a-fA-F]{6})$/);
    if (!m)
        return false;
    const n = parseInt(m[1], 16);
    const r = (n >> 16) & 255;
    const g = (n >> 8) & 255;
    const b = n & 255;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}
// ──────────── 共用 Chrome 实例 ────────────
/**
 * 为什么复用：原来**每张卡**都 launch + close 一次 Chrome，实测 launch 545~1368ms、
 * close 232~256ms —— 每张卡白烧 0.8~1.6s，而截图本身才 ~600ms。卡片是高频操作
 * （点歌 / 排行 / 新歌 / 歌手 / 歌单 / 帮助 / 状态全是图），这笔开销直接落在「发指令到出图」上。
 *
 * 兜底三件事，保证不会「越复用越脏」：
 *   · 空闲 5 分钟自动关（别让一个 headless Chrome 常驻吃内存）
 *   · 断开（崩了 / 被杀了）→ 清引用，下一次自己重启
 *   · 渲染抛错 → 丢掉这份实例，与「每张卡都是干净浏览器」的老行为一致
 * 退出时用 kill 收尾（`exit` 里不能 await，也没必要优雅关）。
 */
let sharedBrowser = null; // Promise<Browser> | null —— 并发 launch 只留一份
let sharedBrowserRef = null; // 已就绪的 Browser（空闲关闭 / 退出钩子要同步拿到它）
let sharedIdleTimer = null;
const BROWSER_IDLE_MS = 5 * 60 * 1000;
/** 在 puppeteer / playwright / Karin 缓存目录里找已下载的 Chromium（puppeteer-core 不自带浏览器） */
function findCachedChrome(extraRoots = []) {
    const homes = [os.homedir(), process.env.HOME, '/root'].filter(Boolean);
    const roots = [...extraRoots];
    for (const home of homes) {
        roots.push(path.join(home, '.cache', 'puppeteer'));
        roots.push(path.join(home, '.cache', 'ms-playwright'));
        roots.push(path.join(home, '.local', 'share', 'puppeteer'));
    }
    if (karinPath) {
        roots.push(path.join(karinPath, '.cache', 'puppeteer'));
        roots.push(path.join(karinPath, '@karinjs', 'cache', 'puppeteer'));
    }
    const rels = [
        ['chrome-linux64', 'chrome'],
        ['chrome-linux', 'chrome'],
        ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
        ['chrome-win64', 'chrome.exe'],
        ['chrome-win', 'chrome.exe'],
        ['chrome-linux', 'headless_shell'],
        ['chrome-linux64', 'headless_shell'],
    ];
    for (const root of roots) {
        let dirs = [];
        try {
            dirs = fs.readdirSync(root).sort().reverse();
        }
        catch {
            continue;
        }
        for (const dir of dirs) {
            const sub = path.join(root, dir);
            let nested = [];
            try {
                nested = fs.readdirSync(sub).sort().reverse();
            }
            catch {
                /* ignore */
            }
            for (const base of [sub, ...nested.map((n) => path.join(sub, n))]) {
                for (const rel of rels) {
                    const p = path.join(base, ...rel);
                    if (fs.existsSync(p))
                        return p;
                }
            }
        }
    }
    return undefined;
}
/** 解析一次 Chrome 路径就够（原来每张卡都要 fs.existsSync 六遍） */
let cachedExecutablePath;
export function resolveExecutablePath() {
    if (cachedExecutablePath !== undefined)
        return cachedExecutablePath;
    const explicitCacheRoot = String(process.env.QQM_CHROME_CACHE_ROOT || '').trim();
    cachedExecutablePath =
        [process.env.PUPPETEER_EXECUTABLE_PATH, process.env.QQM_CHROME_PATH, process.env.CHROME_PATH]
            .filter(Boolean)
            .find((p) => fs.existsSync(p)) ||
            (explicitCacheRoot ? findCachedChrome([explicitCacheRoot]) : undefined) ||
            [
                'C:/Program Files/Google/Chrome/Application/chrome.exe',
                'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
                '/usr/bin/google-chrome',
                '/usr/bin/google-chrome-stable',
                '/usr/bin/chromium',
                '/usr/bin/chromium-browser',
                '/opt/google/chrome/chrome',
            ].find((p) => fs.existsSync(p)) ||
            findCachedChrome();
    return cachedExecutablePath;
}
/** 关一个实例，吞掉所有失败（关不掉不该盖住真正的截图错误） */
async function closeBrowserQuietly(browser) {
    try {
        await browser?.close?.();
    }
    catch {
        /* ignore */
    }
}
/** 丢掉当前实例：清引用 + 关掉；下一次调用会自己重启 */
function dropSharedBrowser() {
    const b = sharedBrowserRef;
    sharedBrowser = null;
    sharedBrowserRef = null;
    if (sharedIdleTimer) {
        clearTimeout(sharedIdleTimer);
        sharedIdleTimer = null;
    }
    if (b)
        closeBrowserQuietly(b);
}
/** 用完往后推一次「空闲就关」 */
function scheduleIdleClose() {
    if (sharedIdleTimer)
        clearTimeout(sharedIdleTimer);
    sharedIdleTimer = setTimeout(() => {
        sharedIdleTimer = null;
        dropSharedBrowser();
    }, BROWSER_IDLE_MS);
    sharedIdleTimer.unref?.();
}
/** 浏览器启动参数：共享实例与视频并行 worker 共用，避免两处参数漂移 */
function lowResourceMode() {
    // 画质优先：只有可用内存确实紧张时才关闭 Chromium GPU 合成；
    // 内存未知时才退回按核数判断。这样 4 核但内存充足的机器仍保持原 GPU 渲染路径。
    try {
        const memMb = availableMemoryMb();
        if (memMb != null && memMb > 0)
            return memMb < 3072;
    }
    catch { /* ignore */ }
    const cores = typeof os.availableParallelism === 'function'
        ? os.availableParallelism()
        : (os.cpus()?.length || 4);
    return cores <= 4;
}
function browserLaunchOptions() {
    const args = [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--font-render-hinting=none',
        '--enable-font-antialiasing',
        '--hide-scrollbars',
    ];
    // 低配机器无硬件加速收益，关闭 GPU/SwiftShader 合成路径可把预烘焙峰值内存降一半左右。
    const forced = String(process.env.QQM_CHROME_DISABLE_GPU ?? '').trim().toLowerCase();
    const disableGpu = forced === '1' || forced === 'true'
        ? true
        : forced === '0' || forced === 'false'
            ? false
            : lowResourceMode();
    if (disableGpu && !args.includes('--disable-gpu'))
        args.push('--disable-gpu');
    const executablePath = resolveExecutablePath();
    return {
        headless: 'new',
        // puppeteer-core 不接受 executablePath: undefined；找不到时留空让它用自身默认路径
        ...(executablePath ? { executablePath } : {}),
        args,
    };
}
// 同一进程内的视频任务串行执行，避免低内存机器上多个卡片同时启动浏览器/FFmpeg 叠加爆内存。
let videoQueue = Promise.resolve();
function withVideoSlot(task) {
    const next = videoQueue.then(task, task); // async-ok: videoQueue 恒为 Promise（Promise.resolve() 起，next.then 回填）
    videoQueue = next.then(() => { }, () => { }); // async-ok: 同上，next 是 .then 的返回值（Promise）
    return next;
}
/** 视频 worker 浏览器：主页面加载的同时并行预热，歌词视频开始时直接可用 */
function createWorkerPool(puppeteer, url, count) {
    const jobs = [];
    let created = 0;
    const launch = () => {
        const job = (async () => {
            const workerBrowser = await puppeteer.launch(browserLaunchOptions());
            try {
                const workerPage = await workerBrowser.newPage();
                await workerPage.goto(url, { waitUntil: 'load', timeout: 60000 });
                await workerPage.evaluate(async () => {
                    try {
                        await document.fonts?.ready;
                    }
                    catch {
                        /* ignore */
                    }
                    await Promise.allSettled([...document.images].map((img) => img.decode?.() || Promise.resolve()));
                });
                return {
                    page: workerPage,
                    ready: true,
                    close: () => {
                        // 直接结束子进程，别让 browser.close() 的优雅退出拖慢整张卡的返回
                        try {
                            workerBrowser.process()?.kill();
                        }
                        catch { /* ignore */ }
                        return Promise.resolve(workerBrowser.close()).catch(() => { });
                    },
                };
            }
            catch (err) {
                await Promise.resolve(workerBrowser.close()).catch(() => { });
                throw err;
            }
        })();
        jobs.push(job);
        return job;
    };
    return {
        next: () => (created < count ? (created++, launch()) : null),
        closeAll: () => {
            for (const job of jobs)
                Promise.resolve(job).then((worker) => worker?.close?.()).catch(() => { });
        },
    };
}
/** 拿一个可用浏览器：有活的就复用；没有（或上次 launch 就失败）就新起一个 */
async function acquireBrowser(puppeteer) {
    if (sharedBrowser) {
        let alive = null;
        try {
            alive = await sharedBrowser;
        }
        catch {
            alive = null; // 上一次 launch 失败了 → 重来
        }
        if (alive?.connected)
            return alive;
        sharedBrowser = null;
        sharedBrowserRef = null;
    }
    const launching = puppeteer.launch(browserLaunchOptions());
    sharedBrowser = launching;
    let browser;
    try {
        browser = await launching;
    }
    catch (err) {
        if (sharedBrowser === launching)
            sharedBrowser = null;
        throw err;
    }
    sharedBrowserRef = browser;
    browser.once('disconnected', () => {
        if (sharedBrowserRef === browser) {
            sharedBrowser = null;
            sharedBrowserRef = null;
        }
    });
    // 别让 Chrome 把机器人进程钉住（进程退出时不该等它）
    try {
        browser.process()?.unref?.();
    }
    catch {
        /* 拿不到进程就算了 */
    }
    return browser;
}
process.once('exit', () => {
    try {
        sharedBrowserRef?.process?.()?.kill?.();
    }
    catch {
        /* 退出路径上别抛 */
    }
});
/** 直连 Chrome 截图（导出给本地预览复用，保证与真机同一套参数） */
// 图片格式的定义在 utils/theme.js（那边是轻量模块，设置卡/Karin WebUI 也要读同一份）——
// 这里**转发导出**，免得调用方为了三个常量去记两个地方。
export { DEFAULT_IMAGE_FORMAT, IMAGE_QUALITY, imageFormatOf } from './theme.js';
/**
 * 卡片的 devicePixelRatio：按**像素预算**定，不再对每张卡一律 3
 *
 * 实测（2026-09-30 本机 Chrome，2.0 帮助卡 648×2115 CSS，见 temp/bench-dpr.mjs）：
 *   dpr3 = 1944×6345 = **1230 万像素** → 单张 JPEG 897KB，截图 344ms
 *   dpr2 = 1296×4230 = **548 万像素** → 单张 JPEG 494KB，截图 152ms（≈ 像素比的 2.26×）
 * 像素数直接决定光栅与 JPEG 编码的耗时 —— 在**性能不高的服务器**上（尤其缺 GPU 的容器，
 * 光栅走 SwiftShader 软件合成）这是最贵的一步；而这**张图每发一次都要上传给 QQ**，
 * 体积减半就是上传时间减半（"卡片半天发不出去"多半就是它）。
 *
 * 观感上 2 倍足够：卡片显示宽度约 400~600 CSS px，1296px 的源图在手机上已接近 1:1。
 *
 * 预算 8M 的取法（对着现有真卡片高度逐张算过，数据见 temp/preview/*.png）：
 *   · 超预算 → 降 2：2.0 帮助卡 12.3M、2.0 设置卡 9.0M、`#qqm帮助 全部` ≈20M
 *   · 不超   → 保持 3（小字更锐）：状态 3.9M、详情 4.8M、热搜 5.9M、列表 6.2M、平台 ≈6.5M
 */
export const CARD_PIXEL_BUDGET = 8e6;
/** 纯函数，便于单测：给定卡片 CSS 宽高，返回该用几倍（1/2/3） */
export function deviceScaleFor(cssWidth, cssHeight, budget = CARD_PIXEL_BUDGET) {
    const w = Number(cssWidth) > 0 ? Number(cssWidth) : 0;
    const h = Number(cssHeight) > 0 ? Number(cssHeight) : 0;
    if (!w || !h)
        return 3; // 量不到尺寸时保持老行为，别猜
    return w * h * 9 <= budget ? 3 : 2;
}
/**
 * 等「页面真的落定」：连等 n 帧（默认 2 帧 = 一次布局 + 一次绘制）再截图。
 *
 * 为什么不再用固定睡眠（原来是 `setTimeout(200)`，重设视口后再 `setTimeout(80)`）：
 * 那是**赌** —— 赌这台机器 200ms 内画完了。实测（temp/bench-help.mjs）：
 *   · 快机器上纯属白等：真正需要的只有 ~30ms（双 rAF 实测 31 / 21ms），单张卡白扔 ~200ms；
 *   · 慢机器上又赌不赢：2C2G 上一帧就可能上百毫秒，200ms 根本不够。
 * rAF 是浏览器自己给的信号——帧真出来了才回调：快机器立刻过，慢机器自动多等，两头都对。
 * 实测两张真帮助卡「死等 vs 双 rAF」截图字节**完全一致**（像素没变，只是不白等了）。
 *
 * ⚠️ 兜底（timeoutMs）：**后台标签页不派发 rAF**（Chrome 对不可见页面会挂起动画帧）。
 * 同时渲染两张卡时就有页面可能不是前台 —— 纯 rAF 会永远等不到回调、卡死不发图。
 * 所以封一个上限：到点就走（截图本身会强制把元素画出来，结果仍然是对的）。
 * 正常路径永远走不到这个兜底（实测 20~35ms），它只是"绝不死等"的保险丝。
 */
function waitFrames(page, n = 2, timeoutMs = 1000) {
    return page.evaluate((k, t) => new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done)
                return;
            done = true;
            clearTimeout(timer);
            resolve(1);
        };
        const timer = setTimeout(finish, t);
        let left = k;
        const tick = () => (--left <= 0 ? finish() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
    }), n, timeoutMs);
}
export async function screenshotDirect(htmlFile, { viewportWidth = 640, pageBg = '#F2F2F7', format = 'png', quality = IMAGE_QUALITY, video = null, motion = false } = {}) {
    // 视频卡片默认输出一行阶段耗时，便于定位「CPU 只满载一小会儿、总耗时 2~3 分钟」的等待来源
    const timing = video ? { t0: Date.now(), marks: [] } : null;
    if (timing && Number(video.audioMs) > 0)
        timing.marks.push(`audio=${(Number(video.audioMs) / 1000).toFixed(1)}s`);
    const mark = (name) => {
        if (timing)
            timing.marks.push(`${name}=${((Date.now() - timing.t0) / 1000).toFixed(1)}s`);
    };
    const logTiming = (extra = '') => {
        if (timing?.marks.length)
            logInfo(`[qqmusic] 视频卡片阶段耗时: ${timing.marks.join(' ')}${extra}`);
    };
    const puppeteer = await loadPuppeteerAsync();
    if (!puppeteer?.launch) {
        const hint = '未找到 puppeteer（歌词视频需直连浏览器）：请在 Karin 安装 @karinjs/plugin-puppeteer 或 puppeteer-core';
        if (!video)
            throw new Error(hint);
        // 视频卡：找不到浏览器就没法录帧，直接回落静态图，别再在截图阶段二次报错
        logWarn(`[qqmusic-plugin] ${hint}，视频卡片跳过`);
        return null;
    }
    // 注意：不要再叠 --force-device-scale-factor，交给 viewport.deviceScaleFactor
    // 过高 dpr 在部分 Chrome 上会二次缩放导致糊字
    const dpr = 3;
    // 歌词播放器视频不需要先截一张 3x 静态大图：成功时 buf 根本不会被用到，失败再补截
    const lyricVideo = Boolean(video?.target && video.card === 'qqmusic-player');
    let workerPool = null;
    // 快速视频引擎（默认）只用当前页面预烘焙 + FFmpeg 合成，完全不消费 workerPool；
    // 提前预热最多 11 个 Chromium 会与预烘焙/编码抢 CPU 和内存，推迟到真正回退逐帧管线时再创建。
    const ensureWorkerPool = () => {
        if (workerPool)
            return workerPool;
        const extra = Math.max(0, Math.min(11, (os.cpus()?.length || 4) - 2));
        if (extra > 0)
            workerPool = createWorkerPool(puppeteer, pathToFileURL(htmlFile).href, extra);
        return workerPool;
    };
    const browser = await acquireBrowser(puppeteer);
    mark('browser');
    let page = null;
    try {
        page = await browser.newPage();
        await page.setViewport({
            width: viewportWidth,
            height: 2200,
            deviceScaleFactor: lyricVideo ? 1 : dpr,
        });
        await page.emulateMediaFeatures?.([
            { name: 'prefers-color-scheme', value: pageBg && isDarkBg(pageBg) ? 'dark' : 'light' },
        ]);
        // waitUntil 用 'load'，**别改回 networkidle0**
        // 实测（2026-09-24 本机 Chrome）：同一个卡片页，networkidle0 的 goto 要 ~975ms，
        // 'load' 只要 ~65ms —— networkidle0 必须等满 500ms 静默窗口，file:// 上经常等两轮。
        // 8 张真卡片 A/B 对比：7 张 PNG **字节完全一致**，剩下那张复测 4 次也一致；
        // 单张总耗时 1.67s → 0.69s。
        // 为什么敢用 'load'：页面没有"晚到的资源" —— 44 个模板里一个 <script> 都没有、
        // 也没有远程字体（远程背景图本身算在 load 事件里），而且下面还显式等了
        // document.fonts.ready + 200ms 落定。
        await page.goto(pathToFileURL(htmlFile).href, {
            waitUntil: 'load',
            timeout: 60000,
        });
        const fontProbe = await page.evaluate(async (bg) => {
            // 用不透明底色（由主题 manifest 给）：QQ 端会把透明 PNG 填成纯白，所以不能留透明
            document.documentElement.style.background = bg;
            document.body.style.background = bg;
            document.documentElement.style.width = 'fit-content';
            document.body.style.width = 'fit-content';
            document.documentElement.style.margin = '0';
            document.body.style.margin = '0';
            if (document.fonts?.ready) {
                try {
                    await document.fonts.ready;
                }
                catch {
                    /* ignore */
                }
            }
            // 顺手报一下：这台机器实际装了这个主题字体栈里的哪几个（见 logFontProbeOnce）
            try {
                const stack = String(getComputedStyle(document.body).fontFamily || '');
                const families = stack
                    .split(',')
                    .map((s) => s.trim().replace(/^["']|["']$/g, ''))
                    .filter(Boolean);
                // ⚠️ 别用 document.fonts.check()：它对系统字体**永远回 true**（假阳性，实测全绿）。
                //    可靠的土办法是"量宽度"：同一个字符串换字体画出来宽度一样，说明前者没生效。
                const measure = (fontFamily) => {
                    const ctx = document.createElement('canvas').getContext('2d');
                    ctx.font = `400 40px ${fontFamily}`;
                    return ctx.measureText('中文测试 Ag').width;
                };
                const base = measure('monospace');
                const hit = families.filter((f) => {
                    if (/^(sans-serif|serif|monospace|system-ui)$/i.test(f))
                        return false;
                    try {
                        return Math.abs(measure(`"${f}", monospace`) - base) > 0.5;
                    }
                    catch {
                        return false;
                    }
                });
                return { stack, families, hit };
            }
            catch {
                return null;
            }
        }, pageBg);
        logFontProbeOnce(fontProbe);
        // 字体就绪（上面 evaluate 里等过 document.fonts.ready）后再等两帧，让重排的结果画出来。
        // 这一句以前是 `setTimeout(200)`（见 waitFrames 头部的实测：白等 ~170ms/张）
        await waitFrames(page);
        mark('page');
        // 截 .page（含浅绿底 + 卡片），整图不透明，避免协议把透明填白
        const el = (await page.$('.page')) || (await page.$('.card')) || (await page.$('body'));
        const box = await el.boundingBox();
        if (box && !lyricVideo) {
            const needW = Math.ceil(box.x + box.width + 4);
            const needH = Math.ceil(box.y + box.height + 4);
            const cur = page.viewport();
            // 长卡按**像素预算**降 dpr（见 deviceScaleFor 头部的实测：帮助卡 1230 万 → 548 万像素）。
            // 短卡 want === 3 === 初值 → 条件不成立，一次 setViewport 都不多花，行为与以前逐字一致。
            const want = deviceScaleFor(box.width, box.height);
            if (needW > cur.width || needH > cur.height || want !== dpr) {
                await page.setViewport({
                    width: Math.max(cur.width, needW),
                    height: Math.max(cur.height, needH),
                    deviceScaleFactor: want,
                });
                // 换 dpr = 整页重排重画：等两帧再截，别拿重排前的画面（以前死等 80ms）
                await waitFrames(page);
            }
        }
        // 元素截图：格式跟着配置走（jpeg 默认，见 screenshotDirect 头部的实测数据）
        const type = format === 'png' ? 'png' : 'jpeg';
        const captureStill = async () => {
            const buff = await el.screenshot({
                type,
                ...(type === 'jpeg' ? { quality: Math.min(100, Math.max(60, Number(quality) || IMAGE_QUALITY)) } : {}),
                // 不透明导出，兼容 QQ / ICQQ / NapCat 对透明 PNG 的白底处理
                omitBackground: false,
                captureBeyondViewport: false,
            });
            return Buffer.isBuffer(buff) ? buff : Buffer.from(buff);
        };
        let still = lyricVideo ? null : await captureStill();
        let videoOk = false;
        if (motion && type === 'jpeg') {
            try {
                return await animatePhoto(page, el, still);
            }
            catch (err) {
                logWarn('[qqmusic-plugin] 实况生成失败，保留静态照片: ' + err.message);
            }
        }
        if (video?.target) {
            try {
                let timer;
                try {
                    await Promise.race([
                        withVideoSlot(async () => {
                            mark('slot');
                            return recordCardVideo(page, video.target, {
                                card: video.card,
                                data: video.data,
                                // 并行渲染歌词视频时每个 worker 用独立浏览器，避免后台标签页被 Chrome 冻结；
                                // 优先取主页面加载期间已经预热好的 worker
                                launchWorker: () => {
                                    const queued = ensureWorkerPool()?.next();
                                    if (queued)
                                        return queued;
                                    return (async () => {
                                        const workerBrowser = await puppeteer.launch(browserLaunchOptions());
                                        try {
                                            const workerPage = await workerBrowser.newPage();
                                            return {
                                                page: workerPage,
                                                close: () => {
                                                    try {
                                                        workerBrowser.process()?.kill();
                                                    }
                                                    catch { /* ignore */ }
                                                    return Promise.resolve(workerBrowser.close()).catch(() => { });
                                                },
                                            };
                                        }
                                        catch (err) {
                                            await Promise.resolve(workerBrowser.close()).catch(() => { });
                                            throw err;
                                        }
                                    })();
                                },
                            });
                        }),
                        new Promise((_, reject) => {
                            timer = setTimeout(() => reject(new Error('视频生成超时')), 900000);
                            timer.unref?.();
                        }),
                    ]);
                }
                finally {
                    clearTimeout(timer);
                }
                mark('video');
                if (!fs.existsSync(video.target) || !fs.statSync(video.target).size) {
                    throw new Error('未产出视频文件');
                }
                videoOk = true;
            }
            catch (err) {
                try {
                    fs.unlinkSync(video.target);
                }
                catch {
                    /* ignore */
                }
                logWarn('[qqmusic-plugin] 视频卡片生成失败，回退静态图: ' + err.message);
            }
        }
        if (!still && !videoOk) {
            // 视频失败（或没有产出）时才补截静态图，作为回退发给用户
            if (lyricVideo) {
                await page.setViewport({ width: viewportWidth, height: 2200, deviceScaleFactor: dpr });
                await waitFrames(page);
            }
            still = await captureStill();
        }
        return still;
    }
    catch (err) {
        // 渲染出错 → 丢掉这份实例：下次自己重启，与「每张卡都是干净浏览器」的老行为一致
        dropSharedBrowser();
        throw err;
    }
    finally {
        // 复用同一个浏览器时**必须**关页：不关就是每截一张漏一个 page
        //（老代码靠 browser.close() 顺带兜住了这件事）
        try {
            await page?.close?.();
        }
        catch {
            /* ignore */
        }
        workerPool?.closeAll();
        scheduleIdleClose();
        logTiming();
    }
}
/** 关掉共用的 Chrome（预览脚本这类「跑完就退」的场景用；机器人运行时不需要调） */
export async function closeDirectBrowser() {
    const b = sharedBrowserRef;
    sharedBrowser = null;
    sharedBrowserRef = null;
    if (sharedIdleTimer) {
        clearTimeout(sharedIdleTimer);
        sharedIdleTimer = null;
    }
    await closeBrowserQuietly(b);
}
async function toSegmentImage(buf) {
    if (!buf)
        return null;
    const file = `base64://${buf.toString('base64')}`;
    try {
        const segment = await ensureSegment();
        return segment.image(file);
    }
    catch {
        /* fallthrough */
    }
    return { type: 'image', file };
}
/** Karin 宿主渲染器返回的是 base64（可能带 data URI 前缀），归一成图片段 */
async function toSegmentImageFromBase64(b64) {
    const raw = String(b64 || '');
    if (!raw)
        return null;
    const payload = raw.includes(',') && raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
    try {
        return await toSegmentImage(Buffer.from(payload, 'base64'));
    }
    catch {
        return null;
    }
}
/** 本地 MP4 归一成视频段（适配器不支持 video 段时退回原始视频对象） */
async function toSegmentVideo(file, title = 'QQ音乐卡片') {
    if (!file || !fs.existsSync(file))
        return null;
    const name = `${title}.mp4`;
    try {
        const segment = await ensureSegment();
        if (typeof segment.video === 'function')
            return segment.video(file, name);
    }
    catch {
        /* fallthrough */
    }
    return { type: 'video', file };
}
function videoTitle(data, card) {
    const raw = String(data?.songName || data?.title || String(card).replace(/^qqmusic-/, '')).trim() ||
        'QQ音乐卡片';
    return raw.replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 40);
}
function makeVideoPath(theme, card) {
    const dir = path.join(tempPath, 'qqmusic-video');
    ensureDir(dir);
    return path.join(dir, `${theme.id}-${card}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.mp4`);
}
function scheduleVideoCleanup(file, cfg) {
    const seconds = Math.max(300, Math.min(3600, Number(cfg?.keepFileSec) || 300));
    const timer = setTimeout(() => {
        try {
            fs.unlinkSync(file);
        }
        catch {
            /* ignore */
        }
    }, seconds * 1000);
    timer.unref?.();
}
/** Platform task status card shared by QQ, Kugou and the daily plan scheduler. */
export async function renderListeningCard(e, data) {
    return renderCard(e, data, 'qqmusic-listening');
}
export async function renderStatusCard(e, data) {
    return renderCard(e, data, 'qqmusic-status');
}
/**
 * 帮助图缓存：1.x 老帮助卡（qqmusic-help）与 2.0 帮助卡（qqmusic-guide）**共用**一套
 *
 * 为什么必须缓存：帮助卡的内容**只跟"身份 + 配置 + 模板"有关**，跟"谁在什么时候发"
 * 无关 —— 十个人连发 `#qqm帮助` 没必要截十次图。直连 puppeteer 一次 1~2s
 * （2C2G 这种机器上更久：见 README「性能红线」，帮助卡还是最高的一张，1.x 卡 592×3654 CSS）。
 *
 * ⚠️ 以前只有 **2.0** 那条路有缓存，1.x 的老帮助卡是**一遍一遍现截**的 ——
 *    而默认配置（没开「？？？」）走的恰恰是老卡，于是"每次发帮助都要等好几秒"。
 *    现在两条路都过这里，键 = 模板指纹 + 主题/配置摘要 + **data 整体**（模板能看到的都在里面），
 *    所以 Karin WebUI 改了开关/平台、换了主题、改了模板、甚至只是 `#qqm帮助 全部`，下一次都会重新渲染，
 *    **不发过期图**；而同一张图正在截的时候，后面的人**跟车**（不重复开 Chrome page）。
 */
const helpCache = new Map(); // key → { img, at }
/** key → Promise<img>：同一张图正在截时的"跟车"表（见 renderHelpCardCached） */
const helpInflight = new Map();
/** 代际：clearGuideCache() 时 +1，用来丢掉"重载期间还在画的那张旧图" */
let helpCacheGen = 0;
const HELP_CACHE_TTL_MS = 10 * 60 * 1000;
/** 上限：键会随「配置 / 身份 / 主题」变，改一次 Karin WebUI 就多一个键，别让它无限长 */
const HELP_CACHE_MAX = 8;
/**
 * 缓存键（导出给单测断言"配置变了键就变"）
 *
 * **数据整体进键**，不再逐字段手抄一份 —— 手抄必然漏，原来就漏了三处：
 *   · `data.full`：nebula / multi 的帮助模板用它决定"每段只列 8 条"（`{{if data.full || index < 8}}`）
 *     → `#qqm帮助 全部` 紧跟在 `#qqm帮助` 后面会拿到**被截断的那张图**；
 *   · `data.currentSource`：nebula / multi 顶部那颗 pill 显示的就是它（按群/按人变）；
 *   · `data.apiHint`：页脚那行 API 提示。
 * 判据很简单：**模板能看到的，键里就得有**。JSON.stringify 一份 data 只要几十微秒，
 * 而它挡掉的是一次上千毫秒的重截 —— 这点成本不用省。
 */
export function guideCacheKey(data, themeId = '') {
    const cfg = getCfg();
    let payload;
    try {
        payload = JSON.stringify(data) || '';
    }
    catch {
        // 真有循环引用/不可序列化：宁可每次都重截，也不能把两张不同的卡当成同一张
        payload = String(Math.random());
    }
    return [themeId, cfg.uiTheme || '', String(cfg.uiDark ?? ''), cfg.quality || '', payload].join('\u0000');
}
/**
 * 模板指纹（文件名 + mtime）：模板被改过（比如 `#qqm更新` 拉了新版本）而进程没重启时，
 * 光靠 guideCacheKey 是看不出来的 —— 那样会发出**旧模板截的图**。加上它就安全了。
 */
function templateStamp(theme, card) {
    try {
        const f = templateFile(theme, card).file;
        return f ? `${path.basename(f)}@${fs.statSync(f).mtimeMs}` : '';
    }
    catch {
        return '';
    }
}
/** 帮助卡统一走这里：命中就出图，没命中截一张存起来（失败**不缓存**，下次还能重试） */
async function renderHelpCardCached(e, data, card) {
    const cfg = getCfg();
    const theme = resolveTheme(cfg);
    const key = `${card}\u0000${templateStamp(theme, card)}\u0000${guideCacheKey(data, theme.id)}`;
    const hit = helpCache.get(key);
    if (hit && Date.now() - hit.at < HELP_CACHE_TTL_MS)
        return hit.img;
    /**
     * 同一张图**正在截**时，后面的人跟着它走，别再开一个 page。
     * 这条是给弱机器上的"开团"准备的：缓存冷的时候十个人连发 `#qqm帮助`，
     * 没有这一层就是十个 page 同时光栅化同一张 8.7M 像素的图 —— 2G 内存的机器最容易
     * 在这一下被自己拖垮（表现还是"发不出去"）。等同一个 Promise 就行。
     */
    const running = helpInflight.get(key);
    if (running)
        return running;
    const gen = helpCacheGen;
    const job = (async () => {
        const img = await renderCard(e, data, card);
        // gen 变了 = 渲染期间有人调了 clearGuideCache（`#qqm界面 重载`）→ 这张是旧模板的，别存
        if (img && gen === helpCacheGen) {
            helpCache.set(key, { img, at: Date.now() });
            if (helpCache.size > HELP_CACHE_MAX) {
                const now = Date.now();
                for (const [k, v] of helpCache)
                    if (now - v.at >= HELP_CACHE_TTL_MS)
                        helpCache.delete(k);
                // 还超就先丢最早进去的那个（Map 保序）
                while (helpCache.size > HELP_CACHE_MAX)
                    helpCache.delete(helpCache.keys().next().value);
            }
        }
        return img;
    })();
    helpInflight.set(key, job);
    try {
        return await job;
    }
    finally {
        if (helpInflight.get(key) === job)
            helpInflight.delete(key);
    }
}
/** 1.x 老帮助卡（未解锁时走这张；改动前它没有缓存 → 每次都要重新截图） */
export async function renderHelpCard(e, data) {
    return renderHelpCardCached(e, data, 'qqmusic-help');
}
/** 2.0 帮助卡（解锁后走这里；未解锁时老帮助卡一个字都不变） */
export async function renderGuideCard(e, data) {
    return renderHelpCardCached(e, data, 'qqmusic-help');
}
/** 清帮助图缓存（改主题 / 热重载模板时调用） */
export function clearGuideCache() {
    helpCacheGen++;
    helpCache.clear();
    helpInflight.clear(); // 正在截的那些跟着作废（代际对不上，画完也不会存）
}
export async function renderListCard(e, data) {
    return renderCard(e, data, 'qqmusic-list');
}
export async function renderHotCard(e, data) {
    return renderCard(e, data, 'qqmusic-hot');
}
export async function renderLyricCard(e, data) {
    return renderCard(e, data, 'qqmusic-lyric');
}
/** 歌词海报卡（`#qqm海报`） */
export async function renderPosterCard(e, data) {
    return renderCard(e, data, 'qqmusic-poster');
}
export async function renderCommentCard(e, data) {
    return renderCard(e, data, 'qqmusic-comment');
}
/** 单平台状态卡（`#qqm<平台>状态`） */
export async function renderPlatformCard(e, data) {
    return renderCard(e, data, 'qqmusic-platform');
}
export async function renderSettingsCard(e, data) {
    return renderCard(e, data, 'qqmusic-settings');
}
/** 平台登录状态卡（`#qqm平台状态`） */
export async function renderPlatformsCard(e, data) {
    return renderCard(e, data, 'qqmusic-platforms');
}
export async function renderDetailCard(e, data) {
    return renderCard(e, data, 'qqmusic-detail');
}
/** 勋章进度卡（`#qqm勋章`，只读） */
export async function renderMedalCard(e, data) {
    return renderCard(e, data, 'qqmusic-medal');
}
export function formatStatusText(data) {
    return [
        `【${data.title || 'QQ音乐状态'}】`,
        `昵称: ${data.nickname}`,
        `UIN: ${data.uin}`,
        `登录: ${data.loginTypeText}`,
        `会员: ${data.vipTitle} · ${data.vipStateText}`,
        `最高音质: ${data.musicQuality}`,
        data.vipExpireText,
        `Key: ${data.keyStatus}`,
        !data.loggedIn ? '发送 #qqm登录 扫码绑定' : '',
    ]
        .filter(Boolean)
        .join('\n');
}
//# sourceMappingURL=render.js.map