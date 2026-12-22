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
assert.equal(timeline.end, 20)
assert.equal(timeline.total, 240)
assert.deepEqual(timeline.lines, [
  { text: '第一句', time: 10 },
  { text: '第二句', time: 14 },
  { text: '第三句', time: 20 },
])
assert.equal(timeline.frames, 200)
assert.equal(timeline.duration, 10)

// 长页面压缩到最长 12 秒；无时间轴歌词按最短 3 秒处理
const longPage = buildLyricTimeline({
  columns: [[{ text: 'a', time: 5 }, { text: 'b', time: 120 }]],
  interval: 240,
  pageStart: 5,
  pageEnd: 240,
})
assert.equal(longPage.frames, 240)
assert.equal(longPage.duration, 12)
const untimed = buildLyricTimeline({ duration: '3:00', lines: [{ text: '暂无可用歌词', time: null }] })
assert.equal(untimed.lines.length, 1)
assert.equal(untimed.start, 0)
assert.equal(untimed.end, 180)
assert.equal(untimed.frames, 240)

// 从 duration 推导总时长（interval 缺省时）
const durationOnly = buildLyricTimeline({
  columns: [[{ text: 'x', time: 10 }]],
  duration: '1:30',
  pageStart: 10,
})
assert.equal(durationOnly.total, 90)
assert.equal(durationOnly.end, 90)

console.log('PASS card output mode normalization and lyric video timeline bounds')
process.exit(0)
