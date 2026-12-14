import test from 'node:test'
import assert from 'node:assert/strict'
import { createMcpBridge, validateArguments, mcpCatalog } from '../dist/utils/mcp-bridge.js'
import { ownerOf } from '../dist/utils/mcp-tools.js'
import { sessionNamespace, setSession, getSession } from '../dist/utils/session.js'
import http from 'node:http'
import Config from '../dist/components/Config.js'
import { executeMcpTool } from '../dist/utils/mcp-tools.js'
import { replyCardOrText } from '../dist/utils/common.js'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'

const event = (group = '', user = 'alice', bot = 'bot-1') => ({ self_id: bot, user_id: user, group_id: group, reply: async () => true })
const config = () => ({ mcpEnable: true, mcpToken: 'fixture-mcp-token-'.repeat(4), mcpPort: 0 })
test('private/group, user and bot identities never collide', () => {
  assert.equal(new Set([event(), event('g'), event('g', 'bob'), event('g', 'alice', 'bot-2')].map(ownerOf)).size, 4)
  assert.throws(() => ownerOf({ user_id: 'fake', reply() {} }))
})
test('bridge consumes context once and binds exact tool; no destination args', async () => {
  let calls = 0, clock = 0
  const b = createMcpBridge({ config, now: () => clock, execute: async (e, t) => { calls++; return { ok: true, owner: ownerOf(e), name: t.name } } })
  for (const group of ['', 'g']) {
    const e = event(group)
    const context = b.issueContext(e, 'qqmusic_search')
    const req = { name: 'qqmusic_search', arguments: { keyword: 'test' }, context }
    assert.equal((await b.dispatch(req)).owner, ownerOf(e))
    assert.equal((await b.dispatch(req)).code, 'CONTEXT_EXPIRED')
  }
  let context = b.issueContext(event(), 'qqmusic_search')
  assert.equal((await b.dispatch({ name: 'qqmusic_play', arguments: { keyword: 'test' }, context })).code, 'CONTEXT_EXPIRED')
  context = b.issueContext(event(), 'qqmusic_search'); clock += 120001
  assert.equal((await b.dispatch({ name: 'qqmusic_search', arguments: { keyword: 'test' }, context })).code, 'CONTEXT_EXPIRED')
  const t = mcpCatalog.find(t => t.name === 'qqmusic_search')
  for (const args of [{ keyword: 'x', group_id: 'g' }, { keyword: 'x', limit: true }, { keyword: 'x\n#qqm更新' }, { keyword: 'x', limit: 21 }]) assert.equal(validateArguments(t, args), false)
  assert.equal(calls, 2)
})
test('loopback HTTP requires independent bearer and rejects browser origins', async () => {
  const b = createMcpBridge({ config, execute: async () => ({ ok: true }) })
  await b.start()
  try {
    const url = `http://127.0.0.1:${b.server.address().port}/call`
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 401)
    const headers = { authorization: 'Bearer ' + config().mcpToken }
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, origin: 'http://localhost' }, body: '{}' })).status, 403)
    const context = b.issueContext(event(), 'qqmusic_capabilities')
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ name: 'qqmusic_capabilities', arguments: {}, context }) })
    assert.equal((await r.json()).ok, true)
  } finally { await b.close() }
})
test('MCP command sessions isolate bot, group, user and ordinary command scope', async () => {
  await setSession('g', { data: ['normal'] })
  await sessionNamespace.run('alice-bot1', async () => { await setSession('g', { data: ['alice'] }) })
  await sessionNamespace.run('bob-bot1', async () => { assert.equal(await getSession('g'), null); await setSession('g', { data: ['bob'] }) })
  await sessionNamespace.run('alice-bot1', async () => { assert.deepEqual((await getSession('g')).data, ['alice']) })
  assert.deepEqual((await getSession('g')).data, ['normal'])
})
test('successful image cards still expose actual query text to MCP', async () => {
  const texts = []
  const e = { reply: async () => true, qqmusicMcpCapture: t => texts.push(t) }
  assert.equal(await replyCardOrText(e, { render: async () => ({ type: 'image' }), data: { title: '真实内容' }, formatText: d => d.title }), true)
  assert.deepEqual(texts, ['真实内容'])
})
test('onFallback-only image cards expose actual text without an extra chat send', async () => {
  const texts = [], sent = []
  let capturing = false
  const e = {
    reply: async t => { (capturing ? texts : sent).push(t); return true },
    qqmusicMcpFallback: async fn => { capturing = true; try { await fn() } finally { capturing = false } },
  }
  await replyCardOrText(e, { render: async () => ({ type: 'image' }), data: {}, onFallback: () => e.reply('真实演出/歌词文本') })
  assert.deepEqual(texts, ['真实演出/歌词文本'])
  assert.deepEqual(sent, [{ type: 'image' }])
})
test('action errors are preserved rather than converted to successful response', async () => {
  for (const [name, args, cfg, code] of [
    ['qqmusic_preview', { argument: '1' }, { mcpAllowPlay: false }, 'PLAY_DISABLED'],
    ['qqmusic_lyrics', { argument: '1' }, { enableSongRequest: false }, 'SONG_DISABLED'],
    ['qqmusic_tickets', { argument: '同步' }, {}, 'INVALID_ARGUMENT'],
    ['qqmusic_hot', { argument: 'unexpected' }, {}, 'INVALID_ARGUMENT'],
  ]) {
    const result = await executeMcpTool(event(), mcpCatalog.find(t => t.name === name), args, cfg)
    assert.equal(result.code, code)
    assert.equal(result.ok, false)
  }
})

