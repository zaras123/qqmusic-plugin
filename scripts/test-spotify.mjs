// Spotify 音源接入（Karin）：注册表/音质偏好/状态卡/OAuth 登录与回调/清凭据（本地假 API）
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
process.env.QQMUSIC_YUNZAI_PATH ||= fileURLToPath(new URL('../../stub-yunzai', import.meta.url))
const { default: Config } = await import('../dist/components/Config.js')
const cfg = { enable: true, unlockV2: true, apiBase: '', platforms: {}, renderListCard: false }
Config.getConfig = () => cfg
Config.mergeConfig = (_, patch) => Object.assign(cfg, patch)
const { platformOf, platformOfMid, platformAuthTag, platformOauthOf, platformCanQrLogin, platformQualities } = await import('../dist/utils/platforms.js')
const { qualityCommand } = await import('../dist/utils/source-quality.js')
const { buildPlatformCardData, buildPlatformsCardData } = await import('../dist/utils/card-data.js')
const { buildGuideCardData } = await import('../dist/utils/help-card.js')

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64').toString('base64')

test('spotify registry: aliases, prefix, qualities, oauth auth metadata', () => {
  for (const name of ['spotify', 'Spotify', 'spot', 'sp']) assert.equal(platformOf(name)?.id, 'spotify')
  assert.equal(platformOfMid('sp_' + 'A'.repeat(22))?.id, 'spotify')
  assert.equal(platformCanQrLogin('spotify'), false)
  assert.equal(platformAuthTag('spotify').tag, '授权登录')
  assert.equal(platformOauthOf('spotify').command, '#qqmSpotify登录')
  assert.equal(platformOauthOf('spotify').callbackCommand, '#qqmSpotify回调 <完整链接>')
  assert.deepEqual(platformQualities('spotify').map((x) => x.value), ['auto', 'hires', 'flac', '320', '160', '96'])
})

test('spotify quality preference maps 无损/母带/320/标准', () => {
  for (const [text, want] of [['#qqmSpotify音质 无损', 'flac'], ['#qqmSpotify音质 母带', 'hires'], ['#qqmSpotify音质 320', '320'], ['#qqmSpotify音质 标准', '96']]) {
    const res = qualityCommand(text, { ...cfg, platforms: {} })
    assert.equal(res.patch.platforms.spotify.quality, want, text)
  }
})

