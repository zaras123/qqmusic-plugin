import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const karin = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name.startsWith('karin-')
const source = karin ? path.join(root, 'dist') : root

// Copy production modules into an isolated fixture; never touch real config or task files.
async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-storage-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const put = (name, text) => {
    const file = path.join(dir, name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  put('package.json', '{"type":"module"}')
  for (const name of ['store', 'atomic-file', 'subscription-state', 'scheduler']) {
    put(`utils/${name}.js`, fs.readFileSync(path.join(source, 'utils', `${name}.js`), 'utf8'))
  }
  put('utils/path.js', `import path from 'node:path'; export const pluginPath=${JSON.stringify(dir)}; export const resolvePluginStateFile=(...p)=>path.join(pluginPath,...p)`)
  put('utils/log.js', 'export const logWarn=()=>{}; export const logError=()=>{}; export const logInfo=()=>{}')
  put('utils/async.js', 'export let lastTick; export const invoke=(fn)=>(lastTick=fn()); export const replySafe=async()=>true')
  put('utils/common.js', 'export const getCfg=()=>({subScanHours:1}); export const replyListCardOrText=async()=>true')
  put('utils/bridge.js', 'export const groupEventOf=()=>null')
  put('utils/extras.js', 'export const dueSchedules=()=>[]; export const dayKey=()=>"today"; export const diffNewSongs=(current,known)=>current.filter(s=>!known.some(k=>k.songmid===s.songmid))')
  put('utils/api.js', 'export const pickPlayUserKey=()=>""; export let singerSongs; export function setSingerSongs(fn){singerSongs=fn}')
  const load = (name) => import(pathToFileURL(path.join(dir, name)).href)
  const store = await load('utils/store.js')
  return { dir, put, load, store, file: path.join(dir, 'data', 'qqmusic-store.json') }
}

const sub = (id, groupId = 'group') => ({ id, groupId, singermid: id, singerName: id, songs: [{ songmid: 'known' }] })

test('missing store is empty; malformed JSON or shapes remain intact and refuse writes', async (t) => {
  const f = await fixture(t)
  assert.deepEqual(f.store.loadStore(), {version:1, schedules:[], subs:[], lastSubScanAt:0})
  fs.mkdirSync(path.dirname(f.file), {recursive:true})
  for (const invalid of ['{broken', 'null', '[]', '{"subs":{}}', '{"subs":[null]}']) {
    fs.writeFileSync(f.file, invalid)
    assert.throws(() => f.store.loadStore(), /读取失败/)
    assert.throws(() => f.store.saveStore({subs:[]}), /读取失败/)
    assert.equal(fs.readFileSync(f.file, 'utf8'), invalid)
  }
})

test('read errors other than missing file do not silently erase tasks', async (t) => {
  const f = await fixture(t)
  fs.mkdirSync(f.file, {recursive:true})
  assert.throws(() => f.store.loadStore(), /读取失败/)
})

test('failed atomic replacement preserves original and removes temporary file', async (t) => {
  const f = await fixture(t)
  f.store.saveStore({subs:[sub('first')]})
  const before = fs.readFileSync(f.file, 'utf8')
  const failure = t.mock.method(fs, 'renameSync', () => { throw new Error('disk failure') })
  assert.throws(() => f.store.saveStore({subs:[]}), /保存失败/)
  failure.mock.restore()
  assert.equal(fs.readFileSync(f.file, 'utf8'), before)
  assert.deepEqual(fs.readdirSync(path.dirname(f.file)), ['qqmusic-store.json'])
})

test('updates use latest data; duplicate and capacity checks run at commit time', async (t) => {
  const f = await fixture(t)
  const {appendSubscription} = await f.load('utils/subscription-state.js')
  f.store.saveStore({subs:[sub('first')], schedules:[{id:'job'}]})
  let outcome
  f.store.updateStore(s => { outcome=appendSubscription(s,sub('second'),2); return outcome==='added' })
  assert.equal(outcome, 'added')
  f.store.updateStore(s => { outcome=appendSubscription(s,sub('second'),2); return outcome==='added' })
  assert.equal(outcome, 'duplicate')
  f.store.updateStore(s => { outcome=appendSubscription(s,sub('third'),2); return outcome==='added' })
  assert.equal(outcome, 'limit')
  const state = f.store.loadStore()
  assert.deepEqual(state.subs.map(s=>s.id), ['first','second'])
  assert.deepEqual(state.schedules, [{id:'job'}])
  let invoked = false
  assert.throws(() => f.store.updateStore(async () => { invoked = true }), /异步回调/)
  assert.equal(invoked, false)
  assert.throws(() => f.store.updateStore(() => Promise.reject(new Error('invalid callback'))), /异步回调/)
  assert.deepEqual(f.store.loadStore(), state)
})

for (const remove of [false, true]) {
  test(`scan awaiting network preserves concurrent changes (remove original: ${remove})`, async (t) => {
    const f = await fixture(t)
    f.store.saveStore({subs:[sub('first')], schedules:[]})
    const api = await f.load('utils/api.js')
    api.setSingerSongs(async () => {
      f.store.updateStore(s => {
        if (remove) s.subs = []
        s.subs.push(sub('added-during-scan'))
        s.schedules.push({id:'added-job'})
      })
      return {list:[{songmid:'known'}]}
    })
    const scheduler = await f.load('utils/scheduler.js')
    let run
    const timer = t.mock.method(globalThis, 'setInterval', fn => { run=fn; return {unref(){}} })
    scheduler.startScheduler()
    timer.mock.restore()
    const boundary = await f.load('utils/async.js')
    run()
    await boundary.lastTick
    const state = f.store.loadStore()
    assert.deepEqual(state.subs.map(s=>s.id), remove ? ['added-during-scan'] : ['first','added-during-scan'])
    assert.deepEqual(state.schedules, [{id:'added-job'}])
    if (!remove) assert.ok(state.subs[0].lastCheckAt > 0)
  })
}

test('failed push keeps new songs unseen after disabling', async t => {
  const f=await fixture(t)
  f.store.saveStore({subs:[sub('first')],schedules:[]})
  const api=await f.load('utils/api.js')
  api.setSingerSongs(async()=>({list:[{songmid:'new'},{songmid:'known'}]}))
  const scheduler=await f.load('utils/scheduler.js')
  let fire
  const timer=t.mock.method(globalThis,'setInterval',fn=>{fire=fn;return {unref(){}}})
  scheduler.startScheduler();timer.mock.restore()
  fire();await (await f.load('utils/async.js')).lastTick
  const saved=f.store.loadStore().subs[0]
  assert.equal(saved.enabled,false)
  assert.deepEqual(saved.songs.map(s=>s.songmid),['known'])
})
test('only the three actually announced songs become known', async t => {
  const f=await fixture(t)
  f.put('utils/bridge.js','export const groupEventOf=async()=>({})')
  // main groupEventOf is synchronous; a plain object is valid for both implementations.
  f.put('utils/bridge.js','export const groupEventOf=()=>({})')
  f.store.saveStore({subs:[sub('first')],schedules:[]})
  const api=await f.load('utils/api.js')
  api.setSingerSongs(async()=>({list:[1,2,3,4,5].map(i=>({songmid:'new'+i}))}))
  const scheduler=await f.load('utils/scheduler.js')
  let fire
  const timer=t.mock.method(globalThis,'setInterval',fn=>{fire=fn;return {unref(){}}})
  scheduler.startScheduler();timer.mock.restore()
  fire();await (await f.load('utils/async.js')).lastTick
  const ids=f.store.loadStore().subs[0].songs.map(s=>s.songmid)
  assert.deepEqual(ids,['new1','new2','new3','known'])
})