test('real search API, cross-user references, playback gates and redaction', async () => {
  const old = Config.getConfig
  const calls = []
  const api = http.createServer((req, res) => {
    calls.push(req.url)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ result: 100, data: req.url.startsWith('/library/list') ? { items: [
      { id: 'lib_test1', title: '本地测试', artist: '歌手', quality: 'flac' },
    ] } : req.url.startsWith('/search') ? { list: [
      { songmid: 'fixtureMID', songname: '测试 fixture-secret', singer: [{ name: '歌手' }], albumname: '测试专辑' },
    ] } : {} }))
  })
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  const cfg = { ...config(), apiBase: `http://127.0.0.1:${api.address().port}`, apiToken: 'fixture-secret',
    enableSongRequest: true, qqEnabled: true, sendVocal: false, uploadFile: false }
  Config.getConfig = () => cfg
  try {
    const b = createMcpBridge({ config: () => cfg, execute: async (...args) => {
      try { return await executeMcpTool(...args) } catch (err) { console.error(err.stack); throw err }
    } })
    const call = (e, name, args) => b.dispatch({ name, arguments: args, context: b.issueContext(e, name) })
    for (const group of ['', 'g']) {
      const e = event(group)
      const result = await call(e, 'qqmusic_search', { keyword: '测试' })
      assert.equal(result.ok, true)
      assert.ok(result.search_id)
      assert.ok(!JSON.stringify(result).includes('fixture-secret'))
      await sessionNamespace.run(ownerOf(e), async () => assert.equal((await getSession(group || 'alice')).data.length, 1))
      const local = await call(e, 'qqmusic_search', { keyword: '测试', source: 'local' })
      assert.equal(local.songs[0].source, 'local')
      assert.equal(local.songs[0].title, '本地测试')
      for (const other of [event(group, 'bob'), event('other'), event(group, 'alice', 'bot-2')]) {
        assert.equal((await call(other, 'qqmusic_play', { search_id: result.search_id })).code, 'SEARCH_EXPIRED')
      }
      cfg.mcpAllowPlay = false
      assert.equal((await call(e, 'qqmusic_play', { search_id: result.search_id })).code, 'PLAY_DISABLED')
      cfg.mcpAllowPlay = true
      // Fixture returns no audio URL: cannot report sent, even if cards could send.
      const play = await call(e, 'qqmusic_play', { search_id: result.search_id })
      assert.equal(play.ok, false)
      assert.equal(play.code, 'NO_AUDIO')
    }
    assert.ok(calls.some(x => x.startsWith('/song/url')))
  } finally {
    Config.getConfig = old
    await new Promise(resolve => api.close(resolve))
  }
})

test('real decoded audio delivery in private/group is not confused with card-only success', async () => {
  const old = Config.getConfig
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-mcp-audio-'))
  const wav = Buffer.alloc(44 + 16000)
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(16000, 40)
  let base
  const api = http.createServer((req, res) => {
    if (req.url.startsWith('/audio')) { res.writeHead(200, { 'content-type': 'audio/wav', 'content-length': wav.length }); res.end(req.method === 'HEAD' ? undefined : wav); return }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ result: 100, data: req.url.startsWith('/search') ? { list: [{ songmid: 'mcpAudio', songname: '测试', singer: [{ name: '歌手' }], interval: 1 }] } : req.url.startsWith('/song/url') ? base + '/audio.wav' : {}, quality: '128' }))
  })
  await new Promise(resolve => api.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${api.address().port}`
  const cfg = { ...config(), apiBase: base, quality: '128', qualityFallback: false, localLibrary: false,
    sendVocal: true, uploadFile: false, statsEnable: false, togetherEnable: false, keepFileSec: 0, tempDir: folder }
  Config.getConfig = () => cfg
  try {
    const b = createMcpBridge({ config: () => cfg, execute: executeMcpTool })
    for (const group of ['', 'audio-group']) {
      const e = event(group)
      const sent = []
      e.bot = { adapter: { name: 'OneBotv11' }, sendApi: async () => ({ status: 'ok' }) }
      e.reply = async message => { sent.push(message); return { message_id: 'fixture' } }
      const call = () => b.dispatch({ name: 'qqmusic_play', arguments: { keyword: '测试' }, context: b.issueContext(e, 'qqmusic_play') })
      let result = await call()
      assert.equal(result.status, 'sent', JSON.stringify(result))
      assert.equal(result.audioSent, true)
      assert.equal(result.downloaded, true)
      assert.equal(result.code, 'SENT')
      assert.ok(sent.some(m => m?.type === 'record'))
      e.bot.sendApi = async () => false
      e.reply = async () => ({status: 'failed', retcode: 100})
      result = await call()
      assert.equal(result.audioSent, false)
      assert.equal(result.code, 'AUDIO_NOT_SENT')
      cfg.sendVocal = false
      cfg.uploadFile = true
      result = await call()
      assert.equal(result.audioSent, false)
      assert.equal(result.code, 'AUDIO_NOT_SENT')
      cfg.uploadFile = false
      result = await call()
      assert.equal(result.status, 'failed')
      assert.equal(result.audioSent, false)
      assert.equal(result.code, 'NO_MEDIA')
      assert.equal(result.ok, false)
      cfg.sendVocal = true
    }
  } finally {
    Config.getConfig = old
    await new Promise(resolve => api.close(resolve))
    fs.rmSync(folder, { recursive: true, force: true })
  }
})
