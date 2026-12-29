/**
 * 视频卡片输出：列表/详情卡的媒体动效压成无声 MP4，歌词播放器卡按歌词时间轴同步动画。
 * 失败时由 render.js 回退静态图片；需要 Chromium（Puppeteer）与支持 libx264 的 FFmpeg。
 */
import { pluginPath } from './path.js';
import { ffmpegCandidates } from './ffmpeg.js';
import fs from 'node:fs';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
const run = promisify(execFile);
const MAX_LYRIC_SECONDS = 600;
const MIN_LYRIC_SECONDS = 3;
const LYRIC_FPS = 20;
export function availableMemoryMb() {
    try {
        let avail = null;
        if (process.platform === 'linux') {
            const info = fs.readFileSync('/proc/meminfo', 'utf8');
            const match = info.match(/^MemAvailable:\s+(\d+)\s+kB/m);
            if (match)
                avail = Math.floor(Number(match[1]) / 1024);
        }
        else {
            avail = Math.floor(os.freemem() / (1024 * 1024));
        }
        if (process.platform === 'linux') {
            // 容器 cgroup 内存上限（防止大宿主机小容器误开多 worker）
            try {
                const maxRaw = fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim();
                if (maxRaw !== 'max') {
                    const limitMb = Math.floor(Number(maxRaw) / (1024 * 1024));
                    if (limitMb > 0 && limitMb < 1048576) {
                        const curRaw = Number(fs.readFileSync('/sys/fs/cgroup/memory.current', 'utf8').trim()) || 0;
                        const curMb = Math.floor(curRaw / (1024 * 1024));
                        const budget = Math.min(limitMb - 180, limitMb - Math.min(curMb, limitMb - 400) + 150);
                        avail = avail == null ? budget : Math.min(avail, budget);
                    }
                }
            }
            catch { /* cgroup v1 fallback */ }
            if (process.platform === 'linux') {
                try {
                    const lim = Number(fs.readFileSync('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf8').trim());
                    if (lim > 0 && lim < 1e15) {
                        const limitMb = Math.floor(lim / (1024 * 1024));
                        if (avail == null || limitMb < avail)
                            avail = Math.min(avail ?? limitMb, limitMb - 180);
                    }
                }
                catch { /* ignore */ }
            }
        }
        return avail;
    }
    catch {
        return null;
    }
}
let cachedEncoder;
const filterScriptOptions = new Map();
const encoderListings = new Map();
const videoEncoderCache = new Map();
/**
 * FFmpeg 9.0 移除了 -filter_complex_script，改用通用的 -/filter_complex 从文件读取。
 * 老版本（如 6.0）仍只认旧参数；按当前编码器探测一次并缓存，兼容新旧 FFmpeg。
 */
async function filterScriptOptionFor(exe) {
    if (filterScriptOptions.has(exe))
        return filterScriptOptions.get(exe);
    let option = '-filter_complex_script';
    try {
        const { stdout = '', stderr = '' } = await run(exe, ['-hide_banner', '-h', 'full'], {
            windowsHide: true, timeout: 3000, maxBuffer: 4 * 1024 * 1024,
        });
        if (!`${stdout}\n${stderr}`.includes('filter_complex_script'))
            option = '-/filter_complex';
    }
    catch {
        /* 探测失败保持旧参数，让实际编码报错并走既有回退链路 */
    }
    filterScriptOptions.set(exe, option);
    return option;
}
export async function findEncoder() {
    if (cachedEncoder)
        return cachedEncoder;
    // Karin 官方来源优先：@karinjs/plugin-ffmpeg → .env 的 FFMPEG_PATH → PATH 里的 ffmpeg
    const candidates = await ffmpegCandidates();
    const seen = new Set();
    for (const exe of candidates) {
        if (seen.has(exe))
            continue;
        seen.add(exe);
        try {
            const { stdout } = await run(exe, ['-hide_banner', '-encoders'], { windowsHide: true, timeout: 2000 });
            encoderListings.set(exe, stdout);
            if (stdout.includes(' libx264 ')) {
                cachedEncoder = exe;
                return exe;
            }
        }
        catch {
            /* try next candidate */
        }
    }
    throw new Error('需要支持 libx264 的 FFmpeg');
}
function findVaapiDevice() {
    if (process.env.QQM_VAAPI_DEVICE)
        return process.env.QQM_VAAPI_DEVICE;
    if (process.platform !== 'linux')
        return '';
    for (let i = 128; i < 140; i++) {
        const device = `/dev/dri/renderD${i}`;
        if (fs.existsSync(device))
            return device;
    }
    return '';
}
function envInt(name, fallback, min, max) {
    const raw = Number(process.env[name]);
    if (!Number.isFinite(raw))
        return fallback;
    const value = Math.round(raw);
    return value >= min && value <= max ? value : fallback;
}
const VIDEO_PROFILES = new Set(['auto', 'quality', 'balanced', 'fast', 'eco']);
/** 低配档：2C/2G 及手机端自动启用省资源参数，避免 CPU 被抢占时整首渲染失败。 */
function videoProfile() {
    const raw = String(process.env.QQM_VIDEO_PROFILE || 'auto').trim().toLowerCase();
    return VIDEO_PROFILES.has(raw) ? raw : 'auto';
}
export function effectiveVideoProfile() {
    const p = videoProfile();
    if (p !== 'auto')
        return p;
    const cores = effectiveCpuCount();
    const mem = availableMemoryMb();
    const topo = cpuTopology();
    // 手机异构不能沿用 PC 的 quality（20fps/veryfast）：EAS 偷懒下轻档 + 大核亲和 + 2 并发收益远大于画质损失。
    // 大核簇只有 2 核的机型（SD7xx：2×A76 + 6×A55，如 Redmi K20）按 fast 15fps 仍偏慢，直接走 eco(12fps)；
    // 4 大核及以上（SD855/SD8xx）走 fast(15fps)；≤2 核、≤2GB 或读不到 cpu_capacity 的手机统一 eco。
    if (topo.android) {
        if (cores <= 2 || (mem != null && mem <= 2048) || !topo.hetero || topo.bigIds.length <= 2)
            return 'eco';
        return 'fast';
    }
    return (cores <= 2 || (mem != null && mem <= 2048)) ? 'eco' : 'quality';
}
const PROFILE_PRESETS = {
    quality: { preset: 'veryfast', crf: 20, fps: LYRIC_FPS },
    balanced: { preset: 'superfast', crf: 20, fps: 16 },
    // fast/eco 用 ultrafast：同帧率下 x264 编码耗时降到 superfast 的 1/5（单线程 430 帧实测 10.2s→5.7s），
    // 整段合成快约 40%，PSNR 50dB（与 superfast 肉眼无差），体积仅 +12%。
    fast: { preset: 'ultrafast', crf: 22, fps: 15 },
    eco: { preset: 'ultrafast', crf: 22, fps: 12 },
};
/**
 * 输出分辨率缩放：Android 手机默认缩小输出（像素面积按 S² 下降，滤镜与编码同步变快）——
 * 大核 ≥4 的机型（SD855/SD8xx）0.75，2 大核或读不到拓扑的低端机 0.7（如 SD7xx 的 Redmi K20）；
 * 普通 PC 保持 1.0 不变；QQM_VIDEO_SCALE=0.5~1 可显式覆盖（1 关闭缩放）。
 */
export function videoScale() {
    const raw = String(process.env.QQM_VIDEO_SCALE ?? '').trim().toLowerCase();
    if (raw === '' || raw === 'auto') {
        const topo = cpuTopology();
        if (!topo.android)
            return 1;
        return topo.hetero && topo.bigIds.length >= 4 ? 0.75 : 0.7;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0.5 || n > 1)
        return 1;
    return n;
}
/**
 * 背景是否静态（不漂移）：默认在弱手机（2 大核或读不到 cpu_capacity）自动静态，省掉逐帧全屏
 * crop + RGBA overlay（约 8% 滤镜 CPU，背景仍由封面模糊图驱动）；PC / 大核手机保留漂移。
 * QQM_VIDEO_BG_DRIFT=0/1 可显式覆盖。
 */
export function videoBgStatic() {
    const raw = String(process.env.QQM_VIDEO_BG_DRIFT ?? '').trim().toLowerCase();
    if (['0', 'off', 'false', 'none', 'no'].includes(raw))
        return true;
    if (['1', 'on', 'true', 'yes'].includes(raw))
        return false;
    const topo = cpuTopology();
    return topo.android && (!topo.hetero || topo.bigIds.length <= 2);
}
export function videoPreset() {
    const raw = String(process.env.QQM_VIDEO_PRESET || '').trim().toLowerCase();
    const allowed = new Set(['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo']);
    if (allowed.has(raw))
        return raw;
    return PROFILE_PRESETS[effectiveVideoProfile()]?.preset || 'veryfast';
}
export function videoCrf() {
    return envInt('QQM_VIDEO_CRF', PROFILE_PRESETS[effectiveVideoProfile()]?.crf ?? 20, 0, 51);
}
export function videoFps() {
    const envFps = Number(process.env.QQM_VIDEO_FPS);
    if (Number.isFinite(envFps) && envFps >= 10 && envFps <= 30)
        return Math.round(envFps);
    return PROFILE_PRESETS[effectiveVideoProfile()]?.fps || LYRIC_FPS;
}
function videoEncoderSpec(id) {
    if (id === 'libx264') {
        return {
            id, hardware: false, preInputArgs: [], filterSuffix: '',
            baseArgs: ['-c:v', 'libx264', '-preset', videoPreset(), '-pix_fmt', 'yuv420p'],
            rateArgs: (crf) => ['-crf', String(crf)],
        };
    }
    if (id === 'h264_nvenc') {
        return {
            id, hardware: true, maxWorkers: 10, preInputArgs: [], filterSuffix: '',
            baseArgs: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-pix_fmt', 'yuv420p', '-b:v', '0'],
            rateArgs: (crf) => ['-cq', String(Number(crf) + 2)],
        };
    }
    if (id === 'h264_qsv') {
        return {
            id, hardware: true, maxWorkers: 6, preInputArgs: [], filterSuffix: 'format=nv12',
            baseArgs: ['-c:v', 'h264_qsv', '-preset', 'veryfast'],
            rateArgs: (crf) => ['-global_quality', String(crf)],
        };
    }
    if (id === 'h264_amf') {
        return {
            id, hardware: true, maxWorkers: 6, preInputArgs: [], filterSuffix: '',
            baseArgs: ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'cqp', '-pix_fmt', 'yuv420p'],
            rateArgs: (crf) => {
                const q = String(crf);
                return ['-qp_i', q, '-qp_p', q, '-qp_b', q];
            },
        };
    }
    if (id === 'h264_videotoolbox') {
        return {
            id, hardware: true, maxWorkers: 6, preInputArgs: [], filterSuffix: '',
            baseArgs: ['-c:v', 'h264_videotoolbox', '-allow_sw', '0', '-pix_fmt', 'yuv420p'],
            rateArgs: (crf) => ['-q:v', String(Math.max(1, Math.min(100, Math.round(100 - Number(crf) * 1.65))))],
        };
    }
    if (id === 'h264_vaapi') {
        const device = findVaapiDevice();
        if (!device)
            return null;
        return {
            id, hardware: true, maxWorkers: 2, preInputArgs: ['-vaapi_device', device], filterSuffix: 'format=nv12,hwupload',
            baseArgs: ['-c:v', 'h264_vaapi'],
            rateArgs: (crf) => ['-qp', String(crf)],
        };
    }
    if (id === 'h264_mediacodec') {
        // Termux / Android：有 MediaCodec 时把编码卸载到手机硬编，避免纯 CPU 软编被系统抢占；
        // 2 路并发匹配手机 2 worker，3600k 高码率保证缩放后文字/歌词边缘依旧清晰
        return {
            id, hardware: true, maxWorkers: 2, preInputArgs: [], filterSuffix: '',
            baseArgs: ['-c:v', 'h264_mediacodec', '-pix_fmt', 'yuv420p'],
            rateArgs: (crf) => ['-b:v', `${Math.round(3600 * Math.pow(22 / Math.max(10, Number(crf) || 22), 1.6))}k`],
        };
    }
    return null;
}
const defaultVideoEncoder = videoEncoderSpec('libx264');
export function videoEncoderOutputArgs(spec, crf, { threads = 0, lookahead = false } = {}) {
    const args = [...spec.baseArgs, ...spec.rateArgs(crf)];
    if (!spec.hardware) {
        if (threads > 0)
            args.push('-threads', String(threads));
        if (lookahead)
            args.push('-x264-params', 'rc-lookahead=10');
    }
    return args;
}
async function hasEncoder(exe, name) {
    let listing = encoderListings.get(exe);
    if (!listing) {
        try {
            const { stdout = '' } = await run(exe, ['-hide_banner', '-encoders'], { windowsHide: true, timeout: 2000 });
            listing = stdout;
            encoderListings.set(exe, listing);
        }
        catch {
            return false;
        }
    }
    return listing.split(/\s+/).includes(name);
}
async function probeVideoEncoder(exe, spec) {
    if (!await hasEncoder(exe, spec.id))
        return false;
    const args = [
        '-hide_banner', '-nostdin', '-v', 'error',
        ...spec.preInputArgs,
        '-f', 'lavfi', '-i', 'color=c=black:s=256x256:r=20:d=0.3',
        '-frames:v', '4',
    ];
    if (spec.filterSuffix)
        args.push('-vf', spec.filterSuffix);
    args.push(...videoEncoderOutputArgs(spec, 20), '-f', 'null', '-');
    try {
        await run(exe, args, { windowsHide: true, timeout: 10000, maxBuffer: 1024 * 1024 });
        return true;
    }
    catch {
        return false;
    }
}
function hardwareEncoderCandidates() {
    if (process.platform === 'win32')
        return ['h264_nvenc', 'h264_qsv', 'h264_amf'];
    if (process.platform === 'darwin')
        return ['h264_videotoolbox'];
    if (process.platform === 'linux') {
        const android = Boolean(process.env.ANDROID_ROOT) || fs.existsSync('/system/build.prop');
        return android
            ? ['h264_mediacodec', 'h264_nvenc', 'h264_qsv', 'h264_vaapi']
            : ['h264_nvenc', 'h264_qsv', 'h264_vaapi'];
    }
    return ['h264_nvenc', 'h264_vaapi'];
}
/** 选择 H.264 编码器：优先当前平台可用的硬件编码，失败/不可用时回退 libx264。 */
export async function selectVideoEncoder(exe, { autoHardware = true } = {}) {
    const raw = String(process.env.QQM_VIDEO_ENCODER || 'auto').trim().toLowerCase();
    const isAuto = raw === 'auto' || raw === 'default';
    const cacheKey = `${exe}\0${raw}\0${isAuto ? (autoHardware ? '1' : '0') : ''}`;
    if (videoEncoderCache.has(cacheKey))
        return videoEncoderCache.get(cacheKey);
    const aliases = {
        auto: '', '': '', default: '', software: 'libx264', cpu: 'libx264', libx264: 'libx264', x264: 'libx264',
        off: 'libx264', none: 'libx264', '0': 'libx264', false: 'libx264',
        nvenc: 'h264_nvenc', qsv: 'h264_qsv', amf: 'h264_amf',
        videotoolbox: 'h264_videotoolbox', vt: 'h264_videotoolbox', vaapi: 'h264_vaapi',
        mediacodec: 'h264_mediacodec', android: 'h264_mediacodec',
    };
    const requested = Object.prototype.hasOwnProperty.call(aliases, raw) ? aliases[raw] : raw;
    let chosen = defaultVideoEncoder;
    if (requested) {
        const spec = videoEncoderSpec(requested);
        if (spec && (requested === 'libx264' || await probeVideoEncoder(exe, spec))) {
            chosen = spec;
        }
        else {
            console.warn(`[qqmusic] 视频编码器 ${requested} 不可用，回退 libx264`);
        }
    }
    else if (autoHardware) {
        for (const name of hardwareEncoderCandidates()) {
            const spec = videoEncoderSpec(name);
            if (spec && await probeVideoEncoder(exe, spec)) {
                chosen = spec;
                break;
            }
        }
    }
    videoEncoderCache.set(cacheKey, chosen);
    return chosen;
}
function toNumber(value) {
    if (value === null || value === undefined || value === '')
        return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}
