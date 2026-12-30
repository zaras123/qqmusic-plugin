import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2] || fileURLToPath(new URL('../', import.meta.url)))
const runtime = (await import('node:fs')).existsSync(path.join(root, 'utils/motion-video.js'))
  ? root
  : path.join(root, 'dist')

const { cardOutputModeOf, cardOutputModeFor, cardOutputLabel } = await import(pathToFileURL(path.join(runtime, 'utils/theme.js')).href)
const { buildLyricTimeline, planFastChunks, planBalancedChunks, effectiveVideoProfile, videoPreset, videoCrf, videoFps, videoScale, videoBgStatic, detectAndroid, probeOptimalScale, resolveVideoAudioEnrichment, formatCpuList, selectBigCores, mobileWorkerCap, resolveCpuBudget, selectRenderCores, planFastWorkers, audioInputArgs } = await import(pathToFileURL(path.join(runtime, 'utils/motion-video.js')).href)
const {
  parseEnhancedLrc,
  detectOnsets,
  alignLineChars,
  buildWordTimings,
  classifyMood,
  detectChorus,
} = await import(pathToFileURL(path.join(runtime, 'utils/lyric-align.js')).href)
const { parseQrc, decryptQrc, parseTransLrc } = await import(pathToFileURL(path.join(runtime, 'utils/qrc.js')).href)
const { videoWindowStart, playerPages, addTimelineBounds, attachTranslations } = await import(pathToFileURL(path.join(runtime, 'utils/lyric-player.js')).href)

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
// 只有歌词播放器卡跟随卡片输出方式；列表/解析卡始终静态图片
assert.equal(cardOutputModeFor('qqmusic-list', { cardOutputMode: 'video' }), 'static')
assert.equal(cardOutputModeFor('qqmusic-list', { cardOutputMode: 'mp4' }), 'static')
assert.equal(cardOutputModeFor('qqmusic-list', { cardOutputMode: 'motion' }), 'static')
assert.equal(cardOutputModeFor('qqmusic-detail', { cardOutputMode: 'video' }), 'static')
assert.equal(cardOutputModeFor('qqmusic-detail', { cardOutputMode: 'mp4' }), 'static')
assert.equal(cardOutputModeFor('qqmusic-detail', { cardOutputMode: 'motion' }), 'static')
assert.equal(cardOutputModeFor('qqmusic-detail', { cardOutputMode: true }), 'static')
assert.equal(cardOutputModeFor('qqmusic-player', { cardOutputMode: 'video' }), 'video')
assert.equal(cardOutputModeFor('qqmusic-player', { cardOutputMode: 'motion' }), 'motion')
assert.equal(cardOutputModeFor('qqmusic-player', { cardOutputMode: 'static' }), 'static')
// 渲染入口兜底：即使 theme.js 还是旧版（增量热更漏掉 theme.js），详情卡也不会被渲成视频
{
  const renderSrc = fs.readFileSync(path.join(runtime, 'utils/render.js'), 'utf8')
  assert.match(
    renderSrc,
    /const outputMode = card === 'qqmusic-player' \? cardOutputModeFor\(card, cfg\) : 'static'/,
    'render.js must force non-player cards to static by card name'
  )
  assert.ok(
    !renderSrc.includes("card === 'qqmusic-detail' && data?.songmid"),
    'detail-card video branch must be removed'
  )
}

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
assert.equal(timeline.duration, timeline.end - timeline.start)

// 整首歌视频：长页面覆盖整页时间跨度（不再截成 8 秒），保留 600 秒安全上限
const longPage = buildLyricTimeline({
  columns: [[{ text: 'a', time: 5 }, { text: 'b', time: 120 }]],
  interval: 240,
  pageStart: 5,
  pageEnd: 240,
})
assert.equal(longPage.frames, 4700)
assert.equal(longPage.duration, 235)
assert.equal(longPage.end, 240)
const capped = buildLyricTimeline({
  columns: [[{ text: 'a', time: 0 }]],
  interval: 1200,
  pageStart: 0,
  pageEnd: 1200,
})
assert.equal(capped.frames, 12000)
assert.equal(capped.duration, 600)
assert.equal(capped.end, 600)
const untimed = buildLyricTimeline({ duration: '3:00', lines: [{ text: '暂无可用歌词', time: null }] })
assert.equal(untimed.lines.length, 1)
assert.equal(untimed.start, 0)
assert.equal(untimed.end, 180)
assert.equal(untimed.frames, 3600)

