// Deterministic frame driver for standalone lyric-card videos (no CSS transitions).
// Opening/playing deck motion follows resources/shared/media-motion.js; transport state
// and equalizer rhythm take inspiration from NeriPlayer's playing bars and morphing button.
(() => {
  window.qqmCardVideo = opts => {
    const lines = Array.isArray(opts.lines) ? opts.lines : []
    const start = Number(opts.start) || 0
    const end = Number(opts.end) || start + 1
    const total = Number(opts.total) || Math.max(end, 1)
    const duration = Math.max(0.1, Number(opts.duration) || 1)
    const fps = Number(opts.fps) || 20
    const introFrames = Math.min(16, Math.max(8, Math.round(0.8 * fps)))
    const introDuration = introFrames / fps
    const mood = opts.mood && typeof opts.mood === 'object' ? opts.mood : {}
    const glow = Number(mood.glow) || 0.8
    const tempo = Number(mood.tempo) || 1
    const nodes = [...document.querySelectorAll('.lyric-column p')]
    const pageEl = document.querySelector('.page') || document.body
    if (mood.accent) pageEl.style.setProperty('--accent', mood.accent)
    if (mood.accent2) pageEl.style.setProperty('--accent2', mood.accent2)
    const style = document.createElement('style')
    style.textContent = `
      .lyric-column p { position:relative; color:rgba(255,255,255,.34)!important;
        transform:scale(.985); transform-origin:center; transition:none!important;
        will-change:transform,color; }
      .lyric-column p.credit { color:rgba(255,255,255,.38)!important; }
      .lyric-column p.qm-past { color:rgba(255,255,255,.60)!important; }
      .lyric-column p.qm-active { color:transparent!important; transform:scale(1.045);
        z-index:1; filter:drop-shadow(0 0 10px rgba(255,255,255,.16)); }
      .lyric-column p.qm-active::after {
        content:attr(data-qqm-text); position:absolute; left:0; top:0; width:100%; height:100%;
        white-space:pre-wrap; overflow-wrap:anywhere; text-align:center; pointer-events:none;
        color:transparent; background:linear-gradient(90deg, var(--accent) 0%,
          #ffffff var(--qqm-fill, 0%), rgba(255,255,255,.30) calc(var(--qqm-fill, 0%) + 1%));
        -webkit-background-clip:text; background-clip:text; -webkit-text-fill-color:transparent;
      }
      .lyric-column p.qm-worded.qm-active { color:rgba(255,255,255,.92)!important; transform:scale(1.045); }
      .lyric-column p.qm-worded.qm-active::after { content:none!important; }
      .qm-word { display:inline; color:rgba(255,255,255,.34); transition:none!important; }
      .qm-word.qm-sung { color:rgba(255,255,255,.82); }
      .qm-word.qm-now { color:var(--accent)!important; font-weight:700;
        text-shadow:0 0 12px var(--accent), 0 0 4px #fff8; }
      .track i { transition:none!important; box-shadow:0 0 12px var(--accent); }
      .flow { transform-origin:center; transition:none!important; }
      .flow::after { content:""; position:absolute; inset:0; pointer-events:none;
        background:radial-gradient(ellipse at 50% 30%, ${mood.accent || 'var(--accent)'}38, transparent 72%);
        opacity:${Math.min(1.2, glow).toFixed(2)}; }
      .controls .play { transform-origin:center; transition:none!important; border-radius:34%!important; }
      header em svg { overflow:visible; }
    `
    document.head.append(style)
    nodes.forEach((node, i) => {
      node.dataset.qqmText = (lines[i] && lines[i].text) || node.textContent || ''
      node.classList.remove('qm-past', 'qm-active', 'qm-worded')
      node.style.removeProperty('--qqm-fill')
    })

    // Match per-character timestamps to rendered lyric lines by their visible text.
    const keyOf = (s) => String(s || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
    const wordByKey = new Map()
    for (const row of Array.isArray(opts.words) ? opts.words : []) {
      const key = keyOf(row.text)
      if (key && Array.isArray(row.chars) && row.chars.length && !wordByKey.has(key)) {
        wordByKey.set(key, row.chars)
      }
    }
    const wordNodes = nodes.map((node, i) => {
      const text = (lines[i] && lines[i].text) || node.textContent || ''
      const chars = wordByKey.get(keyOf(text))
      if (!chars || !chars.length) return null
      node.textContent = ''
      node.classList.add('qm-worded')
      const spans = []
      for (const char of chars) {
        const span = document.createElement('span')
        span.className = 'qm-word'
        span.textContent = char.text
        node.append(span)
        spans.push(span)
      }
      return { node, spans, times: chars.map((c) => Number(c.time) || 0) }
    })

    const trackFill = document.querySelector('.track > i') || document.querySelector('.track i')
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
    // Header equalizer bars: staggered ~200ms bounce like NeriPlayer's PlayingBarsMotion.
    const eq = document.querySelector('header em svg')
    const bars = []
    if (eq) {
      eq.innerHTML = Array.from({ length: 5 }, (_, i) =>
        `<line x1="${2 + i * 6}" y1="8" x2="${2 + i * 6}" y2="16"/>`
      ).join('')
      bars.push(...eq.querySelectorAll('line'))
    }
    const flow = document.querySelector('.flow')
    const arm = document.querySelector('.deck .arm > g')
    const paintIntro = typeof window.qqmPaintIntro === 'function' ? window.qqmPaintIntro : null
    const motionRoot = window.qqmMotionRoot || pageEl

    window.qqmCardVideoFrame = frame => {
      const t = Math.min(duration, Math.max(0, Number(frame) / fps))
      const u = Math.min(1, Math.max(0, t / duration))
      // 1:1 real-time playback: video seconds == song seconds, so audio and lyrics stay in sync.
      const song = start + (end - start) * u
      const ratio = total > 0 ? Math.min(1, Math.max(0, song / total)) : u
      if (trackFill) {
        trackFill.style.width = (ratio * 100).toFixed(2) + '%'
        trackFill.style.boxShadow = `0 0 ${(10 * glow + 5 * Math.abs(Math.sin(t * 5))).toFixed(1)}px var(--accent)`
      }
      if (times[0]) times[0].textContent = fmt(song)

      let active = -1
      const count = Math.min(nodes.length, lines.length)
      for (let i = 0; i < count; i++) {
        if (timesFor(i) <= song + 1e-3) active = i
      }
      nodes.forEach((node, i) => {
        const worded = wordNodes[i]
        if (worded) {
          const isActive = i === active
          let current = -1
          if (isActive) {
            for (let k = 0; k < worded.times.length; k++) {
              if (worded.times[k] <= song + 1e-3) current = k
            }
          }
          node.classList.toggle('qm-active', isActive)
          node.classList.toggle('qm-past', i < active)
          worded.spans.forEach((span, k) => {
            span.classList.toggle('qm-sung', i < active || (isActive && k < current))
            span.classList.toggle('qm-now', isActive && k === current)
          })
          return
        }
        node.classList.toggle('qm-active', i === active)
        node.classList.toggle('qm-past', i < active)
        if (i !== active) {
          node.style.removeProperty('--qqm-fill')
          return
        }
        const from = timesFor(i)
        const next = i + 1 < count ? timesFor(i + 1) : end
        const span = Math.max(0.15, next - from)
        const fill = Math.min(1, Math.max(0, (song - from) / span))
        node.style.setProperty('--qqm-fill', (fill * 100).toFixed(2) + '%')
      })

      // Deck intro in the first 0.8s, then continuous playing motion at ~360 deg/s.
      if (paintIntro) {
        const introU = Math.min(1, t / introDuration)
        const motionT = introU < 1
          ? 0.02 + 0.979 * introU
          : 0.999 + (t - introDuration) * 0.47
        paintIntro(motionRoot, motionT)
      } else {
        pageEl.style.setProperty('--spin', (t * 360).toFixed(2) + 'deg')
        pageEl.style.setProperty('--groove', (12 + t * 140).toFixed(2) + 'deg')
      }
      const playing = t >= introDuration
      if (arm) {
        const park = Math.max(0, Math.min(1, (t / introDuration - 0.55) / 0.23))
        arm.setAttribute(
          'transform',
          `rotate(${(playing ? 13 + 1.6 * Math.sin(t * 6) : 13 - 19 * (1 - park)).toFixed(2)} 279 49)`
        )
      }
      if (flow) {
        flow.style.transform = `translate3d(${(Math.sin(t * 0.9 * tempo) * 2.4).toFixed(2)}%, ${(Math.cos(t * 0.7 * tempo) * 1.8).toFixed(2)}%, 0) scale(1.045)`
      }
      if (play) play.style.transform = `scale(${(1 + 0.055 * Math.sin(t * (playing ? 5.2 * tempo : 2.6))).toFixed(3)})`
      bars.forEach((bar, i) => {
        const phase = (t * 4.8 * tempo + i * 0.37) % 1
        const h = 4 + 16 * (0.5 - 0.5 * Math.cos(phase * Math.PI * 2))
        bar.setAttribute('y1', (12 - h / 2).toFixed(2))
        bar.setAttribute('y2', (12 + h / 2).toFixed(2))
      })
    }
    window.qqmCardVideoFrame(0)
    return { frames: Math.max(1, Math.round(duration * fps)), fps, duration }
  }
})()
