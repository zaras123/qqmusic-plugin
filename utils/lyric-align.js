/**
 * 逐字歌词对齐与情绪识别（参考 NeriPlayer 的 LyricWordTiming / LyricMoodLexicon / MoodClassifier）。
 *
 * 逐字时间戳优先级：
 *   1. 增强 LRC 中显式的 <mm:ss.xx> 逐字标签（最准确，如网易云逐字歌词）
 *   2. 从实际音频解码 PCM，检测音节起音（onset）后用单调动态规划对齐每个汉字
 *   3. 无音频时退化为行内线性均分（原有行为）
 *
 * 情绪识别不依赖模型：歌词词义词典给出效价证据，结合音频响度/起音密度/亮度，
 * 映射到情绪与配色，直接驱动视频卡片的强调色、光晕与均衡器节奏。
 */
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const SAMPLE_RATE = 16000
const HOP = 160 // 10ms
const WINDOW = 320 // 20ms

const TIME_TAG = /<(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?>/g
const LINE_TAG = /^\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/

function parseStamp(minutes, seconds, fraction = '0') {
  return Number(minutes) * 60 + Number(seconds) + Number('0.' + String(fraction).padEnd(3, '0'))
}

/** 解析增强 LRC：<mm:ss.xx> 插在字前或字后，给出每个字的真实时间戳 */
export function parseEnhancedLrc(raw) {
  const text = String(raw || '')
    .replace(/\ufeff/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\d+,\d+(?:,\d+)?>/g, '')
  TIME_TAG.lastIndex = 0
  const rows = []
  for (let line of text.split(/\r\n?|\n/)) {
    line = line.trim()
    const head = line.match(LINE_TAG)
    if (!head) continue
    const time = parseStamp(head[1], head[2], head[3])
    const body = line.slice(head[0].length)
    TIME_TAG.lastIndex = 0
    const chars = []
    let pending = time
    let cursor = 0
    let match
    let total = ''
    while ((match = TIME_TAG.exec(body))) {
      const before = body.slice(cursor, match.index)
      for (const ch of Array.from(before)) {
        chars.push({ text: ch, time: pending })
        total += ch
      }
      pending = parseStamp(match[1], match[2], match[3])
      cursor = TIME_TAG.lastIndex
    }
    for (const ch of Array.from(body.slice(cursor))) {
      chars.push({ text: ch, time: pending })
      total += ch
    }
    if (!total.trim()) continue
    rows.push({ time, text: total.trim(), chars })
  }
  return {
    rows,
    enhanced: rows.some((row) =>
      row.chars.some((c) => c.text.trim() && Math.abs(c.time - row.time) > 1e-6)
    ),
  }
}

/** 把音频窗口解码为单声道 16kHz s16le PCM（只取几秒，内存很小） */
export async function decodeAudioPcm(ffmpeg, file, start = 0, duration = 8) {
  const { stdout } = await run(
    ffmpeg,
    [
      '-nostdin', '-v', 'error',
      '-ss', String(Math.max(0, start)), '-t', String(Math.max(0.5, duration)),
      '-i', file, '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', 'pipe:1',
    ],
    { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024, windowsHide: true, timeout: 30000 }
  )
  return Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || '')
}

/** 从 PCM 提取逐帧能量与起音（onset）峰值 */
export function detectOnsets(pcm, sampleRate = SAMPLE_RATE) {
  const samples = Math.floor(pcm.length / 2)
  const frames = Math.floor((samples - WINDOW) / HOP)
  if (frames <= 0) return { onsets: [], features: null }
  const rms = new Float32Array(frames)
  const high = new Float32Array(frames)
  const flux = new Float32Array(frames)
  const hopSeconds = HOP / sampleRate
  for (let f = 0; f < frames; f++) {
    const base = f * HOP
    let sum = 0
    let hsum = 0
    for (let i = 0; i < WINDOW; i++) {
      const x = pcm.readInt16LE((base + i) * 2) / 32768
      const prev = i > 0 ? pcm.readInt16LE((base + i - 1) * 2) / 32768 : 0
      sum += x * x
      const d = x - prev
      hsum += d * d
    }
    rms[f] = Math.sqrt(sum / WINDOW)
    high[f] = Math.sqrt(hsum / WINDOW)
  }
  let peak = 0
  for (let f = 0; f < frames; f++) {
    const prev = Math.max(0, f - 2)
    const rise = Math.max(0, rms[f] - rms[prev]) + 0.65 * Math.max(0, high[f] - high[prev])
    flux[f] = rise
    if (rise > peak) peak = rise
  }
  if (peak > 0) for (let f = 0; f < frames; f++) flux[f] /= peak

  const onsets = []
  const minGap = Math.round(0.12 / hopSeconds) // 120ms，中文单音节的最小间隔
  let last = -minGap
  for (let f = 2; f < frames - 2; f++) {
    const v = flux[f]
    if (v < 0.11 || v < flux[f - 1] || v < flux[f - 2] || v <= flux[f + 1] || v <= flux[f + 2]) continue
    if (f - last < minGap) {
      if (onsets.length && v > onsets[onsets.length - 1].strength) {
        onsets[onsets.length - 1] = { t: f * hopSeconds, strength: v }
        last = f
      }
      continue
    }
    onsets.push({ t: f * hopSeconds, strength: v })
    last = f
  }
  const sorted = Array.from(rms).sort((a, b) => a - b)
  const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] || 0
  const mean = rms.reduce((a, b) => a + b, 0) / frames
  const bright = mean > 0 ? high.reduce((a, b) => a + b, 0) / frames / mean : 0
  return {
    onsets,
    features: {
      mean,
      spanDb: 20 * Math.log10((q(0.9) + 1e-5) / (q(0.1) + 1e-5)),
      bright,
      onsetDensity: onsets.length / (frames * hopSeconds),
      seconds: frames * hopSeconds,
    },
  }
}

