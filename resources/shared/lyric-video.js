// Deterministic frame driver for standalone lyric-card videos (no CSS transitions).
(() => {
  window.qqmCardVideo = opts => {
    const lines = Array.isArray(opts.lines) ? opts.lines : []
    const start = Number(opts.start) || 0
    const end = Number(opts.end) || start + 1
    const total = Number(opts.total) || Math.max(end, 1)
    const duration = Math.max(0.1, Number(opts.duration) || 1)
    const fps = Number(opts.fps) || 20
    const nodes = [...document.querySelectorAll('.lyric-column p')]
    const pageEl = document.querySelector('.page') || document.body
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
      .deck .art { rotate:var(--qqm-spin, 0deg); }
      .deck .vinyl { --groove:var(--qqm-groove, 12deg); }
      .qm-sleeve[data-media="cd"] .qm-record { rotate:var(--qqm-spin, 0deg); }
      .qm-sleeve[data-media="cd"] .qm-sticker:after { rotate:calc(-1 * var(--qqm-spin, 0deg)); }
      .qm-sleeve[data-media="cassette"] .qm-record:before,
      .qm-sleeve[data-media="cassette"] .qm-record:after { rotate:var(--qqm-spin, 0deg); }
      .track i { transition:none!important; box-shadow:0 0 12px var(--accent); }
      .flow { transform-origin:center; transition:none!important; }
      .controls .play { transform-origin:center; transition:none!important; }
    `
    document.head.append(style)
    nodes.forEach((node, i) => {
      node.dataset.qqmText = (lines[i] && lines[i].text) || node.textContent || ''
      node.classList.remove('qm-past', 'qm-active')
      node.style.removeProperty('--qqm-fill')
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
    const arm = document.querySelector('.deck .arm > g')
    const flow = document.querySelector('.flow')
    const play = document.querySelector('.controls .play')

    window.qqmCardVideoFrame = frame => {
      const t = Math.min(duration, Math.max(0, Number(frame) / fps))
      const u = Math.min(1, Math.max(0, t / duration))
      const song = start + (end - start) * u
      const ratio = total > 0 ? Math.min(1, Math.max(0, song / total)) : u
      if (trackFill) trackFill.style.width = (ratio * 100).toFixed(2) + '%'
      if (times[0]) times[0].textContent = fmt(song)

      let active = -1
      const count = Math.min(nodes.length, lines.length)
      for (let i = 0; i < count; i++) {
        if (timesFor(i) <= song + 1e-3) active = i
      }
      nodes.forEach((node, i) => {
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

      const spin = t * 165
      pageEl.style.setProperty('--qqm-spin', spin.toFixed(2) + 'deg')
      pageEl.style.setProperty('--qqm-groove', (12 + t * 90).toFixed(2) + 'deg')
      if (arm) arm.setAttribute('transform', `rotate(${(13 + 1.3 * Math.sin(t * 2.1)).toFixed(2)} 279 49)`)
      if (flow) {
        flow.style.transform = `translate3d(${(Math.sin(t * 0.4) * 2.2).toFixed(2)}%, ${(Math.cos(t * 0.31) * 1.6).toFixed(2)}%, 0) scale(1.04)`
      }
      if (play) play.style.transform = `scale(${(1 + 0.045 * Math.sin(t * 3.2)).toFixed(3)})`
    }
    window.qqmCardVideoFrame(0)
    return {frames: Math.max(1, Math.round(duration * fps)), fps, duration}
  }
})()