const round3 = (value) => Math.round(value * 1000) / 1000;
/**
 * 从歌词页数据构建 1:1 实时播放时间轴（3~8 秒、20fps），保证音频与歌词同步。
 * 超出窗口的歌词由页面分页负责；视频按真实秒数推进进度条、时间与逐字高亮。
 */
export function buildLyricTimeline(data, { fps = LYRIC_FPS, maxSeconds = MAX_LYRIC_SECONDS, minSeconds = MIN_LYRIC_SECONDS } = {}) {
    const source = data && typeof data === 'object' ? data : {};
    let groups = source.columns;
    if (!Array.isArray(groups)) {
        groups = [source.left || []];
        if (source.right)
            groups.push(source.right);
    }
    const lines = [];
    for (const group of groups) {
        if (!Array.isArray(group))
            continue;
        for (const row of group) {
            if (!row || typeof row !== 'object')
                continue;
            const text = String(row.text || '');
            if (!text.trim())
                continue;
            const at = toNumber(row.time);
            lines.push({ text, time: at !== null && at >= 0 ? at : null });
        }
    }
    if (!lines.length)
        lines.push({ text: '暂无可用歌词', time: null });
    let total = toNumber(source.interval) || 0;
    if (total <= 0) {
        const clock = String(source.duration || '').trim();
        if (clock.includes(':') && clock !== '--:--') {
            const [minutes, seconds] = clock.split(':');
            if (/^\d+$/.test(minutes) && /^\d+$/.test(seconds)) {
                total = Number(minutes) * 60 + Number(seconds);
            }
        }
    }
    const timed = lines.filter((line) => line.time !== null).map((line) => line.time);
    let start = toNumber(source.videoStart);
    if (start === null)
        start = toNumber(source.pageStart);
    if (start === null)
        start = timed.length ? timed[0] : 0;
    let end = toNumber(source.pageEnd);
    if (end === null || end <= start) {
        if (total > start)
            end = total;
        else if (timed.length)
            end = Math.max(Math.max(...timed), start) + 3;
        else
            end = start + minSeconds;
    }
    if (end <= start)
        end = start + Math.max(1, minSeconds);
    if (total <= 0)
        total = Math.max(end, 1);
    const span = Math.min(maxSeconds, Math.max(minSeconds, end - start));
    end = start + span;
    const frames = Math.max(1, Math.round(span * fps));
    return {
        lines,
        words: Array.isArray(source.videoWords) ? source.videoWords : null,
        mood: source.videoMood && typeof source.videoMood === 'object' ? source.videoMood : null,
        intensity: Array.isArray(source.videoIntensity) ? source.videoIntensity : null,
        highPoints: Array.isArray(source.videoHighPoints) ? source.videoHighPoints : null,
        chorus: Array.isArray(source.videoChorus) ? source.videoChorus : null,
        start: round3(start),
        end: round3(end),
        total: round3(Math.max(total, end)),
        duration: frames / fps,
        fps,
        frames,
    };
}
export function audioInputArgs(audio, duration, videoMap = '0:v:0', audioIndex = 1) {
    const file = audio?.file;
    if (!file || !fs.existsSync(file))
        return { args: ['-an'], duration };
    const start = Math.max(0, Number(audio.start) || 0);
    const fadeOut = Math.max(0, duration - 0.25).toFixed(2);
    return {
        args: [
            '-ss', String(start), '-t', String(duration), '-i', file,
            '-map', videoMap, '-map', `${audioIndex}:a:0`,
            '-c:a', 'aac', '-b:a', '96k',
            '-af', `apad,afade=t=in:st=0:d=0.12,afade=t=out:st=${fadeOut}:d=0.25`,
        ],
        duration,
    };
}
async function cdpClient(page) {
    return page.createCDPSession ? await page.createCDPSession() : await page.target().createCDPSession();
}
async function detachClient(client) {
    try {
        await client?.detach?.();
    }
    catch {
        /* ignore */
    }
}
const FLOW_BAKE_CSS = 'html.qqm-baking .page > *:not(.flow), html.qqm-baking .page > *:not(.flow) * { visibility: hidden !important } ' +
    'html.qqm-baking .page:before { display: none !important } ' +
    'html.qqm-baking .flow { transform: none !important }';
/** 把烘焙好的流场背景图装进页面：替换 .flow 内的 3 张模糊封面，去掉逐帧重复的大半径模糊合成。 */
async function installBakedFlow(page, dataUrl) {
    try {
        await page.evaluate(async (url) => {
            const flow = document.querySelector('.flow');
            if (!flow || !url)
                return;
            const img = new Image();
            img.id = 'flow-baked';
            img.style.cssText =
                'position:absolute!important;left:0!important;top:0!important;width:100%!important;height:100%!important;' +
                    'object-fit:fill!important;transform:none!important;mask-image:none!important;filter:none!important;display:block!important';
            img.src = url;
            flow.innerHTML = '';
            flow.append(img);
            flow.style.background = 'transparent';
            const pg = document.querySelector('.page');
            if (pg)
                pg.style.background = 'transparent';
            const deck = document.querySelector('.deck');
            if (deck)
                deck.style.backdropFilter = 'none';
            try {
                await img.decode();
            }
            catch { /* ignore */ }
        }, dataUrl);
    }
    catch {
        /* ignore */
    }
}
/**
 * 把流场背景的 3 层 blur(68px) 封面烘焙成一张静态图并安装回主页面。
 * 逐帧截图不再重复计算大半径模糊与 mask（60 秒片段渲染快约 5%，多 worker 争用 CPU 时更明显）；
 * .flow 外层的漂移 transform 仍由 lyric-video.js 逐帧驱动，观感与原版一致（PSNR≈54dB）。
 * 返回 data URL 可直接注入其他 worker，避免每个 worker 重复烘焙。
 */
async function bakeFlow(page, client) {
    try {
        const ready = await page.evaluate((css) => {
            const flow = document.querySelector('.flow');
            if (!flow)
                return false;
            const imgs = Array.from(flow.querySelectorAll('img'));
            if (!imgs.length || imgs.some((im) => !im.complete || !im.naturalWidth))
                return false;
            const st = document.createElement('style');
            st.id = 'qqm-bake-style';
            st.textContent = css;
            document.head.append(st);
            document.documentElement.classList.add('qqm-baking');
            return true;
        }, FLOW_BAKE_CSS);
        if (!ready)
            return null;
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        const { data } = await client.send('Page.captureScreenshot', {
            format: 'png', fromSurface: true, captureBeyondViewport: false,
        });
        await page.evaluate(() => {
            document.documentElement.classList.remove('qqm-baking');
            document.getElementById('qqm-bake-style')?.remove();
        });
        const url = `data:image/png;base64,${data}`;
        await installBakedFlow(page, url);
        return url;
    }
    catch {
        try {
            await page.evaluate(() => {
                document.documentElement.classList.remove('qqm-baking');
                document.getElementById('qqm-bake-style')?.remove();
            });
        }
        catch {
            /* ignore */
        }
        return null;
    }
}
/** 打开/初始化一个歌词视频页：注入驱动脚本，并把视口调成卡片实际尺寸（截图不再需要 clip） */
async function prepareLyricPage(page, timeline, scripts) {
    await page.setViewport({ ...page.viewport(), deviceScaleFactor: 1 });
    const client = await cdpClient(page);
    try {
        await page.evaluate(scripts.motion);
        // media-motion.js hides the original deck when preparing its atlas; live video needs it visible.
        await page.evaluate(() => {
            document
                .querySelectorAll('.deck, .qm-tape-shadow, .qm-sleeve:not([data-media="cassette"])')
                .forEach((el) => { el.style.visibility = 'visible'; });
        });
        await page.evaluate(scripts.lyric);
        const meta = await page.evaluate((opts) => window.qqmCardVideo(opts), timeline);
        const geo = await page.evaluate(() => {
            document.documentElement.style.margin = '0';
            document.body.style.margin = '0';
            const el = document.querySelector('.page') || document.querySelector('.card') || document.body;
            const r = el.getBoundingClientRect();
            return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
        });
        const width = Math.max(2, Math.ceil(geo.w));
        const height = Math.max(2, Math.ceil(geo.h));
        const view = page.viewport();
        if (view.width !== width || view.height !== height) {
            await page.setViewport({ width, height, deviceScaleFactor: 1 });
            // 后台标签页的 rAF 可能被节流，这里用定时器等一轮提交即可（截图本身会强制出帧）
            await page.evaluate(() => new Promise((done) => setTimeout(done, 40)));
        }
        return { page, client, meta };
    }
    catch (err) {
        await detachClient(client);
        throw err;
    }
}
async function openExtraLyricPage(worker, url) {
    const page = worker.page;
    if (worker.ready)
        return page;
    try {
        // 让后台标签页保持活跃：否则 Chrome 会节流定时器/字体回调，页面初始化会一直等下去
        try {
            const focusClient = await cdpClient(page);
            await focusClient.send('Emulation.setFocusEmulationEnabled', { enabled: true });
            await focusClient.send('Page.setWebLifecycleState', { state: 'active' });
            await detachClient(focusClient);
        }
        catch {
            /* 独立浏览器 worker 不需要这些，失败也无妨 */
        }
        await page.goto(url, { waitUntil: 'load', timeout: 60000 });
        await page.evaluate(async () => {
            try {
                await document.fonts?.ready;
            }
            catch {
                /* ignore */
            }
            await Promise.allSettled([...document.images].map((img) => img.decode?.() || Promise.resolve()));
        });
        return page;
    }
    catch (err) {
        await Promise.resolve(worker.close?.()).catch(() => { });
        throw err;
    }
}
function startLyricEncoder(encoder, fps, duration, audio, target) {
    const args = [
        '-y', '-nostdin', '-v', 'error',
        '-f', 'image2pipe', '-vcodec', 'mjpeg', '-framerate', String(fps), '-i', 'pipe:0',
        ...audio.args,
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        ...videoEncoderOutputArgs(defaultVideoEncoder, videoCrf(), { threads: 2 }), '-t', String(duration),
        '-movflags', '+faststart', target,
    ];
    const proc = spawn(encoder, args, { windowsHide: true });
    let stderr = '';
    let settled = false;
    let failure = null;
    let resolveDone;
    let rejectDone;
    const done = new Promise((resolve, reject) => {
        resolveDone = resolve;
        rejectDone = reject;
    });
    const fail = (err) => {
        failure = err;
        if (settled)
            return;
        settled = true;
        try {
            proc.kill('SIGKILL');
        }
        catch { /* ignore */ }
        rejectDone(err);
    };
    proc.stderr.on('data', (chunk) => { stderr += String(chunk); });
    proc.on('error', (err) => fail(new Error(`FFmpeg 启动失败: ${err.message}`)));
    proc.on('close', (code) => {
        if (settled)
            return;
        settled = true;
        if (code === 0)
            resolveDone();
        else {
            failure = new Error(`FFmpeg 编码失败 (${code}): ${stderr.trim().slice(-300)}`);
            rejectDone(failure);
        }
    });
    proc.stdin.on('error', () => { });
    return {
        async write(buffer) {
            if (!buffer)
                return;
            if (settled)
                throw failure || new Error('FFmpeg 已退出');
            let ok = false;
            try {
                ok = proc.stdin.write(buffer);
            }
            catch (err) {
                throw failure || err;
            }
            if (!ok) {
                await new Promise((resolve) => {
                    const resume = () => { proc.stdin.off('drain', resume); proc.stdin.off('close', resume); resolve(); };
                    proc.stdin.once('drain', resume);
                    proc.stdin.once('close', resume);
                });
            }
        },
        async end() {
            if (!settled)
                proc.stdin.end();
            await done;
        },
        abort() {
            try {
                proc.kill('SIGKILL');
            }
            catch { /* ignore */ }
        },
    };
}
function finishLyricVideo(encoder, segments, workDir, target, duration, audioPath) {
    return new Promise((resolve, reject) => {
        const listFile = path.join(workDir, 'segments.txt');
        const list = segments.map((seg) => `file '${path.basename(seg)}'`).join('\n') + '\n';
        fs.writeFileSync(listFile, list, 'utf8');
        const args = [
            '-y', '-nostdin', '-v', 'error',
            '-f', 'concat', '-safe', '0', '-i', path.basename(listFile),
        ];
        if (audioPath && fs.existsSync(audioPath)) {
            args.push('-i', path.basename(audioPath), '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'copy', '-t', String(duration));
        }
        else {
            args.push('-map', '0:v:0', '-c:v', 'copy', '-t', String(duration));
        }
        args.push('-movflags', '+faststart', path.resolve(target));
        const proc = spawn(encoder, args, { cwd: workDir, windowsHide: true });
        let stderr = '';
        proc.stderr.on('data', (chunk) => { stderr += String(chunk); });
        proc.on('error', reject);
        proc.on('close', (code) => {
            if (code === 0 && fs.existsSync(target) && fs.statSync(target).size)
                resolve();
            else
                reject(new Error(`FFmpeg 拼接失败 (${code}): ${stderr.trim().slice(-300)}`));
        });
    });
}
function parseCpuList(raw) {
    const ids = [];
    for (const part of String(raw || '').trim().split(',')) {
        const m = part.match(/^(\d+)(?:-(\d+))?$/);
        if (!m)
            continue;
        const a = Number(m[1]);
        const b = m[2] === undefined ? a : Number(m[2]);
        if (b >= a)
            for (let i = a; i <= b; i++)
                ids.push(i);
    }
    return ids;
}
let cachedWinAffinity = undefined;
/** Windows 进程亲和性：Node 的 availableParallelism() 看不到 Start /affinity / 任务管理器设置的亲和性。 */
function windowsAffinityCount() {
    if (cachedWinAffinity !== undefined)
        return cachedWinAffinity;
    try {
        const cmd = '$m=[UInt64][Int64](Get-Process -Id ' + process.pid +
            ').ProcessorAffinity;$c=0;while($m -ne 0){$c+=[int]($m -band 1);$m=$m -shr 1};$c';
        const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], {
            encoding: 'utf8', timeout: 3000, windowsHide: true,
        });
        const n = Number(String(r.stdout || '').trim().split(/\s+/)[0]);
        cachedWinAffinity = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
    }
    catch {
        cachedWinAffinity = 0;
    }
    return cachedWinAffinity;
}
/** 把 CPU ID 列表压成 taskset 可识别的区间串，如 [4,5,6,7] -> "4-7"。 */
export function formatCpuList(ids) {
    const sorted = [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b);
    if (!sorted.length)
        return '';
    const parts = [];
    let start = sorted[0], end = sorted[0];
    for (let i = 1; i <= sorted.length; i++) {
        if (i < sorted.length && sorted[i] === end + 1) {
            end = sorted[i];
            continue;
        }
        parts.push(start === end ? `${start}` : `${start}-${end}`);
        if (i < sorted.length) {
            start = end = sorted[i];
        }
    }
    return parts.join(',');
}
/**
 * 从 cpu_capacity 选出大核簇（不写死任何 CPU 编号）：
 * 先取 capacity >= max/1.5 的核（可同时覆盖中核+大核，如 SD855 的 4-7）；
 * 若不足 2 核则放宽到 max/2；仍不足 2 核则不启用亲和性，避免把 ffmpeg 饿死在单核。
 */
