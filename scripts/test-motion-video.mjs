import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] || fileURLToPath(new URL('../', import.meta.url)))
const runtime = (await import('node:fs')).existsSync(path.join(root, 'utils/motion-video.js'))
  ? root
  : path.join(root, 'dist')

const { cardOutputModeOf, cardOutputLabel } = await import(pathToFileURL(path.join(runtime, 'utils/theme.js')).href)
const { buildLyricTimeline } = await import(pathToFileURL(path.join(runtime, 'utils/motion-video.js')).href)
const {
  parseEnhancedLrc,
  detectOnsets,
  alignLineChars,
  buildWordTimings,
  classifyMood,
} = await import(pathToFileURL(path.join(runtime, 'utils/lyric-align.js')).href)

assert.equal(cardOutputModeOf({}), 'static')
assert.equal(cardOutputModeOf({ cardOutputMode: 'static' }), 'static')
assert.equal(cardOutputModeOf({ cardOutputMode: 'video' }), 'video')
assert.equal(cardOutputModeOf({ cardOutputMode: 'mp4' }), 'video')
assert.equal(cardOutputModeOf({ cardOutputMode: 'motion' }), 'motion')
assert.equal(cardOutputModeOf({ cardOutputMode: 'live' }), 'motion')
assert.equal(cardOutputModeOf({ cardOutputMode: true }), 'motion')
assert.equal(cardOutputModeOf({ cardOutputMode: '实况照片' }), 'motion')
assert.equal(cardOutputModeOf({ cardOutputMode: false }), 'static')
assert.equal(cardOutputLabel('static'), '静态图片')
assert.equal(cardOutputLabel('motion'), '实况照片')
assert.equal(cardOutputLabel('video'), 'MP4 视频')

const columns = [
  [
    { text: '第一句', time: 10 },
    { text: '第二句', time: 14 },
  ],
  [{ text: '第三句', time: 20 }],
]
const timeline = buildLyricTimeline({ columns, interval: 240, duration: '4:00', pageStart: 10, pageEnd: 20 })
assert.equal(timeline.start, 10)
assert.equal(timeline.end, 18)
assert.equal(timeline.total, 240)
assert.deepEqual(timeline.lines, [
  { text: '第一句', time: 10 },
  { text: '第二句', time: 14 },
  { text: '第三句', time: 20 },
])
assert.equal(timeline.frames, 160)
assert.equal(timeline.duration, 8)
assert.equal(timeline.duration, timeline.end - timeline.start)

// 长页面只取 8 秒实时窗口；无时间轴歌词按 8 秒窗口播放
const longPage = buildLyricTimeline({
  columns: [[{ text: 'a', time: 5 }, { text: 'b', time: 120 }]],
  interval: 240,
  pageStart: 5,
  pageEnd: 240,
})
assert.equal(longPage.frames, 160)
assert.equal(longPage.duration, 8)
assert.equal(longPage.end, 13)
const untimed = buildLyricTimeline({ duration: '3:00', lines: [{ text: '暂无可用歌词', time: null }] })
assert.equal(untimed.lines.length, 1)
assert.equal(untimed.start, 0)
assert.equal(untimed.end, 8)
assert.equal(untimed.frames, 160)

// 从 duration 推导总时长（interval 缺省时）；短页面保持原始时间跨度
const durationOnly = buildLyricTimeline({
  columns: [[{ text: 'x', time: 10 }]],
  duration: '1:30',
  pageStart: 10,
})
assert.equal(durationOnly.total, 90)
assert.equal(durationOnly.end, 18)
const shortPage = buildLyricTimeline({
  columns: [[{ text: 'x', time: 10 }]],
  interval: 90,
  pageStart: 10,
  pageEnd: 14,
})
assert.equal(shortPage.frames, 80)
assert.equal(shortPage.duration, 4)

// 增强 LRC 的显式逐字时间戳优先；普通 LRC 用起音对齐
{
  const enhanced = parseEnhancedLrc(
    '[00:23.59]塞<00:23.60>纳<00:23.85>畔<00:24.10> 左<00:24.40>岸<00:24.65>的<00:24.90>咖<00:25.15>啡'
  )
  assert.equal(enhanced.enhanced, true)
  assert.equal(enhanced.rows.length, 1)
  assert.equal(enhanced.rows[0].text, '塞纳畔 左岸的咖啡')
  assert.ok(Math.abs(enhanced.rows[0].chars[0].time - 23.59) < 1e-6)
  assert.ok(Math.abs(enhanced.rows[0].chars[2].time - 23.85) < 1e-6)
  assert.ok(Math.abs(enhanced.rows[0].chars[4].time - 24.10) < 1e-6)
  const words = buildWordTimings({ rows: enhanced.rows, onsets: [], start: 23, duration: 8, enhanced: true })
  assert.equal(words[0].chars.length, enhanced.rows[0].chars.length)
  assert.equal(words[0].chars[0].time, 23.59)
}
{
  const plain = parseEnhancedLrc('[00:23.59]塞纳河畔 左岸的咖啡\n[00:26.16]我手一杯 品尝你的美')
  assert.equal(plain.enhanced, false)
  assert.equal(plain.rows.length, 2)
  // synthetic PCM: 4 bursts at 0.2 / 0.6 / 1.0 / 1.4s
  const pcm = Buffer.alloc(2 * 16000 * 2)
  for (const t of [0.2, 0.6, 1.0, 1.4]) {
    for (let i = Math.floor(t * 16000); i < Math.floor((t + 0.08) * 16000); i++) {
      pcm.writeInt16LE(Math.round(Math.sin(i * 0.09) * 18000), i * 2)
    }
  }
  const { onsets, features } = detectOnsets(pcm)
  assert.ok(onsets.length >= 3, 'detects syllable-like onsets: ' + onsets.length)
  assert.ok(Math.abs(onsets[0].t - 0.2) < 0.06)
  assert.ok(features.onsetDensity > 0)
  const aligned = alignLineChars({ text: '一二三四' }, onsets, 0.1, 1.6)
  assert.equal(aligned.length, 4)
  assert.ok(aligned.every((c, i) => i === 0 || c.time > aligned[i - 1].time))
  const mood = classifyMood({ text: '浪漫 爱上你 甜蜜 微笑 拥抱', features })
  assert.ok(['romantic', 'sweet'].includes(mood.key), 'romantic lyric maps to mood: ' + mood.key)
  assert.match(mood.accent, /^#[0-9a-f]{6}$/i)
}

console.log('PASS card output mode, real-time timeline, word alignment and mood recognition')
process.exit(0)