const ALIGNABLE = /[\p{Script=Han}A-Za-z0-9]/u
function isSyllable(ch) {
  return ALIGNABLE.test(ch)
}

/** 单行汉字的单调对齐：在起音序列里为每个字挑最贴合的峰，未命中的字按邻居插值 */
export function alignLineChars(row, onsets, relStart, relEnd) {
  const chars = Array.from(row.text || '')
  const target = chars.map((ch, i) => ({ ch, i })).filter((item) => isSyllable(item.ch))
  const n = target.length
  if (!n) return chars.map((text) => ({ text, time: relStart }))
  const peers = onsets.filter((o) => o.t >= relStart - 0.08 && o.t <= relEnd + 0.08)
  const times = new Array(n).fill(null)
  if (peers.length) {
    const span = Math.max(0.2, relEnd - relStart)
    const expected = (k) => relStart + ((k + 0.5) / n) * span
    // dp[i][j]: 前 i 个字匹配前 j 个起音的最小代价；允许字不匹配（线性位置兜底）
    const cols = peers.length + 1
    const dp = Array.from({ length: n + 1 }, () => new Float32Array(cols).fill(1e9))
    const prev = Array.from({ length: n + 1 }, () => new Int32Array(cols).fill(-1))
    dp[0][0] = 0
    for (let i = 0; i <= n; i++) {
      for (let j = 0; j <= peers.length; j++) {
        const cost = dp[i][j]
        if (cost >= 1e8) continue
        // 跳过当前字（用插值时间）
        if (i < n && cost + 0.22 < dp[i + 1][j]) {
          dp[i + 1][j] = cost + 0.22
          prev[i + 1][j] = -2
        }
        // 跳过当前起音
        if (j < peers.length && cost < dp[i][j + 1]) {
          dp[i][j + 1] = cost
          prev[i][j + 1] = -3
        }
        // 匹配第 i 个字到第 j 个起音
        if (i < n && j < peers.length) {
          const gap = Math.abs(peers[j].t - expected(i))
          const score = gap - 0.035 * peers[j].strength
          if (cost + score < dp[i + 1][j + 1]) {
            dp[i + 1][j + 1] = cost + score
            prev[i + 1][j + 1] = j
          }
        }
      }
    }
    let i = n
    let j = peers.length
    while (i > 0 && j >= 0) {
      const p = prev[i][j]
      if (p === -1) break
      if (p === -2) i-- // 该字未匹配
      else if (p === -3) j-- // 该起音未用
      else {
        times[i - 1] = peers[p].t
        i--
        j--
      }
    }
  }
  // 未匹配的字在前后已匹配字之间插值
  let lastIdx = -1
  for (let k = 0; k < n; k++) {
    if (times[k] !== null) {
      if (lastIdx < 0) {
        const gap = Math.max(0.05, times[k] - relStart) / (k + 1)
        for (let p = 0; p < k; p++) times[p] = relStart + gap * (p + 0.5)
      } else {
        const gap = (times[k] - times[lastIdx]) / (k - lastIdx)
        for (let p = lastIdx + 1; p < k; p++) times[p] = times[lastIdx] + gap * (p - lastIdx)
      }
      lastIdx = k
    }
  }
  if (lastIdx < 0) {
    const gap = (relEnd - relStart) / n
    for (let k = 0; k < n; k++) times[k] = relStart + gap * (k + 0.5)
  } else if (lastIdx < n - 1) {
    const gap = Math.max(0.05, relEnd - times[lastIdx]) / (n - lastIdx)
    for (let k = lastIdx + 1; k < n; k++) times[k] = times[lastIdx] + gap * (k - lastIdx)
  }
  // 保证单调递增，避免逐字高亮倒退
  for (let k = 1; k < n; k++) if (times[k] <= times[k - 1]) times[k] = times[k - 1] + 0.01

  let s = 0
  return chars.map((text) => {
    if (!isSyllable(text)) return { text, time: s >= 0 ? times[Math.max(0, s - 1)] : relStart }
    const t = times[s++]
    return { text, time: t }
  })
}