export function selectBigCores(ids, capacityById) {
    const valid = ids.filter((id) => Number(capacityById[id]) > 0);
    if (!valid.length)
        return [];
    const maxCap = Math.max(...valid.map((id) => Number(capacityById[id])));
    const minCap = Math.min(...valid.map((id) => Number(capacityById[id])));
    if (maxCap < minCap * 1.5)
        return [];
    let big = valid.filter((id) => Number(capacityById[id]) >= maxCap / 1.5);
    if (big.length < 2)
        big = valid.filter((id) => Number(capacityById[id]) >= maxCap / 2);
    return big.length >= 2 ? big.sort((a, b) => a - b) : [];
}
/**
 * 多重信号识别 Android 手机（Termux / TMOE chroot 常常不挂 /system/build.prop、也不设 ANDROID_ROOT，
 * 单靠这两个信号会把手机误判成 PC 并跑 quality 20fps/veryfast/无缩放 → 整首 6 分钟）。
 * 电池 sysfs、Android 内核版本、CPU 型号、共享存储都是容器里依然可见的稳定信号。
 */
let cachedAndroid = undefined;
export function detectAndroid() {
    if (cachedAndroid !== undefined)
        return cachedAndroid;
    if (process.platform !== 'linux')
        return (cachedAndroid = { android: false, reason: '' });
    const read = (file) => {
        try {
            return fs.readFileSync(file, 'utf8');
        }
        catch {
            return '';
        }
    };
    const reasons = [];
    if (process.env.ANDROID_ROOT || fs.existsSync('/system/build.prop'))
        reasons.push('build.prop');
    if (process.env.TERMUX_VERSION)
        reasons.push('termux');
    const osrelease = `${read('/proc/sys/kernel/osrelease')} ${os.release()}`.toLowerCase();
    if (/android|nijika|k20|lineage|oneplus|miui|hyperos|coloros|realme|oppo|vivo|samsung|sm7|sm8|sm9|exynos|mediatk|mt6|mt7|dimensity|kirin|qualcomm|kryo|snapdragon/.test(osrelease)) {
        reasons.push('kernel');
    }
    if (fs.existsSync('/sys/class/power_supply/battery') || fs.existsSync('/sys/class/power_supply/BAT0')) {
        reasons.push('battery');
    }
    const cpuinfo = read('/proc/cpuinfo').toLowerCase();
    if (/android|qualcomm|kryo|snapdragon|sm7\d{3}|sm8\d{3}|dimensity|mediatek|helio|exynos|kirin|mt6\d{3}|mt7\d{3}|unisoc|sc9\d{3}/.test(cpuinfo)) {
        reasons.push('cpuinfo');
    }
    if (fs.existsSync('/storage/emulated/0') || fs.existsSync('/sdcard') || fs.existsSync('/data/local/tmp')) {
        reasons.push('storage');
    }
    return (cachedAndroid = { android: reasons.length > 0, reason: reasons.join(',') });
}
/** Linux CPU 拓扑：读取允许 CPU 列表与 cpu_capacity，识别 Android 真异构并推导大核簇。 */
export function cpuTopology() {
    const result = { allowed: 0, ids: [], caps: {}, bigIds: [], bigList: '', capacityVerified: false, hetero: false, android: false, androidReason: '' };
    try {
        if (process.platform === 'win32') {
            result.allowed = windowsAffinityCount();
            return result;
        }
        if (process.platform !== 'linux')
            return result;
        const ad = detectAndroid();
        result.android = ad.android;
        result.androidReason = ad.reason;
        let ids = [];
        try {
            const status = fs.readFileSync('/proc/self/status', 'utf8');
            const m = status.match(/^Cpus_allowed_list:\s*(.+)$/m);
            if (m)
                ids = parseCpuList(m[1]);
        }
        catch { /* ignore */ }
        result.allowed = ids.length;
        result.ids = ids;
        if (!ids.length)
            return result;
        const caps = {};
        for (const id of ids) {
            try {
                const v = Number(fs.readFileSync(`/sys/devices/system/cpu/cpu${id}/cpu_capacity`, 'utf8').trim());
                if (v > 0)
                    caps[id] = v;
            }
            catch { /* ignore */ }
        }
        result.caps = caps;
        if (Object.keys(caps).length === ids.length) {
            result.capacityVerified = true;
            result.hetero = Math.max(...Object.values(caps)) >= Math.min(...Object.values(caps)) * 1.5;
            if (result.hetero) {
                result.bigIds = selectBigCores(ids, caps);
                result.bigList = formatCpuList(result.bigIds);
            }
        }
    }
    catch { /* ignore */ }
    return result;
}
/** 缓存 taskset 风格：util-linux 用 -c <list>，Termux toybox 只支持十六进制 mask。 */
let cachedTasksetMode = undefined;
export function tasksetMode() {
    if (cachedTasksetMode !== undefined)
        return cachedTasksetMode;
    try {
        const v = spawnSync('taskset', ['--version'], { encoding: 'utf8', timeout: 2000, windowsHide: true });
        const out = `${v.stdout || ''}\n${v.stderr || ''}`.toLowerCase();
        if (v.status === 0 && out.includes('util-linux'))
            return (cachedTasksetMode = 'c');
        const h = spawnSync('taskset', ['--help'], { encoding: 'utf8', timeout: 2000, windowsHide: true });
        const help = `${h.stdout || ''}\n${h.stderr || ''}`.toLowerCase();
        if (help.includes('mask') || help.includes('hex'))
            return (cachedTasksetMode = 'mask');
    }
    catch { /* ignore */ }
    return (cachedTasksetMode = null);
}
function cpuMaskHex(ids) {
    let mask = 0n;
    for (const id of ids)
        mask |= 1n << BigInt(id);
    return mask.toString(16);
}
/** 有效 CPU 核数：考虑进程亲和性与 Docker/cgroup v2 配额（容器/Win 亲和性下 os.cpus() 往往是宿主机核数）。 */
export function effectiveCpuCount() {
    const topo = cpuTopology();
    let cores = typeof os.availableParallelism === 'function'
        ? os.availableParallelism()
        : (os.cpus()?.length || 4);
    if (topo.allowed > 0)
        cores = Math.min(cores, topo.allowed);
    try {
        if (process.platform === 'linux') {
            try {
                const raw = fs.readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/);
                if (raw[0] !== 'max') {
                    const quota = Number(raw[0]);
                    const period = Number(raw[1]);
                    if (quota > 0 && period > 0)
                        cores = Math.min(cores, Math.max(1, Math.floor(quota / period)));
                }
            }
            catch { /* cgroup v1 */ }
            try {
                const quota = Number(fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', 'utf8').trim());
                const period = Number(fs.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us', 'utf8').trim()) || 100000;
                if (quota > 0 && period > 0)
                    cores = Math.min(cores, Math.max(1, Math.floor(quota / period)));
            }
            catch { /* ignore */ }
        }
    }
    catch {
        /* ignore */
    }
    return Math.max(1, cores);
}
/** CPU 预算：默认留 1 核给系统/临时响应（≤2 核不预留，避免渲染饿死）；QQM_VIDEO_CPU_RESERVE 可调。 */
export function resolveCpuBudget(cores, reserve) {
    const c = Math.max(1, Math.floor(cores));
    const r = c <= 2 ? 0 : Math.max(0, Math.min(c - 1, Math.floor(reserve)));
    return { cores: c, reserve: r, usable: c - r };
}
/** 从全部允许核中按 cpu_capacity 从高到低选 usable 个核（优先大核，再中核/小核），不写死 CPU 编号。 */
export function selectRenderCores(ids, capacityById, usable) {
    const sorted = [...ids].sort((a, b) => {
        const ca = Number(capacityById?.[a]) || 0;
        const cb = Number(capacityById?.[b]) || 0;
        return cb - ca || a - b;
    });
    return sorted.slice(0, Math.max(1, Math.min(usable, sorted.length))).sort((a, b) => a - b);
}
/**
 * 全核拉满 + 预留响应核：电脑与手机统一用「可用核 - 1」做亲和与线程预算。
 * - 默认（QQM_VIDEO_CPUS 未设 / auto）：Linux 下用 taskset 绑按容量排序的前 usable 个核
 *   （手机优先大核再小核，PC 全核参与），每核都拉满，剩余 1 核留给系统与临时响应。
 * - QQM_VIDEO_CPUS=4-7：显式覆盖（仍要求 Linux 真异构 + taskset 可用）；=0/off/none 关闭亲和。
 * - Windows/macOS 无 taskset，靠线程预算留核；任何条件不满足时安静回退（显式设置才打 warn）。
 */
export function resolveVideoCpus() {
    const raw = String(process.env.QQM_VIDEO_CPUS || '').trim().toLowerCase();
    if (process.platform !== 'linux')
        return null;
    const topo = cpuTopology();
    const explicit = raw && raw !== 'auto';
    const disabled = ['0', 'off', 'none', 'false', 'disable', 'disabled'].includes(raw);
    const fail = (why) => {
        if (explicit)
            console.warn(`[qqmusic] QQM_VIDEO_CPUS=${raw} 未启用: ${why}`);
        return null;
    };
    if (disabled)
        return null;
    let ids = [];
    if (explicit) {
        if (!/^\d+(?:-\d+)?(?:,\d+(?:-\d+)?)*$/.test(raw))
            return fail('CPU 列表格式无效');
        ids = parseCpuList(raw);
        if (!ids.length)
            return fail('CPU 列表为空');
        if (!topo.capacityVerified || !topo.hetero)
            return fail('未检测到真实大小核 cpu_capacity');
        if (topo.ids.length && ids.some((id) => !topo.ids.includes(id)))
            return fail('包含当前进程不可用的 CPU');
    }
    else {
        // 读不到 cpu_capacity 时，按 CPU 编号排序会把大核（常见为 cpu6-7）排除在外、只剩小核，
        // 反而比不绑核更慢；此时直接放弃 taskset，交给内核 EAS 调度。
        if (!topo.capacityVerified)
            return fail('未读到 cpu_capacity，跳过亲和性');
        const cores = effectiveCpuCount();
        const reserve = envInt('QQM_VIDEO_CPU_RESERVE', 1, 0, 16);
        const { usable } = resolveCpuBudget(cores, reserve);
        const pool = topo.ids.length ? topo.ids : Array.from({ length: cores }, (_, i) => i);
        ids = selectRenderCores(pool, topo.caps, usable);
    }
    if (!ids.length)
        return null;
    const mode = tasksetMode();
    if (!mode)
        return fail('未找到支持 -c 或十六进制 mask 的 taskset');
    return { cpus: formatCpuList(ids), mask: cpuMaskHex(ids), mode, auto: !explicit };
}
/** 手机并发上限（保留旧纯函数供显式调优与回归测试；默认已改为按可用核全拉）。 */
export function mobileWorkerCap(bigCoreCount) {
    return bigCoreCount >= 2 ? Math.max(2, Math.floor(bigCoreCount / 2)) : 1;
}
export function planFastWorkers(frameCount, { hardware = false } = {}) {
    const cores = effectiveCpuCount();
    const reserve = envInt('QQM_VIDEO_CPU_RESERVE', 1, 0, 16);
    const { usable } = resolveCpuBudget(cores, reserve);
    const memMb = availableMemoryMb();
    const frameCap = Math.max(1, Math.floor(Math.max(1, frameCount) / 60));
    const envW = Number(process.env.QQM_VIDEO_WORKERS);
    const envWorkersSet = Number.isFinite(envW) && envW >= 1;
    let workers;
    if (envWorkersSet) {
        workers = Math.round(envW);
    }
    else if (hardware) {
        // 硬编（NVENC/QSV/AMF/VideoToolbox）滤镜只占 ~1 核、编码走独立硬件：worker 越接近可用核越快
        // （Win 8 核 NVENC W=7 比 W=4 快 32%，22 核 NVENC W=21 比 W=10 快 18%）。
        workers = Math.min(12, Math.max(2, usable));
    }
    else if (usable <= 4) {
        // 小机实测每 worker 占用不到 1.5 核（4 核 libx264 W=3 比 W=2 快 10%，2 核 W=2 比 W=1 快 15%）：
        // 小机直接每核 1 个 worker；内存不足时由下方 memWorkers 压回 1。
        workers = Math.min(12, Math.max(2, usable));
    }
    else {
        // 软编 x264 大机每 worker 约 2 核（8 核 W=4 最快、22 核 W=10 最快），封顶 12；内存由 memWorkers 兜底。
        workers = Math.min(12, Math.max(2, Math.ceil(usable / 2)));
    }
    const topo = cpuTopology();
    const mobileHetero = topo.android && topo.hetero && topo.bigIds.length >= 2;
    workers = Math.min(workers, frameCap, framesMin(frameCount));
    const memReserveMb = envInt('QQM_VIDEO_MEM_RESERVE_MB', 450, 0, 65536);
    // 手机异构大核簇通常只有 2~4 核，单 ffmpeg 峰值 RSS 约 0.6GB；2G 内存机型按 650MB/worker
    // 可自动跑 2 并发（实测 K20 Pro 1969MB 下 2 worker + 大核亲和比 1 worker 快约 46%）。
    const defaultWorkerMem = mobileHetero && (memMb ?? 0) >= 1500 ? 650 : 800;
    const workerMemMb = envInt('QQM_VIDEO_WORKER_MEM_MB', defaultWorkerMem, 64, 65536);
    const memWorkers = memMb ? Math.max(1, Math.floor((memMb - memReserveMb) / workerMemMb)) : 1;
    if (envWorkersSet) {
        if (workers > memWorkers) {
            console.warn(`[qqmusic] QQM_VIDEO_WORKERS=${workers} 超出按可用内存估算的并发 ${memWorkers}（mem=${memMb ?? '?'}MB），已按显式设置执行`);
        }
    }
    else {
        workers = Math.max(1, Math.min(workers, memWorkers));
    }
    const ftEnv = Number(process.env.QQM_VIDEO_FILTER_THREADS);
    // 按可用核（已扣预留核）分配滤镜线程，把所有参与核拉满而不挤占预留核。
    // 手机（2 大核 + 多小核）单 worker 串行 overlay 链为主，多线程反而增加锁与调度开销：
    // 645 帧实测 ft=1/xt=1 的 CPU 总耗时 3.83s vs ft=3/xt=2 的 5.03s（约 −24%），
    // 且 2 worker × 2 线程恰好占满 2 个大核、编码线程让给小核，画质与内容完全不变。
    const coresPerWorker = usable / Math.max(1, workers);
    const mobile = topo.android;
    const ftDefault = mobile ? 1 : (coresPerWorker >= 3 ? Math.min(4, Math.floor(coresPerWorker)) : 1);
    let ft = Number.isFinite(ftEnv) && ftEnv >= 1 && ftEnv <= 4 ? Math.round(ftEnv) : ftDefault;
    const x264Threads = envInt('QQM_VIDEO_X264_THREADS', mobile ? 1 : 2, 1, 16);
    // Windows/macOS 没有 taskset：每 worker 算 1 个主执行流（ffmpeg 滤镜线程与 x264 线程是流水交替
    // 而非相加并行，硬编更是零 x264 线程）；旧公式 usable/(ft+x264Threads) 在 4 核机只给 1 个 worker，
    // 实测 W=1 43.5s vs W=3 27.3s（慢 59%）。上限取 usable，留 1 核由 usable 已扣除的预留核保证。
    if (!envWorkersSet && process.platform !== 'linux') {
        const threadCap = Math.max(1, Math.floor(usable / 1));
        workers = Math.max(1, Math.min(workers, threadCap));
    }
    return { workers, ft, x264Threads, cores, reserve, usable, memMb, memReserveMb, workerMemMb };
}
function framesMin(frames) {
    return Math.max(1, Math.round(frames));
}
let cachedNiceLevel = undefined;
/** 全核拉满默认不降 nice（电脑与手机同优先级）；需要让前台更流畅时可用 QQM_VIDEO_NICE=10 降优先级。 */
export function resolveNiceLevel() {
    if (cachedNiceLevel !== undefined)
        return cachedNiceLevel;
    if (process.platform !== 'linux')
        return (cachedNiceLevel = null);
    const raw = String(process.env.QQM_VIDEO_NICE ?? '').trim().toLowerCase();
    if (['0', 'off', 'none', 'false'].includes(raw))
        return (cachedNiceLevel = null);
    const explicit = /^\d+$/.test(raw) ? Number(raw) : null;
    if (explicit === null || explicit > 19)
        return (cachedNiceLevel = null);
    try {
        const r = spawnSync('nice', ['-n', String(explicit), 'true'], { encoding: 'utf8', timeout: 1500, windowsHide: true });
        cachedNiceLevel = r.status === 0 ? String(explicit) : null;
    }
    catch {
        cachedNiceLevel = null;
    }
    return cachedNiceLevel;
}
/**
 * 自适应分辨率探针：用同一套预烘焙素材跑 30 帧中段滤镜图（含 x264 编码，不写文件），
 * 实测单 worker 吞吐并推算整首耗时；超时就自动降 scale 重测，无需用户设置任何环境变量。
 * 只调整 scale（不碰 fps），因此不需要重新预烘焙，成本约 1~5 秒，可避免慢手机跑出 6 分钟。
 */
export async function probeOptimalScale({ encoder, plan, workDir, tier, active, filterScriptOption, videoEncoder, initialScale, auto = true, budgetSec = 85, }) {
    if (!auto)
        return { scale: initialScale, estSec: null, tested: [] };
    const totalFrames = Math.max(1, Number(plan.frames) || 1);
    const f0 = Math.floor(totalFrames / 3);
    const shortN = 10, longN = 40;
    if (totalFrames - f0 < longN)
        return { scale: initialScale, estSec: null, tested: [] };
    const parallelFactor = active <= 1 ? 1 : active <= 2 ? 0.7 : 0.65;
    const measure = async (scale, n, tag) => {
        const args = buildFastSegmentFilter(plan, { w: tag, f0, f1: f0 + n, workDir }, { ...tier, scale, filterScriptOption, videoEncoder });
        // 去掉输出文件名，改为 null muxer：保留完整滤镜链与 x264 编码，省掉 MP4 封装
        args[args.length - 1] = '-f';
        args.push('null', '-');
        const t = Date.now();
        await runFfmpegProcess(encoder, args, { cwd: workDir, deadline: Date.now() + 30000 });
        return Date.now() - t;
    };
    // 10 帧与 40 帧两次耗时做差，扣掉 ffmpeg 启动与滤镜图初始化（约 1s）的固定开销，
    // 否则 30 帧短探针会把每帧成本放大 4~6 倍，误判快机器为慢机器。
    let baseMs;
    try {
        baseMs = await measure(initialScale, shortN, 97);
    }
    catch {
        return { scale: initialScale, estSec: null, tested: [] };
    }
    const stepDown = [];
    for (const s of [initialScale, 0.6, 0.5]) {
        const v = Math.round(s * 100) / 100;
        if (v >= 0.5 && v <= 1 && !stepDown.includes(v))
            stepDown.push(v);
    }
    let chosen = initialScale;
    let estSec = null;
    const tested = [];
    for (const scale of stepDown) {
        let longMs;
        try {
            longMs = await measure(scale, longN, 99);
        }
        catch {
            break;
        }
        const msPerFrame = Math.max(0.5, (longMs - baseMs) / (longN - shortN));
        const fps = 1000 / msPerFrame;
        estSec = totalFrames / (fps * parallelFactor);
        tested.push({ scale, fps: Math.round(fps * 10) / 10, estSec: Math.round(estSec) });
        chosen = scale;
        if (estSec <= budgetSec)
            break;
    }
    // 机器明显富余时自动升一档画质（仅限自动档；显式 QQM_VIDEO_SCALE 不参与）
    if (chosen < 1 && estSec != null && estSec < budgetSec * 0.4 && stepDown[0] < 1) {
        try {
            const longMs = await measure(1, longN, 98);
            const msPerFrame = Math.max(0.5, (longMs - baseMs) / (longN - shortN));
            const fps = 1000 / msPerFrame;
            const upEst = totalFrames / (fps * parallelFactor);
            tested.push({ scale: 1, fps: Math.round(fps * 10) / 10, estSec: Math.round(upEst) });
            if (upEst <= budgetSec) {
                chosen = 1;
                estSec = upEst;
            }
        }
        catch { /* 保持已选档位 */ }
    }
    return { scale: chosen, estSec, tested };
}
/** 分段计划：开场段单独隔离，其余按固定步长切块，保证连续且完整覆盖 [0, frames)。 */
export function planFastChunks(frames, introFrames = 0, chunkFrames = 600) {
    const total = Math.max(1, Math.round(frames));
    const step = Math.max(60, Math.round(chunkFrames));
    const intro = Math.max(0, Math.min(total, Math.round(introFrames)));
    const cuts = new Set([0, total]);
    if (intro > 0 && intro < total)
        cuts.add(intro);
    for (let f = step; f < total; f += step) {
        if (Math.abs(f - intro) >= Math.min(60, step / 2))
            cuts.add(f);
    }
    const sorted = [...cuts].sort((a, b) => a - b);
    return sorted.slice(0, -1).map((f0, i) => ({ f0, f1: sorted[i + 1] }));
}
/**
 * 均分分段：把 [0, frames) 切成恰好 segments 段（每段帧数相差 ≤1）。
 * 段数 = worker 数的整数倍时所有 worker 同轮起跑、同轮结束，不会因尾段只剩 1 个 worker
 * 而白等一整段（实测 11 段分 10 worker 多等约 25%）。开场帧落在首段内由 ffmpeg 图自然处理。
 */
export function planBalancedChunks(frames, segments = 4) {
    const total = Math.max(1, Math.round(frames));
    const n = Math.max(1, Math.min(total, Math.round(segments)));
    const base = Math.floor(total / n);
    const rem = total - base * n;
    const out = [];
    let f0 = 0;
    for (let i = 0; i < n; i++) {
        const len = base + (i < rem ? 1 : 0);
        out.push({ f0, f1: f0 + len });
        f0 += len;
    }
    return out;
}
/** CPU 已被其他任务占满时，主动收窄并发；Android 异构机 loadavg 常虚高，放宽阈值避免误降为单并发。 */
function cpuUnderPressure(cores) {
    if (process.platform !== 'linux')
        return false;
    try {
        const [l1] = os.loadavg();
        const topo = cpuTopology();
        const limit = cores * (topo.android && topo.hetero ? 2.5 : 1.5);
        return Number.isFinite(l1) && l1 > limit;
    }
    catch {
        return false;
    }
}
function runFfmpegProcess(encoder, args, { cwd, deadline = 0 } = {}) {
    return new Promise((resolve, reject) => {
        const proc = spawn(encoder, args, { cwd, windowsHide: true });
        let stderr = '';
        let settled = false;
        const timer = deadline
            ? setTimeout(() => {
                if (settled)
                    return;
                try {
                    proc.kill('SIGKILL');
                }
                catch { /* ignore */ }
                settled = true;
                reject(new Error('FFmpeg 合成超时'));
            }, Math.max(1000, deadline - Date.now()))
            : null;
        timer?.unref?.();
        proc.stderr.on('data', (chunk) => {
            stderr = (stderr + String(chunk)).slice(-8000);
        });
        proc.on('error', (err) => {
            if (timer)
                clearTimeout(timer);
            if (settled)
                return;
            settled = true;
            reject(new Error(`FFmpeg 启动失败: ${err.message}`));
        });
        proc.on('close', (code) => {
            if (timer)
                clearTimeout(timer);
            if (settled)
                return;
            settled = true;
            if (code === 0)
                resolve();
            else
                reject(new Error(`FFmpeg 合成失败 (${code}): ${stderr.trim().slice(-500)}`));
        });
    });
}
const round6 = (v) => Number(v).toFixed(6);
function buildLineGeqFacExpr(plan, segStart, f0 = 0, f1 = Infinity) {
    const runs = plan.runs;
    const OX0 = plan.OX0;
    const FPS = plan.fps;
    const TG = `(T+${round6(segStart)})`;
    const DUR_G = Number(plan.duration) || 1;
    const SG_G = `((${round6(plan.start)})+${round6(plan.end - plan.start)}*min(1,max(0,${TG}/${round6(DUR_G)})))`;
    const pxExpr = `(${OX0}+X+0.5)`;
    const endSong = Number(plan.end);
    let acc = '0';
    for (let ri = runs.length - 1; ri >= 0; ri--) {
        const [a, b, act] = runs[ri];
        if (b <= f0 || a >= f1)
            continue;
        const endT = round6(b / FPS);
        const cond = `lt(${TG},${endT})`;
        let sub = '0';
        if (act >= 0 && plan.lyrics[act]) {
            const it = plan.lyrics[act];
            if (!it.worded || !it.spans?.length) {
                const lnW = Math.max(1, Number(it.w) || 100);
                const cx = Number(it.x) + lnW / 2;
                const fromT = Number(plan.timesFor[act]) || 0;
                const nextT = act + 1 < plan.timesFor.length ? Number(plan.timesFor[act + 1]) : endSong;
                const span = Math.max(0.15, nextT - fromT);
                const fx = `min(${round6(lnW)},max(0,(${SG_G}-${round6(fromT)})/${round6(span)}*${round6(lnW)}))`;
                const lx = `((${pxExpr}-${round6(cx)})/1.032+${round6(lnW / 2)})`;
                sub = `(1-0.7*max(0,min(1,(${lx}-${fx})/${round6(0.01 * lnW)})))`;
            }
            else {
                const scale = 1.032;
                const cx = Number(it.x) + Number(it.w) / 2;
                const ranges = [];
                for (let k = 0; k < it.spans.length && k < it.times.length; k++) {
                    const sp = it.spans[k];
                    const at = Number(it.times[k]);
                    const until = Math.max(at + 0.02, Number(it.ends[k]));
                    const lx0 = Number(it.x) + Number(sp.x);
                    const lx1 = lx0 + Number(sp.w);
                    ranges.push([cx + scale * (lx0 - cx), cx + scale * (lx1 - cx), at, until]);
                }
                let wexpr = '0.3';
                for (let k = ranges.length - 1; k >= 0; k--) {
                    const [x0, x1, at, until] = ranges[k];
                    const wf = `(0.3+0.62*min(1,max(0,(${SG_G}-${round6(at)})/${round6(Math.max(0.02, until - at))})))`;
                    wexpr = `if(lt(${pxExpr},${x1.toFixed(3)}),if(lt(${pxExpr},${x0.toFixed(3)}),0.3,${wf}),${wexpr})`;
                }
                sub = wexpr;
            }
        }
        acc = `if(${cond},${sub},${acc})`;
    }
    return acc;
}
/**
 * 用 ffmpeg filter_complex 把一次性预烘焙的精灵合成成一整段视频（无浏览器逐帧截图、无 Pillow）。
 * 坐标对齐：静态图 2px 扩边使 overlay 全落在偶数坐标（避免 yuv420 下奇数坐标被向下取整导致错位）。
 */
function buildFastSegmentFilter(plan, seg, opts) {
    const { f0, f1, workDir } = seg;
    const { ft } = opts;
    const FPS = plan.fps;
    const W = plan.width;
    const H = plan.height;
    const segStart = f0 / FPS;
    const segDur = (f1 - f0) / FPS;
    const nFrames = f1 - f0;
    const INTRO_D = plan.introDuration;
    const DUR = Number(plan.duration) || segDur + segStart;
    const TOTAL = Number(plan.total) || DUR;
    const tempo = Number(plan.tempo) || 1;
    const runs = plan.runs;
    const pad3 = (v) => String(v).padStart(3, '0');
    const v2 = !!plan.fastV2;
    // 整张滤镜图按 S 缩放（背景、精灵、坐标、输出同步缩放）：手机档 0.7~0.75 让滤镜与编码工作量
    // 都按 S² 下降；S=1 时完全走原路径（生成的滤镜图逐字不变），旧版 geq 管线不缩放。
    const rawScale = Number(opts.scale);
    const S = v2 && Number.isFinite(rawScale) && rawScale >= 0.5 && rawScale <= 1 ? rawScale : 1;
    const scaled = S < 0.999;
    const scv = (v) => round6(Number(v) * S);
    const scR = (v) => Math.round(Number(v) * S);
    const scEven = (v) => Math.round((Number(v) * S) / 2) * 2;
    const scI = (v) => Math.max(1, Math.round(Number(v) * S));
    const evenI = (v) => Math.max(2, Math.floor((Number(v) * S) / 2) * 2);
    // 输入图按 S 缩放并保持偶数宽高（yuv420 色度 2×2 采样要求）
    const scaleExpr = `scale=trunc(iw*${S}/2)*2:trunc(ih*${S}/2)*2:flags=fast_bilinear`;
    const spriteScale = (w, h) => `scale=${scI(w)}:${scI(h)}:flags=fast_bilinear`;
    const segRuns = runs.filter(([a, b]) => b > f0 && a < f1);
    // ffconcat：帧率选项 + duration + 末尾重复一条 file，保证状态切换帧精确
    const writeConcat = (name, items) => {
        const lines = ['ffconcat version 1.0'];
        let lastFile = '';
        for (const [aa, bb, file] of items) {
            if (bb <= aa)
                continue;
            lines.push(`file 'assets/${file}'`, `option framerate ${FPS}`, `duration ${round6((bb - aa) / FPS)}`);
            lastFile = file;
        }
        if (!lastFile)
            throw new Error('分段没有可用素材: ' + name);
        lines.push(`file 'assets/${lastFile}'`);
        fs.writeFileSync(path.join(workDir, name), lines.join('\n') + '\n', 'utf8');
    };
    {
        const stItems = [], actItems = [];
        for (let i = 0; i < runs.length; i++) {
            const [a, b, act] = runs[i];
            if (b <= f0 || a >= f1)
                continue;
            stItems.push([Math.max(a, f0), Math.min(b, f1), v2 ? `stband_${pad3(i)}.png` : `st_${pad3(i)}.png`]);
            actItems.push([Math.max(a, f0), Math.min(b, f1), act >= 0 ? `la_${act}.png` : 'la_blank.png']);
        }
        if (!v2 || plan.stBand)
            writeConcat(`states-${seg.w}.txt`, stItems);
        writeConcat(`active-${seg.w}.txt`, actItems);
    }
    const hasIntro = f0 < plan.introFrames;
    if (hasIntro) {
        const introItems = [];
        for (let f = 0; f < plan.introFrames; f++) {
            const aa = Math.max(f, f0), bb = Math.min(f + 1, f1);
            if (bb > aa)
                introItems.push([aa, bb, `e_intro_${pad3(f)}.png`]);
        }
        if (!introItems.length)
            introItems.push([f0, f0 + 1, 'e_intro_000.png']);
        writeConcat(`intro-${seg.w}.txt`, introItems);
    }
    const bgStatic = v2 && !!plan.bgStatic;
    const inputArgs = [
        '-filter_threads', String(ft), '-filter_complex_threads', String(ft),
        '-framerate', String(FPS), '-i', `assets/${bgStatic ? 'flow_static.png' : 'flow_big.png'}`,
    ];
    let nextInput = 1;
    if (v2) {
        // concat + tpad=clone 复用同一帧引用；loop 滤镜会每帧 memcpy 8MB RGBA，实测慢 ~70%
        const staticList = `static-${seg.w}.txt`;
        fs.writeFileSync(path.join(workDir, staticList), [
            'ffconcat version 1.0',
            `file 'assets/static_base.png'`,
            `option framerate ${FPS}`,
            `duration ${round6(segDur)}`,
            `file 'assets/static_base.png'`,
        ].join('\n') + '\n', 'utf8');
        inputArgs.push('-f', 'concat', '-safe', '0', '-i', staticList);
    }
    else {
        inputArgs.push('-f', 'concat', '-safe', '0', '-i', `states-${seg.w}.txt`);
    }
    nextInput++;
    inputArgs.push('-f', 'concat', '-safe', '0', '-i', `active-${seg.w}.txt`);
    nextInput++;
    if (v2 && plan.stBand) {
        inputArgs.push('-f', 'concat', '-safe', '0', '-i', `states-${seg.w}.txt`);
        nextInput++;
    }
    let introIdx = -1;
    if (hasIntro) {
        introIdx = nextInput++;
        inputArgs.push('-f', 'concat', '-safe', '0', '-i', `intro-${seg.w}.txt`);
    }
    const loopIn = (file, { scale = false } = {}) => {
        inputArgs.push('-framerate', String(FPS), '-i', `assets/${file}`);
        const i = nextInput++;
        return scaled && scale ? `[${i}:v]${scaleExpr},` : `[${i}:v]`;
    };
    const P = [];
    const NF = `(n+${f0})`;
    const TA = `((t)+${round6(segStart)})`;
    const TG = `(T+${round6(segStart)})`;
    const SG = `((${round6(plan.start)})+${round6(plan.end - plan.start)}*min(1,max(0,${TA}/${round6(DUR)})))`;
    const SG_T = `((${round6(plan.start)})+${round6(plan.end - plan.start)}*min(1,max(0,${TG}/${round6(DUR)})))`;
    const minEase = (ex) => {
        const v = `min(1,max(0,${ex}))`;
        return `(${v}*${v}*(3-2*${v}))`;
    };
    const clamp01 = (ex) => `min(1,max(0,${ex}))`;
    const fb = plan.flowBig;
    // 先把单帧背景转成 yuv420p 再 loop/crop：整段只做一次色彩转换，避免每帧 swscale
    if (bgStatic) {
        // 静底已与背景预合成：背景只做单帧循环，不再逐帧 crop / overlay
        P.push(`[0:v]${scaled ? `scale=${evenI(W)}:${evenI(H)}:flags=fast_bilinear,` : ''}format=yuv420p,loop=loop=-1:size=1,fps=${FPS}[bg]`);
    }
    else if (scaled) {
        P.push(`[0:v]scale=${evenI(fb.w)}:${evenI(fb.h)}:flags=fast_bilinear,format=yuv420p,loop=loop=-1:size=1,fps=${FPS},crop=${evenI(W)}:${evenI(H)}:x='${scv(fb.mx)}+${scv(fb.ax)}*sin(${TA}*${round6(0.9 * tempo)})':y='${scv(fb.my)}+${scv(fb.ay)}*cos(${TA}*${round6(0.7 * tempo)})'[bg]`);
    }
    else {
        P.push(`[0:v]format=yuv420p,loop=loop=-1:size=1,fps=${FPS},crop=${W}:${H}:x='${fb.mx}+${round6(fb.ax)}*sin(${TA}*${round6(0.9 * tempo)})':y='${fb.my}+${round6(fb.ay)}*cos(${TA}*${round6(0.7 * tempo)})'[bg]`);
    }
    let last = bgStatic ? 'bg' : 'v0';
    if (v2) {
        if (!bgStatic) {
            // static_base 是稀疏透明图：先转 yuva420p 再 tpad，overlay 直接用 yuva 输入（单线程实测滤镜耗时 −18%，
            // 逐帧 PSNR inf 与 RGBA 路径完全一致）
            P.push(`[1:v]${scaled ? `${scaleExpr},` : ''}format=yuva420p,tpad=stop_mode=clone:stop_duration=${(segDur + 5).toFixed(2)},setpts=PTS-STARTPTS[sb]`);
            P.push(`[bg][sb]overlay=0:0[v0]`);
            if (plan.stBand) {
                P.push(`[3:v]${scaled ? `${scaleExpr},` : ''}tpad=stop_mode=clone:stop_duration=${(segDur + 5).toFixed(2)},fps=${FPS},setpts=N/(${FPS}*TB),format=yuva420p[sband]`);
                P.push(`[${last}][sband]overlay=${scaled ? scEven(plan.stBand.x) : plan.stBand.x}:${scaled ? scEven(plan.stBand.y) : plan.stBand.y}[v0b]`);
                last = 'v0b';
            }
        }
    }
    else {
        P.push(`[1:v]tpad=stop_mode=clone:stop_duration=${(segDur + 5).toFixed(2)},format=rgba,setpts=PTS-STARTPTS[ui]`);
        P.push(`[bg][ui]overlay=0:0:format=yuv420[v0]`);
    }
    let seq = 0;
    const tag = (p) => `${p}${seq++}`;
    const ovStatic = (file, pos, enable = '') => {
        const lin = loopIn(file, { scale: true });
        const l = tag('l');
        const out = tag('v');
        const px = scaled ? [scEven(pos[0]), scEven(pos[1])] : pos;
        P.push(`${lin}loop=loop=-1:size=1,fps=${FPS}[${l}]`);
        P.push(`[${last}][${l}]overlay=${px[0]}:${px[1]}:format=yuv420${enable ? `:enable='${enable}'` : ''}[${out}]`);
        last = out;
    };
    const sheetSlice = (lin, sheet, idxExpr, cropW, cropH) => {
        const ev = sheet.ev;
        const chain = `${lin}loop=loop=-1:size=1,fps=${FPS},crop=${cropW}:${cropH}:x='mod((${idxExpr}),${sheet.cols})*${sheet.cw}+${2 - ev[2]}':y='floor((${idxExpr})/${sheet.cols})*${sheet.ch}+${2 - ev[3]}'`;
        return scaled ? `${chain},${spriteScale(cropW, cropH)}` : chain;
    };
    const ovSheet = (file, sheet, idxExpr, cropW, cropH, enable = '') => {
        const lin = loopIn(file);
        const c = tag('sc');
        const out = tag('v');
        const px = scaled ? [scR(sheet.ev[0]), scR(sheet.ev[1])] : [sheet.ev[0], sheet.ev[1]];
        P.push(`${sheetSlice(lin, sheet, idxExpr, cropW, cropH)}[${c}]`);
        P.push(`[${last}][${c}]overlay=${px[0]}:${px[1]}:format=yuv420${enable ? `:enable='${enable}'` : ''}[${out}]`);
        last = out;
    };
    if (plan.eq) {
        ovSheet('p_eq.png', plan.eq, `mod(${NF},${plan.eq.n})`, plan.eq.cw + 2, plan.eq.ch + 2);
    }
    if (plan.chips) {
        ovSheet('p_chips.png', plan.chips, `mod(${NF},${plan.chips.n})`, plan.chips.cw + 2, plan.chips.ch + 2);
    }
    // 进度条（底条 -> 情绪色填充 -> 圆点 -> 高潮高亮带 -> 时钟）
    const ratioT = clamp01(`(${SG})/${round6(TOTAL)}`);
    const ratioTg = clamp01(`(${SG_T})/${round6(TOTAL)}`);
    {
        const tfIn = loopIn('e_tf.png', { scale: true });
        const tfL = tag('tf'), tfSrc = tag('tfs'), tfMask = tag('tfm'), tfA = tag('tfa');
        const out = tag('v');
        P.push(`${tfIn}loop=loop=-1:size=1,fps=${FPS},format=rgba,split[${tfSrc}][${tfA}]`);
        if (v2 && plan.tfLut) {
            // 1 行/帧的填充亮度表替代逐帧 geq，像素逐点一致且单段快约 18%
            const tfW = plan.ev.tfImg?.[0] || plan.ev.tfW;
            const tfH = plan.ev.tfImg?.[1] || 5;
            const tfLutIn = loopIn('tf_lut.png');
            const mw = scaled ? evenI(tfW) : tfW;
            const mh = scaled ? evenI(tfH) : tfH;
            P.push(`${tfLutIn}loop=loop=-1:size=1,fps=${FPS},crop=${tfW}:1:y='(${NF})',scale=${mw}:${mh}:flags=neighbor,format=gray,setpts=N/(${FPS}*TB)[${tfMask}]`);
            P.push(`[${tfA}]alphaextract[tfAlpha]`);
            P.push(`[tfAlpha][${tfMask}]blend=all_mode=multiply[tfmA]`);
            P.push(`[${tfSrc}][tfmA]alphamerge[${tfL}]`);
        }
        else {
            P.push(`[${tfA}]alphaextract,geq=lum='if(lt(X-${plan.ev.tfDx || 0},(${ratioTg})*${plan.ev.tfW}),lum(X,Y),0)'[${tfMask}]`);
            P.push(`[${tfSrc}][${tfMask}]alphamerge[${tfL}]`);
        }
        P.push(`[${last}][${tfL}]overlay=${scaled ? scR(plan.ev.tf[0]) : plan.ev.tf[0]}:${scaled ? scR(plan.ev.tf[1]) : plan.ev.tf[1]}:format=yuv420[${out}]`);
        last = out;
    }
    {
        const thIn = loopIn('track_thumb.png', { scale: true });
        const thL = tag('th');
        const out = tag('v');
        P.push(`${thIn}loop=loop=-1:size=1,fps=${FPS}[${thL}]`);
        P.push(`[${last}][${thL}]overlay=x='${round6(Number(plan.track.thumbA) * S)}+(${ratioT})*${round6(Number(plan.track.w) * S)}':y=${scaled ? scR(plan.track.thumbY) : plan.track.thumbY}:format=yuv420[${out}]`);
        last = out;
    }
    if (plan.ev.hp)
        ovStatic('e_hp.png', plan.ev.hp);
    // 时钟
    {
        const ci = plan.clock;
        const secExpr = `min(${ci.maxSec},floor((${SG})+0.000001))`;
        const idx = `(${secExpr})`;
        const lin = loopIn('p_clock.png');
        const c = tag('clk');
        const out = tag('v');
        P.push(`${lin}loop=loop=-1:size=1,fps=${FPS},crop=${ci.cellW + 2}:${ci.cellH + 2}:x='mod(${idx},${ci.cols})*${ci.cellW}+${2 - ci.ev[2]}':y='floor((${idx})/${ci.cols})*${ci.cellH}+${2 - ci.ev[3]}'${scaled ? `,${spriteScale(ci.cellW + 2, ci.cellH + 2)}` : ''}[${c}]`);
        P.push(`[${last}][${c}]overlay=${scaled ? scR(ci.ev[0]) : ci.ev[0]}:${scaled ? scR(ci.ev[1]) : ci.ev[1]}:format=yuv420[${out}]`);
        last = out;
    }
    // 播放键缩放查表
    if (plan.play) {
        const settleP = minEase(`(${TA}-${round6(INTRO_D)})/0.35`);
        const pulse = `(1+0.028*${settleP}*sin(${TA}*${round6(4.6 * tempo)}))`;
        const psi = `min(${plan.play.count - 1},max(0,floor((${pulse}-0.97)/0.001+0.5)))`;
        ovSheet('p_play.png', plan.play, psi, plan.play.cw + 2, plan.play.ch + 2);
    }
    // 当前活动歌词行（字级时间 / 行内渐变）
    {
        const actIdx = 2;
        const wfIn = loopIn('white_fill.png', { scale: true });
        P.push(`[${actIdx}:v]${scaled ? `scale=${evenI(plan.MW)}:${evenI(plan.MH)}:flags=fast_bilinear,` : ''}tpad=stop_mode=clone:stop_duration=${(segDur + 5).toFixed(2)},fps=${FPS},setpts=N/(${FPS}*TB),format=rgba,alphaextract[act_a]`);
        if (v2) {
            // 查表亮度 × 活动行字形 alpha：crop 取当前全局帧对应的 LUT 行，maskedmerge 整数混合替代 geq + float blend
            const lutIn = loopIn('mask_lut.png');
            const bandW = scaled ? evenI(plan.MW) : plan.MW;
            const bandH = scaled ? evenI(plan.MH) : plan.MH;
            P.push(`${lutIn}loop=loop=-1:size=1,fps=${FPS},crop=${plan.MW}:1:y='(${NF})',scale=${bandW}:${bandH}:flags=neighbor,format=gray,setpts=N/(${FPS}*TB)[facm]`);
            // color=c=black 经 limited-range 转换后 Y=16，会整行透出 16/255 的浅灰白框；lut=y=0 强制全范围纯黑
            P.push(`color=c=black:s=${bandW}x${bandH}:r=${FPS},format=gray,lut=y=0[fz]`);
            P.push(`[fz][facm][act_a]maskedmerge[amix]`);
        }
        else {
            const alphaExpr = buildLineGeqFacExpr(plan, segStart, f0, f1);
            const orIn = loopIn('one_row.png');
            P.push(`${orIn}loop=loop=-1:size=1,fps=${FPS},format=gray,geq=lum='255*(${alphaExpr})'[fac1]`);
            P.push(`[fac1]scale=${plan.MW}:${plan.MH}:flags=neighbor,format=gray,setpts=N/(${FPS}*TB)[facm]`);
            P.push(`[act_a][facm]blend=all_mode=multiply[amix]`);
        }
        P.push(`${wfIn}loop=loop=-1:size=1,fps=${FPS},format=rgb24,setpts=N/(${FPS}*TB)[wsrc]`);
        P.push(`[wsrc][amix]alphamerge,format=rgba[actl]`);
        let oyExpr = '0';
        for (let i = segRuns.length - 1; i >= 0; i--) {
            const [a, b, act] = segRuns[i];
            const val = act >= 0 && plan.lyrics[act] ? (plan.lyrics[act].oyS & ~1) : 0;
            oyExpr = `if(lt(${TA},${round6(b / FPS)}),${scaled ? scEven(val) : val},${oyExpr})`;
        }
        P.push(`[${last}][actl]overlay=x=${scaled ? scEven(plan.OX0) : plan.OX0}:y='${oyExpr}':format=yuv420[vact]`);
        last = 'vact';
    }
    // 左上角媒体：仅包含开场帧的分段才叠展开场段，后续分段直接跳过
    if (hasIntro) {
        P.push(`[${introIdx}:v]${scaled ? `${scaleExpr},` : ''}tpad=stop_mode=clone:stop_duration=${(segDur + 2).toFixed(2)},fps=${FPS}[introl]`);
        P.push(`[${last}][introl]overlay=${scaled ? scEven(plan.ev.intro[0]) : plan.ev.intro[0]}:${scaled ? scEven(plan.ev.intro[1]) : plan.ev.intro[1]}:enable='lt(${TA},${round6(INTRO_D)})':format=yuv420[d0]`);
        last = 'd0';
    }
    const gte = `gte(${TA},${round6(INTRO_D)})`;
    if (plan.style === 'vinyl' && plan.vinyl) {
        const mt = `(0.999+(${TA}-${round6(INTRO_D)})*0.26)`;
        const el = `max(0,${mt}-0.47)`;
        const turn = `(if(lt(${el},0.12),${el}*${el}/0.24,${el}-0.06)/0.47)`;
        const spin = `(360*${turn})`;
        const groove = `(12+9*sin(2*PI*${turn}))`;
        const sc = plan.vinyl.conic;
        ovSheet('p_conic.png', sc, `min(${sc.count - 1},max(0,floor((${groove}-3)/0.25+0.5)))`, sc.cw + 2, sc.ch + 2, gte);
        const sa = plan.vinyl.art;
        ovSheet('p_art.png', sa, `mod(floor((${spin})/${sa.step || 0.5}+0.5),${sa.count})`, sa.cw + 2, sa.ch + 2, gte);
        const sa2 = plan.vinyl.arm;
        const settleA = minEase(`(${TA}-${round6(INTRO_D)})/0.35`);
        const uu = `(${TA}/${round6(DUR)})`;
        const tracking = `(${settleA}*(0.9*${uu}+0.35*sin(${TA}*${round6(4.6 * tempo)})))`;
        const ang = `(13+${tracking})`;
        ovSheet('p_arm.png', sa2, `min(${sa2.count - 1},max(0,floor((${ang}-12.5)/0.05+0.5)))`, sa2.cw + 2, sa2.ch + 2, gte);
    }
    else if (plan.style === 'cd' && plan.cd) {
        ovStatic('e_cdcase.png', plan.ev.cdcase, gte);
        const d = plan.cd.disc;
        ovSheet('p_cd_disc.png', d, `mod(max(0,${NF}-${plan.introFrames}),${d.count})`, d.cw + 2, d.ch + 2, gte);
        ovStatic('e_cdjacket.png', plan.ev.cdjacket, gte);
    }
    else if (plan.style === 'cassette' && plan.cas) {
        const mt = `(0.999+(${TA}-${round6(INTRO_D)})*0.26)`;
        const ph = `mod(${mt},1)`;
        const bk = plan.cas.bank;
        ovSheet('p_cas_bank.png', bk, `mod(floor((${ph})*${bk.n}+0.5),${bk.n})`, bk.cw + 2, bk.ch + 2, gte);
        const hub = plan.cas.hub;
        const bankExpr = `(-3*sin(2*PI*(${mt})))`;
        const rad = `((${bankExpr})*PI/180)`;
        const cb = `(cos(${rad}))`, sb = `(sin(${rad}))`;
        for (const [key, feedRate] of [['left', 720], ['right', 1080]]) {
            const h = hub[key];
            const lin = loopIn('p_cas_hub.png');
            const c = tag('hubc');
            const out = tag('vh');
            const hidx = `mod(floor(mod(${feedRate}*(${mt}),60)/0.5+0.5),${hub.count})`;
            P.push(`${lin}loop=loop=-1:size=1,fps=${FPS},crop=${hub.hcw}:${hub.hch}:x='mod((${hidx}),${hub.cols})*${hub.hcw}+2':y='floor((${hidx})/${hub.cols})*${hub.hch}+2'${scaled ? `,${spriteScale(hub.hcw, hub.hch)}` : ''}[${c}]`);
            const hcwS = scaled ? scI(hub.hcw) : hub.hcw;
            const hchS = scaled ? scI(hub.hch) : hub.hch;
            const hx = `(${scv(hub.scx)}+${scv(h.dx)}*${cb}-${scv(h.dy)}*${sb})`;
            const hy = `(${scv(hub.scy)}+${scv(h.dx)}*${sb}+${scv(h.dy)}*${cb})`;
            P.push(`[${last}][${c}]overlay=x='${hx}-${round6(hcwS / 2)}':y='${hy}-${round6(hchS / 2)}':enable='${gte}':format=yuv420[${out}]`);
            last = out;
        }
    }
    const baseVenc = opts.videoEncoder || defaultVideoEncoder;
    const venc = opts.presetOverride && !baseVenc.hardware
        ? {
            ...baseVenc,
            baseArgs: baseVenc.baseArgs.map((a, i, arr) => (arr[i - 1] === '-preset' ? opts.presetOverride : a)),
        }
        : baseVenc;
    const filterSuffix = venc.filterSuffix ? `,${venc.filterSuffix}` : '';
    P.push(`[${last}]format=yuv420p,setpts=N/(${FPS}*TB)${filterSuffix}[vout]`);
    const filterFile = `fc-${seg.w}.txt`;
    fs.writeFileSync(path.join(workDir, filterFile), P.join(';'), 'utf8');
    const args = [
        '-hide_banner', '-nostdin', '-y',
        ...venc.preInputArgs,
        ...inputArgs,
        // 滤镜链内的像素格式转换用 fast_bilinear：与默认 swscale 输出一致（交错基准 PSNR inf），整段合成快约 6%
        '-sws_flags', 'fast_bilinear',
        opts.filterScriptOption || '-filter_complex_script', filterFile,
        '-map', '[vout]', '-r', String(FPS), '-frames:v', String(nFrames),
        ...videoEncoderOutputArgs(venc, videoCrf(), { threads: opts.x264Threads, lookahead: true }),
        `seg-${String(seg.w).padStart(2, '0')}.mp4`,
    ];
    return args;
}
/**
 * 等待后台音频分析（下载 + 全曲 8kHz 高潮检测）并装配高潮带。
 * 旧版固定 2.5s race：手机上音频下载常需 3~10s，超时后 videoChorus 丢失，进度条高潮段就「经常看不到」；
 * 现在默认最多等 12s（QQM_VIDEO_ANALYSIS_WAIT_MS 可调），200ms 轮询，一就绪立刻进入预烘焙，
 * 且若全曲检测确实无峰/无音频，给一个歌词进度兜底高亮带，保证进度条始终有副歌标记。
 */
export async function resolveVideoAudioEnrichment(data) {
    let enriched = data;
    const waitMs = envInt('QQM_VIDEO_ANALYSIS_WAIT_MS', 12000, 500, 60000);
    const analysis = data?.videoAudio?.analysis;
    let result = null;
    let settled = false;
    if (analysis && typeof analysis.then === 'function') {
        Promise.resolve(analysis).catch(() => null).then((value) => {
            result = value;
            settled = true;
            return value;
        });
        const deadline = Date.now() + waitMs;
        while (!settled && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 200));
        }
        if (result) {
            enriched = {
                ...data,
                ...(result.mood ? { videoMood: result.mood, videoIntensity: result.intensity, videoHighPoints: result.highPoints } : {}),
                videoChorus: Array.isArray(result.chorus) ? result.chorus : null,
            };
        }
    }
    const fmt = (sec) => `${Math.floor(Math.max(0, sec) / 60)}:${String(Math.floor(Math.max(0, sec) % 60)).padStart(2, '0')}`;
    const chorus = Array.isArray(enriched.videoChorus) ? enriched.videoChorus : [];
    let source = chorus.length ? 'detectChorus' : '';
    if (!chorus.length && !(Array.isArray(enriched.videoHighPoints) && enriched.videoHighPoints.length)) {
        const total = Number(enriched.total) || Number(enriched.interval) || 0;
        const start = total > 0 ? Math.round(total * 0.4) : 60;
        const end = Math.min(total || start + 30, start + 30);
        enriched = { ...enriched, videoChorus: [{ start, end, peak: (start + end) / 2, strength: 0.5, fallback: true }] };
        source = 'lyric-fallback';
    }
    const ranges = (Array.isArray(enriched.videoChorus) ? enriched.videoChorus : [])
        .slice(0, 3)
        .map((hp) => `${fmt(Number(hp?.start ?? hp?.peak) || 0)}-${fmt(Number(hp?.end ?? hp?.peak) || 0)}`)
        .join(',');
    console.log(`[qqmusic] 高潮带: source=${source || 'highPoints'} ranges=${ranges || '-'}`);
    return enriched;
}
/**
 * 纯 ffmpeg 快速歌词视频：浏览器一次性预烘焙精灵 -> 关闭预烘焙 DOM -> ffmpeg 全帧合成 + libx264 + AAC。
 * 2C/2G 默认单 ffmpeg 进程（峰值 RSS 约 0.7GB）；高配机器按核数与可用内存自动并行最多 12 段。
 */
