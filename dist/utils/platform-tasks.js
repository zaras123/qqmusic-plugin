/** Daily platform tasks share the existing personal-account API boundary. No bot-side timers. */
import { createHash, randomUUID } from 'node:crypto';
const ALIASES = { 网易云: 'netease', 网易: 'netease', netease: 'netease', ne: 'netease', 酷狗: 'kugou', kugou: 'kugou', kg: 'kugou' };
const platformOf = s => Object.prototype.hasOwnProperty.call(ALIASES, String(s).toLowerCase()) ? ALIASES[String(s).toLowerCase()] : undefined;
const label = p => p === 'netease' ? '网易云' : '酷狗';
const ACTIVE = new Set(['queued', 'running', 'stopping']);
const IDS = /^[A-Za-z0-9_.-]{1,80}$/;
const fault = code => Object.assign(new Error(code), { listeningCode: code });
export const PLATFORM_TASK_HELP = [
    { name: '平台任务中心', desc: '只读查看可执行项目和平台资格', example: '#qqm平台任务 网易云' },
    { name: '一键平台任务', desc: '签到、已达标奖励领取；不会伪造广告或代发评论', example: '#qqm平台任务 网易云 自动 确认' },
    { name: '酷狗概念版任务', desc: '听歌签到、领取已达标日会员；可在确认前加歌曲编号', example: '#qqm平台任务 酷狗 自动 确认' },
    { name: '每日自动任务', desc: '后台按北京时间执行，默认每日08:00，需主动开启', example: '#qqm平台任务 网易云 每天 08:00 确认' },
    { name: '关闭自动任务', desc: '关闭后不再触发新任务，在途任务请单独停止', example: '#qqm平台任务 网易云 关闭 确认' },
    { name: '任务执行进度', desc: '显示每个项目的真实回执，不重复执行待核对项', example: '#qqm平台任务 状态 酷狗' },
    { name: '停止平台任务', desc: '停止后不执行后续项目；在途请求仍需核对', example: '#qqm平台任务 停止 酷狗 确认' },
    { name: '自动任务设置', desc: '查看每天时间、开关和最近触发记录', example: '#qqm平台任务 网易云 设置' },
];
export function parsePlatformTaskCommand(tail) {
    const bad = message => ({ action: 'invalid', message });
    let args = String(tail || '').trim().split(/\s+/).filter(Boolean);
    if (!args.length || args[0] === '帮助')
        return { action: 'help' };
    const controls = { 状态: 'status', 记录: 'records', 停止: 'stop' };
    if (Object.prototype.hasOwnProperty.call(controls, args[0])) {
        const operation = controls[args.shift()];
        const confirmed = /^(确认|confirm)$/i.test(args.at(-1) || '');
        if (confirmed)
            args.pop();
        if (args.length > 1 || operation === 'records' && args.length || operation === 'stop' && !confirmed)
            return bad('格式：#qqm平台任务 停止 酷狗 确认；查询用「状态」或「记录」');
        const platform = platformOf(args[0]);
        if (args[0] && !platform && !IDS.test(args[0]))
            return bad('请填写网易云、酷狗或完整任务编号');
        return { action: 'platform-tasks', operation, ...(platform ? { platform } : args[0] ? { id: args[0] } : {}), confirmed };
    }
    const platform = platformOf(args.shift());
    if (!platform)
        return bad('平台任务支持网易云、酷狗；例如 #qqm平台任务 网易云 自动 确认');
    if (!args.length)
        return { action: 'platform-tasks', operation: 'inspect', platform };
    const op = args.shift();
    if (op === '设置' && !args.length)
        return { action: 'platform-tasks', operation: 'settings', platform };
    const confirmed = /^(确认|confirm)$/i.test(args.at(-1) || '');
    if (!confirmed)
        return bad('执行或修改平台任务请在命令末尾加「确认」');
    args.pop();
    if (op === '关闭' && !args.length)
        return { action: 'platform-tasks', operation: 'disable', platform, confirmed };
    if (!['自动', '每天'].includes(op))
        return bad('支持：自动、每天、关闭、设置；例如 #qqm平台任务 网易云 每天 08:00 确认');
    let scheduleTime = '08:00';
    if (op === '每天' && args[0]?.includes(':'))
        scheduleTime = args.shift();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(scheduleTime))
        return bad('每日时间应为 00:00～23:59（北京时间）');
    let mixsongid = '';
    if (args.length) {
        if (platform !== 'kugou' || args.length !== 1 || !/^[1-9]\d{0,15}$/.test(args[0]) || !Number.isSafeInteger(Number(args[0])))
            return bad('酷狗可选歌曲编号必须为正整数；网易云无需额外参数');
        mixsongid = args[0];
    }
    return { action: 'platform-tasks', operation: op === '每天' ? 'enable' : 'run', platform, scheduleTime, mixsongid, confirmed };
}
const STATUS = { queued: '排队中', running: '执行中', stopping: '停止中', completed: '本轮处理结束', partial: '部分项目未确认', failed: '执行失败', stopped: '已停止', interrupted: '已中断' };
const ACTION = { pending: '正在等待回执', accepted: '平台确认成功', already: '平台确认已完成', skipped: '未执行：尚无可领取项或前置未确认', rejected: '平台拒绝或暂不具备资格', uncertain: '结果不确定，不会重试' };
export function formatPlatformTaskRun(run) {
    if (!run || !IDS.test(run.id || '') || !Array.isArray(run.actions) || !STATUS[run.status])
        throw fault('invalid-response');
    return [`${label(run.platform)}平台任务 · ${STATUS[run.status]}`, `任务：${run.id}`,
        ...run.actions.map(a => `${a.title || a.id}：${ACTION[a.state] || '状态待核对'}${a.code === 'daily-no-replay' ? '（今日已有记录，未重复提交）' : ''}`),
        ...(run.reason ? ['说明：任务未全部确认，请检查登录状态或稍后核对；不自动重放旧请求'] : []),
        '查看：#qqm平台任务 状态；平台资格和最终发放以平台回执为准。'].join('\n');
}
export async function executePlatformTask(command, context, invoke) {
    const { userKey, selfId = '', messageId = '' } = context;
    if (command.operation === 'inspect') {
        const data = await invoke('/listening/tasks', { platform: command.platform }, 'get', userKey);
        if (!Array.isArray(data?.tasks))
            throw fault('invalid-response');
        return [`${label(command.platform)}平台任务中心`, ...data.tasks.map(t => `${t.title}：${t.automatic ? t.ready === false ? '暂无待领取项' : '可尝试自动执行' : '需在平台内完成'}${t.hint ? '；' + t.hint : ''}`),
            ...(data.warnings || []), `执行：#qqm平台任务 ${label(command.platform)} 自动 确认`].join('\n');
    }
    if (command.operation === 'settings' || ['enable', 'disable'].includes(command.operation)) {
        let data;
        if (command.operation === 'settings')
            data = await invoke('/listening/tasks/settings', { platform: command.platform }, 'get', userKey);
        else {
            if (!command.confirmed)
                throw fault('invalid-response');
            data = await invoke('/listening/tasks/settings/save', { platform: command.platform, enabled: command.operation === 'enable',
                scheduleTime: command.scheduleTime || '08:00', ...(command.mixsongid ? { mixsongid: command.mixsongid } : {}), confirm: 1 }, 'post', userKey);
        }
        if (!data || typeof data.enabled !== 'boolean' || !/^\d{2}:\d{2}$/.test(data.scheduleTime))
            throw fault('invalid-response');
        return `${label(command.platform)}每日平台任务：${data.enabled ? '已开启' : '已关闭'}\n每天 ${data.scheduleTime}（北京时间）\n${data.lastRun ? '最近任务：' + data.lastRun : '尚未触发'}${data.lastError ? '\n最近触发未完成，请核对登录状态' : ''}`;
    }
    if (command.operation === 'run') {
        if (!command.confirmed)
            throw fault('invalid-response');
        const requestId = 'bot-task-' + createHash('sha256').update(JSON.stringify([selfId, userKey, messageId || randomUUID(), command.platform, command.mixsongid || ''])).digest('hex');
        return formatPlatformTaskRun(await invoke('/listening/tasks/run', { platform: command.platform, ...(command.mixsongid ? { mixsongid: command.mixsongid } : {}), confirm: 1, requestId }, 'post', userKey));
    }
    const records = await invoke('/listening/tasks/jobs', {}, 'get', userKey);
    if (!Array.isArray(records))
        throw fault('invalid-response');
    if (command.operation === 'records')
        return records.length ? records.slice(0, 5).map(formatPlatformTaskRun).join('\n\n') : '当前账号还没有平台任务记录';
    const candidates = records.filter(r => command.id ? r.id === command.id : !command.platform || r.platform === command.platform);
    const run = candidates.find(r => ACTIVE.has(r.status)) || candidates[0];
    if (!run)
        throw fault(command.id ? 'not-owned' : 'no-platform-task');
    if (command.operation === 'stop') {
        if (!command.confirmed)
            throw fault('invalid-response');
        return formatPlatformTaskRun(await invoke('/listening/tasks/stop', { id: run.id, confirm: 1 }, 'post', userKey));
    }
    return formatPlatformTaskRun(await invoke('/listening/tasks/job', { id: run.id }, 'get', userKey));
}
//# sourceMappingURL=platform-tasks.js.map