/** 从歌词行 + 音频构造逐字时间轴（绝对歌曲秒数） */
export function buildWordTimings({ rows = [], onsets = [], start = 0, duration = 8, enhanced = false }) {
  const relEnd = Math.max(0.2, duration)
  return rows.map((row, index) => {
    const rel = row.time - start
    const next = index + 1 < rows.length ? rows[index + 1].time - start : relEnd
    const lineEnd = next > rel ? Math.min(relEnd, next) : relEnd
    if (enhanced && Array.isArray(row.chars) && row.chars.length) {
      return {
        text: row.text,
        chars: row.chars.map((c) => ({ text: c.text, time: c.time })),
        time: row.time,
      }
    }
    const aligned = alignLineChars(row, onsets, Math.max(0, rel), Math.max(0, lineEnd))
    return {
      text: row.text,
      chars: aligned.map((c) => ({ text: c.text, time: start + c.time })),
      time: row.time,
    }
  })
}

// 精简版中英情绪词表（效价 valence / 唤醒度 arousal / 权重），词条取自 NeriPlayer 的 LyricMoodLexicon
const MOOD_LEXICON = {
  romantic: [0.78, 0.48, ['浪漫', '爱上你', '我爱你', '喜欢你', '心动', '拥抱', '亲吻', '牵手', '相爱', '心动', '深情', '柔情', '依偎', '甜言蜜语', '爱着你', 'love you', 'in love', 'hold me']],
  sweet: [0.84, 0.42, ['甜蜜', '甜甜', '甜美', '可爱', '宝贝', '羞涩', '害羞', '脸红', '撒娇', '小鹿乱撞', '心跳加速', '初恋', '微笑', '甜蜜', 'sweet', 'cute']],
  happy: [0.88, 0.68, ['开心', '快乐', '高兴', '幸福', '欢笑', '笑容', '喜悦', '欢喜', '欢快', '笑声', 'happy', 'smile', 'joy']],
  energetic: [0.72, 0.88, ['跳舞', '起舞', '奔跑', '跳跃', '动感', '活力', '出发', '摇摆', '飞奔', '跳起来', '尽情', 'dance', 'jump', 'shake']],
  euphoric: [0.82, 0.95, ['狂欢', '尖叫', '沸腾', '派对', '嗨起来', '兴奋', '狂热', 'party', 'go wild', 'hands up']],
  passionate: [0.66, 0.86, ['勇气', '热情', '奋斗', '拼搏', '燃烧', '热血', '勇敢', '不放弃', '逆风', '斗志', '激昂', '激情', 'never give up']],
  confident: [0.74, 0.76, ['自信', '胜利', '骄傲', '自豪', '无敌', '王者', '巅峰', '无所畏惧', '我相信自己', 'i can']],
  healing: [0.68, 0.3, ['温暖', '治愈', '陪伴', '安慰', '温柔', '别怕', '别哭', '安心', '守护', '阳光', '会好的', 'heal', 'warm']],
  relaxed: [0.66, 0.26, ['轻松', '悠闲', '放松', '惬意', '微风', '午后', '散步', '自由自在', '慵懒', 'take it easy', 'laid back']],
  calm: [0.56, 0.16, ['宁静', '平静', '安静', '安宁', '恬静', '静谧', '心安', '平和', 'calm', 'quiet']],
  dreamy: [0.6, 0.24, ['梦幻', '星空', '星光', '月光', '梦境', '幻想', '云端', '银河', '如梦', 'dream', 'starlight']],
  longing: [0.3, 0.34, ['想念', '思念', '想你', '回忆', '怀念', '难忘', '牵挂', '眷恋', '从前', '那年', 'miss you', 'memory']],
  lonely: [0.2, 0.24, ['孤独', '孤单', '寂寞', '落寞', '孤寂', '无人', '只剩下我', 'alone', 'lonely']],
  sad: [0.16, 0.28, ['难过', '悲伤', '伤心', '眼泪', '流泪', '哭泣', '遗憾', '心酸', '伤感', '痛哭', 'sad', 'tears', 'cry']],
  heartbroken: [0.12, 0.36, ['心碎', '分开', '失去', '伤痕', '绝情', '不再爱', '心如刀绞', 'broken', 'goodbye']],
}