// 从 duration 推导总时长（interval 缺省时）；短页面保持原始时间跨度
const durationOnly = buildLyricTimeline({
  columns: [[{ text: 'x', time: 10 }]],
  duration: '1:30',
  pageStart: 10,
})
assert.equal(durationOnly.total, 90)
assert.equal(durationOnly.end, 90)
assert.equal(durationOnly.frames, 1600)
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
  // synthetic PCM: 中频音节脉冲（质心接近中性、起音清晰），用于同时验证起音检测与歌词情绪
  const pcm = Buffer.alloc(2 * 16000 * 2)
  for (const t of [0.2, 0.6, 1.0, 1.4]) {
    for (let i = Math.floor(t * 16000); i < Math.floor((t + 0.08) * 16000); i++) {
      const s = Math.sin(i * 0.45) * 0.7 + Math.sin(i * 0.78) * 0.3
      pcm.writeInt16LE(Math.round(s * 18000), i * 2)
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

// 声学门控：纯音/静音不给情绪，歌词也不能绕过（NeriPlayer 4.5 PR #992）
{
  const n = 16000 * 4
  const pure = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) pure.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / 16000) * 10000), i * 2)
  const detected = detectOnsets(pure)
  assert.equal(detected.features.variationOk, false, 'pure tone fails variation gate')
  const mood = classifyMood({ text: '开心 快乐 欢笑', features: detected.features })
  assert.equal(mood.withheld, true)
  assert.equal(mood.key, 'calm')
  // 静音同样被拦下
  const silent = detectOnsets(Buffer.alloc(n * 2))
  assert.equal(silent.features.variationOk, false)
  assert.equal(classifyMood({ text: '悲伤 眼泪', features: silent.features }).withheld, true)
}

// 真实强度曲线、高潮点与节拍线索
{
  const sr = 16000
  const n = sr * 8
  const pcm = Buffer.alloc(n * 2)
  for (let i = 0; i < n; i++) {
    const t = i / sr
    const chorus = t > 4
    const amp = chorus ? 0.6 : 0.12
    const beat = Math.pow(Math.max(0, Math.sin(2 * Math.PI * 2 * t)), 8)
    const v = amp * (0.5 + 0.5 * beat) * Math.sin(2 * Math.PI * (chorus ? 523 : 220) * t)
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2)
  }
  const detected = detectOnsets(pcm)
  assert.equal(detected.features.variationOk, true)
  assert.ok(detected.intensity.length >= 20, 'intensity curve covers the window')
  assert.ok(detected.intensity.every((v) => v >= 0 && v <= 1))
  assert.ok(detected.highPoints.length >= 1, 'detects chorus high point')
  assert.ok(detected.highPoints.some((hp) => hp.start > 4), 'high point falls in the chorus half')
  const mood = classifyMood({ text: '浪漫 甜蜜', features: detected.features, intensity: detected.intensity, highPoints: detected.highPoints })
  assert.ok(Array.isArray(mood.moods) && mood.moods.length <= 4)
  assert.equal(mood.intensity, detected.intensity)
  assert.equal(mood.highPoints, detected.highPoints)
}

// 全曲高潮检测：整首歌范围内找副歌峰，返回绝对秒数（跳过前 20s 前奏）
{
  const sr = 8000
  const seconds = 80
  const pcm = Buffer.alloc(sr * seconds * 2)
  for (let i = 0; i < sr * seconds; i++) {
    const t = i / sr
    const loud = t >= 38 && t <= 58
    const amp = loud ? 0.55 : 0.06
    const beat = Math.pow(Math.max(0, Math.sin(2 * Math.PI * 2 * t)), 6)
    const v = amp * (0.5 + 0.5 * beat) * Math.sin(2 * Math.PI * (loud ? 523 : 220) * t)
    pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2)
  }
  const peaks = detectChorus(pcm, sr)
  assert.ok(peaks.length >= 1, 'detects full-song chorus peak')
  assert.ok(peaks.every((p) => p.peak >= 20), 'chorus peak skips intro')
  assert.ok(peaks.some((p) => p.peak >= 38 && p.peak <= 58), 'peak lands in loud section: ' + JSON.stringify(peaks))
  assert.ok(peaks.every((p) => p.strength > 0 && p.strength <= 1))
  // 高潮段范围：覆盖峰值、长度 14~36s，供进度条画情绪色高亮带
  assert.ok(peaks.every((p) => p.start < p.peak && p.end > p.peak), 'peak lies inside chorus span')
  assert.ok(peaks.every((p) => p.end - p.start >= 14 && p.end - p.start <= 36.1), 'chorus span length is bounded')
  // 太短的音频不误报
  assert.deepEqual(detectChorus(Buffer.alloc(sr * 2 * 2), sr), [])
}

