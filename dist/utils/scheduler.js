/**
 * 定时调度器（定时点歌触发 + 歌手新歌订阅扫描）
 *
 * 为什么**不用**框架的 plugin.task：那套 task 是「插件类里写死的静态 cron」，
 * 而这里是**用户在群里随时加、随时删**的任务（时间存在 data/ 的 JSON 里）。
 * 框架 task 只能当"每分钟滴答器"用，due 判断、去重、落盘一样都少不了 ——
 * 与其把动态任务硬塞进框架 task，不如自己开一个 30s 的 ticker，due 判断还是可测的纯函数（utils/extras.js 的
 * dueSchedules）。
 *
 * 重入保护：发送链路是长任务（搜歌 + 下载 + 发语音可以到几十秒），ticker 30s
 * 一跳必须防叠 —— `running` 锁住了就跳过这一跳，下一跳自然会补上。
 *
 * 并发模型：同一群的到期任务严格串行（群内消息顺序要稳定），不同群之间有限
 * 并发（默认 3 群并行），一个群的长下载不再拖住其他群的整点任务。每个任务
 * 还有超时护栏：超时只停止等待并记录失败，不强行取消底层发送，避免半截语音。
 */
import { logInfo, logWarn, logError } from './log.js';
import { invoke, replySafe } from './async.js';
import { loadStore, saveStore, updateStore } from './store.js';
import { findActiveSubscription } from './subscription-state.js';
import { getCfg } from './common.js';
import { groupEventOf } from './bridge.js';
import { dueSchedules, dayKey, diffNewSongs } from './extras.js';
let started = false;
let running = false;
let timer = null;
let runningTick = null;
let nextTempCleanupAt = 0;
let tempCleanupRunning = false;
/** 跨群并发上限；同群永远串行。 */
const MAX_GROUP_CONCURRENCY = 3;
/** 单任务默认超时；可在配置里用 scheduleJobTimeoutMs 覆盖（毫秒）。 */
const DEFAULT_JOB_TIMEOUT_MS = 120_000;
/** 临时文件兜底清理周期；只清 10 分钟以上的超龄文件。 */
const TEMP_CLEANUP_INTERVAL_MS = 300_000;
const TEMP_CLEANUP_MAX_AGE_SEC = 600;
async function cleanupTempFiles() {
    try {
        const { cleanupTempDirs } = await import('./send.js');
        const removed = cleanupTempDirs({ maxAgeSec: TEMP_CLEANUP_MAX_AGE_SEC });
        if (removed > 0)
            logInfo(`[qqmusic] 临时目录清理 ${removed} 个超龄文件`);
    }
    catch (err) {
        logWarn(`[qqmusic] 临时目录清理失败: ${err?.message || err}`);
    }
}
/** 启动滴答器（幂等；index.js 在应用加载完后调一次） */
export function startScheduler() {
    if (started)
        return;
    started = true;
    timer = setInterval(() => {
        invoke(tick).catch((err) => logError(`[qqmusic] 调度器异常: ${err?.message || err}`, err));
    }, 30_000);
    timer.unref?.();
    logInfo('[qqmusic] 定时调度器已启动（定时点歌 / 歌手新歌订阅）');
}
/** 停止滴答器并等待进行中的一跳结束（幂等；测试/插件卸载时统一清理）。 */
export async function stopScheduler() {
    started = false;
    if (timer) {
        clearInterval(timer);
        timer = null;
    }
    if (runningTick)
        await runningTick.catch(() => { }); // async-ok: runningTick 只会来自 async IIFE
}
async function tick() {
    if (running)
        return;
    running = true;
    runningTick = (async () => {
        try {
            if (!tempCleanupRunning && Date.now() >= nextTempCleanupAt) {
                tempCleanupRunning = true;
                nextTempCleanupAt = Date.now() + TEMP_CLEANUP_INTERVAL_MS;
                invoke(cleanupTempFiles)
                    .catch((err) => logWarn(`[qqmusic] 临时目录清理异常: ${err?.message || err}`))
                    .finally(() => { tempCleanupRunning = false; });
            }
            await runDueSchedules();
            await runSubScan();
        }
        finally {
            running = false;
            runningTick = null;
        }
    })();
    return runningTick;
}
/** 给长链路加护栏：超时后放弃等待并报错，但不取消底层发送（发一半比卡死更糟）。 */
function withTimeout(promise, ms, label) {
    if (!(ms > 0))
        return promise;
    let timeoutId;
    const timeout = new Promise((_, reject) => {
        timeoutId = setTimeout(() => reject(new Error(`${label}超过 ${Math.round(ms / 1000)}s 未完成`)), ms);
    });
    timeoutId.unref?.();
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timeoutId));
}
// ──────────── 定时点歌 ────────────
async function runDueSchedules() {
    const store = loadStore();
    const due = dueSchedules(store.schedules, new Date());
    if (!due.length)
        return;
    /**
     * 先落 lastDate 再发：发送是长链路，中途重启的话「先发后记」会把同一首
     * 定时歌放两遍 —— 重复打扰全群比漏发一天更糟。离线漏发的代价由 grace
     * 窗口（晚到 10 分钟内照样补发）兜一层，剩下的算当天放弃。
     */
    for (const job of due)
        job.lastDate = dayKey();
    saveStore(store);
    // 按群分组：同群队列串行消费，不同群由固定数量的 worker 并行消费。
    const groups = new Map();
    for (const job of due) {
        const key = String(job.groupId ?? '');
        if (!groups.has(key))
            groups.set(key, []);
        groups.get(key).push(job);
    }
    const queue = [...groups.values()];
    const timeoutCfg = Number(getCfg().scheduleJobTimeoutMs) > 0 ? Number(getCfg().scheduleJobTimeoutMs) : 0;
    const timeoutMs = timeoutCfg > 0 ? timeoutCfg : DEFAULT_JOB_TIMEOUT_MS;
    const workers = Array.from({ length: Math.min(MAX_GROUP_CONCURRENCY, queue.length) }, async () => {
        while (queue.length) {
            const jobs = queue.shift();
            for (const job of jobs) {
                try {
                    const r = await withTimeout(fireSchedule(job), timeoutMs, `定时点歌（${job.groupId} ${job.time}）`);
                    if (!r.ok && r.reason === 'offline') {
                        logWarn(`[qqmusic] 定时点歌 ${job.time}（群 ${job.groupId}）：找不到在线的 bot / 不在群里，今天先不发`);
                    }
                }
                catch (err) {
                    logError(`[qqmusic] 定时点歌执行失败（${job.groupId} ${job.time}）: ${err?.message || err}`, err);
                }
            }
        }
    });
    await Promise.all(workers);
}
/** 播放链解析（与 apps/song.js 的 resolvePlay 同口径；scheduler 不能 import apps） */
async function resolvePlayFor(song, cfg, userKey) {
    const { songUrlBest } = await import('./api.js');
    const { platformQualityPref } = await import('./v2.js');
    const quality = song.source && song.source !== 'qq' ? platformQualityPref(cfg, song.source) : cfg.quality || 'flac';
    try {
        // songUrlBest 的返回就是 deliverSong 吃的完整形状（含 file/ekey/vkey/mediaId）
        return await songUrlBest(song.songmid, {
            quality,
            mediaId: song.media_mid || song.songmid,
            fallback: cfg.qualityFallback !== false,
            userKey,
        });
    }
    catch (e) {
        return { url: '', quality, error: e?.message || '获取播放链接失败' };
    }
}
async function fireSchedule(job) {
    const e = await groupEventOf({ groupId: job.groupId, preferUin: job.botUin, userId: job.createdBy });
    if (!e)
        return { ok: false, reason: 'offline' };
    const cfg = getCfg();
    const userKey = String(e.user_id || '');
    const { searchSongs } = await import('./api.js');
    const list = await searchSongs(job.keyword, { pageSize: 1, userKey });
    if (!list.length) {
        await replySafe(e, `⏰ 定时点歌（${job.time}）：没搜到「${job.keyword}」，今天先放不了`, { tag: '定时点歌' });
        return { ok: false, reason: 'empty' };
    }
    const song = list[0];
    const play = await resolvePlayFor(song, cfg, userKey);
    if (!play.url) {
        await replySafe(e, `⏰ 定时点歌（${job.time}）：${song.songName} 取播放链失败（${play.error || '未登录或无版权'}）`, { tag: '定时点歌' });
        return { ok: false, reason: 'no_url' };
    }
    await replySafe(e, `⏰ 定时点歌（${job.time}）：${song.songName} - ${song.singerName}`, { tag: '定时点歌' });
    const { deliverSong } = await import('./send.js');
    // 文本信息由上面那句承担，deliverSong 里那套「识别：QQ音乐」的文案不重复发
    await deliverSong(e, song, play, { skipTextInfo: true });
    return { ok: true };
}
// ──────────── 歌手新歌订阅 ────────────
async function runSubScan() {
    const cfg = getCfg();
    const hours = Number(cfg.subScanHours);
    if (!(hours > 0))
        return; // 0 / 未配置数字 = 关闭扫描
    const store = loadStore();
    const last = Number(store.lastSubScanAt) || 0;
    if (Date.now() - last < hours * 3600_000)
        return;
    // 先记"扫过了"再慢慢扫：扫描中途崩了/重启了，也别在下一跳接着连扫
    store.lastSubScanAt = Date.now();
    saveStore(store);
    const { pickPlayUserKey, singerSongs } = await import('./api.js');
    const userKey = pickPlayUserKey('');
    let scanned = 0;
    for (const sub of store.subs) {
        if (sub?.enabled === false)
            continue;
        scanned++;
        try {
            // order=1 与「#qqm歌手」同一口径（歌手热门歌曲列表）：新歌爬进列表就会被发现
            const res = await singerSongs(sub.singermid, { pageSize: 30, order: 1, userKey });
            const current = res?.list || [];
            if (!current.length)
                continue;
            const live = findActiveSubscription(loadStore(), sub);
            if (!live)
                continue; // 网络等待期间已退订/停用，不再推送。
            const news = diffNewSongs(current, live.songs || []);
            const failed = news.length > 0 && !(await pushNewSongs(live, news.slice(0, 3)));
            updateStore((latest) => {
                const target = findActiveSubscription(latest, sub);
                if (!target)
                    return false;
                if (!failed)
                    target.songs = mergeSongs(target.songs, news.length ? news.slice(0, 3) : current, 60);
                target.lastCheckAt = Date.now();
                if (failed) {
                    target.enabled = false;
                    target.disabledReason = '推送失败（bot 不在群/发不出去），已自动停扫';
                    logWarn(`[qqmusic] 订阅「${sub.singerName}」推送失败，已停用（群 ${sub.groupId}）`);
                }
            });
        }
        catch (err) {
            logWarn(`[qqmusic] 订阅扫描失败（${sub.singerName || sub.singermid}）: ${err?.message || err}`);
        }
    }
    if (scanned > 0)
        logInfo(`[qqmusic] 订阅扫描完成：${scanned} 个订阅`);
    // 每条扫描结果已基于最新状态提交，不再整份写回旧快照。
}
/** 已知集合并入本轮结果（按 songmid 去重、封顶 cap，防历史累积撑爆文件） */
function mergeSongs(known = [], current = [], cap = 60) {
    const out = [];
    const seen = new Set();
    for (const s of [...(Array.isArray(current) ? current : []), ...(Array.isArray(known) ? known : [])]) {
        const id = String(s?.songmid || '');
        if (!id || seen.has(id))
            continue;
        seen.add(id);
        out.push({
            songmid: id,
            songName: s.songName || '',
            singerName: s.singerName || '',
            albumName: s.albumName || '',
            cover: s.cover || '',
            interval: Number(s.interval) || 0,
        });
        if (out.length >= cap)
            break;
    }
    return out;
}
async function pushNewSongs(sub, news) {
    const e = await groupEventOf({ groupId: sub.groupId, preferUin: sub.botUin, userId: sub.createdBy });
    if (!e)
        return false;
    // 新歌列表写进本群会话：#qqm听1 就能直接播推送里的第一首
    try {
        const { setSession } = await import('./session.js');
        await setSession(sub.groupId, {
            type: 'subNew',
            keyword: sub.singerName,
            data: news,
            user_id: sub.createdBy,
        });
    }
    catch {
        /* 会话写失败只影响 #qqm听N 快捷播放，推送照发 */
    }
    const lines = news.map((s, i) => `${i + 1}. ${s.songName} - ${s.singerName}${s.albumName ? `（${s.albumName}）` : ''}`);
    const text = [
        `【歌手新歌】${sub.singerName} 更新了 ${news.length} 首`,
        ...lines,
        `发送 #qqm听1 播放（#qqm订阅列表 管理）`,
    ].join('\n');
    try {
        // 列表卡优先（与点歌同一套「图失败→文本」出口；合成事件下渲染不依赖消息事件）
        const { replyListCardOrText } = await import('./common.js');
        if (!findActiveSubscription(loadStore(), sub))
            return false;
        return await replyListCardOrText(e, {
            title: `${sub.singerName} 更新了 ${news.length} 首`,
            list: news,
            options: { title: '歌手新歌', tip: '发送 #qqm听1 播放（#qqm订阅列表 管理）' },
            formatText: () => text,
            tag: '订阅推送',
        });
    }
    catch (err) {
        logWarn(`[qqmusic] 订阅推送渲染失败，回退纯文本: ${err?.message || err}`);
        if (!findActiveSubscription(loadStore(), sub))
            return false;
        return replySafe(e, text, { tag: '订阅推送' });
    }
}
//# sourceMappingURL=scheduler.js.map