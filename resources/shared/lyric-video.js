// Deterministic frame driver for standalone lyric-card videos (no CSS transitions).
// Opening/playing deck motion follows resources/shared/media-motion.js; the mood-colored
// progress bar and chorus position markers follow NeriPlayer's progress-bar design.
(() => {
  const rgbOf = (hex) => {
    const h = String(hex || '').replace('#', '')
    const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.padEnd(6, '0').slice(0, 6)
    const n = parseInt(full, 16)
    return `${(n >> 16) & 255},${(n >> 8) & 255},${n & 255}`
  }
  // 音频分析在后台完成时用它原地刷新进度条/高潮带/情绪标签色，无需重跑 qqmCardVideo 或重烘焙其它图层
  window.qqmUpdateChorusAndChips = (opts = {}) => {
    const mood = opts.mood && typeof opts.mood === 'object' ? opts.mood : {}
    const accent = mood.accent || '#f0f4ff'
    const accent2 = mood.accent2 || accent
    const root = document.documentElement
    root.style.setProperty('--qqm-acc-rgb', rgbOf(accent))
    root.style.setProperty('--qqm-acc2-rgb', rgbOf(accent2))
    for (const chip of document.querySelectorAll('.mood-chip')) {
      const key = chip.dataset.mood || ''
      const chipDef = (Array.isArray(mood.chips) ? mood.chips : []).find((m) => m && m.key === key)
      chip.style.setProperty('--mood', (chipDef && chipDef.accent) || accent)
    }
    const track = document.querySelector('.track')
    if (!track) return
    track.querySelectorAll('.qm-hp').forEach((m) => m.remove())
    const start = Number(opts.start) || 0
    const total = Number(opts.total) || Math.max(Number(opts.end) || 1, 1)
    const chorus = Array.isArray(opts.chorus) && opts.chorus.length
      ? opts.chorus.map((hp) => ({
          start: Number(hp && (hp.start ?? hp.peak)),
          end: Number(hp && (hp.end ?? hp.peak)),
          strength: Number(hp && hp.strength) || 0.5,
        }))
      : (Array.isArray(opts.highPoints) ? opts.highPoints : []).map((hp) => ({
          start: start + Number(hp && (hp.start ?? hp.peak)),
          end: start + Number(hp && (hp.end ?? hp.peak)),
          strength: Number(hp && hp.strength) || 0.5,
        }))
    for (const hp of chorus) {
      if (!Number.isFinite(hp.start) || !Number.isFinite(hp.end) || total <= 0) continue
      const from = Math.min(100, Math.max(0, (hp.start / total) * 100))
      const to = Math.min(100, Math.max(0, (hp.end / total) * 100))
      const widthPct = Math.max(1.2, to - from)
      const mark = document.createElement('span')
      mark.className = 'qm-hp'
      mark.style.left = from.toFixed(2) + '%'
      mark.style.width = widthPct.toFixed(2) + '%'
      track.append(mark)
    }
  }
  window.qqmCardVideo = opts => {
    const lines = Array.isArray(opts.lines) ? opts.lines : []
    const start = Number(opts.start) || 0
    const end = Number(opts.end) || start + 1
    const total = Number(opts.total) || Math.max(end, 1)
    const duration = Math.max(0.1, Number(opts.duration) || 1)
    const fps = Number(opts.fps) || 20
    // CD 盒盖打开+出盘需要更从容的节奏；黑胶/磁带保持约 1.15s 开场
    const mediaStyle = document.querySelector('.qm-sleeve')?.getAttribute('data-media') || ''
    const introSeconds = mediaStyle === 'cd' ? 1.7 : 1.15
    const introFrames = Math.max(8, Math.round(introSeconds * fps))
    const introDuration = introFrames / fps
    const mood = opts.mood && typeof opts.mood === 'object' ? opts.mood : {}
    const tempo = Number(mood.tempo) || 1
    const accent = mood.accent || '#f0f4ff'
    const accent2 = mood.accent2 || accent
    // NeriPlayer PlayingBarsMotion 的 FastOutSlowIn（cubic-bezier .4,0,.2,1）往返曲线
    const fastOutSlowIn = (() => {
      const cx = (s) => 3 * (1 - s) * (1 - s) * s * 0.4 + 3 * (1 - s) * s * s * 0.2 + s * s * s
      const cy = (s) => 3 * (1 - s) * s * s + s * s * s
      return (x) => {
        const v = Math.min(1, Math.max(0, x))
        let s = v
        for (let i = 0; i < 5; i++) {
          const d = 3 * (1 - s) * (1 - s) * 0.4 + 6 * (1 - s) * s * (0.2 - 0.4) + 3 * s * s * 0.8
          if (Math.abs(d) < 1e-6) break
          s = Math.min(1, Math.max(0, s - (cx(s) - v) / d))
        }
        return cy(s)
      }
    })()
    // 唱臂落针的机械缓出（zip tonearm.css cubic-bezier .24,.9,.3,1 的近似）
    const easeOut = (x) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3)
    const nodes = [...document.querySelectorAll('.lyric-column p')]
    const pageEl = document.querySelector('.page') || document.body
    const style = document.createElement('style')
    style.textContent = `
      .lyric-column p { position:relative; color:rgba(255,255,255,.30)!important;
        transform:scale(1); transform-origin:center; transition:none!important; }
      .lyric-column p.credit { color:rgba(255,255,255,.34)!important; }
      .lyric-column p.qm-past { color:rgba(255,255,255,.55)!important; }
      .lyric-column p.qm-active { color:transparent!important; z-index:1; }
      .lyric-column p.qm-active.qm-plain::after {
        content:attr(data-qqm-text); position:absolute; left:0; top:0; width:100%; height:100%;
        white-space:pre-wrap; overflow-wrap:anywhere; text-align:center; pointer-events:none;
        color:transparent; background:linear-gradient(90deg, #ffffff 0%,
          rgba(255,255,255,1) var(--qqm-fill, 0%), rgba(255,255,255,.30) calc(var(--qqm-fill, 0%) + 1%));
        -webkit-background-clip:text; background-clip:text; -webkit-text-fill-color:transparent;
      }
      .lyric-column p.qm-worded, .lyric-column p.qm-worded.qm-past { color:transparent!important; }
      .qm-word { display:inline; white-space:pre-wrap; color:rgba(255,255,255,.30);
        transition:none!important; }
      .lyric-column p .tr { display:block; font:400 14px/1.45 "Microsoft YaHei","QQM CJK",sans-serif;
        color:rgba(255,255,255,.42); opacity:1!important; -webkit-text-fill-color:rgba(255,255,255,.42);
        margin-top:3px; letter-spacing:.01em; }
      .lyric-column p:has(.tr) { margin-bottom:12px; }
      .lyric-column p.qm-active .tr, .lyric-column p.qm-past .tr { color:rgba(255,255,255,.56); -webkit-text-fill-color:rgba(255,255,255,.56); }
      /* 情绪只反映在进度条：填充色=心情，副歌/高潮段用情绪色高亮带标出；背景与其它 UI 不变 */
      .track { position:relative!important; overflow:visible!important; }
      .track > i { background:linear-gradient(90deg, rgba(var(--qqm-acc-rgb),1), rgba(var(--qqm-acc2-rgb),1))!important;
        transition:none!important; }
      .track > i:after { transition:none!important; transform-origin:center; }
      .qm-hp { position:absolute; top:50%; pointer-events:none; border-radius:999px;
        transform:translateY(-50%); transition:none!important; height:7px;
        background:linear-gradient(90deg, rgba(var(--qqm-acc-rgb),0) 0%, rgba(var(--qqm-acc-rgb),.85) 14%,
          rgba(var(--qqm-acc2-rgb),1) 50%, rgba(var(--qqm-acc-rgb),.85) 86%, rgba(var(--qqm-acc-rgb),0) 100%);
        box-shadow:0 0 10px rgba(var(--qqm-acc-rgb),.45); }
    `
    document.head.append(style)
    nodes.forEach((node, i) => {
      node.dataset.qqmText = (lines[i] && lines[i].text) || node.textContent || ''
      node.classList.remove('qm-past', 'qm-active', 'qm-worded', 'qm-plain')
      node.style.removeProperty('--qqm-fill')
      node.style.transform = 'scale(1)'
    })

    // Match per-character timestamps to rendered lyric lines by their visible text.
    const keyOf = (s) => String(s || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
    const wordRows = new Map()
    for (const row of Array.isArray(opts.words) ? opts.words : []) {
      const key = keyOf(row.text)
      if (key && Array.isArray(row.chars) && row.chars.length) {
        if (!wordRows.has(key)) wordRows.set(key, [])
        // QRC 官方逐字时间没有 confidence 字段，按 1 处理；声学兜底低置信度行退化为整行高亮
        const confidence = row.confidence == null ? 1 : Number(row.confidence) || 0
        wordRows.get(key).push({ time: Number(row.time) || 0, end: Number(row.end) || 0, chars: row.chars, confidence })
      }
    }
    const wordNodes = nodes.map((node, i) => {
      const text = (lines[i] && lines[i].text) || node.textContent || ''
      const candidates = wordRows.get(keyOf(text))
      const lineTime = Number(lines[i] && lines[i].time) || 0
      const lineEnd = Math.max(
        lineTime + 0.2,
        Number(lines[i] && lines[i].end) || 0,
        i + 1 < lines.length ? Number(lines[i + 1] && lines[i + 1].time) || 0 : end
      )
      // 同一句歌词可能在副歌重复出现：按行时间选最近的一组逐字时间戳
      const row = candidates && candidates.length
        ? candidates.reduce((best, item) => (Math.abs(item.time - lineTime) < Math.abs(best.time - lineTime) ? item : best))
        : null
      // 声学对齐置信度低时不用逐字点亮，避免错位比整行更刺眼（NeriPlayer 行级回退）
      let chars = row && row.confidence >= 0.55 ? row.chars : null
      if (chars && keyOf(chars.map((c) => c.text).join('')) !== keyOf(text)) chars = null
      if (!chars || !chars.length) {
        node.classList.add('qm-plain')
        return null
      }
      const tr = node.querySelector('.tr')
      node.textContent = ''
      if (tr) node.append(tr)
      node.classList.add('qm-worded')
      const spans = []
      const times = []
      const ends = []
      for (let k = 0; k < chars.length; k++) {
        const char = chars[k]
        const span = document.createElement('span')
        span.className = 'qm-word'
        span.textContent = char.text
        if (tr) node.insertBefore(span, tr)
        else node.append(span)
        spans.push(span)
        const at = Number(char.time) || lineTime
        const nextAt = k + 1 < chars.length ? Number(chars[k + 1].time) : NaN
        const until = Number(char.end) || (Number.isFinite(nextAt) && nextAt > at ? nextAt : Math.min(lineEnd, at + 0.3))
        times.push(at)
        ends.push(Math.max(at + 0.02, until))
      }
      return { node, spans, times, ends, colors: [] }
    })

    const track = document.querySelector('.track')
    const trackFill = document.querySelector('.track > i') || document.querySelector('.track i')
    if (track) { track.style.position = 'relative'; track.style.overflow = 'visible' }
    window.qqmUpdateChorusAndChips(opts)
    const times = [...document.querySelectorAll('.times span')]
    const fmt = value => {
      const sec = Math.max(0, Math.floor(value + 1e-6))
      return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
    }
    if (times[1] && total > 0) times[1].textContent = fmt(total)
    const timesFor = i => {
      const own = Number(lines[i] && lines[i].time)
      if (Number.isFinite(own)) return own
      return start + ((end - start) * i) / Math.max(1, lines.length || nodes.length)
    }

    // Playing state transport button: pause glyph inside a squircle (NeriPlayer morphs 50% -> 34%).
    const play = document.querySelector('.controls .play')
    if (play) {
      play.innerHTML =
        '<rect x="7" y="4" width="3.6" height="16" rx="1.2"/>' +
        '<rect x="13.4" y="4" width="3.6" height="16" rx="1.2"/>'
    }
    // Header equalizer bars: NeriPlayer PlayingBarsMotion 的 5 柱往返 tween（各柱错相、不同周期）
    const eq = document.querySelector('header em svg')
    const bars = []
    if (eq) {
      eq.innerHTML = Array.from({ length: 5 }, (_, i) =>
        `<line x1="${2 + i * 6}" y1="8" x2="${2 + i * 6}" y2="16"/>`
      ).join('')
      bars.push(...eq.querySelectorAll('line'))
    }
    // Mood chip glyph bars: animate the 5-bar silhouette using the detected mood shape.
    const moodChips = [...document.querySelectorAll('.mood-chip')].map((chip, index) => {
      const key = chip.dataset.mood || ''
      const def = (Array.isArray(mood.moods) ? mood.moods : []).find((m) => m.key === key) ||
        (Array.isArray(mood.chips) ? mood.chips : []).find((m) => m.key === key)
      const shape = def && Array.isArray(def.bars) ? def.bars : null
      return { chip, index, lines: [...chip.querySelectorAll('line')], shape }
    })
    const barSpecs = [
      { min: 5, max: 17, half: 0.34, delay: 0.00 },
      { min: 4, max: 19, half: 0.27, delay: 0.11 },
      { min: 6, max: 16, half: 0.39, delay: 0.05 },
      { min: 4, max: 18, half: 0.30, delay: 0.19 },
      { min: 5, max: 15, half: 0.36, delay: 0.08 },
    ]
    const trackThumb = document.querySelector('.track i:after')
    const flow = document.querySelector('.flow')
    const arm = document.querySelector('.deck .arm > g')
    const paintIntro = typeof window.qqmPaintIntro === 'function' ? window.qqmPaintIntro : null
    const motionRoot = window.qqmMotionRoot || pageEl

    let active = -2
    let lastSong = -1
    let lastClock = ''
    const applyActiveClasses = next => {
      nodes.forEach((node, i) => {
        node.classList.toggle('qm-active', i === next)
        node.classList.toggle('qm-past', i < next)
        node.style.transform = 'scale(1)'
        const worded = wordNodes[i]
        if (worded) {
          const color = i < next ? 'rgba(255,255,255,.62)' : 'rgba(255,255,255,.30)'
          for (let k = 0; k < worded.spans.length; k++) {
            if (worded.colors[k] !== color) {
              worded.colors[k] = color
              worded.spans[k].style.color = color
            }
          }
        } else if (i !== next) {
          node.style.removeProperty('--qqm-fill')
        }
      })
    }

    window.qqmCardVideoFrame = frame => {
      const t = Math.min(duration, Math.max(0, Number(frame) / fps))
      const u = Math.min(1, Math.max(0, t / duration))
      // 1:1 real-time playback: video seconds == song seconds, so audio and lyrics stay in sync.
      const song = start + (end - start) * u
      const ratio = total > 0 ? Math.min(1, Math.max(0, song / total)) : u
      if (trackFill) trackFill.style.width = (ratio * 100).toFixed(2) + '%'
      // 进度条末端圆点随节拍轻微呼吸（外观不变，只加生命感）
      if (trackThumb) {
        const settle = fastOutSlowIn(Math.min(1, Math.max(0, (t - introDuration) / 0.35)))
        const pulse = 1 + 0.12 * settle * Math.sin(t * 4.6 * tempo)
        trackThumb.style.transform = `scale(${pulse.toFixed(3)})`
      }
      if (times[0]) {
        const clock = fmt(song)
        if (clock !== lastClock) {
          lastClock = clock
          times[0].textContent = clock
        }
      }

      const count = Math.min(nodes.length, lines.length)
      let next = -1
      for (let i = 0; i < count; i++) {
        if (timesFor(i) <= song + 0.02) next = i
      }
      if (next !== active) {
        applyActiveClasses(next)
        active = next
      }
      if (active >= 0 && active < count) {
        const node = nodes[active]
        const worded = wordNodes[active]
        const from = timesFor(active)
        const since = Math.max(0, song - from)
        const ease = Math.min(1, since / 0.3)
        node.style.transform = `scale(${(1 + 0.032 * (ease * ease * (3 - 2 * ease))).toFixed(4)})`
        if (worded) {
          for (let k = 0; k < worded.spans.length; k++) {
            const at = worded.times[k]
            const until = worded.ends[k]
            let fill = 0
            if (song >= until) fill = 1
            else if (song > at) fill = Math.min(1, Math.max(0, (song - at) / Math.max(0.02, until - at)))
            const color = `rgba(255,255,255,${(0.30 + 0.62 * fill).toFixed(3)})`
            if (worded.colors[k] !== color) {
              worded.colors[k] = color
              worded.spans[k].style.color = color
            }
          }
        } else {
          const nextAt = active + 1 < count ? timesFor(active + 1) : end
          const span = Math.max(0.15, nextAt - from)
          const fill = Math.min(1, Math.max(0, (song - from) / span))
          node.style.setProperty('--qqm-fill', (fill * 100).toFixed(2) + '%')
        }
      }
      lastSong = song

      // Deck intro in the first 0.8s, then continuous playing motion at ~0.55 rev/s (33⅓ rpm).
      if (paintIntro) {
        const introU = Math.min(1, t / introDuration)
        const motionT = introU < 1
          ? 0.02 + 0.979 * introU
          : 0.999 + (t - introDuration) * 0.26
        paintIntro(motionRoot, motionT)
      } else {
        pageEl.style.setProperty('--spin', (t * 360).toFixed(2) + 'deg')
        pageEl.style.setProperty('--groove', (12 + t * 140).toFixed(2) + 'deg')
      }
      const playing = t >= introDuration
      if (arm) {
        // 落针用机械缓出到位；播放后叠加极慢的连续走针内移与细微律动，分离状态角与走针角
        const park = Math.max(0, Math.min(1, (t / introDuration - 0.55) / 0.23))
        const dropAngle = 13 - 19 * (1 - easeOut(park))
        const settle = fastOutSlowIn(Math.min(1, Math.max(0, (t - introDuration) / 0.35)))
        const tracking = settle * (0.9 * u + 0.35 * Math.sin(t * 4.6 * tempo))
        arm.setAttribute(
          'transform',
          `rotate(${(playing ? 13 + tracking : dropAngle).toFixed(2)} 279 49)`
        )
      }
      if (flow) {
        flow.style.transform = `translate3d(${(Math.sin(t * 0.9 * tempo) * 2.2).toFixed(2)}%, ${(Math.cos(t * 0.7 * tempo) * 1.6).toFixed(2)}%, 0) scale(1.05)`
      }
      if (play) {
        // 入场后缓入律动，播放键呼吸与进度条圆点同相
        const settle = fastOutSlowIn(Math.min(1, Math.max(0, (t - introDuration) / 0.35)))
        play.style.transform = `scale(${(1 + 0.028 * settle * Math.sin(t * 4.6 * tempo)).toFixed(3)})`
      }
      bars.forEach((bar, i) => {
        const spec = barSpecs[i % barSpecs.length]
        const cycle = spec.half * 2
        const p = ((t * tempo - spec.delay) % cycle + cycle) % cycle
        // 往返 tween：前半程升、后半程落，FastOutSlowIn 曲线
        const wave = fastOutSlowIn(p < spec.half ? p / spec.half : (cycle - p) / spec.half)
        const h = spec.min + (spec.max - spec.min) * wave
        bar.setAttribute('y1', (12 - h / 2).toFixed(2))
        bar.setAttribute('y2', (12 + h / 2).toFixed(2))
      })
      for (const item of moodChips) {
        if (!item.lines.length) continue
        const shape = item.shape || [0.4, 0.8, 1, 0.75, 0.35]
        item.lines.forEach((line, i) => {
          const base = Number(shape[i]) || 0.5
          const pulse = 0.82 + 0.18 * Math.sin(t * 4.2 * tempo + i * 0.9 + item.index * 1.3)
          const half = 4.8 * base * pulse
          line.setAttribute('y1', (6 - half).toFixed(2))
          line.setAttribute('y2', (6 + half).toFixed(2))
        })
      }
    }
    window.qqmCardVideoFrame(0)
    return { frames: Math.max(1, Math.round(duration * fps)), fps, duration }
  }
})()
