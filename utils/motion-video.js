/**
 * 视频卡片输出：列表/详情卡的媒体动效压成无声 MP4，歌词播放器卡按歌词时间轴同步动画。
 * 失败时由 render.js 回退静态图片；需要 Chromium（Puppeteer）与支持 libx264 的 FFmpeg。
 */
import { pluginPath } from './path.js'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)

const MAX_LYRIC_SECONDS = 8
const MIN_LYRIC_SECONDS = 3
const LYRIC_FPS = 20

let cachedEncoder
export async function findEncoder() {
  if (cachedEncoder && fs.existsSync(cachedEncoder)) return cachedEncoder
  // Some environments put a minimal FFmpeg without H.264 first on PATH.
  for (const dir of new Set((process.env.PATH || '').split(path.delimiter))) {
    if (!path.isAbsolute(dir)) continue
    const exe = path.join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
    try {
      const { stdout } = await run(exe, ['-hide_banner', '-encoders'], { windowsHide: true, timeout: 2000 })
      if (stdout.includes(' libx264 ')) {
        cachedEncoder = exe
        return exe
      }
    } catch {
      /* try next PATH entry */
    }
  }
  throw new Error('需要支持 libx264 的 FFmpeg')
}

function toNumber(value) {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

const round3 = (value) => Math.round(value * 1000) / 1000

/**
 * 从歌词页数据构建 1:1 实时播放时间轴（3~8 秒、20fps），保证音频与歌词同步。
 * 超出窗口的歌词由页面分页负责；视频按真实秒数推进进度条、时间与逐字高亮。
 */
export function buildLyricTimeline(
  data,
  { fps = LYRIC_FPS, maxSeconds = MAX_LYRIC_SECONDS, minSeconds = MIN_LYRIC_SECONDS } = {}
) {
  const source = data && typeof data === 'object' ? data : {}
  let groups = source.columns
  if (!Array.isArray(groups)) {
    groups = [source.left || []]
    if (source.right) groups.push(source.right)
  }
  const lines = []
  for (const group of groups) {
    if (!Array.isArray(group)) continue
    for (const row of group) {
      if (!row || typeof row !== 'object') continue
      const text = String(row.text || '')
      if (!text.trim()) continue
      const at = toNumber(row.time)
      lines.push({ text, time: at !== null && at >= 0 ? at : null })
    }
  }
  if (!lines.length) lines.push({ text: '暂无可用歌词', time: null })

  let total = toNumber(source.interval) || 0
  if (total <= 0) {
    const clock = String(source.duration || '').trim()
    if (clock.includes(':') && clock !== '--:--') {
      const [minutes, seconds] = clock.split(':')
      if (/^\d+$/.test(minutes) && /^\d+$/.test(seconds)) {
        total = Number(minutes) * 60 + Number(seconds)
      }
    }
  }
  const timed = lines.filter((line) => line.time !== null).map((line) => line.time)
  let start = toNumber(source.pageStart)
  if (start === null) start = timed.length ? timed[0] : 0
  let end = toNumber(source.pageEnd)
  if (end === null || end <= start) {
    if (total > start) end = total
    else if (timed.length) end = Math.max(Math.max(...timed), start) + 3
    else end = start + minSeconds
  }
  if (end <= start) end = start + Math.max(1, minSeconds)
  if (total <= 0) total = Math.max(end, 1)

  const span = Math.min(maxSeconds, Math.max(minSeconds, end - start))
  end = start + span
  const frames = Math.max(1, Math.round(span * fps))
  return {
    lines,
    words: Array.isArray(source.videoWords) ? source.videoWords : null,
    mood: source.videoMood && typeof source.videoMood === 'object' ? source.videoMood : null,
    start: round3(start),
    end: round3(end),
    total: round3(Math.max(total, end)),
    duration: frames / fps,
    fps,
    frames,
  }
}

function audioInputArgs(audio, duration, videoMap = '0:v:0') {
  const file = audio?.file
  if (!file || !fs.existsSync(file)) return { args: ['-an'], duration }
  const start = Math.max(0, Number(audio.start) || 0)
  const fadeOut = Math.max(0, duration - 0.25).toFixed(2)
  return {
    args: [
      '-ss', String(start), '-t', String(duration), '-i', file,
      '-map', videoMap, '-map', '1:a:0',
      '-c:a', 'aac', '-b:a', '96k',
      '-af', `apad,afade=t=in:st=0:d=0.12,afade=t=out:st=${fadeOut}:d=0.25`,
    ],
    duration,
  }
}

async function cdpClient(page) {
  return page.createCDPSession ? await page.createCDPSession() : await page.target().createCDPSession()
}

async function detachClient(client) {
  try {
    await client?.detach?.()
  } catch {
    /* ignore */
  }
}

/** 歌词播放器卡：按歌词时间轴逐帧驱动进度条、时间、媒体动画与歌词逐字高亮。 */
export async function recordLyricVideo(page, target, data = {}) {
  const timeline = buildLyricTimeline(data)
  const encoder = await findEncoder()
  const deadline = Date.now() + 180000
  const cwd = await mkdtemp(path.join(tmpdir(), 'qqm-lyric-video-'))
  let client = null
  try {
    await page.setViewport({ ...page.viewport(), deviceScaleFactor: 1 })
    client = await cdpClient(page)
    // Load the shared deck motion first so the video opening matches the live-photo intro.
    try {
      const motionScript = await readFile(path.join(pluginPath, 'resources/shared/media-motion.js'), 'utf8')
      await page.evaluate(motionScript)
      // media-motion.js hides the original deck when preparing its atlas; live video needs it visible.
      await page.evaluate(() => {
        document
          .querySelectorAll('.deck, .qm-tape-shadow, .qm-sleeve:not([data-media="cassette"])')
          .forEach((el) => { el.style.visibility = 'visible' })
      })
    } catch {
      /* fallback to the simpler spin-only driver */
    }
    const script = await readFile(path.join(pluginPath, 'resources/shared/lyric-video.js'), 'utf8')
    await page.evaluate(script)
    const meta = await page.evaluate((opts) => window.qqmCardVideo(opts), timeline)
    const frames = Math.max(1, Number(meta?.frames) || timeline.frames)
    const fps = Number(meta?.fps) || timeline.fps
    const duration = frames / fps
    const geo = await page.evaluate(() => {
      const el = document.querySelector('.page') || document.querySelector('.card') || document.body
      const r = el.getBoundingClientRect()
      return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }
    })
    const clip = {
      x: Math.max(0, Math.floor(geo.x)),
      y: Math.max(0, Math.floor(geo.y)),
      width: Math.max(2, Math.ceil(geo.w)),
      height: Math.max(2, Math.ceil(geo.h)),
      scale: 1,
    }
    for (let index = 0; index < frames; index++) {
      if (Date.now() > deadline) throw new Error('歌词视频渲染超时')
      await page.evaluate((frame) => window.qqmCardVideoFrame(frame), index)
      const { data: shot } = await client.send('Page.captureScreenshot', {
        clip,
        format: 'jpeg',
        quality: 92,
        captureBeyondViewport: true,
        optimizeForSpeed: true,
      })
      await writeFile(
        path.join(cwd, `${String(index).padStart(5, '0')}.jpg`),
        Buffer.from(shot, 'base64')
      )
    }
    const audio = audioInputArgs(data?.videoAudio, duration)
    await run(
      encoder,
      [
        '-nostdin', '-v', 'error', '-framerate', String(fps), '-i', '%05d.jpg',
        ...audio.args,
        '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v', 'libx264', '-threads', '2', '-preset', 'veryfast',
        '-pix_fmt', 'yuv420p', '-crf', '20', '-t', String(duration),
        '-movflags', '+faststart', target,
      ],
      { cwd, windowsHide: true, timeout: Math.max(1000, deadline - Date.now()) }
    )
    if (!fs.existsSync(target) || !fs.statSync(target).size) throw new Error('FFmpeg 未产出视频')
    return target
  } finally {
    await detachClient(client)
    await rm(cwd, { recursive: true, force: true })
  }
}