// 视频时间轴透传全曲高潮数据
{
  const withChorus = buildLyricTimeline({
    columns: [[{ text: '第一句', time: 10 }]],
    interval: 240,
    pageStart: 10,
    pageEnd: 18,
    videoChorus: [{ start: 55.6, peak: 55.6, strength: 0.48 }],
  })
  assert.equal(withChorus.chorus.length, 1)
  assert.equal(withChorus.chorus[0].peak, 55.6)
  assert.equal(timeline.chorus, null)
}

// 低置信度声学行应回退整行高亮：有起音时置信度高，无声/稀疏时置信度低
{
  const sr = 16000
  const pcm = Buffer.alloc(sr * 4 * 2)
  for (const t of [0.1, 0.3, 0.5, 0.7, 0.9, 1.1]) {
    for (let i = Math.floor(t * sr); i < Math.floor((t + 0.06) * sr); i++) {
      pcm.writeInt16LE(Math.round(Math.sin(i * 0.4) * 16000), i * 2)
    }
  }
  const { onsets } = detectOnsets(pcm)
  const rows = [{ text: '一二三四五六', time: 0.1 }]
  const good = buildWordTimings({ rows, onsets, start: 0, duration: 2 })
  const bad = buildWordTimings({ rows, onsets: [], start: 0, duration: 2 })
  assert.ok(good[0].confidence >= 0.55, 'aligned line with onsets is confident: ' + good[0].confidence)
  assert.equal(bad[0].confidence, 0, 'no onsets yields zero confidence')
  const enhanced = buildWordTimings({ rows: [{ text: '你好', time: 1, chars: [{ text: '你', time: 1 }, { text: '好', time: 1.3 }] }], onsets: [], start: 0, duration: 2, enhanced: true })
  assert.equal(enhanced[0].confidence, 1, 'enhanced LRC keeps full confidence')
}

// 无音频时歌词也要能区分唤醒度轴：平静与热烈不能都滑向中间情绪
{
  const calm = classifyMood({ text: '宁静 平静 安静 心安 平和 风平浪静 心如止水' })
  const wild = classifyMood({ text: '狂欢 派对 尖叫 沸腾 嗨起来 兴奋 舞池 一起跳 不醉不归' })
  assert.equal(calm.key, 'calm', 'calm lyrics map to calm: ' + calm.key)
  assert.equal(wild.key, 'euphoric', 'wild lyrics map to euphoric: ' + wild.key)
  assert.ok(wild.arousal - calm.arousal > 0.25, 'lyric arousal separates calm from wild')
  // 同一份歌词，有音频时声学唤醒度参与融合，情绪依旧稳定
  const withAudio = classifyMood({ text: '奔跑 勇敢 不放弃 乘风破浪 燃烧 热血 我相信自己 永不言败' })
  assert.ok(['energetic', 'passionate', 'confident'].includes(withAudio.key), 'energetic lyrics: ' + withAudio.key)
  assert.ok(withAudio.arousal > 0.6, 'energetic lyrics raise arousal: ' + withAudio.arousal)
}

// 视频窗口可以跳过开头制作信息，从第一句真正唱的歌词开始
const skippedIntro = buildLyricTimeline({
  columns: [[{ text: '作词：某人', time: 0 }, { text: '第一句', time: 20 }, { text: '第二句', time: 24 }]],
  interval: 240,
  pageStart: 0,
  pageEnd: 24,
  videoStart: 20,
})
assert.equal(skippedIntro.start, 20)
assert.equal(skippedIntro.end, 24)
assert.equal(skippedIntro.frames, 80)

// 开头「歌名 - 歌手」标题行与制作信息都应跳过，从第一句真正唱的歌词起算
{
  const raw = [
    '[00:00.00]告白气球 - 周杰伦 (Jay Chou)',
    '[00:05.89]词：方文山',
    '[00:11.79]曲：周杰伦',
    '[00:17.69]编曲：林迈可',
    '[00:23.59]塞纳河畔 左岸的咖啡',
    '[00:26.16]我手一杯 品尝你的美',
  ].join('\n')
  const song = { songName: '告白气球', singerName: '周杰伦', duration: '3:35', interval: 215 }
  const pages = addTimelineBounds(playerPages(song, raw), 215)
  assert.equal(videoWindowStart(pages[0], song), 23.59)
  // 无歌名元数据时，带「- 歌手」的标题行与制作信息同样跳过
  assert.equal(videoWindowStart(pages[0], {}), 23.59)
}

