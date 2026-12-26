import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const root = path.resolve(process.argv[2] || fileURLToPath(new URL('../', import.meta.url)))
process.env.QQMUSIC_YUNZAI_PATH = process.env.QQMUSIC_YUNZAI_PATH || 'D:/zhuomian/项目/机器人框架/Miao-Yunzai'
const runtime = (await import('node:fs')).existsSync(path.join(root, 'apps/chart.js')) ? root : path.join(root, 'dist')
const imp = (rel) => import(pathToFileURL(path.join(runtime, rel)).href)
global.logger = { info() {}, warn() {}, error() {}, debug() {} }
const { default: Config } = await imp('components/Config.js')
const { qqmusicChart } = await imp('apps/chart.js')
const { pickSession } = await imp('utils/session.js')

const calls = []
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1')
  calls.push(u)
  res.setHeader('Content-Type', 'application/json')
  const ok = (data) => res.end(JSON.stringify({ result: 100, data }))
  if (u.pathname === '/recommend/daily') {
    return ok({ list: [{ songmid: 'QQ1', songName: 'QQ日推歌', singer: [{ name: '歌手A' }] }], title: '每日推荐' })
  }
  if (u.pathname === '/music-platform') {
    const source = u.searchParams.get('source')
    if (source === 'netease') {
      return ok({ source, kind: 'songs', songs: [
        { source: 'netease', songmid: 'ne_123', songName: '网易日推歌', singername: '歌手B' },
        { source: 'netease', songmid: 'QQ1', songName: '重复歌', singername: '歌手A' },
      ] })
    }
    res.statusCode = 400
    return res.end(JSON.stringify({ result: 400, errMsg: '酷狗未登录' }))
  }
  res.statusCode = 404
  res.end('{}')
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const cfg = {
  enable: true, apiBase: 'http://127.0.0.1:' + server.address().port,
  maxList: 10, platforms: {}, primaryProvider: 'qq', tempDir: path.join(root, 'temp/all-daily-tests'),
  // 本用例断言纯文本兜底（图片卡渲染需 Chromium）；卡片数据另用 buildListCardData 单独断言
  renderListCard: false,
}
Config.getConfig = () => cfg
const replies = []
const e = {
  msg: '#qqm全源日推', user_id: 'caller', group_id: 'all-daily-g',
  reply: async (m) => { replies.push(m); return true },
}
const chart = { cfg: () => cfg }
try {
  // 全源日推：QQ + 网易云成功，酷狗失败不影响合并结果；按 songmid 去重且保留来源
  assert.equal(await qqmusicChart.prototype.allDaily.call(chart, e), true)
  const { session } = await pickSession('all-daily-g', 'caller')
  assert.equal(session.type, 'daily')
  assert.deepEqual(session.data.map((s) => s.songmid), ['QQ1', 'ne_123'])
  assert.equal(session.data[0].source, 'qq')
  assert.equal(session.data[1].source, 'netease')
  const text = replies.at(-1)
  assert.match(text, /QQ音乐 1首 \/ 网易云音乐 1首 \/ 酷狗音乐失败/)
  assert.match(text, /\[QQ音乐\] QQ日推歌/)
  assert.match(text, /\[网易云音乐\] 网易日推歌/)
  // 列表卡数据：外源日推曲按平台标注（不是“补全”），来源计数与来源标签正确
  const { buildListCardData } = await imp('utils/card-data.js')
  const card = buildListCardData('全源日推', session.data, {
    title: '全源日推', sourceLabel: 'QQ音乐 1首 / 网易云音乐 1首 / 酷狗音乐失败',
  })
  assert.equal(card.keyword, '全源日推')
  assert.equal(card.sourceLabel, 'QQ音乐 1首 / 网易云音乐 1首 / 酷狗音乐失败')
  assert.equal(card.songs[0].sourceTag, 'QQ音乐官方')
  assert.match(card.songs[1].sourceTag, /^网易云音乐/)
  const neChip = card.sourceCounts.find((c) => c.id === 'netease')
  assert.ok(neChip && neChip.n === 1 && neChip.label === '网易云音乐')
  assert.ok(calls.some((u) => u.pathname === '/recommend/daily'))
  assert.ok(calls.some((u) => u.pathname === '/music-platform' && u.searchParams.get('source') === 'netease' && u.searchParams.get('action') === 'daily'))
  assert.ok(calls.some((u) => u.pathname === '/music-platform' && u.searchParams.get('source') === 'kugou' && u.searchParams.get('action') === 'daily'))

  // 停用某源后不再请求该源
  cfg.platforms = { kugou: false }
  const before = calls.length
  await qqmusicChart.prototype.allDaily.call(chart, e)
  assert.equal(calls.length - before, 2)
  assert.ok(!calls.slice(before).some((u) => u.searchParams.get('source') === 'kugou'))
  cfg.platforms = {}

  // QQ 日推：走统一列表卡数据（此处 renderListCard=false 验证文本兜底）并写入 daily 会话
  cfg.primaryProvider = 'qq'
  assert.equal(await qqmusicChart.prototype.daily.call(chart, e), true)
  const dailySession = (await pickSession('all-daily-g', 'caller')).session
  assert.equal(dailySession.type, 'daily')
  assert.match(replies.at(-1), /每日推荐/)
  assert.match(replies.at(-1), /QQ日推歌/)
  const afterDaily = calls.length

  // 主音源为网易云时 #qqm日推 让位给多源功能入口
  cfg.primaryProvider = 'netease'
  assert.equal(await qqmusicChart.prototype.daily.call(chart, e), false)
  assert.equal(calls.length, afterDaily)
} finally {
  server.closeAllConnections?.()
  server.close()
}
console.log('PASS all-source daily recommendations, source isolation, dedup and primary-source routing')
process.exit(0)