export async function recordLyricVideoFast(page, target, data = {}, { onStage = null } = {}) {
    // 默认 fast 走 v2 精简预烘焙（静态底图 + 中值固定透明度 + mask_lut + 1° 封面）
    // QQM_FAST_LEGACY=1 回退旧 st_/geq 路径；QQM_FAST_EXACT_STATE=1 恢复逐 run 精确已唱/未唱透明度（较慢）
    const fastV2 = String(process.env.QQM_FAST_LEGACY || '') !== '1';
    const fastV2Fixed = fastV2 && String(process.env.QQM_FAST_EXACT_STATE || '') !== '1';
    const artStep = Number(process.env.QQM_FAST_ART_STEP || 1) || 1;
    const renderScale = videoScale();
    const bgStatic = videoBgStatic();
    const timelineOpts = { fps: videoFps() };
    // 音频下载 + 全曲高潮检测在后台跑，预烘焙先做不依赖 chorus/mood 的图层，最后才等分析结果并
    // 原地刷新 track_hp / chips，把手机 3~10s 的纯等待完全重叠进预烘焙，画质与高亮带完全一致。
    const enrichmentJob = resolveVideoAudioEnrichment(data);
    let enriched = data;
    const tCall = Date.now();
    const dbg = (label) => { if (process.env.QQM_VIDEO_DEBUG)
        console.info(`[qqmusic] fast-timing ${label}=${Date.now() - tCall}ms`); };
    let timeline = buildLyricTimeline(enriched, timelineOpts);
    dbg('timeline');
    const encoder = await findEncoder();
    dbg('findEncoder');
    const deadline = Date.now() + 900000;
    const origViewport = page.viewport ? { ...page.viewport() } : null;
    const pageUrl = typeof page.url === 'function' ? page.url() : '';
    const workDir = await mkdtemp(path.join(path.dirname(target), 'qqm-ff-'));
    const assetDir = path.join(workDir, 'assets');
    fs.mkdirSync(assetDir, { recursive: true });
    const tStart = Date.now();
    dbg('setup');
    let client = null;
    let plan = null;
    let audioJob = null;
    const segProcs = new Set();
    try {
        const [motionScript, lyricScript, prebakeScript] = await Promise.all([
            readFile(path.join(pluginPath, 'resources/shared/media-motion.js'), 'utf8'),
            readFile(path.join(pluginPath, 'resources/shared/lyric-video.js'), 'utf8'),
            readFile(path.join(pluginPath, 'resources/shared/lyric-prebake.js'), 'utf8'),
        ]);
        // 准备歌词页（注入媒体/歌词驱动并初始化 qqmCardVideo），同时拿到卡片尺寸视口
        const prepared = await prepareLyricPage(page, timeline, { motion: motionScript, lyric: lyricScript });
        dbg('prepareLyricPage');
        client = prepared.client;
        await client.send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } });
        await page.exposeFunction('qqmSaveAsset', (name, b64) => {
            const safe = path.basename(String(name));
            fs.writeFileSync(path.join(assetDir, safe), Buffer.from(String(b64), 'base64'));
            return true;
        });
        await page.evaluate(prebakeScript);
        // 可用内存充足时一次性整表预烘焙（无分批/拼表开销）；低内存才分批以压低 Chromium 峰值内存。
        // QQM_PREBAKE_HIGH_MEMORY=1/0 可强制覆盖（容器/宿主内存读数不准确时使用）。
        const hmForced = String(process.env.QQM_PREBAKE_HIGH_MEMORY ?? '').trim().toLowerCase();
        const prebakeHighMemory = hmForced === '1' || hmForced === 'true'
            ? true
            : hmForced === '0' || hmForced === 'false'
                ? false
                : (availableMemoryMb() ?? 0) >= 6144;
        const beginInfo = await page.evaluate((opts) => window.qqmPrebakeBegin(opts), {
            ...timeline,
            fastV2,
            fastV2Fixed,
            artStep,
            highMemory: prebakeHighMemory,
            duration: (Number(prepared.meta?.frames) || timeline.frames) / (Number(prepared.meta?.fps) || timeline.fps),
            frames: Number(prepared.meta?.frames) || timeline.frames,
            fps: Number(prepared.meta?.fps) || timeline.fps,
        });
        dbg(`prebakeBegin jobs=${beginInfo.jobs.length}`);
        // 高潮带与情绪色相关的 5 个图层（track_* 与 chips）依赖后台分析结果，放到最后截：
        // 其余约 28 个 job 与音频下载并行完成；分析一就绪就原地刷新颜色，剩余图层立刻用最终色。
        const deferred = new Set(['track_base', 'track_hp', 'track_fill_full', 'track_thumb', 'chips']);
        const jobs = [
            ...beginInfo.jobs.filter((j) => !deferred.has(j.id)),
            ...beginInfo.jobs.filter((j) => deferred.has(j.id)),
        ];
        let refreshed = false;
        let enrichmentDone = false;
        enrichmentJob.then(() => { enrichmentDone = true; });
        let jobCaptureMs = 0;
        let lastViewport = '';
        for (const job of jobs) {
            if (!refreshed && (enrichmentDone || deferred.has(job.id))) {
                enriched = await enrichmentJob;
                timeline = buildLyricTimeline(enriched, timelineOpts);
                await page.evaluate((opts) => window.qqmUpdateChorusAndChips(opts), timeline);
                refreshed = true;
            }
            const tj = Date.now();
            let chunk = 0, chunks = 1;
            do {
                if (Date.now() > deadline)
                    throw new Error('预烘焙超时');
                const spec = await page.evaluate(([id, index]) => window.qqmPrebakePrepareJob(id, index), [job.id, chunk]);
                chunks = Math.max(1, Number(spec.chunks) || 1);
                const vw = Math.max(2, Math.round(spec.needViewport.width));
                const vh = Math.max(2, Math.round(spec.needViewport.height));
                // 绝大多数 job 的 needViewport 都是整卡尺寸：重复调用 setDeviceMetricsOverride
                // 会强制 Chrome 每帧重排重画整页，仅在尺寸真的变化时下发一次。
                const vpKey = `${vw}x${vh}`;
                if (vpKey !== lastViewport) {
                    await client.send('Emulation.setDeviceMetricsOverride', {
                        width: vw, height: vh, deviceScaleFactor: 1, mobile: false,
                    });
                    lastViewport = vpKey;
                }
                const shot = await client.send('Page.captureScreenshot', {
                    format: 'png', fromSurface: true, captureBeyondViewport: false,
                    // 预烘焙截图只是中间素材（后续仍经 canvas 合成 PNG），开启快速编码省约 1.3s，像素无损
                    optimizeForSpeed: true,
                    clip: {
                        x: Math.floor(spec.clip.x), y: Math.floor(spec.clip.y),
                        width: Math.ceil(spec.clip.width), height: Math.ceil(spec.clip.height), scale: 1,
                    },
                });
                const fileName = chunks > 1
                    ? `chunk_${String(chunk).padStart(2, '0')}__${job.file}`
                    : job.file;
                fs.writeFileSync(path.join(assetDir, fileName), Buffer.from(shot.data, 'base64'));
                chunk++;
            } while (chunk < chunks);
            jobCaptureMs += Date.now() - tj;
            if (process.env.QQM_VIDEO_DEBUG)
                console.info(`[qqmusic] fast-timing job ${job.id} chunks=${chunks} ms=${Date.now() - tj} totalJobMs=${jobCaptureMs}`);
        }
        dbg(`prebakeCapture jobs=${beginInfo.jobs.length}`);
        // 把需要 canvas 合成的原图以 base64 交给页面 canvas 处理（一次性批量传入）
        const canvasInputs = {};
        for (const file of fs.readdirSync(assetDir)) {
            if (file.startsWith('raw_') || file === 'bg_base.png' || file === 'lyric_sheet.png' || file === 'overlay.png' ||
                file === 'p_conic.png' || file === 'p_arm.png' || file === 'tf_lut.png' || file.startsWith('chunk_')) {
                canvasInputs[file] = fs.readFileSync(path.join(assetDir, file)).toString('base64');
            }
        }
        plan = await page.evaluate(([m, opts]) => window.qqmPrebakePhase2(m, opts), [canvasInputs, { fastV2, fastV2Fixed, debug: Boolean(process.env.QQM_VIDEO_DEBUG), bgStatic }]);
        // 一次性落盘 phase2 合成的素材：避免逐张 exposeFunction 回传被 headless 节流
        if (plan?.assets) {
            for (const [name, b64] of Object.entries(plan.assets)) {
                fs.writeFileSync(path.join(assetDir, path.basename(name)), Buffer.from(b64, 'base64'));
            }
            delete plan.assets;
        }
        if (process.env.QQM_VIDEO_DEBUG && plan?.debugTimings) {
            const top = [...plan.debugTimings].sort((a, b) => b.ms - a.ms).slice(0, 8);
            for (const t of top)
                console.info(`[qqmusic] prebake asset ${t.name} ${t.w}x${t.h} ${t.kb}KB ${t.ms}ms`);
            delete plan.debugTimings;
        }
        if (!plan?.ok)
            throw new Error('预烘焙未生成合成计划');
        fs.writeFileSync(path.join(workDir, 'plan.json'), JSON.stringify(plan), 'utf8');
        dbg('prebakePhase2');
        onStage?.('prebake-done', { ms: Date.now() - tStart, style: plan.style });
        // 预烘焙结束：恢复截图背景色与视口覆盖，释放绑定与 CDP，尽量让 Chrome 空闲
        try {
            await client.send('Emulation.setDefaultBackgroundColorOverride', {});
        }
        catch { /* ignore */ }
        try {
            await client.send('Emulation.clearDeviceMetricsOverride');
        }
        catch { /* ignore */ }
        try {
            await page.removeExposedFunction?.('qqmSaveAsset');
        }
        catch { /* ignore */ }
        detachClient(client);
        client = null;
        // 素材已全部落盘：切到空白页释放预烘焙 DOM / canvas，避免编码期间与 ffmpeg 争抢 2G 内存
        try {
            await page.goto('about:blank', { waitUntil: 'load', timeout: 15000 });
        }
        catch { /* ignore */ }
        const fps = plan.fps;
        const frames = plan.frames;
        const duration = frames / fps;
        // Windows 自动探测 NVENC/QSV/AMF；Android 自动探测 MediaCodec（能硬编就卸载 x264，探测失败安静回退软编）；
        // 普通 Linux 仍只在 ≤4 核时自动硬编，避免 VAAPI 失败与普通 x86 调度问题。
        const videoEncoder = await selectVideoEncoder(encoder, {
            autoHardware: effectiveCpuCount() <= 4 || process.platform === 'win32' || detectAndroid().android,
        });
        const tier = { ...planFastWorkers(frames, { hardware: videoEncoder.hardware }), scale: renderScale };
        // 音频后台预编码（AAC 完成后混流只需 copy）
        audioJob = (async () => {
            let audioInfo = data?.videoAudio;
            if (!audioInfo)
                return null;
            if (typeof audioInfo.promise?.then === 'function') {
                const file = await Promise.resolve(audioInfo.promise).catch(() => null);
                audioInfo = file ? { ...audioInfo, file } : { ...audioInfo, file: null };
            }
            if (!audioInfo?.file || !fs.existsSync(audioInfo.file))
                return null;
            const out = path.join(workDir, 'audio.m4a');
            const start = Math.max(0, Number(audioInfo.start) || 0);
            const fadeOut = Math.max(0, duration - 0.25).toFixed(2);
            await runFfmpegProcess(encoder, [
                '-y', '-nostdin', '-v', 'error',
                '-ss', String(start), '-t', String(duration), '-i', audioInfo.file,
                '-vn', '-c:a', 'aac', '-b:a', '96k',
                '-af', `apad,afade=t=in:st=0:d=0.12,afade=t=out:st=${fadeOut}:d=0.25`,
                '-t', String(duration), out,
            ], { cwd: workDir, deadline });
            return out;
        })().catch(() => null); // async-ok: async IIFE 返回 Promise
        const filterScriptOption = await filterScriptOptionFor(encoder);
        const profile = effectiveVideoProfile();
        const topo = cpuTopology();
        const hardwareCap = Number(process.env.QQM_VIDEO_WORKERS) > 0 ? tier.workers : (videoEncoder.maxWorkers || tier.workers);
        let active = Math.min(tier.workers, hardwareCap, frames);
        // 系统 CPU 已被抢占时主动退回单并发，避免多个线程/进程互相抢核触发超时或 OOM
        if (active > 1 && cpuUnderPressure(tier.cores) && !(Number(process.env.QQM_VIDEO_WORKERS) > 0))
            active = 1;
        const rawScaleEnv = String(process.env.QQM_VIDEO_SCALE ?? '').trim().toLowerCase();
        const scaleExplicit = rawScaleEnv !== '' && rawScaleEnv !== 'auto';
        // 自动档位：手机或低配机跑一次 30 帧实测探针，按实测吞吐自动降/升分辨率，用户无需手动调 env
        const probe = await probeOptimalScale({
            encoder, plan, workDir, tier, active, filterScriptOption, videoEncoder,
            initialScale: renderScale,
            auto: !scaleExplicit && (topo.android || profile === 'eco'),
        });
        tier.scale = probe.scale;
        if (probe.tested.length) {
            console.log(`[qqmusic] 自适应分辨率探针: ${probe.tested.map((t) => `${t.scale}→${t.estSec}s`).join(' ')}；选定 scale=${probe.scale}`);
        }
        const videoCpus = resolveVideoCpus();
        const niceLevel = resolveNiceLevel();
        // 段数按 worker 数均分：每 worker 恰好 1 段、整轮并行，没有尾段空转
        // （11 段分 10 worker 要跑 2 轮、第二轮只有 1 段，实测白等约 25%）。
        // 均分模式下不再额外插 120 帧探针：探针只在还有后续任务可供降档时才有意义，
        // 每 worker 仅 1 段时它纯亏一次启动（实测 4 核多 4s、22 核多 1.2s）。
        const envChunkFrames = process.env.QQM_VIDEO_CHUNK_FRAMES;
        const envWorkersExplicit = Number(process.env.QQM_VIDEO_WORKERS) > 0;
        let chunks;
        let chunkFrames;
        let probeIdx = -1;
        if (envChunkFrames !== undefined && envChunkFrames !== '') {
            // 显式指定段长：沿用原行为（调优/回归用）
            chunkFrames = envInt('QQM_VIDEO_CHUNK_FRAMES', 600, 60, 3000);
            chunks = planFastChunks(frames, Number(plan.introFrames) || 0, chunkFrames);
        }
        else if (active >= 2 && frames >= 60 * active) {
            chunks = planBalancedChunks(frames, active);
            chunkFrames = Math.round(frames / active);
        }
        else {
            chunkFrames = Math.max(120, Math.ceil(frames / (active > 2 ? active : 4)));
            chunks = planFastChunks(frames, Number(plan.introFrames) || 0, chunkFrames);
        }
        const tasks = [...chunks];
        // 多于一轮的段池（显式段长或分段碎）才值得先跑 120 帧单进程探针：
        // 它用于识别「看不见的 CPU 限制」（亲和性/Job 配额/杀软），并在有多余任务时降并发。
        if (active > 1 && !envWorkersExplicit && tasks.length > active) {
            const pi = tasks.findIndex((c) => c.f1 - c.f0 >= 360);
            if (pi >= 0) {
                const c = tasks[pi];
                const cut = c.f0 + 120;
                tasks[pi] = { f0: cut, f1: c.f1 };
                probeIdx = tasks.length;
                tasks.push({ f0: c.f0, f1: cut });
            }
        }
        const segFiles = tasks.map((_, i) => path.join(workDir, `seg-${String(i).padStart(2, '0')}.mp4`));
        const segments = tasks
            .map((t, i) => ({ f0: t.f0, file: segFiles[i] }))
            .sort((a, b) => a.f0 - b.f0)
            .map((x) => x.file);
        const poolTasks = tasks.map((t, i) => ({ ...t, w: i })).filter((t) => t.w !== probeIdx);
        const affinity = cpuTopology().allowed || tier.cores;
        const cpusLabel = videoCpus ? `${videoCpus.cpus}${videoCpus.auto ? '(auto)' : ''}` : '-';
        console.log(`[qqmusic] 视频渲染参数: profile=${profile} android=${topo.android ? topo.androidReason : '-'} cores=${tier.cores} reserve=${tier.reserve} usable=${tier.usable} affinity=${affinity} workers=${active} chunks=${chunks.length}(${chunkFrames}f) ft=${tier.ft} x264Threads=${tier.x264Threads} memMb=${tier.memMb ?? '?'} encoder=${videoEncoder.id} preset=${videoEncoder.hardware ? '-' : videoPreset()} crf=${videoCrf()} fps=${fps} scale=${tier.scale} bg=${plan.bgStatic ? 'static' : 'drift'} cpus=${cpusLabel} nice=${niceLevel || '-'}`);
        onStage?.('tier', { ...tier, profile, affinity, workers: active, chunks: chunks.length, chunkFrames, fps, videoCpus: cpusLabel, nice: niceLevel || '-', videoEncoder: videoEncoder.id, hardware: videoEncoder.hardware });
        let nextChunk = 0;
        let poolSize = probeIdx >= 0 ? active - 1 : active;
        let retries = 0;
        let inFlight = 0;
        let parallelAggSum = 0;
        let parallelSamples = 0;
        let throttled = false;
        const runChunk = async (idx, f0, f1, opts) => {
            const args = buildFastSegmentFilter(plan, { w: idx, f0, f1, workDir }, { ...tier, ...opts, filterScriptOption, videoEncoder });
            let command = encoder;
            let commandArgs = args;
            if (videoCpus) {
                command = 'taskset';
                commandArgs = (videoCpus.mode === 'mask' ? [videoCpus.mask] : ['-c', videoCpus.cpus]).concat([encoder, ...args]);
            }
            if (niceLevel) {
                commandArgs = ['-n', String(niceLevel), command, ...commandArgs];
                command = 'nice';
            }
            const proc = spawn(command, commandArgs, { cwd: workDir, windowsHide: true });
            segProcs.add(proc);
            let stderr = '';
            proc.stderr.on('data', (chunk) => { stderr = (stderr + String(chunk)).slice(-8000); });
            // 单段超时按 6 倍实时时长估算，避免被抢 CPU 时整段卡死到总超时
            const chunkLimit = Math.min(deadline, Date.now() + Math.max(30000, Math.round(((f1 - f0) / fps) * 6000)));
            const timer = setTimeout(() => {
                try {
                    proc.kill('SIGKILL');
                }
                catch { /* ignore */ }
            }, Math.max(1000, chunkLimit - Date.now()));
            timer.unref?.();
            try {
                await new Promise((resolve, reject) => {
                    proc.on('error', (e) => reject(e));
                    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`分段编码失败 (${code}): ${stderr.slice(-400)}`))));
                });
            }
            finally {
                clearTimeout(timer);
                segProcs.delete(proc);
            }
        };
        const runChunkWithRetry = async (idx, f0, f1) => {
            let lastErr = null;
            let speed = 0;
            for (let attempt = 0; attempt < 3; attempt++) {
                const opts = attempt === 0 ? {}
                    : attempt === 1
                        ? { ft: 1, x264Threads: Math.max(1, Math.floor(tier.x264Threads / 2)), presetOverride: 'superfast' }
                        : { ft: 1, x264Threads: 1, presetOverride: 'ultrafast' };
                const tChunk = Date.now();
                inFlight++;
                try {
                    await runChunk(idx, f0, f1, opts);
                    lastErr = null;
                    speed = (f1 - f0) / Math.max(0.05, (Date.now() - tChunk) / 1000);
                    if (inFlight > 1 && probeIdx >= 0) {
                        parallelAggSum += speed * inFlight;
                        parallelSamples++;
                    }
                    break;
                }
                catch (err) {
                    lastErr = err;
                    retries++;
                    if (Date.now() > deadline)
                        break;
                    if (poolSize > 1)
                        poolSize--;
                    console.warn(`[qqmusic] 分段 ${idx}（${f0}-${f1}）第 ${attempt + 1} 次失败：${err.message}；降档重试`);
                }
                finally {
                    inFlight--;
                }
            }
            if (lastErr)
                throw lastErr;
            return speed;
        };
        let soloSpeed = 0;
        if (probeIdx >= 0) {
            const p = tasks[probeIdx];
            const tp = Date.now();
            soloSpeed = await runChunkWithRetry(probeIdx, p.f0, p.f1);
            console.log(`[qqmusic] 单进程吞吐探针: ${soloSpeed.toFixed(1)} fps`);
            dbg(`probe ms=${Date.now() - tp}`);
        }
        const workerLoop = async (workerId) => {
            while (workerId < poolSize && nextChunk < poolTasks.length) {
                const task = poolTasks[nextChunk++];
                await runChunkWithRetry(task.w, task.f0, task.f1);
                // 实测并行总吞吐不足以明显超过单进程 → 说明 CPU 被亲和性/配额/杀软限制，自动退回单进程
                if (!throttled && probeIdx >= 0 && poolSize > 1 && parallelSamples >= 3) {
                    const parallel = parallelAggSum / parallelSamples;
                    if (parallel < soloSpeed * 1.3) {
                        throttled = true;
                        poolSize = 1;
                        console.warn(`[qqmusic] 并行吞吐收益不足（并行 ${parallel.toFixed(1)}fps vs 单进程 ${soloSpeed.toFixed(1)}fps），自动降为单进程`);
                    }
                }
            }
        };
        try {
            await Promise.all(Array.from({ length: active }, (_, i) => workerLoop(i)));
        }
        catch (err) {
            for (const p of segProcs) {
                try {
                    p.kill('SIGKILL');
                }
                catch { /* ignore */ }
            }
            throw err;
        }
        if (throttled)
            console.warn('[qqmusic] 本次视频渲染已按实测吞吐自动降并发（可在 Yunzai 进程亲和性/电源计划中排查 CPU 限制）');
        if (retries)
            console.warn(`[qqmusic] 分段降档重试 ${retries} 次`);
        dbg('poolDone');
        const audioPath = await audioJob;
        dbg('audioAwait');
        await finishLyricVideo(encoder, segments, workDir, target, duration, audioPath);
        dbg('finish');
        if (!fs.existsSync(target) || !fs.statSync(target).size)
            throw new Error('FFmpeg 未产出视频');
        onStage?.('done', { totalMs: Date.now() - tStart, workers: active, chunks: chunks.length, retries });
        return target;
    }
    catch (err) {
        for (const p of segProcs) {
            try {
                p.kill('SIGKILL');
            }
            catch { /* ignore */ }
        }
        try {
            fs.unlinkSync(target);
        }
        catch { /* ignore */ }
        // 预烘焙可能已改动主页面 DOM：如后续需要回退浏览器逐帧渲染，先重载干净 HTML 页
        if (pageUrl) {
            try {
                await page.goto(pageUrl, { waitUntil: 'load', timeout: 60000 });
                if (origViewport)
                    await page.setViewport({ ...origViewport, deviceScaleFactor: 1 });
                await page.evaluate(async () => {
                    document.documentElement.style.margin = '0';
                    document.body.style.margin = '0';
                    try {
                        await document.fonts?.ready;
                    }
                    catch { /* ignore */ }
                });
            }
            catch {
                /* 回退自身仍会报错并由上层兜底静态图 */
            }
        }
        throw err;
    }
    finally {
        detachClient(client);
        for (const p of segProcs) {
            try {
                p.kill('SIGKILL');
            }
            catch { /* ignore */ }
        }
        if (process.env.QQM_VIDEO_KEEP_WORK) {
            onStage?.('keep-work', { workDir });
        }
        else {
            rm(workDir, { recursive: true, force: true }).catch(() => { }); // async-ok: fs.promises.rm 返回 Promise
        }
    }
}
/**
 * 歌词播放器卡：按歌词时间轴逐帧驱动进度条、时间、媒体动画与歌词逐字高亮。
 * 逐帧截图是主要耗时，因此把整首时间轴按帧区间分给多个独立浏览器 worker 并行渲染，
 * 每个 worker 连续渲染一段并直接管道送进自己的 FFmpeg 编码成分段，
 * 全部完成后再流拷贝拼接并混入预编码音频，避免分块同步等待与单管道写入瓶颈。
 */