test('spotify status card uses API stateText and oauth commands', () => {
  const data = buildPlatformCardData({ list: [{ name: 'spotify', kind: 'spotify', configured: true, loggedIn: true, stateText: '已登录', product: 'premium', quality: 'flac' }] }, 'spotify')
  assert.equal(data.row.ready, true)
  assert.equal(data.row.stateText, '已登录')
  assert.equal(data.row.kindText, '音源')
  const examples = data.commands.map((c) => c.example).join('\n')
  assert.match(examples, /#qqmSpotify登录/)
  assert.match(examples, /#qqmSpotify回调/)
  const all = buildPlatformsCardData({ list: [{ name: 'spotify', kind: 'spotify', configured: false, loggedIn: false, stateText: '未绑定账号' }] })
  const row = all.rows.find((r) => r.name === 'spotify')
  assert.equal(row.action, '#qqmSpotify登录')
  assert.match(all.tips.join('\n'), /Spotify 私聊 #qqmSpotify登录/i)
  const guide = buildGuideCardData({ isMaster: true }, { full: true })
  const cred = guide.sections.find((s) => s.title === '平台凭据')
  assert.ok(cred, '平台凭据段存在')
  assert.ok(cred.items.some((i) => /浏览器授权登录/.test(i.name)))
  assert.match(cred.tag, /可授权/)
  assert.ok(guide.sections[0].platforms.some((p) => p.id === 'spotify' && p.tag === '授权登录'))
})

test('spotify oauth login handler sends link/qr and polls success; callback and clear work', async (t) => {
  const { qqmusicLogin } = await import('../dist/apps/login.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-spotify-'))
  cfg.tempDir = dir
  const calls = []
  let statusCalls = 0
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://fixture')
    let raw = ''
    req.on('data', (c) => (raw += c))
    req.on('end', () => {
      calls.push({ method: req.method, path: u.pathname, body: raw ? JSON.parse(raw) : null, query: Object.fromEntries(u.searchParams) })
      res.setHeader('content-type', 'application/json')
      if (u.pathname === '/health') return res.end(JSON.stringify({ ok: true }))
      if (u.pathname === '/spotify/oauth/start') {
        return res.end(JSON.stringify({ result: 100, data: { ok: true, state: 'pending', url: 'https://accounts.spotify.com/authorize?client_id=x', redirectUri: 'http://127.0.0.1:5588/login', expiresIn: 600, qr: 'data:image/png;base64,' + png } }))
      }
      if (u.pathname === '/spotify/oauth/status') {
        statusCalls++
        return res.end(JSON.stringify({ result: 100, data: statusCalls < 2 ? { ok: true, state: 'pending', expiresIn: 300 } : { ok: true, state: 'success', username: 'prem_oauth', premium: true, quality: 'flac' } }))
      }
      if (u.pathname === '/spotify/oauth/complete') {
        return res.end(JSON.stringify({ result: 100, data: { ok: true, state: 'success', username: 'prem_oauth', premium: true, quality: 'flac' } }))
      }
      if (u.pathname === '/spotify/oauth/cancel') return res.end(JSON.stringify({ result: 100, data: { ok: true, cancelled: true } }))
      if (u.pathname === '/spotify/account' && req.method === 'DELETE') return res.end(JSON.stringify({ result: 100, data: { removed: true, note: '已删除 Spotify 凭据' } }))
      return res.end(JSON.stringify({ result: 100, data: {} }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  cfg.apiBase = 'http://127.0.0.1:' + server.address().port
  const timeout = global.setTimeout
  t.mock.method(global, 'setTimeout', (fn, ms, ...args) => timeout(fn, ms === 2000 ? 1 : ms, ...args))
  const texts = []
  const images = []
  const event = (msg, extra = {}) => ({
    msg, user_id: 'u1', isMaster: true, reply: async (x) => { if (typeof x === 'string') texts.push(x); else images.push(x); return true }, ...extra,
  })
  try {
    const login = new qqmusicLogin()
    await login.platformOauthLogin(event('#qqmSpotify登录'))
    assert.ok(calls.some((c) => c.path === '/spotify/oauth/start' && c.method === 'POST'))
    assert.ok(calls.some((c) => c.path === '/spotify/oauth/status'))
    assert.ok(images.length >= 1, '应发送授权链接二维码')
    assert.ok(texts.some((x) => x.includes('accounts.spotify.com')), '应发送授权链接')
    assert.ok(texts.some((x) => x.includes('授权成功') && x.includes('Premium')), '轮询成功应回执')

    texts.length = 0
    await login.platformOauthComplete(event('#qqmSpotify回调 http://127.0.0.1:5588/login?code=abc&state=s'))
    const done = calls.find((c) => c.path === '/spotify/oauth/complete')
    assert.equal(done.body.url, 'http://127.0.0.1:5588/login?code=abc&state=s')
    assert.match(texts.pop(), /授权成功/)

    texts.length = 0
    await login.platformClearCookie(event('#qqmSpotify清ck'))
    assert.ok(calls.some((c) => c.path === '/spotify/oauth/cancel'))
    assert.ok(calls.some((c) => c.path === '/spotify/account' && c.method === 'DELETE'))
    assert.match(texts.pop(), /已删除 Spotify 凭据/)

    // 群聊拒收
    texts.length = 0
    await login.platformOauthLogin(event('#qqmSpotify登录', { group_id: 'g1' }))
    assert.match(texts.pop(), /私聊/)
  } finally {
    cfg.apiBase = ''
    delete cfg.tempDir
    server.closeAllConnections()
    server.close()
    for (const name of fs.readdirSync(dir)) if (/^qr_\d+\.png$/.test(name)) fs.unlinkSync(path.join(dir, name))
    fs.rmdirSync(dir)
  }
})
