/** 外部平台凭据作用域回归：外源搜索/取链按请求者槽位、管理员登录写全站共享（API 声明支持时）。 */
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

if (!process.env.QQMUSIC_CRED_SCOPE_TEST_CHILD) {
  const result = spawnSync(process.execPath, ['--test', '--test-force-exit', fileURLToPath(import.meta.url)], {
    stdio: 'inherit', windowsHide: true,
    env: { ...process.env, QQMUSIC_CRED_SCOPE_TEST_CHILD: '1' },
  })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const runtime = fs.existsSync(path.join(repo, 'utils/api.js')) ? repo : path.join(repo, 'dist')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-cred-scope-'))
process.env.QQMUSIC_YUNZAI_PATH = path.join(tmp, 'host')
process.env.QQMUSIC_PLUGIN_STATE_PATH = path.join(tmp, 'state')
fs.mkdirSync(path.join(tmp, 'host/lib/plugins'), { recursive: true })
fs.writeFileSync(path.join(tmp, 'host/package.json'), '{"type":"module"}')
fs.writeFileSync(path.join(tmp, 'host/lib/plugins/plugin.js'),
  'export default class Plugin { constructor(opts) { Object.assign(this, opts) } }')

const load = rel => import(pathToFileURL(path.join(runtime, rel)).href)
const { default: Config } = await load('components/Config.js')
const API = await load('utils/api.js')

let cfg
let healthShared = true
let requests = []
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://fixture')
  let raw = ''
  req.on('data', chunk => { raw += chunk })
  req.on('end', () => {
    let body = {}
    try { body = raw ? JSON.parse(raw) : {} } catch { body = {} }
    requests.push({
      path: u.pathname, method: req.method,
      query: Object.fromEntries(u.searchParams), headers: req.headers, body,
    })
    res.setHeader('Content-Type', 'application/json')
    if (u.pathname === '/health') return res.end(JSON.stringify({ ok: true, sharedLoginScope: healthShared }))
    if (u.pathname === '/search') return res.end(JSON.stringify({ result: 100, data: { list: [] } }))
    if (u.pathname === '/song/url') return res.end(JSON.stringify({ result: 100, data: { url: '', mediaId: u.searchParams.get('mediaId') || '' } }))
    if (u.pathname === '/kugou/cookies' || u.pathname === '/kugou/cookies/clear') {
      const shared = !body.userKey && !u.searchParams.get('userKey')
      const data = u.pathname.endsWith('/clear') ? { cleared: true } : { saved: true }
      // 老 API 不回 scope/scopeText（插件据此提示「未声明共享登录能力」）
      if (!healthShared) return res.end(JSON.stringify({ result: 100, data: { ...data, owners: [] } }))
      return res.end(JSON.stringify({
        result: 100,
        data: { ...data, owners: [], scope: shared ? 'shared' : 'user', scopeText: shared ? '共享（全站可用）' : '你自己那份（只对你生效）' },
      }))
    }
    return res.end(JSON.stringify({ result: 100, data: {} }))
  })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`

const reset = () => {
  cfg = { enable: true, apiBase: base, apiToken: '', forceMasterAccount: true, publicAccount: 'owner-fixture', unlockV2: true, platforms: {} }
  requests = []
}
Config.getConfig = () => cfg
reset()

after(async () => {
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('external platform requests keep requester userKey; QQ requests still fall back to master', async () => {
  await API.request('/search', { key: 'x', source: 'kugou', limit: 10, local: 0 }, 'get', 'member-1')
  let r = requests.at(-1)
  assert.equal(r.path, '/search')
  assert.equal(r.query.userKey, 'member-1')
  assert.equal(r.headers['x-qqmusic-user'], 'member-1')

  await API.request('/search', { key: 'x', limit: 10, local: 0 }, 'get', 'member-1')
  r = requests.at(-1)
  assert.equal(r.query.userKey, 'owner-fixture')
  assert.equal(r.headers['x-qqmusic-user'], 'owner-fixture')

  await API.request('/song/url', { id: 'ku_abc', mediaId: 'ku_abc', local: 0 }, 'get', 'member-1')
  r = requests.at(-1)
  assert.equal(r.query.userKey, 'member-1')

  await API.request('/song/url', { id: '0012345678', mediaId: '0012345678', local: 0 }, 'get', 'member-1')
  r = requests.at(-1)
  assert.equal(r.query.userKey, 'owner-fixture')
})

test('pickPlayUserKey keeps requester for external media and master for QQ media', () => {
  assert.equal(API.pickPlayUserKey('member-1', { mediaId: 'ku_abc' }), 'member-1')
  assert.equal(API.pickPlayUserKey('member-1', { mediaId: 'ne_123' }), 'member-1')
  assert.equal(API.pickPlayUserKey('member-1', { mediaId: '0012345678' }), 'owner-fixture')
  assert.equal(API.pickPlayUserKey('member-1', {}), 'owner-fixture')
})

test('login scope: master writes shared only when API declares sharedLoginScope', async () => {
  healthShared = true
  assert.equal(await API.loginScopeUserKey('master-1', true), '')
  assert.equal(await API.loginScopeUserKey('member-2', true), '')
  assert.equal(await API.loginScopeUserKey('member-2', false), 'member-2')

  healthShared = false
  assert.equal(await API.loginScopeUserKey('master-1', true), 'master-1')
  healthShared = true
})

test('platform cookie/clear commands use shared slot for master and personal slot for members', async () => {
  reset()
  const { qqmusicLogin } = await load('apps/login.js')
  const app = new qqmusicLogin()
  const run = async (msg, extra = {}) => {
    const replies = []
    const event = { msg, isGroup: false, group_id: '', isMaster: false, user_id: 'member-1', reply: async v => { replies.push(v); return true }, ...extra }
    if (/清ck/.test(msg)) await app.platformClearCookie(event)
    else await app.platformSetCookie(event)
    return replies.join('\n')
  }

  let text = await run('#qqm酷狗ck token=fixture-token;userid=10001', { isMaster: true, user_id: 'master-1' })
  let req = requests.find(x => x.path === '/kugou/cookies')
  assert.ok(req, 'cookie request sent')
  assert.equal(req.query.userKey, undefined)
  assert.equal(req.headers['x-qqmusic-user'], undefined)
  assert.match(text, /共享（全站可用）/)

  requests = []
  text = await run('#qqm酷狗ck token=fixture-token;userid=10001', { isMaster: false, user_id: 'member-1' })
  req = requests.find(x => x.path === '/kugou/cookies')
  assert.equal(req.body.userKey, 'member-1')
  assert.match(text, /你自己那份/)

  requests = []
  healthShared = false
  text = await run('#qqm酷狗ck token=fixture-token;userid=10001', { isMaster: true, user_id: 'master-1' })
  req = requests.find(x => x.path === '/kugou/cookies')
  assert.equal(req.body.userKey, 'master-1')
  assert.match(text, /未声明共享登录能力/)
  healthShared = true

  requests = []
  text = await run('#qqm酷狗清ck', { isMaster: true, user_id: 'master-1' })
  req = requests.find(x => x.path === '/kugou/cookies/clear')
  assert.ok(req, 'clear request sent')
  assert.equal(req.query.userKey, undefined)
  assert.equal(req.body.userKey, undefined)
  assert.match(text, /共享（全站可用）/)
})
