// 酷狗满页仍附加补曲 + 取链失败真实原因透传与同名跨源补播（本地 HTTP 桩，无外网）
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import module from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 测试不启动 Chromium：把渲染模块替换成快速返回空的桩
module.registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/utils/render.js') || url.endsWith('/dist/utils/render.js')) {
      return {
        format: 'module', shortCircuit: true,
        source: 'export const renderHelpCard=async()=>"",renderGuideCard=async()=>"",renderPlatformsCard=async()=>"",renderPlatformCard=async()=>"",renderDetailCard=async()=>"",renderListCard=async()=>"";',
      }
    }
    return nextLoad(url, context)
  },
})

const root = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
process.env.QQMUSIC_YUNZAI_PATH ||= path.join(root, '../stub-yunzai')
const runtime = fs.existsSync(path.join(root, 'utils/api.js')) ? root : path.join(root, 'dist')
const load = file => import(pathToFileURL(path.join(runtime, file)).href)
global.logger = { info() {}, warn() {}, error() {}, debug() {} }
global.segment = { video: (file, name) => ({ type: 'video', file, name }), file: (file, name) => ({ type: 'file', file, name }) }

const { default: Config } = await load('components/Config.js')
const { qqmusicSong } = await load('apps/song.js')
const { setSession } = await load('utils/session.js')

const cfg = {
  enable: true, enableSongRequest: true, primaryProvider: 'kugou',
  enabledSources: ['netease', 'kuwo'], extraSources: true, localLibrary: false,
  sendVocal: false, uploadFile: false, keepFileSec: 0, renderListCard: false, renderPlayerCard: false,
  renderDetailCard: false, sendNativeCard: false, sendTextInfo: false,
  platforms: { kugou: { maxList: 10 } },
}
const old = Config.getConfig
Config.getConfig = () => cfg

const kuHash = 'A'.repeat(32)
const primaryRows = Array.from({ length: 10 }, (_, i) => ({
  source: 'kugou', songmid: `ku_${String(i).padStart(32, 'a')}`, songName: `酷狗曲${i}`, singerName: '歌手',
}))
const altRow = { source: 'netease', songmid: 'ne_2026', songName: '晴天', singerName: '周杰伦' }
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://fixture')
  res.setHeader('content-type', 'application/json')
  const ok = data => res.end(JSON.stringify({ result: 100, data }))
  if (u.pathname === '/search') {
    const source = u.searchParams.get('source') || ''
    const sources = u.searchParams.get('sources') || ''
    if (source === 'kugou') return ok({ list: primaryRows })
    if (sources.includes('netease')) return ok({ list: [altRow] })
    return ok({ list: [] })
  }
  if (u.pathname === '/song/url') {
    const id = u.searchParams.get('id') || ''
    if (id.startsWith('ku_')) return res.end(JSON.stringify({ result: 400, errMsg: '酷狗取链接口返回错误码 35104（Hash not found）' }))
    return ok({ url: `http://127.0.0.1:${server.address().port}/audio`, quality: '128' })
  }
  if (u.pathname === '/lyric') return ok({ lyric: '' })
  if (u.pathname === '/audio') {
    res.setHeader('content-type', 'audio/mpeg')
    return res.end(Buffer.from('ID3'))
  }
  return ok({})
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
cfg.apiBase = `http://127.0.0.1:${server.address().port}`
test.after(async () => { Config.getConfig = old; server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)) })

const mkEvent = (msg, group = 'g1') => ({ msg, group_id: group, user_id: 'u1', self_id: 'bot', text: [], reply: async function (m) { this.text.push(String(m)); return true } })

test('主音源满 10 条时也附加补曲，不再完全不加', async () => {
  const app = new qqmusicSong()
  let captured = []
  app.presentList = async (_e, args) => { captured = args.list; return true }
  const e = mkEvent('#qqm点歌 晴天')
  await app.pickSongOnPlatform(e, 'kugou', '晴天', { viaSource: true })
  assert.equal(captured.filter(r => r.source === 'kugou').length, 10)
  assert.ok(captured.some(r => r.supplement && r.songmid === 'ne_2026'))
  assert.ok(captured.length <= 15)
})

test('选中歌曲取链失败透出真实原因，并自动用补全音源同名曲补播', async () => {
  const app = new qqmusicSong()
  const e = mkEvent('#qqm听1', 'g2')
  await setSession('g2', {
    type: 'song', keyword: '晴天',
    data: [{ source: 'kugou', songmid: `ku_${kuHash}`, songName: '晴天', singerName: '周杰伦' }],
  })
  await app.chooseSong(e)
  const text = e.text.join('\n')
  assert.match(text, /35104|Hash not found/)
  assert.match(text, /已自动改用「网易云」播放同名歌曲：晴天 - 周杰伦/)
})
