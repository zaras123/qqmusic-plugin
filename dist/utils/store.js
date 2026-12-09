/**
 * 订阅 / 定时点歌的**落盘存储**（`data/qqmusic-store.json`）
 *
 * 为什么不用 Redis（session / pref 都在用）：这两类数据是「**设一次管很久**」的
 * 群级资产 —— 机器人重启、redis 丢了都不该蒸发，也没有过期一说。JSON 文件 +
 * 原子写（tmp + rename）最直接，test.mjs 也能直接读它做断言。
 *
 * 为什么放插件根的 `data/`：`#qqm强制更新` 会 `git clean -fd`，豁免清单里
 * 加了 `-e data`（见 utils/update.js），更新不会把它冲掉。
 */
import fs from 'node:fs';
import { writeFileAtomic } from './atomic-file.js';
import { resolvePluginStateFile } from './path.js';
import { logWarn } from './log.js';
const FILE = resolvePluginStateFile('data', 'qqmusic-store.json');
/** 缺失字段兼容旧版本；损坏数据必须保留现场，不能当空存储覆盖。 */
function normalize(data = {}) {
    if (!data || typeof data !== 'object' || Array.isArray(data))
        throw new Error('存储根节点必须是对象');
    for (const key of ['schedules', 'subs']) {
        if (data[key] !== undefined && (!Array.isArray(data[key]) || data[key].some((item) => !item || typeof item !== 'object' || Array.isArray(item)))) {
            throw new Error(`存储字段 ${key} 必须是对象数组`);
        }
    }
    return {
        version: 1,
        schedules: data.schedules || [],
        subs: data.subs || [],
        lastSubScanAt: Number(data.lastSubScanAt) || 0,
    };
}
export function loadStore() {
    try {
        return normalize(JSON.parse(fs.readFileSync(FILE, 'utf8')));
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return normalize();
        logWarn('[qqmusic-plugin] 订阅/定时存储读取失败，已保留原文件，请检查 data/qqmusic-store.json');
        throw new Error('订阅/定时存储读取失败，请检查存储文件后重试', { cause: err });
    }
}
/** 写失败必须向调用方报告，不能提示成功或继续发送未落盘的任务。 */
export function saveStore(data) {
    loadStore(); // 即使调用方持有旧快照，也不覆盖当前已损坏的文件。
    const next = { ...normalize(data), updatedAt: Date.now() };
    try {
        writeFileAtomic(FILE, JSON.stringify(next, null, 2));
    }
    catch (err) {
        logWarn('[qqmusic-plugin] 订阅/定时存储保存失败，原文件未替换');
        throw new Error('订阅/定时存储保存失败，请检查磁盘及目录权限', { cause: err });
    }
    return next;
}
/** 同一进程内同步读-改-写；网络请求必须在外面完成，再以最新状态提交。 */
export function updateStore(mutator) {
    if (mutator?.constructor?.name === 'AsyncFunction')
        throw new TypeError('updateStore 不接受异步回调');
    const current = loadStore();
    const result = mutator(current);
    if (result && typeof result.then === 'function') {
        Promise.resolve(result).catch(() => { }); // 不让错误用法遗留未处理的 rejection。
        throw new TypeError('updateStore 不接受异步回调');
    }
    return result === false ? current : saveStore(current);
}
/** 生一个短 id（同一条命令里够用；不需要全局唯一） */
export function newId(prefix = 'j') {
    return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
//# sourceMappingURL=store.js.map