const MOOD_PALETTE = {
  romantic: ['浪漫', '#ff9ebb', '#ffd6e0', 0.9, 1.0],
  sweet: ['甜蜜', '#ffc48c', '#ffe2bd', 0.85, 1.0],
  happy: ['欢快', '#ffd166', '#fff0b3', 1.0, 1.15],
  energetic: ['活力', '#ff9a5b', '#ffd19c', 1.15, 1.35],
  euphoric: ['热烈', '#ff6b6b', '#ffc19e', 1.25, 1.45],
  passionate: ['激昂', '#ff7b54', '#ffbf9c', 1.2, 1.35],
  confident: ['自信', '#ffb347', '#ffe0a3', 1.1, 1.25],
  healing: ['治愈', '#8fd9c4', '#d5f5e8', 0.75, 0.85],
  relaxed: ['惬意', '#a6d8ea', '#dcf3fa', 0.7, 0.82],
  calm: ['平静', '#9bb8e8', '#d9e6ff', 0.6, 0.72],
  dreamy: ['梦幻', '#b9a6ff', '#e4dbff', 0.85, 0.85],
  longing: ['怀念', '#8faee8', '#d2e0ff', 0.7, 0.82],
  lonely: ['孤寂', '#7d93c9', '#c5d2f0', 0.6, 0.75],
  sad: ['忧伤', '#7e9fd4', '#c9d9f5', 0.65, 0.78],
  heartbroken: ['心碎', '#8b7fc4', '#cfc6f0', 0.7, 0.8],
  neutral: ['中性', '#f0f4ff', '#ffffff', 0.8, 1.0],
}

/** 结合歌词词义与声学线索识别主导情绪，输出卡片配色与律动参数 */
export function classifyMood({ text = '', features = null } = {}) {
  const evidence = []
  const lower = String(text || '').toLowerCase()
  for (const [key, [valence, arousal, phrases]] of Object.entries(MOOD_LEXICON)) {
    let hits = 0
    for (const phrase of phrases) {
      if (lower.includes(phrase.toLowerCase())) hits += phrase.length > 2 ? 1.4 : 1
    }
    if (hits) evidence.push({ key, valence, arousal, weight: Math.min(3.5, hits) })
  }
  const totalWeight = evidence.reduce((sum, item) => sum + item.weight, 0)
  const lyricValence = totalWeight
    ? evidence.reduce((sum, item) => sum + item.valence * item.weight, 0) / totalWeight
    : 0.5
  const lyricArousal = totalWeight
    ? evidence.reduce((sum, item) => sum + item.arousal * item.weight, 0) / totalWeight
    : 0.5

  const bright = features?.bright || 0.35
  const density = features?.onsetDensity || 1.5
  const spanDb = features?.spanDb || 12
  const acousticArousal = Math.min(1, Math.max(0,
    0.42 + 0.11 * density + 0.18 * (bright - 0.3) + 0.008 * (spanDb - 12)
  ))
  const acousticValence = Math.min(1, Math.max(0, 0.5 + 0.22 * (bright - 0.3)))
  const valence = totalWeight ? 0.65 * lyricValence + 0.35 * acousticValence : acousticValence
  const arousal = totalWeight ? 0.65 * lyricArousal + 0.35 * acousticArousal : acousticArousal

  // 效价 × 唤醒度平面取最近情绪，歌词证据加成
  let best = null
  for (const [key, [v, a]] of Object.entries(MOOD_LEXICON)) {
    const dv = (valence - v) / 0.28
    const da = (arousal - a) / 0.28
    const boost = evidence.find((item) => item.key === key)?.weight || 0
    const score = Math.exp(-0.5 * (dv * dv + da * da)) * (1 + 0.55 * boost)
    if (!best || score > best.score) best = { key, score }
  }
  const key = best && best.score > 0.18 ? best.key : 'neutral'
  const [label, accent, accent2, glow, tempo] = MOOD_PALETTE[key]
  return { key, label, accent, accent2, glow, tempo, valence, arousal, evidence: totalWeight }
}
