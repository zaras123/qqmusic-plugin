import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function deferred() {
  let resolve, reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

/**
 * 完整构建可能被正在运行的真实 bot 锁住；这里把 scheduler.ts 及其依赖单独
 * 编译到临时目录，用可控桩模块专测并发/超时/停止语义。
 */
async function fixture(t, { cfg = {} } = {}) {
  const build = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-sched-build-'))
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  spawnSync(process.execPath, [tsc,
    path.join(root, 'utils', 'scheduler.ts'),
    '--ignoreConfig', '--outDir', build,
    '--target', 'es2022', '--module', 'nodenext', '--moduleResolution', 'nodenext',
    '--esModuleInterop', '--skipLibCheck', '--strict', 'false',
  ], { encoding: 'utf8' })
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-sched-run-'))
  t.after(() => { for (const d of [build, dir]) fs.rmSync(d, { recursive: true, force: true }) })
  const put = (name, text) => {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  put('package.json', '{"type":"module"}')
  // scheduler + 真实存储链用编译产物；其余全部换成可控桩。
  for (const name of ['scheduler', 'store', 'atomic-file', 'subscription-state']) {
    // 依赖树跨 utils/components，rootDir 是插件根，产物在 build/utils/ 下。
    fs.copyFileSync(path.join(build, 'utils', `${name}.js`), path.join(dir, `${name}.js`))
  }
  put('path.js', `import path from 'node:path'; export const pluginPath=${JSON.stringify(dir)}; export const resolvePluginStateFile=(...p)=>path.join(pluginPath,...p)`)
  const logs = { warn: [], error: [] }
  put('log.js', [
    'export const logs={warn:[],error:[]};',
    'export const logInfo=()=>{};',
    'export const logWarn=(m)=>logs.warn.push(m);',
    'export const logError=(m)=>logs.error.push(m);',
  ].join('\n'))
  put('async.js', 'export let lastTick; export const invoke=(fn)=>(lastTick=fn()); export const replySafe=async()=>true')
  put('common.js', `export const getCfg=()=>({subScanHours:0,...${JSON.stringify(cfg)}}); export const replyListCardOrText=async()=>true`)
  put('bridge.js', 'export const groupEventOf=async()=>({user_id:"u1"})')
  put('extras.js', [
    'export let dueJobs=[];',
    'export const setDueJobs=(j)=>{dueJobs=j};',
    'export const dueSchedules=()=>dueJobs;',
    'export const dayKey=()=>"today";',
    'export const diffNewSongs=(current,known)=>current.filter(s=>!known.some(k=>k.songmid===s.songmid))',
  ].join('\n'))
  put('api.js', [
    'export let searchSongs=async()=>[];',
    'export const setSearchSongs=(fn)=>{searchSongs=fn};',
    'export const songUrlBest=async()=>({url:"u",quality:"flac"});',
    'export const pickPlayUserKey=()=>"";',
    'export let singerSongs=async()=>({list:[]});',
    'export const setSingerSongs=(fn)=>{singerSongs=fn};',
  ].join('\n'))
  put('v2.js', 'export const platformQualityPref=()=>"flac"')
  put('send.js', 'export let deliverSong=async()=>true; export const setDeliverSong=(fn)=>{deliverSong=fn}')
  put('session.js', 'export const setSession=async()=>true')
  const load = (name) => import(pathToFileURL(path.join(dir, name)).href)
  const scheduler = await load('scheduler.js')
  const logs2 = (await load('log.js')).logs
  return { dir, load, scheduler, logs: logs2 }
}

const job = (keyword, groupId, time = '08:00') => ({ id: keyword, groupId, keyword, time, createdBy: 'u1' })

test('same group runs serially; different groups overlap with bounded workers', async (t) => {
  const f = await fixture(t)
  const gates = {}
  const gateFor = (k) => (gates[k] ||= deferred())
  const started = []
  const api = await f.load('api.js')
  api.setSearchSongs(async (keyword) => {
    started.push(keyword)
    await gateFor(keyword).promise
    return [{ songmid: keyword, songName: keyword, singerName: 's' }]
  })

  const extras = await f.load('extras.js')
  extras.setDueJobs([job('A1', 'A'), job('A2', 'A'), job('B1', 'B'), job('B2', 'B')])

  const asyncMod = await f.load('async.js')
  let fire
  const timer = t.mock.method(globalThis, 'setInterval', (fn) => { fire = fn; return { unref() {} } })
  f.scheduler.startScheduler()
  timer.mock.restore()
  fire()
  const tickDone = asyncMod.lastTick
  assert.ok(tickDone, 'startScheduler armed a tick')

  // 两个群各拿到一个 worker；两个任务可以同时在飞。
  while (started.length < 2) await new Promise((r) => setImmediate(r))
  assert.deepEqual([...started].sort(), ['A1', 'B1'])

  // 同群第二个任务必须等前一个完成。
  gateFor('B1').resolve()
  while (started.length < 3) await new Promise((r) => setImmediate(r))
  assert.equal(started[2], 'B2')
  assert.ok(!started.includes('A2'), 'A2 waits for A1')

  gateFor('A1').resolve()
  while (started.length < 4) await new Promise((r) => setImmediate(r))
  assert.equal(started[3], 'A2')
  gateFor('A2').resolve()
  gateFor('B2').resolve()
  await tickDone
  assert.deepEqual([...started].sort(), ['A1', 'A2', 'B1', 'B2'])
})

test('hung job times out without blocking other groups', async (t) => {
  const f = await fixture(t, { cfg: { scheduleJobTimeoutMs: 80 } })
  const gates = {}
  const gateFor = (k) => (gates[k] ||= deferred())
  const delivered = []
  const api = await f.load('api.js')
  api.setSearchSongs(async (keyword) => {
    if (keyword === 'A1') await gateFor(keyword).promise // never resolved
    return [{ songmid: keyword, songName: keyword, singerName: 's' }]
  })
  const send = await f.load('send.js')
  send.setDeliverSong(async (e, song) => {
    delivered.push(song?.songmid)
    return true
  })

  const extras = await f.load('extras.js')
  extras.setDueJobs([job('A1', 'A'), job('B1', 'B')])
  const asyncMod = await f.load('async.js')
  let fire
  const timer = t.mock.method(globalThis, 'setInterval', (fn) => { fire = fn; return { unref() {} } })
  f.scheduler.startScheduler()
  timer.mock.restore()
  fire()
  await asyncMod.lastTick

  assert.ok(f.logs.error.some((m) => /未完成/.test(m)), `timeout logged: ${JSON.stringify(f.logs.error)}`)
  assert.deepEqual(delivered.sort(), ['B1'])
  await f.scheduler.stopScheduler()
})

test('stopScheduler clears the timer and waits for the in-flight tick', async (t) => {
  const f = await fixture(t)
  const gate = deferred()
  const api = await f.load('api.js')
  api.setSearchSongs(async (keyword) => {
    await gate.promise
    return [{ songmid: keyword, songName: keyword, singerName: 's' }]
  })
  const extras = await f.load('extras.js')
  extras.setDueJobs([job('A1', 'A')])

  const asyncMod = await f.load('async.js')
  let fire
  const timer = t.mock.method(globalThis, 'setInterval', (fn) => { fire = fn; return { unref() {} } })
  const clearSpy = t.mock.method(globalThis, 'clearInterval', () => {})
  f.scheduler.startScheduler()
  timer.mock.restore()
  fire()
  const tickDone = asyncMod.lastTick
  assert.ok(tickDone)

  let stopped = false
  const stopping = (async () => { await f.scheduler.stopScheduler(); stopped = true })()
  await new Promise((r) => setImmediate(r))
  assert.equal(stopped, false, 'stop waits for the running tick')
  assert.equal(clearSpy.mock.calls.length, 1)

  gate.resolve()
  await stopping
  await tickDone
  assert.equal(stopped, true)
  // 停止后允许重启。
  let fire2
  const timer2 = t.mock.method(globalThis, 'setInterval', (fn) => { fire2 = fn; return { unref() {} } })
  f.scheduler.startScheduler()
  timer2.mock.restore()
  fire2()
  assert.ok(asyncMod.lastTick, 'scheduler can restart after stop')
  await f.scheduler.stopScheduler()
})
