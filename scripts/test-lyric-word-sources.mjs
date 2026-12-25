import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'

const root0 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const root = fs.existsSync(path.join(root0, 'utils/qrc.js')) ? root0 : path.join(root0, 'dist')
const imp = (rel) => import(pathToFileURL(path.join(root, rel)).href)
const { parseWordLevelLyric, parseYrc, parseTtml } = await imp('utils/lyric-sources.js')
const { fetchQrc, clearQrcCache, parseQrc } = await imp('utils/qrc.js')
const { tempPath } = await imp('utils/path.js')
const { prepareLyricMeta, applyAcousticConfidence, acousticConfidenceCap } = await imp('utils/card-audio.js')

// 1. 各类字级歌词源解析
const qrc = parseWordLevelLyric('[0,1000]塞(0,200)纳(200,200)河(400,400)畔(800,200)')
assert.equal(qrc.source, 'qrc')
assert.equal(qrc.enhanced, true)
assert.equal(qrc.rows[0].text, '塞纳河畔')
assert.equal(qrc.rows[0].chars[1].time, 0.2)
assert.equal(qrc.rows[0].chars[2].end, 0.8)

const yrc = parseWordLevelLyric('[00:23.59]塞(0,200)纳(200,200)河畔(400,400)')
assert.equal(yrc.source, 'yrc')
assert.equal(yrc.rows[0].time, 23.59)
assert.equal(yrc.rows[0].text, '塞纳河畔')
assert.equal(yrc.rows[0].chars[1].time, 23.79)
assert.equal(yrc.rows[0].chars[2].end, 24.39)

const ttml = parseWordLevelLyric(
  '<tt xmlns="http://www.w3.org/ns/ttml"><body><div>' +
  '<p begin="00:00:23.593" end="00:00:26.160">' +
  '<span begin="00:00:23.593" end="00:00:23.794">塞</span>' +
  '<span begin="00:00:23.794" end="00:00:23.979">纳</span>' +
  '</p></div></body></tt>'
)
assert.equal(ttml.source, 'ttml')
assert.equal(ttml.rows[0].time, 23.593)
assert.equal(ttml.rows[0].text, '塞纳')
assert.equal(ttml.rows[0].chars[1].time, 23.794)

const enhanced = parseWordLevelLyric('[00:01.00]<00:01.00>塞<00:01.20>纳<00:01.40>河')
assert.equal(enhanced.source, 'enhanced')
assert.equal(enhanced.enhanced, true)
assert.equal(enhanced.rows[0].chars[2].time, 1.4)

const plain = parseWordLevelLyric('[00:01.00]塞纳河畔\n[00:04.00]左岸的咖啡')
assert.equal(plain.source, 'lrc')
assert.equal(plain.enhanced, false)
assert.equal(plain.rows.length, 2)

// 2. QRC 落盘缓存、重试与过期兜底
const cacheFile = path.join(tempPath, 'qqmusic-qrc', 'TESTQRCWORD01.json')
const retryFile = path.join(tempPath, 'qqmusic-qrc', 'TESTQRCWORD02.json')
const qrcBody = '[0,1000]塞(0,200)纳(200,200)\n[1000,1000]左(1000,200)岸(1200,200)'
const origFetch = globalThis.fetch
const origTtl = process.env.QQM_QRC_CACHE_TTL_MS
let calls = 0
try {
  globalThis.fetch = async () => {
    calls++
    return { ok: true, json: async () => ({ req: { data: { lyric: qrcBody, trans: '' } } }) }
  }
  const a = await fetchQrc('TESTQRCWORD01')
  assert.equal(calls, 1)
  assert.equal(a.rows.length, 2)
  assert.equal(a.rows[0].chars[1].time, 0.2)
  assert.ok(fs.existsSync(cacheFile), 'QRC 应落盘缓存')

  clearQrcCache()
  const b = await fetchQrc('TESTQRCWORD01')
  assert.equal(calls, 1, '磁盘缓存命中不应再请求网络')
  assert.equal(b.rows.length, 2)

  // 过期缓存作网络失败兜底
  process.env.QQM_QRC_CACHE_TTL_MS = '1'
  await new Promise((r) => setTimeout(r, 20))
  globalThis.fetch = async () => { calls++; throw new Error('network down') }
  const c = await fetchQrc('TESTQRCWORD01', { timeout: 50, retries: 0 })
  assert.equal(c.rows.length, 2, '网络失败应回退过期缓存')

  // 失败重试次数
  calls = 0
  const d = await fetchQrc('TESTQRCWORD02', { timeout: 50, retries: 1 })
  assert.equal(d, null)
  assert.equal(calls, 2, 'retries=1 应共尝试 2 次')
} finally {
  globalThis.fetch = origFetch
  if (origTtl === undefined) delete process.env.QQM_QRC_CACHE_TTL_MS
  else process.env.QQM_QRC_CACHE_TTL_MS = origTtl
  clearQrcCache()
  for (const f of [cacheFile, retryFile]) {
    try { fs.unlinkSync(f) } catch { /* ignore */ }
  }
}

// 3. prepareLyricMeta 在 QRC 不可用时直接消费自带字级时间
const meta = await prepareLyricMeta({ songmid: '', rawLyric: yrc.rows.length ? '[00:23.59]塞(0,200)纳(200,200)河畔(400,400)' : '' })
assert.equal(meta.timingMode, 'yrc')
assert.equal(meta.wordScope, 'song')
assert.equal(meta.words.length, 1)
assert.equal(meta.words[0].chars[2].text, '河')

const metaEnhanced = await prepareLyricMeta({ songmid: '', rawLyric: '[00:01.00]<00:01.00>塞<00:01.20>纳' })
assert.equal(metaEnhanced.timingMode, 'enhanced')
assert.equal(metaEnhanced.words[0].chars[1].time, 1.2)

// 4. 声学逐字置信度封顶，低于前端 0.55 门槛时回退整行
const cap = acousticConfidenceCap()
assert.equal(cap, 0.5)
const capped = applyAcousticConfidence([{ text: 'a', confidence: 0.95 }, { text: 'b', confidence: 0.4 }])
assert.equal(capped[0].confidence, 0.5)
assert.equal(capped[1].confidence, 0.4)
assert.ok(capped[0].confidence < 0.55)
assert.equal(applyAcousticConfidence([{ text: 'a', confidence: 0.95 }], { enhanced: true })[0].confidence, 1)
process.env.QQM_ACOUSTIC_WORD_CONF = '0.8'
assert.equal(acousticConfidenceCap(), 0.8)
delete process.env.QQM_ACOUSTIC_WORD_CONF

parseQrc(qrcBody)
console.log('PASS QRC disk cache / retry / stale fallback, TTML / YRC / enhanced LRC sources, acoustic confidence cap')
