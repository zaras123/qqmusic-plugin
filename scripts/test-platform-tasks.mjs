/** Real plugin client/parser modules, injected HTTP boundary; never uses real platform credentials. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const runtime = fs.existsSync(path.join(root, 'utils/listening.js')) ? root : path.join(root, 'dist')
const M = await import(pathToFileURL(path.join(runtime, 'utils/listening.js')).href)
const T = await import(pathToFileURL(path.join(runtime, 'utils/platform-tasks.js')).href)
const context = { userKey: 'fixture-user', messageId: 'fixture-message', selfId: 'fixture-bot', isMaster: true }
function fixture() {
  const state = { calls: [], own: true, bound: '', shared: false,
    jobs: [{ id: 'fixture-task', platform: 'netease', status: 'queued', actions: [] }],
    profile: { seconds: null, metric: 'unavailable' }, tracks: [{ songmid: '12345', title: '测试歌', artist: '测试歌手' }] }
  const call = async (route, data, method, userKey, policy) => {
    state.calls.push({ route, data, method, userKey, policy })
    let value
    if (route === '/login/status') value = { userKey: state.bound || userKey, bound: !!state.bound,
      tokenKind: state.bound ? 'guest' : 'master', tokenShared: state.shared, tokenId: state.bound }
    else if (route === '/netease/status') value = { loggedIn: true, hasOwn: state.own, source: state.own ? 'user' : 'shared-file' }
    else if (route === '/listening/target') value = state.tracks
    else if (route === '/listening/start') value = { id: 'fixture-listen', platform: data.platform, status: 'queued', requestedSeconds: data.minutes * 60, submittedSeconds: 0, confirmedDelta: 0 }
    else if (route === '/listening/profile') value = state.profile
    else if (route === '/listening/plan/add') value = { ...data, id: 'listen_fixture123', statusLabel: '等待计划', roundDisplay: '0/持续' }
    else if (route === '/listening/tasks') value = { tasks: [{ title: '签到', automatic: true }, { title: '会员奖励', automatic: true, ready: false }, { title: '广告观看', automatic: false }], warnings: [] }
    else if (route === '/listening/tasks/run') value = state.jobs[0]
    else if (route === '/listening/tasks/jobs') value = state.jobs
    else if (route === '/listening/tasks/job') value = state.jobs.find(j => j.id === data.id)
    else if (route === '/listening/tasks/stop') value = { ...state.jobs.find(j => j.id === data.id), status: 'stopped' }
    else if (route === '/listening/tasks/settings/save') value = { enabled: data.enabled, scheduleTime: data.scheduleTime }
    else if (route === '/listening/tasks/settings') value = { enabled: false, scheduleTime: '08:00' }
    else throw new Error('unexpected fixture route: ' + route)
    return { result: 100, data: value }
  }
  const client = M.createListeningClient({ call })
  return { state, client, run: text => client.execute(M.parseListeningCommand(text), context) }
}
test('daily platform help and aliases are all accepted without changing music-selection commands', () => {
  for (const item of T.PLATFORM_TASK_HELP) assert.equal(M.parseListeningCommand(item.example).action, 'platform-tasks', item.example)
  assert.equal(M.parseListeningCommand('#QQM平台任务 NE 自动 confirm').platform, 'netease')
  assert.equal(M.parseListeningCommand('#qqm刷歌 网易云 10 晴天 确认').platform, 'netease')
  assert.equal(M.parseListeningCommand('#qqm刷歌每天 网易云 周杰伦 确认').action, 'plan-add')
  for (const command of ['#qqm平台', '#qqm听歌', '#qqm听1']) assert.equal(M.parseListeningCommand(command), null)
})
test('invalid task arguments and missing confirmations never make API requests', async () => {
  const f = fixture()
  for (const command of ['#qqm平台任务 网易云 自动', '#qqm平台任务 停止 酷狗', '#qqm平台任务 网易云 每天 24:00 确认',
    '#qqm平台任务 网易云 自动 42 确认', '#qqm平台任务 酷狗 自动 0 确认', '#qqm平台任务 酷狗 自动 9007199254740992 确认',
    '#qqm平台任务 __proto__ 自动 确认', '#qqm平台任务 酷狗 任意操作 确认']) {
    assert.equal(M.parseListeningCommand(command).action, 'invalid', command); await f.run(command)
  }
  assert.equal(f.state.calls.length, 0)
})
test('NetEase resolves numeric song IDs in the same personal scope before confirmed POST', async () => {
  const f = fixture(), text = await f.run('#qqm刷歌 网易云 1 晴天 确认')
  assert.match(text, /网易云匹配：测试歌/)
  assert.deepEqual(f.state.calls.map(c => c.route), ['/login/status', '/netease/status', '/listening/target', '/listening/start'])
  const write = f.state.calls.at(-1); assert.equal(write.data.id, '12345'); assert.equal(write.data.confirm, 1); assert.equal(write.method, 'post')
  assert.equal(write.data.title, '测试歌'); assert.equal(write.data.artist, '测试歌手')
  for (const c of f.state.calls) { assert.equal(c.userKey, context.userKey); assert.deepEqual(c.policy, { asUser: true, timeout: 20000, maxRedirects: 0 }) }
})
test('NetEase shared credentials or invalid song IDs never reach the writing endpoint', async () => {
  const f = fixture(); f.state.own = false
  await assert.rejects(() => f.run('#qqm刷歌 网易云 1 晴天 确认'), { listeningCode: 'login-required' })
  f.state.own = true; f.state.tracks = [{ songmid: 'qqInvalidID' }]
  await assert.rejects(() => f.run('#qqm刷歌 网易云 1 晴天 确认'), { listeningCode: 'target-not-found' })
  assert.ok(!f.state.calls.some(c => c.method === 'post'))
})
test('missing NetEase statistics remain unavailable in text and status cards', async () => {
  const f = fixture(); assert.match(await f.run('#qqm刷歌统计 网易云'), /无法核对/)
  const job = { id: 'fixture-job', platform: 'netease', status: 'partial', metric: 'unavailable', requestedSeconds: 60, submittedSeconds: 60, confirmedDelta: 0 }
  assert.match(M.formatListeningJob(job), /平台统计增量：无法核对/)
  assert.equal(M.buildListeningStatusCard(job, []).confirmed, '无法核对')
})
test('NetEase singer plans use the real plan endpoint, not a simulated API', async () => {
  const f = fixture(); await f.run('#qqm刷歌每天 网易云 周杰伦 确认')
  const write = f.state.calls.at(-1); assert.equal(write.route, '/listening/plan/add'); assert.equal(write.data.platform, 'netease'); assert.equal(write.data.targetType, 'singer')
  assert.equal(write.data.confirm, 1); assert.equal(write.method, 'post')
})
test('task center distinguishes manual actions and rewards that are not yet claimable', async () => {
  const f = fixture(), text = await f.run('#qqm平台任务 网易云')
  assert.match(text, /需在平台内完成/); assert.match(text, /暂无待领取项/); assert.ok(f.state.calls.every(c => c.method === 'get'))
})
test('task execution has stable message idempotency, explicit confirmation and no arbitrary IDs', async () => {
  const f = fixture(); await f.run('#qqm平台任务 网易云 自动 确认'); await f.run('#qqm平台任务 网易云 自动 确认')
  const writes = f.state.calls.filter(c => c.route === '/listening/tasks/run')
  assert.equal(writes[0].data.requestId, writes[1].data.requestId); assert.match(writes[0].data.requestId, /^bot-task-[a-f0-9]{64}$/)
  assert.equal(writes[0].data.confirm, 1); assert.equal(writes[0].method, 'post'); assert.equal(writes[0].data.ids, undefined)
  assert.equal(writes[0].data.url, undefined)
})
test('daily enable and disable use confirmed POST, while settings remain read-only', async () => {
  const f = fixture(); await f.run('#qqm平台任务 酷狗 每天 09:45 12345 确认')
  let write = f.state.calls.at(-1); assert.equal(write.data.enabled, true); assert.equal(write.data.scheduleTime, '09:45'); assert.equal(write.data.mixsongid, '12345')
  assert.equal(write.data.confirm, 1); assert.equal(write.method, 'post')
  await f.run('#qqm平台任务 酷狗 关闭 确认'); write = f.state.calls.at(-1); assert.equal(write.data.enabled, false)
  await f.run('#qqm平台任务 酷狗 设置'); assert.equal(f.state.calls.at(-1).method, 'get')
})
test('foreign platform task IDs cannot reach stop/get even for a master', async () => {
  const f = fixture()
  for (const command of ['#qqm平台任务 停止 foreign-task 确认', '#qqm平台任务 状态 foreign-task']) await assert.rejects(() => f.run(command), { listeningCode: 'not-owned' })
  assert.ok(f.state.calls.every(c => ['/login/status', '/listening/tasks/jobs'].includes(c.route)))
})
test('platform selectors stop only the matching task and cap history output to five runs', async () => {
  const f = fixture(); f.state.jobs = Array.from({ length: 8 }, (_, n) => ({ id: 'fixture-task-' + n, platform: n === 0 ? 'kugou' : 'netease', status: 'running', actions: [] }))
  await f.run('#qqm平台任务 停止 酷狗 确认'); assert.equal(f.state.calls.at(-1).data.id, 'fixture-task-0')
  assert.equal((await f.run('#qqm平台任务 记录')).match(/任务：/g).length, 5)
})
test('confirmed independent-token binding applies to every platform-task request; shared tokens fail closed', async () => {
  const f = fixture(); f.state.bound = 'independent-slot'; assert.match(await f.run('#qqm平台任务 网易云 自动 确认'), /绑定/)
  assert.equal(f.state.calls.at(-1).userKey, 'independent-slot')
  f.state.calls = []; f.state.shared = true
  await assert.rejects(() => f.run('#qqm平台任务 网易云 自动 确认'), { listeningCode: 'shared-token-readonly' })
  assert.deepEqual(f.state.calls.map(c => c.route), ['/login/status'])
})
test('uncertain and previously journalled actions never claim reward payment or listening credit', () => {
  const text = T.formatPlatformTaskRun({ id: 'fixture-task', platform: 'netease', status: 'partial', actions: [{ id: 'daily', state: 'uncertain', code: 'daily-no-replay' }] })
  assert.match(text, /结果不确定/); assert.match(text, /今日已有记录/); assert.doesNotMatch(text, /刷歌成功|到账成功/)
})
test('directly supplied mutation objects still require confirmation', async () => {
  const f = fixture()
  for (const operation of ['run', 'enable', 'disable', 'stop']) await assert.rejects(() => f.client.execute({ action: 'platform-tasks', operation, platform: 'netease' }, context), { listeningCode: 'invalid-response' })
  assert.ok(!f.state.calls.some(c => c.method === 'post'))
})