export async function recordLyricVideoBrowser(page, target, data = {}, { launchWorker = null } = {}) {
    // 音频后台下载完成后会补做声学分析；用有界等待拿到真实强度曲线/高潮点与修正情绪，
    // 超时就用纯歌词情绪继续，避免拖慢首帧渲染。
    const enriched = await resolveVideoAudioEnrichment(data);
    const envFps = Number(process.env.QQM_VIDEO_FPS);
    const timeline = buildLyricTimeline(enriched, Number.isFinite(envFps) && envFps >= 10 && envFps <= 30 ? { fps: Math.round(envFps) } : undefined);
    const encoder = await findEncoder();
    const deadline = Date.now() + 900000;
    const created = [];
    const prepared = [];
    const lyricEncoders = [];
    let workDirPath = null;
    let audioProc = null;
    try {
        const [motionScript, lyricScript] = await Promise.all([
            readFile(path.join(pluginPath, 'resources/shared/media-motion.js'), 'utf8'),
            readFile(path.join(pluginPath, 'resources/shared/lyric-video.js'), 'utf8'),
        ]);
        const scripts = { motion: motionScript, lyric: lyricScript };
        const framesGuess = Math.max(1, timeline.frames);
        const cores = os.cpus()?.length || 4;
        // 截图以延迟为主、CPU 占用不高，实测 8 worker 比 4 worker 快 16%~25%；
        // 每个 worker 至少分到约 75 帧（3.75 秒）才划算，并按可用内存（每浏览器约 0.7GB）限流。
        const requested = Number(process.env.QQM_VIDEO_WORKERS) || 8;
        const memCap = availableMemoryMb();
        const frameCap = Math.max(1, Math.floor(framesGuess / 75));
        const desired = Math.max(1, Math.min(requested, Math.max(1, Math.ceil(cores / 2)), frameCap, memCap ? Math.max(1, Math.floor(memCap / 700)) : requested));
        const workers = framesGuess < 16 ? 1 : Math.min(desired, framesGuess);
        // 同一浏览器里的后台标签页会被节流甚至冻结，并行 worker 必须各开一个独立浏览器
        const canSpawn = typeof launchWorker === 'function' && typeof page.url === 'function';
        const count = workers > 1 && canSpawn ? workers : 1;
        let resolveBake;
        const bakeReady = new Promise((resolve) => { resolveBake = resolve; });
        const first = prepareLyricPage(page, timeline, scripts).then(async (item) => {
            prepared.push(item);
            resolveBake(await bakeFlow(page, item.client).catch(() => null));
            return item;
        }, (err) => {
            resolveBake(null);
            throw err;
        });
        const tasks = [first];
        for (let i = 1; i < count; i++) {
            tasks.push(Promise.resolve()
                .then(() => launchWorker())
                .then((worker) => {
                created.push(worker);
                return openExtraLyricPage(worker, page.url());
            })
                .then((extra) => prepareLyricPage(extra, timeline, scripts))
                .then(async (item) => {
                prepared.push(item);
                const baked = await bakeReady;
                if (baked)
                    await installBakedFlow(item.page, baked);
                return item;
            }));
        }
        const ready = await Promise.all(tasks);
        const meta = ready[0].meta;
        const frames = Math.max(1, Number(meta?.frames) || timeline.frames);
        const fps = Number(meta?.fps) || timeline.fps;
        const duration = frames / fps;
        const active = Math.min(count, frames);
        workDirPath = await mkdtemp(path.join(path.dirname(target), 'qqm-video-'));
        // 音频后台下载并预编码（AAC 编码约 6 秒），与逐帧渲染并行，收尾只做流拷贝拼接
        const audioJob = (async () => {
            let audioInfo = data?.videoAudio;
            if (!audioInfo)
                return null;
            if (typeof audioInfo.promise?.then === 'function') {
                const file = await Promise.resolve(audioInfo.promise).catch(() => null);
                audioInfo = file ? { ...audioInfo, file } : { ...audioInfo, file: null };
            }
            if (!audioInfo?.file || !fs.existsSync(audioInfo.file))
                return null;
            const out = path.join(workDirPath, 'audio.m4a');
            const start = Math.max(0, Number(audioInfo.start) || 0);
            const fadeOut = Math.max(0, duration - 0.25).toFixed(2);
            await new Promise((resolve, reject) => {
                const proc = spawn(encoder, [
                    '-y', '-nostdin', '-v', 'error',
                    '-ss', String(start), '-t', String(duration), '-i', audioInfo.file,
                    '-vn', '-c:a', 'aac', '-b:a', '96k',
                    '-af', `apad,afade=t=in:st=0:d=0.12,afade=t=out:st=${fadeOut}:d=0.25`,
                    '-t', String(duration), out,
                ], { windowsHide: true });
                audioProc = proc;
                let err = '';
                proc.stderr.on('data', (chunk) => { err += String(chunk); });
                proc.on('error', reject);
                proc.on('close', (code) => {
                    if (code === 0 && fs.existsSync(out))
                        resolve();
                    else
                        reject(new Error(`音频编码失败 (${code}): ${err.trim().slice(-200)}`));
                });
            });
            return out;
        })().catch(() => null); // async-ok: async IIFE 返回 Promise
        // 每个 worker 连续渲染自己的帧区间并直接编码成独立分段，避免分块同步等待
        const segments = [];
        const renderTasks = [];
        for (let w = 0; w < active; w++) {
            const from = Math.floor((frames * w) / active);
            const to = Math.floor((frames * (w + 1)) / active);
            if (to <= from)
                continue;
            const segPath = path.join(workDirPath, `segment-${String(w).padStart(2, '0')}.mp4`);
            segments.push(segPath);
            const segDuration = (to - from) / fps;
            const segEncoder = startLyricEncoder(encoder, fps, segDuration, { args: ['-an'], duration: segDuration }, segPath);
            lyricEncoders.push(segEncoder);
            const { page: workerPage, client } = ready[w];
            renderTasks.push((async () => {
                for (let index = from; index < to; index++) {
                    if (Date.now() > deadline)
                        throw new Error('歌词视频渲染超时');
                    await workerPage.evaluate((frame) => window.qqmCardVideoFrame(frame), index);
                    const { data: shot } = await client.send('Page.captureScreenshot', {
                        format: 'jpeg',
                        quality: 82,
                        fromSurface: true,
                        captureBeyondViewport: false,
                        // 快速 JPEG 编码：输出体积与 PSNR 与默认编码一致，仅编码更快
                        optimizeForSpeed: true,
                    });
                    await segEncoder.write(Buffer.from(shot, 'base64'));
                }
                await segEncoder.end();
            })());
        }
        try {
            await Promise.all(renderTasks);
        }
        catch (err) {
            for (const enc of lyricEncoders)
                enc.abort();
            throw err;
        }
        const audioPath = await audioJob;
        await finishLyricVideo(encoder, segments, workDirPath, target, duration, audioPath);
        if (!fs.existsSync(target) || !fs.statSync(target).size)
            throw new Error('FFmpeg 未产出视频');
        return target;
    }
    finally {
        for (const enc of lyricEncoders) {
            try {
                enc.abort();
            }
            catch { /* ignore */ }
        }
        try {
            audioProc?.kill('SIGKILL');
        }
        catch { /* ignore */ }
        // 不等待 CDP detach / 浏览器优雅退出：页面马上会关，worker 直接结束子进程
        for (const item of prepared)
            detachClient(item.client);
        for (const worker of created) {
            try {
                Promise.resolve(worker.close?.()).catch(() => { });
            }
            catch { /* ignore */ }
        }
        if (workDirPath) {
            // Windows 杀毒扫描新视频文件时删除分段目录可能耗时 1~2 秒，放到后台清理
            rm(workDirPath, { recursive: true, force: true }).catch(() => { }); // async-ok: fs.promises.rm 返回 Promise
        }
    }
}
/** 列表/详情卡：用共享 media-motion.js 图集驱动唱片/磁带开合与旋转，编码为约 3 秒 MP4。 */
export async function recordMotionVideo(page, target, data = {}) {
    const encoder = await findEncoder();
    const videoEncoder = await selectVideoEncoder(encoder);
    const deadline = Date.now() + 60000;
    const cwd = await mkdtemp(path.join(tmpdir(), 'qqm-motion-video-'));
    let client = null;
    try {
        await page.setViewport({ ...page.viewport(), deviceScaleFactor: 1 });
        const script = await readFile(path.join(pluginPath, 'resources/shared/media-motion.js'), 'utf8');
        const region = await page.evaluate(script);
        if (!region)
            throw new Error('卡片没有可动画的媒体部件');
        const { x, y, w, h, cols, rows, base } = region;
        const batch = cols * rows;
        client = await cdpClient(page);
        const capture = async (clip, file) => {
            if (Date.now() > deadline)
                throw new Error('视频截图超时');
            const { data } = await client.send('Page.captureScreenshot', {
                clip,
                format: 'png',
                captureBeyondViewport: file === 'base.png',
                optimizeForSpeed: true,
            });
            await writeFile(path.join(cwd, file), Buffer.from(data, 'base64'));
            return data;
        };
        const png = await capture(base, 'base.png');
        await page.evaluate((data) => window.qqmAtlas(data), png);
        const area = { x: 0, y: 0, width: w * cols, height: h * rows, scale: 1 };
        await client.send('Emulation.setDeviceMetricsOverride', {
            width: area.width,
            height: area.height,
            deviceScaleFactor: 1,
            mobile: false,
        });
        for (let i = 0; i < 60 / batch; i++) {
            await page.evaluate((offset) => window.qqmBatch(offset), i * batch);
            await capture(area, `${i}.png`);
        }
        const filterSuffix = videoEncoder.filterSuffix ? `,${videoEncoder.filterSuffix}` : '';
        const graph = '[0:v]format=yuv420p,loop=loop=-1:size=1:start=0[bg];' +
            `[1:v]untile=${cols}x${rows}[motion];[bg][motion]overlay=${x}:${y}:shortest=1,` +
            `crop=trunc(iw/2)*2:trunc(ih/2)*2${filterSuffix}[vout]`;
        // base.png(0) + %d.png(1) + 音频(2)：音频流索引必须写 2:a:0，否则 ffmpeg 报 "matches no streams"
        const audio = audioInputArgs(data?.videoAudio, 3, '[vout]', 2);
        // 无音频时 audioInputArgs 只给 -an，必须自己把 [vout] 映射到输出，否则 ffmpeg 报
        // "Filter 'crop:default' has output 0 (vout) unconnected"（列表/详情卡无声视频会直接失败）
        const mapVideo = audio.args.includes('-map') ? [] : ['-map', '[vout]'];
        await run(encoder, [
            ...videoEncoder.preInputArgs,
            '-nostdin', '-v', 'error', '-filter_complex_threads', '2',
            '-framerate', '20', '-i', 'base.png', '-framerate', '20/' + batch, '-i', '%d.png',
            ...audio.args,
            '-filter_complex', graph, ...mapVideo, '-frames:v', '60',
            ...videoEncoderOutputArgs(videoEncoder, 16, { threads: 2 }), '-t', '3',
            '-movflags', '+faststart', target,
        ], { cwd, windowsHide: true, timeout: Math.max(1000, deadline - Date.now()) });
        if (!fs.existsSync(target) || !fs.statSync(target).size)
            throw new Error('FFmpeg 未产出视频');
        return target;
    }
    finally {
        await detachClient(client);
        rm(cwd, { recursive: true, force: true }).catch(() => { }); // async-ok: fs.promises.rm 返回 Promise
    }
}
export async function recordLyricVideo(page, target, data = {}, { launchWorker = null } = {}) {
    const engine = String(process.env.QQM_VIDEO_ENGINE || 'auto').toLowerCase();
    const debug = Boolean(process.env.QQM_VIDEO_DEBUG);
    const t0 = Date.now();
    const marks = [];
    const onStage = (stage, info) => {
        marks.push(`${stage}@${((Date.now() - t0) / 1000).toFixed(1)}s`);
        if (debug)
            console.info('[qqmusic] fast lyric video stage', stage, JSON.stringify(info || {}));
    };
    const logStages = () => {
        if (marks.length)
            console.log(`[qqmusic] 歌词视频阶段耗时: ${marks.join(' ')}`);
    };
    if (engine !== 'browser') {
        try {
            const out = await recordLyricVideoFast(page, target, data, { onStage });
            logStages();
            return out;
        }
        catch (err) {
            logStages();
            console.warn(`[qqmusic] 快速歌词视频失败，回退浏览器逐帧管线（会慢 3~5 倍）: ${err?.message || err}`);
            if (debug)
                console.warn('[qqmusic] 快速歌词视频失败详情:', err);
            try {
                fs.unlinkSync(target);
            }
            catch { /* ignore */ }
            if (engine === 'skia') {
                try {
                    const out = await recordLyricVideoFast(page, target, data, { onStage });
                    logStages();
                    return out;
                }
                catch (err2) {
                    if (debug)
                        console.warn('[qqmusic] 回退 ffmpeg 管线仍失败:', err2?.message || err2);
                    try {
                        fs.unlinkSync(target);
                    }
                    catch { /* ignore */ }
                }
            }
        }
    }
    return recordLyricVideoBrowser(page, target, data, { launchWorker });
}
export async function recordCardVideo(page, target, { card = '', data = null, launchWorker = null } = {}) {
    return card === 'qqmusic-player'
        ? recordLyricVideo(page, target, data || {}, { launchWorker })
        : recordMotionVideo(page, target, data || {});
}
//# sourceMappingURL=motion-video.js.map