/** 列表/详情卡：用共享 media-motion.js 图集驱动唱片/磁带开合与旋转，编码为约 3 秒 MP4。 */
export async function recordMotionVideo(page, target, data = {}) {
  const encoder = await findEncoder()
  const deadline = Date.now() + 60000
  const cwd = await mkdtemp(path.join(tmpdir(), 'qqm-motion-video-'))
  let client = null
  try {
    await page.setViewport({ ...page.viewport(), deviceScaleFactor: 1 })
    const script = await readFile(path.join(pluginPath, 'resources/shared/media-motion.js'), 'utf8')
    const region = await page.evaluate(script)
    if (!region) throw new Error('卡片没有可动画的媒体部件')
    const { x, y, w, h, cols, rows, base } = region
    const batch = cols * rows
    client = await cdpClient(page)
    const capture = async (clip, file) => {
      if (Date.now() > deadline) throw new Error('视频截图超时')
      const { data } = await client.send('Page.captureScreenshot', {
        clip,
        format: 'png',
        captureBeyondViewport: file === 'base.png',
        optimizeForSpeed: true,
      })
      await writeFile(path.join(cwd, file), Buffer.from(data, 'base64'))
      return data
    }
    const png = await capture(base, 'base.png')
    await page.evaluate((data) => window.qqmAtlas(data), png)
    const area = { x: 0, y: 0, width: w * cols, height: h * rows, scale: 1 }
    await client.send('Emulation.setDeviceMetricsOverride', {
      width: area.width,
      height: area.height,
      deviceScaleFactor: 1,
      mobile: false,
    })
    for (let i = 0; i < 60 / batch; i++) {
      await page.evaluate((offset) => window.qqmBatch(offset), i * batch)
      await capture(area, `${i}.png`)
    }
    const graph =
      '[0:v]format=yuv420p,loop=loop=-1:size=1:start=0[bg];' +
      `[1:v]untile=${cols}x${rows}[motion];[bg][motion]overlay=${x}:${y}:shortest=1,` +
      'crop=trunc(iw/2)*2:trunc(ih/2)*2[vout]'
    const audio = audioInputArgs(data?.videoAudio, 3, '[vout]')
    await run(
      encoder,
      [
        '-nostdin', '-v', 'error', '-filter_complex_threads', '2',
        '-framerate', '20', '-i', 'base.png', '-framerate', '20/' + batch, '-i', '%d.png',
        ...audio.args,
        '-filter_complex', graph, '-frames:v', '60', '-c:v', 'libx264', '-threads', '2',
        '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-crf', '16', '-t', '3',
        '-movflags', '+faststart', target,
      ],
      { cwd, windowsHide: true, timeout: Math.max(1000, deadline - Date.now()) }
    )
    if (!fs.existsSync(target) || !fs.statSync(target).size) throw new Error('FFmpeg 未产出视频')
    return target
  } finally {
    await detachClient(client)
    await rm(cwd, { recursive: true, force: true })
  }
}

export async function recordCardVideo(page, target, { card = '', data = null } = {}) {
  return card === 'qqmusic-player'
    ? recordLyricVideo(page, target, data || {})
    : recordMotionVideo(page, target, data || {})
}
