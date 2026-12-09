import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function deferred() {
  let resolve, reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

// Isolated fixture with controllable api/extras; never touches real config or tasks.
async function fixture(t, { jobs = [], cfg = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-sched-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const put = (name, text) => {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  put('package.json', '{"type":"module"}')
  for (const name of ['store', 'atomic-file', 'subscription-state', 'scheduler']) {
    put(`utils/${name}.js`, fs.readFileSync(path.join(root, 'utils', `${name}.js`), 'utf8'))
  }
  put('utils/path.js', `import path from 'node:path'; export const pluginPath=${JSON.stringify(dir)}; export const resolvePluginStateFile=(...p)=>path.join(pluginPath,...p)`)
  put('utils/log.js', [
    'export const logs={warn:[],error:[]};',
    'export const logInfo=()=>{};',
    `export const logWarn=(m)=>logs.warn.push(m);`,
    `export const logError=(m)=>logs.error.push(m);`,
  ].join('\n'))
  put('utils/async.js', 'export let lastTick; export const invoke=(fn)=>(lastTick=fn()); export const replySafe=async()=>true')
  put('utils/common.js', `export const getCfg=()=>({subScanHours:0,...${JSON.stringify(cfg)}}); export const replyListCardOrText=async()=>true`)
  put('utils/bridge.js', 'export const groupEventOf=()=>({user_id:"u1"})')
  put('utils/extras.js', [
    'export let dueJobs=[];',
    'export const setDueJobs=(j)=>{dueJobs=j};',
    'export const dueSchedules=()=>dueJobs;',
    'export const dayKey=()=>"today";',
    'export const diffNewSongs=(current,known)=>current.filter(s=>!known.some(k=>k.songmid===s.songmid))',
  ].join('\n'))
  put('utils/api.js', [
    'export let searchSongs=async()=>[];',
    'export const setSearchSongs=(fn)=>{searchSongs=fn};',
    'export const songUrlBest=async()=>({url:"u",quality:"flac"});',
    'export const pickPlayUserKey=()=>"";',
    'export let singerSongs=async()=>({list:[]});',
    'export const setSingerSongs=(fn)=>{singerSongs=fn};',
  ].join('\n'))
  put('utils/v2.js', 'export const platformQualityPref=()=>"flac"')
  put('utils/send.js', 'export let deliverSong=async()=>true; export const setDeliverSong=(fn)=>{deliverSong=fn}')
  put('utils/session.js', 'export const setSession=async()=>true')
  const load = (name) => import(pathToFileURL(path.join(dir, name)).href)
  const scheduler = await load('utils/scheduler.js')
  const logs = (await load('utils/log.js')).logs
  return { dir, load, scheduler, logs }
}

const job = (keyword, groupId, time = '08:00') => ({ id: keyword, groupId, keyword, time, createdBy: 'u1' })

test('same group runs serially; different groups overlap with bounded workers', async (t) => {
  const f = await fixture(t)
  const gates = {}
  const gateFor = (k) => (gates[k] ||= deferred())
  const started = []
  const api = await f.load('utils/api.js')
  api.setSearchSongs(async (keyword) => {
    started.push(keyword)
    await gateFor(keyword).promise
    return [{ songmid: keyword, songName: keyword, singerName: 's', songUrlBest: undefined }]
  })

  const extras = await f.load('utils/extras.js')
  extras.setDueJobs([job('A1', 'A'), job('A2', 'A'), job('B1', 'B'), job('B2', 'B')])

  const asyncMod = await f.load('utils/async.js')
  let fire
  const tickTimer = t.mock.method(globalThis, 'setInterval', (fn) => { fire = fn; return { unref() {} } })
  f.scheduler.startScheduler()
  tickTimer.mock.restore()
  fire()
  const tickDone = asyncMod.lastTick
  assert.ok(tickDone, 'startScheduler armed a tick')

  // Both groups get a worker immediately; two jobs may be in flight together.
  while (started.length < 2) await new Promise((r) => setImmediate(r))
  assert.deepEqual([...started].sort(), ['A1', 'B1'])

  // Same-group second job must wait for its predecessor.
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
  const api = await f.load('utils/api.js')
  api.setSearchSongs(async (keyword) => {
    if (keyword === 'A1') await gateFor(keyword).promise // never resolved
    return [{ songmid: keyword, songName: keyword, singerName: 's' }]
  })
  const send = await f.load('utils/send.js')
  send.setDeliverSong(async (e, song) => {
    delivered.push(song?.songmid)
    return true
  })

  const extras = await f.load('utils/extras.js')
  extras.setDueJobs([job('A1', 'A'), job('B1', 'B')])
  let fire
  const timer = t.mock.method(globalThis, 'setInterval', (fn) => { fire = fn; return { unref() {} } })
  f.scheduler.startScheduler()
  timer.mock.restore()
  const asyncMod = await f.load('utils/async.js')
  fire()
  await asyncMod.lastTick

  assert.ok(f.logs.error.some((m) => /A1.*80s|80s.*A1|未完成/.test(m)), `timeout logged: ${JSON.stringify(f.logs.error)}`)
  assert.deepEqual(delivered.sort(), ['B1'])
  await f.scheduler.stopScheduler()
})

test('stopScheduler clears the timer and waits for the in-flight tick', async (t) => {
  const f = await fixture(t)
  const gate = deferred()
  const api = await f.load('utils/api.js')
  api.setSearchSongs(async (keyword) => {
    await gate.promise
    return [{ songmid: keyword, songName: keyword, singerName: 's' }]
  })
  const extras = await f.load('utils/extras.js')
  extras.setDueJobs([job('A1', 'A')])

  let fire
  const timer = t.mock.method(globalThis, 'setInterval', (fn) => { fire = fn; return { unref() {} } })
  const clearSpy = t.mock.method(globalThis, 'clearInterval', () => {})
  f.scheduler.startScheduler()
  timer.mock.restore()
  const asyncMod = await f.load('utils/async.js')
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
  // Restarting after stop is allowed.
  let fire2
  const timer2 = t.mock.method(globalThis, 'setInterval', (fn) => { fire2 = fn; return { unref() {} } })
  f.scheduler.startScheduler()
  timer2.mock.restore()
  fire2()
  assert.ok(asyncMod.lastTick, 'scheduler can restart after stop')
  await f.scheduler.stopScheduler()
})