// QRC 逐字歌词解析：行 [起始ms,时长ms]字(起始ms,时长ms)
{
  const xml = `<?xml version="1.0" encoding="utf-8"?><QrcInfos><Lyric_1 LyricType="1" LyricContent="[ti:测试]
[1000,2000]你(1000,500)好(1500,500) (2000,200)世(2200,400)界(2600,400)
[3000,1500]Hello(3000,400) (3400,100)world(3500,700)"/>`
  const qrc = parseQrc(xml)
  assert.equal(qrc.rows.length, 2)
  assert.equal(qrc.rows[0].text, '你好 世界')
  assert.equal(qrc.rows[0].time, 1)
  assert.equal(qrc.rows[0].chars[0].time, 1)
  assert.equal(qrc.rows[0].chars[1].time, 1.5)
  assert.equal(qrc.rows[0].chars[4].time, 2.6)
  assert.equal(qrc.rows[0].chars[0].end, 1.5)
  assert.equal(qrc.rows[1].text, 'Hello world')
  assert.equal(qrc.rows[1].chars[0].text, 'Hello')
  // 非 hex 文本不是密文，应抛出而不是返回乱码
  assert.throws(() => decryptQrc('not-a-valid-hex-payload'))
}

// 情绪识别：多种情绪并存、否定词处理、无依据时不做猜测
{
  const love = classifyMood({ text: '亲爱的 爱上你 甜蜜的很轻易\n亲爱的 别任性 你的眼睛' })
  assert.ok(['romantic', 'sweet'].includes(love.key), 'love lyric maps to romantic/sweet: ' + love.key)
  assert.ok(love.chips.length >= 1 && love.chips.length <= 2)
  assert.equal(love.glyph.length, 5)
  assert.ok(love.chips[0].percent > 0)
  // 情绪标签渲染所需字段：key/label/accent/percent + 五柱 glyph
  assert.equal(love.chips[0].key, love.key)
  assert.match(love.chips[0].accent, /^#[0-9a-f]{6}$/i)
  assert.equal(love.chips[0].glyph.length, 5)
  assert.ok(love.chips[0].glyph.every((g) => g.y2 > g.y1))
  const total = love.moods.reduce((n, m) => n + m.weight, 0)
  assert.ok(Math.abs(total - 1) < 1e-6)

  const denied = classifyMood({ text: '我不难过 也不会伤心 一点都不失落' })
  assert.equal(denied.evidence, 0)
  assert.equal(denied.key, 'calm')
  const englishDenied = classifyMood({ text: 'not happy, never smile, no joy at all' })
  assert.equal(englishDenied.evidence, 0)

  const hype = classifyMood({ text: 'I am so happy and I smile, dancing all night' })
  assert.ok(['happy', 'euphoric', 'energetic'].includes(hype.key), 'english happy lyric: ' + hype.key)
  const calm = classifyMood({ text: '安静的夜晚 微风轻轻吹过' })
  assert.ok(['calm', 'relaxed', 'dreamy'].includes(calm.key), 'calm lyric: ' + calm.key)
}

// 外语歌小字翻译：base64 行级 LRC 解析 + 按时间对齐，中文歌不受影响
{
  const lrc = '[ti:lovesong]\n[ar:Adele]\n[00:00.00]//\n[00:26.17]每当和你呆在一起\n[00:34.29]我仿佛又嗅到家的气息'
  const trans = parseTransLrc(Buffer.from(lrc, 'utf8').toString('base64'))
  assert.equal(trans.length, 2)
  assert.equal(trans[0].time, 26.17)
  assert.equal(trans[0].text, '每当和你呆在一起')
  assert.equal(parseTransLrc('not-base64-!!!'), null)

  const pages = [{ columns: [[
    { text: 'Whenever I am alone with you', time: 26.17, cost: 1 },
    { text: 'You make me feel at home again', time: 34.29, cost: 1 },
    { text: 'Whenever I am alone with you', time: 42.51, cost: 1 },
  ]] }]
  attachTranslations(pages, trans)
  const rows = pages[0].columns[0]
  assert.equal(rows[0].trans, '每当和你呆在一起')
  assert.equal(rows[1].trans, '我仿佛又嗅到家的气息')
  assert.equal(rows[2].trans, undefined, 'no translation beyond given lines')

  const cn = [{ columns: [[{ text: '塞纳河畔 左岸的咖啡', time: 23.59, cost: 1 }]] }]
  attachTranslations(cn, [{ time: 23.59, text: '不该出现的译文' }])
  assert.equal(cn[0].columns[0][0].trans, undefined, 'Chinese lyric gets no translation')
}

// 低配省资源档 + 分段容错计划：CPU 被抢占时只重试失败小段，不丢整首进度
{
  const chunks = planFastChunks(2580, 20, 645)
  assert.equal(chunks[0].f0, 0)
  assert.equal(chunks[0].f1, 20, 'intro isolated into its own chunk')
  assert.equal(chunks[chunks.length - 1].f1, 2580)
  for (let i = 0; i < chunks.length; i++) {
    assert.ok(chunks[i].f1 > chunks[i].f0)
    if (i > 0) assert.equal(chunks[i].f0, chunks[i - 1].f1, 'chunks are contiguous')
  }
  assert.ok(!chunks.some((c) => c.f0 < 20 && c.f1 > 20), 'no chunk straddles intro boundary')
  const noIntro = planFastChunks(4300, 0, 1200)
  assert.equal(noIntro.length, 4)
  assert.equal(noIntro[0].f0, 0)
  assert.equal(noIntro[3].f1, 4300)

  // 均分分段：段数严格等于 worker 数（避免尾段只剩 1 个 worker 白等一轮），边界连续、完整覆盖
  const bal10 = planBalancedChunks(4300, 10)
  assert.equal(bal10.length, 10, 'one segment per worker')
  assert.equal(bal10[0].f0, 0)
  assert.equal(bal10[bal10.length - 1].f1, 4300)
  for (let i = 0; i < bal10.length; i++) {
    const len = bal10[i].f1 - bal10[i].f0
    assert.ok(len === 430 || len === 431, 'balanced lengths differ by at most 1')
    if (i > 0) assert.equal(bal10[i].f0, bal10[i - 1].f1, 'segments are contiguous')
  }
  assert.equal(planBalancedChunks(4300, 7).length, 7, 'odd worker count still covers all frames')
  assert.equal(planBalancedChunks(4300, 7).reduce((n, c) => n + (c.f1 - c.f0), 0), 4300)
  assert.equal(planBalancedChunks(100, 999).length, 100, 'segments never exceed frame count')
  assert.deepEqual(planBalancedChunks(10, 1), [{ f0: 0, f1: 10 }], 'single worker gets one segment')

  const prev = process.env.QQM_VIDEO_PROFILE
  process.env.QQM_VIDEO_PROFILE = 'eco'
  assert.equal(effectiveVideoProfile(), 'eco')
  process.env.QQM_VIDEO_PROFILE = 'quality'
  assert.equal(effectiveVideoProfile(), 'quality')
  delete process.env.QQM_VIDEO_PROFILE
  if (prev !== undefined) process.env.QQM_VIDEO_PROFILE = prev
}

// 高潮带不被慢音频下载吃掉：等待分析就绪 + 无结果时歌词进度兜底
{
  const base = { total: 200, interval: 200 }
  const detected = { start: 82, end: 112, peak: 97, strength: 0.8 }
  const fast = await resolveVideoAudioEnrichment({
    ...base,
    videoAudio: { analysis: Promise.resolve({ mood: { key: 'happy' }, chorus: [detected] }) },
  })
  assert.deepEqual(fast.videoChorus, [detected], 'full-song chorus survives enrichment')
  assert.equal(fast.videoMood.key, 'happy')
  const slow = await resolveVideoAudioEnrichment({
    ...base,
    videoAudio: { analysis: new Promise((r) => setTimeout(() => r({ chorus: [detected] }), 150)) },
  })
  assert.deepEqual(slow.videoChorus, [detected], 'slow audio download still gets chorus')
  const noAudio = await resolveVideoAudioEnrichment({ ...base, videoAudio: { analysis: Promise.resolve(null) } })
  assert.ok(noAudio.videoChorus?.length === 1 && noAudio.videoChorus[0].fallback, 'missing audio falls back to a visible highlight band')
  assert.ok(noAudio.videoChorus[0].start >= 70 && noAudio.videoChorus[0].end <= 200)
  const noPeaks = await resolveVideoAudioEnrichment({ ...base, videoAudio: { analysis: Promise.resolve({ chorus: [] }) } })
  assert.ok(noPeaks.videoChorus?.[0]?.fallback, 'empty chorus falls back to a visible highlight band')
}

// 高潮带不被慢音频下载吃掉：等待分析就绪 + 无结果时歌词进度兜底
{
  const base = { total: 200, interval: 200 }
  const detected = { start: 82, end: 112, peak: 97, strength: 0.8 }
  const fast = await resolveVideoAudioEnrichment({
    ...base,
    videoAudio: { analysis: Promise.resolve({ mood: { key: 'happy' }, chorus: [detected] }) },
  })
  assert.deepEqual(fast.videoChorus, [detected], 'full-song chorus survives enrichment')
  assert.equal(fast.videoMood.key, 'happy')
  const slow = await resolveVideoAudioEnrichment({
    ...base,
    videoAudio: { analysis: new Promise((r) => setTimeout(() => r({ chorus: [detected] }), 150)) },
  })
  assert.deepEqual(slow.videoChorus, [detected], 'slow audio download still gets chorus')
  const noAudio = await resolveVideoAudioEnrichment({ ...base, videoAudio: { analysis: Promise.resolve(null) } })
  assert.ok(noAudio.videoChorus?.length === 1 && noAudio.videoChorus[0].fallback, 'missing audio falls back to a visible highlight band')
  assert.ok(noAudio.videoChorus[0].start >= 70 && noAudio.videoChorus[0].end <= 200)
  const noPeaks = await resolveVideoAudioEnrichment({ ...base, videoAudio: { analysis: Promise.resolve({ chorus: [] }) } })
  assert.ok(noPeaks.videoChorus?.[0]?.fallback, 'empty chorus falls back to a visible highlight band')
}

// 媒体动效卡：base.png(0) + %d.png(1) + 音频(2)，音频 map 必须指向第 3 路输入
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-audio-map-'))
  const mp3 = path.join(dir, 'test.mp3')
  fs.writeFileSync(mp3, 'dummy')
  try {
    const single = audioInputArgs({ file: mp3, start: 0 }, 3)
    assert.ok(single.args.includes('1:a:0'), 'single audio input maps 1:a:0')
    const motion = audioInputArgs({ file: mp3, start: 0 }, 3, '[vout]', 2)
    assert.ok(motion.args.includes('[vout]'))
    assert.ok(motion.args.includes('2:a:0'), 'motion card audio is third input')
    assert.deepEqual(audioInputArgs({ file: path.join(dir, 'missing.mp3') }, 3).args, ['-an'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}


// 快管线 v2 去歌词重影（静底与活动行同几何 + 亮度反解）与进度条 1 行 LUT（去 geq）
{
  const prebake = fs.readFileSync(path.join(root, 'resources/shared/lyric-prebake.js'), 'utf8')
  const mv = fs.readFileSync(path.join(runtime, 'utils/motion-video.js'), 'utf8')
  assert.ok(prebake.includes('const singleScale = !!P.opts?.fastV2Fixed'), 'fastV2Fixed uses single lyric geometry')
  assert.ok(prebake.includes('lutScale = fastV2Fixed ? 1 : 1.032'), 'LUT scale matches single geometry')
  assert.ok(prebake.includes('const a0 = fastV2Fixed ?'), 'LUT compensates static base alpha')
  assert.ok(prebake.includes("await saveCanvas(tflC, 'tf_lut.png')"), 'prebakes progress fill LUT')
  assert.ok(mv.includes("loopIn('tf_lut.png')"), 'fast filter uses tf_lut instead of geq')
  assert.ok(mv.includes('format=yuva420p'), 'static base preconverted to yuva420p')
  assert.ok(mv.includes('qqmUpdateChorusAndChips'), 'chorus/chips refreshed in place after audio analysis')
  assert.ok(fs.readFileSync(path.join(root, 'resources/shared/lyric-video.js'), 'utf8').includes("chip.style.setProperty('--mood'"), 'mood chips follow refined audio mood color')
  assert.ok(fs.readFileSync(path.join(root, 'resources/shared/lyric-video.js'), 'utf8').includes('qqmUpdateChorusAndChips'), 'chorus and chips can be refreshed in place after audio analysis')
  assert.ok(fs.readFileSync(path.join(root, 'resources/shared/lyric-video.js'), 'utf8').includes("chip.style.setProperty('--mood'"), 'mood chips follow refined audio mood color')
  const prevProfile = process.env.QQM_VIDEO_PROFILE
  const keys = ['QQM_VIDEO_PRESET', 'QQM_VIDEO_CRF', 'QQM_VIDEO_FPS']
  const prevVals = keys.map((k) => process.env[k])
  for (const k of keys) delete process.env[k]
  try {
    process.env.QQM_VIDEO_PROFILE = 'quality'
    assert.equal(videoPreset(), 'veryfast')
    assert.equal(videoCrf(), 20)
    assert.equal(videoFps(), 20)
    process.env.QQM_VIDEO_PROFILE = 'balanced'
    assert.equal(videoPreset(), 'superfast')
    assert.equal(videoFps(), 16)
    process.env.QQM_VIDEO_PROFILE = 'fast'
    assert.equal(videoCrf(), 20, 'clarity-first crf for fast')
    assert.equal(videoFps(), 15)
    assert.equal(videoPreset(), 'ultrafast', 'fast uses ultrafast encoder')
    process.env.QQM_VIDEO_PROFILE = 'eco'
    assert.equal(videoPreset(), 'ultrafast')
    assert.equal(videoCrf(), 20, 'clarity-first crf for eco')
    assert.equal(videoFps(), 12)
    process.env.QQM_VIDEO_PROFILE = 'eco'
    process.env.QQM_VIDEO_FPS = '18'
    assert.equal(videoFps(), 18, 'explicit FPS overrides profile')
  } finally {
    if (prevProfile === undefined) delete process.env.QQM_VIDEO_PROFILE
    else process.env.QQM_VIDEO_PROFILE = prevProfile
    keys.forEach((k, i) => (prevVals[i] === undefined ? delete process.env[k] : (process.env[k] = prevVals[i])))
  }
}

// 手机 CPU 调度兼容：按 cpu_capacity 动态选大核簇（不写死 4-7），同核 PC 不绑核
{
  const ids = [0, 1, 2, 3, 4, 5, 6, 7]
  const sd855 = { 0: 248, 1: 248, 2: 248, 3: 248, 4: 700, 5: 700, 6: 700, 7: 1024 }
  assert.equal(formatCpuList([4, 5, 6, 7]), '4-7')
  assert.equal(formatCpuList([0, 2, 3, 7]), '0,2-3,7')
  assert.equal(formatCpuList(selectBigCores(ids, sd855)), '4-7', 'big/mid+big cluster derived from capacity')
  const homogeneous = Object.fromEntries(ids.map((i) => [i, 1024]))
  assert.deepEqual(selectBigCores(ids, homogeneous), [], 'homogeneous x86 is not bound')
  const oneBig = { 0: 100, 1: 100, 2: 100, 3: 100, 4: 100, 5: 100, 6: 100, 7: 1024 }
  assert.deepEqual(selectBigCores(ids, oneBig), [], 'single big core falls back to no affinity')
  assert.equal(mobileWorkerCap(4), 2)
  assert.equal(mobileWorkerCap(8), 4)
  assert.equal(mobileWorkerCap(2), 2)
  assert.equal(mobileWorkerCap(0), 1)
  assert.deepEqual(resolveCpuBudget(8, 1), { cores: 8, reserve: 1, usable: 7 })
  assert.deepEqual(resolveCpuBudget(2, 1), { cores: 2, reserve: 0, usable: 2 })
  assert.deepEqual(resolveCpuBudget(22, 1), { cores: 22, reserve: 1, usable: 21 })
  assert.deepEqual(selectRenderCores(ids, sd855, 7), [0, 1, 2, 4, 5, 6, 7], 'reserve one little core, use all others')
  assert.deepEqual(selectRenderCores(ids, sd855, 4), [4, 5, 6, 7], 'capacity-first selection')
  const prevW = process.env.QQM_VIDEO_WORKERS
  process.env.QQM_VIDEO_WORKERS = '9'
  assert.equal(planFastWorkers(4300, { hardware: true }).workers, 9, 'explicit workers not capped by thread budget')
  if (prevW === undefined) delete process.env.QQM_VIDEO_WORKERS
  else process.env.QQM_VIDEO_WORKERS = prevW
  // 输出缩放：显式值 0.5~1 生效，越界/非法值回退 1；非 Android 的 auto 为 1
  const prevScale = process.env.QQM_VIDEO_SCALE
  process.env.QQM_VIDEO_SCALE = '0.75'
  assert.equal(videoScale(), 0.75)
  process.env.QQM_VIDEO_SCALE = '1'
  assert.equal(videoScale(), 1)
  process.env.QQM_VIDEO_SCALE = '0.3'
  assert.equal(videoScale(), 1, 'out-of-range scale falls back to 1')
  process.env.QQM_VIDEO_SCALE = 'abc'
  assert.equal(videoScale(), 1, 'invalid scale falls back to 1')
  delete process.env.QQM_VIDEO_SCALE
  if (process.platform !== 'linux' || !process.env.ANDROID_ROOT) assert.equal(videoScale(), 1, 'desktop auto keeps full resolution')
  if (prevScale === undefined) delete process.env.QQM_VIDEO_SCALE
  else process.env.QQM_VIDEO_SCALE = prevScale
  const prevDrift = process.env.QQM_VIDEO_BG_DRIFT
  delete process.env.QQM_VIDEO_BG_DRIFT
  assert.equal(videoBgStatic(), false, 'background drift stays on by default')
  process.env.QQM_VIDEO_BG_DRIFT = '0'
  assert.equal(videoBgStatic(), true, 'QQM_VIDEO_BG_DRIFT=0 bakes static background')
  if (prevDrift === undefined) delete process.env.QQM_VIDEO_BG_DRIFT
  else process.env.QQM_VIDEO_BG_DRIFT = prevDrift
  const ad = detectAndroid()
  assert.equal(typeof ad.android, 'boolean', 'multi-signal Android detection returns boolean')
  assert.equal(typeof ad.reason, 'string', 'Android detection reports matched signals')
  const fixedScale = await probeOptimalScale({ auto: false, initialScale: 0.7 })
  assert.equal(fixedScale.scale, 0.7, 'explicit scale skips adaptive probe')
  assert.deepEqual(fixedScale.tested, [], 'explicit scale runs no probe ffmpeg')
}

// 外部音源歌词：[QQ：] 元信息剔除、[offset] 校准、明文 trans LRC 小字译文
{
  const { lyricRecords, attachTranslations, playerPages, addTimelineBounds } = await import(pathToFileURL(path.join(runtime, 'utils/lyric-player.js')).href)
  const { parseTransLrcPlain } = await import(pathToFileURL(path.join(runtime, 'utils/qrc.js')).href)
  const { parseWordLevelLyric } = await import(pathToFileURL(path.join(runtime, 'utils/lyric-sources.js')).href)
  const dirty = '[QQ：网易云]\n[qq:]\n[offset:1500]\n[00:01.00]Hello world\n[00:03.00]Second line'
  const recs = lyricRecords(dirty)
  assert.equal(recs.length, 2, 'QQ/qq tags stripped')
  assert.equal(recs[0].time, 2.5, 'LRC offset applied')
  assert.equal(parseWordLevelLyric(dirty).rows[0].time, 2.5)
  const trans = parseTransLrcPlain('[by:译者]\n[00:02.50]你好世界\n[00:04.50]第二句')
  assert.equal(trans.length, 2)
  const pages = addTimelineBounds(playerPages({ songName: 'Test', duration: '3:00' }, dirty), 180)
  attachTranslations(pages, trans)
  assert.ok(pages.flatMap((p) => p.left || []).some((r) => r.trans === '你好世界'), 'plain trans LRC attached')
  const yrc = parseWordLevelLyric('[00:05.00]hello(0,200)world(250,300)')
  assert.equal(yrc.source, 'yrc')
  assert.equal(yrc.enhanced, true, 'YRC word-level timing detected')
  // 重复前缀行 + 缺译文时，单调对齐不能抢走下一行译文造成级联错位
  const cascadeRaw = '[00:01.00]If I can\n[00:01.40]If I can give them all the execution\n[00:03.00]Then I can\n[00:03.40]Then I can be your only execution'
  const cascade = addTimelineBounds(playerPages({ songName: 'T', duration: '0:10' }, cascadeRaw), 10)
  attachTranslations(cascade, [
    { time: 1.4, text: '如果我能给他们所有执行' },
    { time: 3.4, text: '那么我就能成为你唯一的指令' },
  ])
  const crows = cascade.flatMap((p) => (p.columns || []).flat())
  assert.equal(crows[0].trans, undefined, 'short prefix line does not steal next translation')
  assert.equal(crows[1].trans, '如果我能给他们所有执行')
  assert.equal(crows[2].trans, undefined)
  assert.equal(crows[3].trans, '那么我就能成为你唯一的指令')

}

// 列表卡：外部音源把 CDN URL 当歌名时不直接印到卡片上
{
  const { normalizeSearchItem } = await import(pathToFileURL(path.join(runtime, 'utils/api.js')).href)
  const item = normalizeSearchItem({ songName: 'https://g.xxx/c0?m=1', singerName: 'https://img.xxx/a.jpg', songmid: 'kg_ABC' })
  assert.equal(item.songName, '', 'URL song name filtered')
  assert.equal(item.singerName, '', 'URL singer name filtered')
  const { buildListCardData } = await import(pathToFileURL(path.join(runtime, 'utils/card-data.js')).href)
  const card = buildListCardData('test', [{ songmid: 'kg_ABC', songName: 'https://g.xxx/c0?m=1', singerName: '', sourceLabel: '酷狗' }])
  assert.equal(card.songs[0].songName, '未知歌曲')
  assert.equal(card.songs[0].singerName, '酷狗')
}

console.log('PASS card output mode, real-time timeline, word alignment, mood recognition, translations, low-end chunk plan and audio map')
process.exit(0)
