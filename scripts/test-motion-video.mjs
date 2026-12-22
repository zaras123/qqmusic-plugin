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

console.log('PASS card output mode normalization and real-time lyric video timeline')
process.exit(0)
