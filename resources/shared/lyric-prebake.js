/**
 * 歌词播放器视频的一次性预烘焙（跨 Yunzai / Karin / NoneBot / AstrBot 共用）。
 *
 * 宿主流程：
 *   1. 页面已注入 media-motion.js、lyric-video.js，并已调用 window.qqmCardVideo(timeline)。
 *   2. 宿主暴露同步/异步写文件函数 window.qqmSaveAsset(name, base64)。
 *   3. 调用 window.qqmPrebakeBegin(opts) 取得第一阶段 DOM 截图任务列表。
 *      宿主对每个任务：
 *        a. 调用 window.qqmPrebakePrepareJob(id) -> { clip, needViewport }
 *        b. 设置 Emulation.setDeviceMetricsOverride 为 needViewport、透明背景
 *        c. 调用 window.qqmPrebakeFlush()（等两帧提交）
 *        d. Page.captureScreenshot({ format:'png', clip, captureBeyondViewport:false }) 保存为 assets/<file>
 *   4. 宿主把需要 canvas 二次加工的原始截图 base64 以 { fileName: base64 } 传给
 *      window.qqmPrebakePhase2(shotMap)，浏览器内 canvas 生成背景、状态图、活动行 alpha、
 *      2px 偶数对齐静态图，并返回完整 ffmpeg 合成 plan JSON。所有临时 DOM/样式随之清理。
 *
 * 只用浏览器原生 DOM/SVG/canvas，不依赖 Pillow/numpy/sharp。
 */
(() => {
  const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v))
  const evenFloor = (v) => (Math.floor(v) & ~1)
  const evenPos = (px, py) => {
    const x = Math.floor(px)
    const y = Math.floor(py)
    const ex = x & ~1
    const ey = y & ~1
    return [ex, ey, x - ex, y - ey]
  }
  const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) { const t = a % b; a = b; b = t } return a || 1 }

  // 与 lyric-video.js 完全一致的 cubic-bezier(.4,0,.2,1) 求解器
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

  const BASE = 'html,body{background:transparent!important}.page{background:transparent!important}' +
    '.page:before{display:none!important}.flow{display:none!important}'
  const HIDE_OUTSIDE_HERO = '.page > header, .page > .row, .page > .words, .page > footer{visibility:hidden!important}'
  const ONLY_MEDIA = BASE + HIDE_OUTSIDE_HERO +
    '.hero > :not(.deck):not(.qm-tape-shadow):not(.qm-sleeve){visibility:hidden!important}' +
    '.deck, .qm-tape-shadow, .hero > .qm-sleeve{visibility:visible!important}'

  const P = {
    opts: null, pageEl: null, W: 0, H: 0, prLeft: 0, prTop: 0,
    fps: 20, frames: 0, duration: 0, start: 0, end: 0, total: 0, tempo: 1,
    introSeconds: 1.15, introFrames: 23, introDuration: 1.15,
    mediaStyle: 'vinyl', jobs: [], jobMap: new Map(),
    sheetEl: null, sheetStyleId: 'qqm-pb-job-style',
    currentChunk: 0, currentFile: '', chunkMeta: {},
    lineGeom: [], runs: [], timesFor: [],
    lyricPlan: null, clockInfo: null, eqInfo: null, chInfo: null, playInfo: null,
    ev: {}, trackInfo: null, vinylInfo: null, cdInfo: null, casInfo: null,
  }

  function relRect(r) {
    return { x: r.left - P.prLeft, y: r.top - P.prTop, w: r.width, h: r.height }
  }

  function absClip(rel) {
    const pr = P.pageEl.getBoundingClientRect()
    P.prLeft = pr.left; P.prTop = pr.top
    return {
      x: pr.left + rel.x, y: pr.top + rel.y,
      width: rel.w, height: rel.h, scale: 1,
    }
  }

  function boxOfUnion(boxes, pad, maxW, maxH) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const b of boxes) {
      if (!b || b.w <= 0 || b.h <= 0) continue
      x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y)
      x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h)
    }
    if (!Number.isFinite(x0)) return { x: 0, y: 0, w: maxW, h: maxH }
    const x = Math.max(0, Math.floor(x0 - pad))
    const y = Math.max(0, Math.floor(y0 - pad))
    const xr = Math.min(maxW, Math.ceil(x1 + pad))
    const yr = Math.min(maxH, Math.ceil(y1 + pad))
    return { x, y, w: Math.max(2, xr - x), h: Math.max(2, yr - y) }
  }

  function outerMediaEl() {
    return document.querySelector('.qm-tape-shadow') ||
      document.querySelector('.hero > .qm-sleeve') ||
      document.querySelector('.deck')
  }

  function mediaUnionRect(frame) {
    window.qqmCardVideoFrame(frame)
    const outer = outerMediaEl()
    if (!outer) return null
    const pr = P.pageEl.getBoundingClientRect()
    P.prLeft = pr.left; P.prTop = pr.top
    const boxes = [relRect(outer.getBoundingClientRect())]
    outer.querySelectorAll('*').forEach((el) => {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') return
      const b = relRect(el.getBoundingClientRect())
      if (b.w > 0 && b.h > 0) boxes.push(b)
    })
    return boxOfUnion(boxes, 0, P.W, P.H)
  }

  function addJob(job) {
    P.jobs.push(job)
    P.jobMap.set(job.id, job)
  }

  // ---------------- DOM 精灵表构建器（均带 2px 外扩边直接截图） ----------------
  function makeSheetRoot(id, width, height) {
    const el = document.createElement('div')
    el.id = id
    el.dataset.sheetRoot = '1'
    el.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px;background:transparent;z-index:999999;pointer-events:none;overflow:hidden`
    document.body.append(el)
    P.sheetEl = el
    return el
  }

  function sheetJobCss(innerCss) {
    return `html,body{background:transparent!important;visibility:hidden!important}` +
      `.page,.page *{visibility:hidden!important}` +
      `[data-sheet-root],[data-sheet-root] *{visibility:visible!important}` + innerCss
  }

  // 大精灵表分批构建：每次只把一小段行放进 DOM，截图后立即释放，避免数百个克隆同时占内存。
  // 内存/核数充足的机器由调用方传 highMemory=true，恢复一次性整表构建，避免分批预烘焙的额外耗时。
  function sheetBatch(totalRows, rowsPerBatch) {
    const per = P.highMemory
      ? Math.max(1, totalRows)
      : Math.max(1, Math.min(totalRows, Math.round(rowsPerBatch) || 1))
    const count = Math.max(1, Math.ceil(totalRows / per))
    const index = Math.min(count - 1, Math.max(0, Math.round(Number(P.currentChunk) || 0)))
    const r0 = index * per
    const r1 = Math.min(totalRows, r0 + per)
    return { index, count, totalRows, rowsPerBatch: per, r0, r1 }
  }

  function registerChunkMeta(file, meta, totalRows, rowsPerBatch) {
    if (!file) return
    const per = Math.max(1, Math.min(totalRows, Math.round(rowsPerBatch) || 1))
    P.chunkMeta[file] = {
      cw: meta.cw, ch: meta.ch, cols: meta.cols, rows: totalRows,
      rowsPerBatch: per, chunks: Math.max(1, Math.ceil(totalRows / per)),
    }
  }

  function chunkFileName(file, index) {
    return `chunk_${String(index).padStart(2, '0')}__${file}`
  }

  function buildLyricSheet() {
    const pageEl = P.pageEl
    const lyricSize = getComputedStyle(pageEl).getPropertyValue('--lyric-size').trim() || '22px'
    const nodes = [...document.querySelectorAll('.lyric-column p')]
    const colCount = Math.max(1, [...document.querySelectorAll('.lyric-column')].length)
    // fastV2Fixed：静底与活动行统一用 1.0 倍字形几何，彻底消除「静底 1.0 倍 + 活动行 1.032 倍」
    // 两层错位造成的歌词重影，同时减少 1/3 的 sheet 克隆与截图面积
    const singleScale = !!P.opts?.fastV2Fixed
    const pad = 2, S = 1.032, plan = []
    for (let i = 0; i < nodes.length; i++) {
      const it = P.lineGeom[i]
      if (!it) continue
      const pushCell = (kind, scale, sx, sy, ws, hs) => {
        const ox = Math.floor(sx) - pad, oy = Math.floor(sy) - pad
        const cw = Math.ceil(sx + ws) + pad - ox, ch = Math.ceil(sy + hs) + pad - oy
        plan.push({
          li: i, kind, scale, ox, oy, cw, ch,
          Lx: it.x - ox, Ly: it.y - oy, cellX: 0, cellY: 0, colOf: 0,
        })
      }
      pushCell('main', 1, it.x, it.y, it.w, it.h)
      if (!singleScale) {
        const ws = it.w * S, hs = it.h * S
        pushCell('main', S, it.x + it.w / 2 - ws / 2, it.y + it.h / 2 - hs / 2, ws, hs)
      }
      if (it.hasTr) pushCell('tr', 1, it.x, it.y, it.w, it.h)
    }
    const nCols = Math.min(colCount + 1, Math.max(3, colCount * 2))
    const hs = new Array(nCols).fill(0), ws = new Array(nCols).fill(0), colIdx = []
    for (const cell of plan) {
      let c = 0
      for (let k = 1; k < nCols; k++) if (hs[k] < hs[c]) c = k
      cell.colOf = c
      cell.cellX = ws[c]
      cell.cellY = hs[c]
      hs[c] += cell.ch
      ws[c] = Math.max(ws[c], cell.cw)
    }
    const xs = []
    let a = 0
    for (let c = 0; c < nCols; c++) { xs.push(a); a += ws[c] }
    for (const cell of plan) cell.cellX = xs[cell.colOf]
    const sheetW = a, sheetH = Math.max(...hs)
    const sheet = makeSheetRoot('qqm-pb-lyric', sheetW, sheetH)
    sheet.style.setProperty('--lyric-size', lyricSize)
    const colWrappers = []
    for (let c = 0; c < nCols; c++) {
      const wrap = document.createElement('div')
      wrap.className = 'lyric-column'
      sheet.append(wrap)
      colWrappers.push(wrap)
    }
    const cellsMeta = []
    const mainScale1 = new Array(nodes.length)
    const mainScaleS = new Array(nodes.length)
    const trCells = new Array(nodes.length).fill(null)
    for (const cell of plan) {
      const it = P.lineGeom[cell.li]
      const clone = it.node.cloneNode(true)
      clone.classList.remove('qm-active', 'qm-past', 'qm-plain')
      clone.style.removeProperty('--qqm-fill')
      clone.classList.toggle('qqm-pb-tr', cell.kind === 'tr')
      clone.style.cssText += `;position:absolute;width:${it.w}px;left:${cell.cellX + cell.Lx}px;top:${cell.cellY + cell.Ly}px;transform:${cell.scale === 1 ? 'none' : `scale(${cell.scale})`};`
      clone.querySelectorAll('.qm-word').forEach((sp) => { sp.style.color = '' })
      colWrappers[cell.colOf].append(clone)
      const meta = { cellX: cell.cellX, cellY: cell.cellY, cw: cell.cw, ch: cell.ch, ox: cell.ox, oy: cell.oy }
      if (cell.kind === 'main' && cell.scale === 1) {
        mainScale1[cell.li] = meta
        if (singleScale) mainScaleS[cell.li] = meta
      } else if (cell.kind === 'main') mainScaleS[cell.li] = meta
      else trCells[cell.li] = meta
    }
    // 供 plan 记录的公共活动行画布参数
    const cellSList = mainScaleS.filter(Boolean)
    const OX0 = evenFloor(Math.min(...cellSList.map((c) => c.ox)))
    const MW = Math.max(...cellSList.map((c) => c.ox + c.cw)) - OX0
    const MH = Math.max(...cellSList.map((c) => c.ch)) + 2
    P.lyricPlan = {
      cellsByLine: mainScale1.map((c1, i) => ({ c1, cS: mainScaleS[i], tr: trCells[i] })),
      OX0, MW, MH,
    }
    return {
      css: sheetJobCss(`
        #qqm-pb-lyric .lyric-column{position:absolute;left:0;top:0;padding:0!important;border:0!important;text-align:center;min-width:0}
        #qqm-pb-lyric .lyric-column p{position:absolute;margin:0!important;overflow:visible!important;color:#fff!important;-webkit-text-fill-color:#fff!important;background:none!important;transform-origin:center center!important}
        #qqm-pb-lyric .lyric-column p::after{display:none!important}
        #qqm-pb-lyric .lyric-column p.qm-worded{color:transparent!important;-webkit-text-fill-color:transparent!important}
        #qqm-pb-lyric .lyric-column p.qm-worded .qm-word{color:#fff!important;-webkit-text-fill-color:#fff!important}
        #qqm-pb-lyric .lyric-column p .tr{display:none!important}
        #qqm-pb-lyric .lyric-column p.qqm-pb-tr, #qqm-pb-lyric .lyric-column p.qqm-pb-tr *{color:transparent!important;-webkit-text-fill-color:transparent!important}
        #qqm-pb-lyric .lyric-column p.qm-worded.qqm-pb-tr .qm-word, #qqm-pb-lyric .lyric-column p.qqm-pb-tr .qm-word{color:transparent!important;-webkit-text-fill-color:transparent!important}
        #qqm-pb-lyric .lyric-column p.qqm-pb-tr .tr{display:block!important;color:#fff!important;-webkit-text-fill-color:#fff!important;opacity:1!important}
      `),
      clip: { x: 0, y: 0, width: sheetW, height: sheetH, scale: 1 },
      needViewport: { width: Math.max(sheetW, P.W), height: Math.max(sheetH, P.H) },
    }
  }

  function buildClockSheet() {
    const times = document.querySelector('.times')
    const span = times.querySelector('span')
    const cs = getComputedStyle(span), cst = getComputedStyle(times)
    const pr = P.pageEl.getBoundingClientRect()
    const r = span.getBoundingClientRect()
    // 文本外扩 padX/padY 边距，避免居中/溢出读到相邻格
    const padX = 8, padY = 4
    const cellW0 = Math.ceil(r.width) + 2 * padX + 8, cellH0 = Math.ceil(r.height) + 2 * padY
    const root = makeSheetRoot('qqm-pb-clock', cellW0 * 16 + 4, cellH0 * 32 + 4)
    const fontCss = `font-family:${cs.fontFamily};font-size:${cs.fontSize};font-weight:${cs.fontWeight};font-style:${cs.fontStyle};font-stretch:${cs.fontStretch};font-variant-numeric:${cst.fontVariantNumeric};letter-spacing:${cs.letterSpacing};line-height:${cs.lineHeight};font-feature-settings:${cs.fontFeatureSettings}`
    // 先用真实 DOM 测出最宽文本的像素宽度，再固定格宽
    let textW = r.width, textH = r.height
    {
      const probe = document.createElement('div')
      probe.style.cssText = `position:absolute;left:0;top:0;visibility:hidden;white-space:nowrap;display:inline-block;${fontCss}`
      probe.textContent = '0:00'
      root.append(probe)
      const pw = probe.getBoundingClientRect().width, ph = probe.getBoundingClientRect().height
      textW = Math.max(textW, pw)
      textH = Math.max(textH, ph)
      probe.remove()
    }
    const cellW = Math.ceil(textW) + 2 * padX, cellH = Math.ceil(textH) + 2 * padY
    // 页面上目标文本左上角（含 r 的子像素偏移保留在 sp 的 left 里）
    const targetX = r.x - pr.left, targetY = r.y - pr.top
    const originX = targetX - padX, originY = targetY - padY
    const cols = 16
    const maxSec = Math.max(1, Math.ceil(Math.max(P.total, P.end, P.start)))
    const rows = Math.ceil((maxSec + 1) / cols)
    root.style.width = (cols * cellW + 4) + 'px'
    root.style.height = (rows * cellH + 4) + 'px'
    for (let s = 0; s <= maxSec; s++) {
      const cell = document.createElement('div')
      cell.style.cssText = `position:absolute;left:${2 + (s % cols) * cellW}px;top:${2 + Math.floor(s / cols) * cellH}px;width:${cellW}px;height:${cellH}px;overflow:hidden;text-align:left`
      const sp = document.createElement('span')
      sp.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
      sp.style.cssText = `position:absolute;left:${(targetX - originX).toFixed(3)}px;top:${(targetY - originY).toFixed(3)}px;display:block;white-space:nowrap;text-align:left;opacity:${cst.opacity};color:${cs.color};${fontCss}`
      cell.append(sp)
      root.append(cell)
    }
    P.clockInfo = { cellW, cellH, cols, rows, maxSec, ev: evenPos(originX, originY) }
    return {
      css: sheetJobCss('#qqm-pb-clock *{color:' + cs.color + '!important;-webkit-text-fill-color:' + cs.color + '!important}'),
      clip: { x: 0, y: 0, width: cols * cellW + 4, height: rows * cellH + 4, scale: 1 },
      needViewport: { width: Math.max(cols * cellW + 4, P.W), height: Math.max(rows * cellH + 4, P.H) },
    }
  }

  function buildEqSheet() {
    const eqSvg = document.querySelector('header em svg')
    if (!eqSvg) return null
    const r = eqSvg.getBoundingClientRect()
    const er = relRect(r)
    const cs = getComputedStyle(eqSvg)
    const color = cs.color || '#f0f4ff'
    const EQ_CW = Math.ceil(er.w) + 6, EQ_CH = Math.ceil(er.h) + 4
    const EQ_COLS = 20, EQ_N = Math.max(40, 20 * P.fps)
    const EQ_OX = Math.floor(er.x) - 4, EQ_OY = Math.floor(er.y) - 3
    const rows = Math.ceil(EQ_N / EQ_COLS)
    const root = makeSheetRoot('qqm-pb-eq', EQ_CW * EQ_COLS + 4, EQ_CH * rows + 4)
    const barSpecs = [
      { min: 5, max: 17, half: 0.34, delay: 0.00 },
      { min: 4, max: 19, half: 0.27, delay: 0.11 },
      { min: 6, max: 16, half: 0.39, delay: 0.05 },
      { min: 4, max: 18, half: 0.30, delay: 0.19 },
      { min: 5, max: 15, half: 0.36, delay: 0.08 },
    ]
    for (let c = 0; c < EQ_N; c++) {
      const t = c / P.fps
      const cell = document.createElement('div')
      cell.style.cssText = `position:absolute;left:${2 + (c % EQ_COLS) * EQ_CW}px;top:${2 + Math.floor(c / EQ_COLS) * EQ_CH}px;width:${EQ_CW}px;height:${EQ_CH}px;overflow:hidden`
      const svg = eqSvg.cloneNode(false)
      svg.style.cssText = `position:absolute;left:${er.x - EQ_OX}px;top:${er.y - EQ_OY}px;width:${er.w}px;height:${er.h}px;color:${color};stroke:${color};stroke-width:${cs.strokeWidth};stroke-linecap:${cs.strokeLinecap};overflow:visible`
      svg.innerHTML = Array.from({ length: 5 }, (_, i) => {
        const spec = barSpecs[i]
        const cycle = spec.half * 2
        const p = ((t * P.tempo - spec.delay) % cycle + cycle) % cycle
        const wave = fastOutSlowIn(p < spec.half ? p / spec.half : (cycle - p) / spec.half)
        const h = spec.min + (spec.max - spec.min) * wave
        return `<line x1="${2 + i * 6}" y1="${(12 - h / 2).toFixed(2)}" x2="${2 + i * 6}" y2="${(12 + h / 2).toFixed(2)}"/>`
      }).join('')
      cell.append(svg)
      root.append(cell)
    }
    P.eqInfo = { cw: EQ_CW, ch: EQ_CH, cols: EQ_COLS, n: EQ_N, ev: evenPos(EQ_OX, EQ_OY) }
    return {
      css: sheetJobCss('#qqm-pb-eq line{stroke:' + color + '!important}'),
      clip: { x: 0, y: 0, width: EQ_CW * EQ_COLS + 4, height: EQ_CH * rows + 4, scale: 1 },
      needViewport: { width: Math.max(EQ_CW * EQ_COLS + 4, P.W), height: Math.max(EQ_CH * rows + 4, P.H) },
    }
  }

  function buildChipsSheet() {
    const mc = document.querySelector('.mood-chips')
    if (!mc) return null
    const mr = relRect(mc.getBoundingClientRect())
    const chipRects = [...mc.querySelectorAll('.mood-chip')].map((c) => relRect(c.getBoundingClientRect()))
    let rightMost = mr.x + mr.w
    for (const cr of chipRects) rightMost = Math.max(rightMost, cr.x + cr.w)
    const contentW = Math.max(mr.w, rightMost - mr.x)
    const M = 14
    const CH_OX = Math.floor(mr.x) - M, CH_OY = Math.floor(mr.y) - M
    const CH_CW = Math.ceil(contentW) + 2 * M + 8, CH_CH = Math.ceil(mr.h) + 2 * M
    const CH_COLS = 10, CH_N = Math.max(20, 6 * P.fps)
    const rows = Math.ceil(CH_N / CH_COLS)
    const root = makeSheetRoot('qqm-pb-chips', CH_CW * CH_COLS + 4, CH_CH * rows + 4)
    const chips = [...document.querySelectorAll('.mood-chip')]
    const mood = P.opts.mood || {}
    const defs = [...(Array.isArray(mood.moods) ? mood.moods : []), ...(Array.isArray(mood.chips) ? mood.chips : [])]
    const itemMeta = chips.map((chip, index) => {
      const key = chip.dataset.mood || ''
      const def = defs.find((m) => m && m.key === key)
      const shape = def && Array.isArray(def.bars) ? def.bars : null
      return { lines: [...chip.querySelectorAll('line')].map((l) => Number(l.getAttribute('x1'))), shape, index }
    })
    for (let c = 0; c < CH_N; c++) {
      const t = c / P.fps
      const cell = document.createElement('div')
      cell.style.cssText = `position:absolute;left:${2 + (c % CH_COLS) * CH_CW}px;top:${2 + Math.floor(c / CH_COLS) * CH_CH}px;width:${CH_CW}px;height:${CH_CH}px;overflow:hidden`
      const clone = mc.cloneNode(true)
      clone.style.cssText += `;position:absolute;left:${mr.x - CH_OX}px;top:${mr.y - CH_OY}px;width:${contentW + 4}px;height:${mr.h}px;max-width:none;transform:none;margin:0`
      const svgLines = [...clone.querySelectorAll('line')]
      let k = 0
      for (const item of itemMeta) {
        const shape = item.shape || [0.4, 0.8, 1, 0.75, 0.35]
        for (let i = 0; i < item.lines.length; i++) {
          const base = Number(shape[i]) || 0.5
          const pulse = 0.82 + 0.18 * Math.sin(t * 4.2 * P.tempo + i * 0.9 + item.index * 1.3)
          const half = 4.8 * base * pulse
          if (svgLines[k]) {
            svgLines[k].setAttribute('y1', (6 - half).toFixed(2))
            svgLines[k].setAttribute('y2', (6 + half).toFixed(2))
          }
          k++
        }
      }
      cell.append(clone)
      root.append(cell)
    }
    P.chInfo = { cw: CH_CW, ch: CH_CH, cols: CH_COLS, n: CH_N, ev: evenPos(CH_OX, CH_OY) }
    return {
      css: sheetJobCss('#qqm-pb-chips .mood-chips{position:absolute!important;max-width:none!important;overflow:visible!important}#qqm-pb-chips .mood-chip{flex:none!important}'),
      clip: { x: 0, y: 0, width: CH_CW * CH_COLS + 4, height: CH_CH * rows + 4, scale: 1 },
      needViewport: { width: Math.max(CH_CW * CH_COLS + 4, P.W), height: Math.max(CH_CH * rows + 4, P.H) },
    }
  }

  function buildPlaySheet() {
    const play = document.querySelector('.controls .play')
    if (!play) return null
    const pr = relRect(play.getBoundingClientRect())
    const PCW = 2 * Math.ceil((pr.w + 10) / 2), PCH = 2 * Math.ceil((pr.h + 10) / 2)
    const PX0 = Math.floor(pr.x + pr.w / 2 - PCW / 2), PY0 = Math.floor(pr.y + pr.h / 2 - PCH / 2)
    const cols = 8, count = 61
    const rows = Math.ceil(count / cols)
    const root = makeSheetRoot('qqm-pb-play', PCW * cols + 4, PCH * rows + 4)
    for (let i = 0; i < count; i++) {
      const s = (0.97 + i * 0.001).toFixed(3)
      const cell = document.createElement('div')
      cell.style.cssText = `position:absolute;left:${2 + (i % cols) * PCW}px;top:${2 + Math.floor(i / cols) * PCH}px;width:${PCW}px;height:${PCH}px;overflow:hidden`
      const svg = play.cloneNode(true)
      svg.innerHTML = '<rect x="7" y="4" width="3.6" height="16" rx="1.2"/><rect x="13.4" y="4" width="3.6" height="16" rx="1.2"/>'
      svg.style.cssText += `;position:absolute;left:${pr.x - PX0}px;top:${pr.y - PY0}px;width:${pr.w}px;height:${pr.h}px;transform:scale(${s});transform-origin:center center;margin:0`
      const wrapC = document.createElement('div')
      wrapC.className = 'controls'
      wrapC.style.cssText = 'position:static;display:block;margin:0;max-width:none'
      wrapC.append(svg)
      cell.append(wrapC)
      root.append(cell)
    }
    P.playInfo = { cw: PCW, ch: PCH, cols, count, ev: evenPos(PX0, PY0) }
    return {
      css: sheetJobCss(''),
      clip: { x: 0, y: 0, width: PCW * cols + 4, height: PCH * rows + 4, scale: 1 },
      needViewport: { width: Math.max(PCW * cols + 4, P.W), height: Math.max(PCH * rows + 4, P.H) },
    }
  }

  function buildArtSheet() {
    const art = document.querySelector('.deck .art')
    if (!art) return null
    const ar = relRect(art.getBoundingClientRect())
    const sx0 = Math.floor(ar.x) - 2, sy0 = Math.floor(ar.y) - 2
    const cw = Math.ceil(ar.x + ar.w) + 2 - sx0, ch = Math.ceil(ar.y + ar.h) + 2 - sy0
    // fast v2：0.5°->1° 步进（720->360 格，截图批次 9->5）；20fps 下每帧约转 10°，量化误差 ≤0.5° 肉眼不可见
    const step = P.opts?.fastV2 ? Number(P.opts.artStep || 1) : 0.5
    const cols = 20, angles = []
    for (let a = 0; a < 360; a += step) angles.push(a)
    const rows = Math.ceil(angles.length / cols)
    const batch = sheetBatch(rows, 4)
    const root = makeSheetRoot('qqm-pb-art', cols * cw + 4, (batch.r1 - batch.r0) * ch + 4)
    angles.forEach((a, i) => {
      const row = Math.floor(i / cols)
      if (row < batch.r0 || row >= batch.r1) return
      const holder = document.createElement('div')
      holder.style.cssText = `position:absolute;left:${2 + (i % cols) * cw}px;top:${2 + (row - batch.r0) * ch}px;width:${cw}px;height:${ch}px;overflow:hidden`
      const inner = document.createElement('div')
      inner.className = 'art'
      for (const img of art.querySelectorAll('img')) inner.append(img.cloneNode())
      inner.style.cssText = `position:absolute;left:${ar.x - sx0}px;top:${ar.y - sy0}px;right:auto;bottom:auto;width:${ar.w}px;height:${ar.h}px;rotate:${a}deg;transform-origin:center center`
      holder.append(inner)
      root.append(holder)
    })
    P.vinylInfo = P.vinylInfo || {}
    P.vinylInfo.art = { cw, ch, cols, rows, count: angles.length, step, ev: evenPos(sx0, sy0) }
    registerChunkMeta(P.currentFile, P.vinylInfo.art, rows, batch.rowsPerBatch)
    const sheetH = (batch.r1 - batch.r0) * ch + 4
    return {
      css: sheetJobCss('#qqm-pb-art .art{background:#f8fbff!important;box-shadow:none!important}#qqm-pb-art .art:after{display:none!important}'),
      clip: { x: 0, y: 0, width: cols * cw + 4, height: sheetH, scale: 1 },
      needViewport: { width: Math.max(cols * cw + 4, P.W), height: Math.max(sheetH, P.H) },
      chunks: batch.count,
    }
  }

  function buildConicSheet() {
    const vinyl = document.querySelector('.deck .vinyl')
    if (!vinyl) return null
    const vr = relRect(vinyl.getBoundingClientRect())
    const sx0 = Math.floor(vr.x) - 3, sy0 = Math.floor(vr.y) - 3
    const cw = Math.ceil(vr.x + vr.w) + 3 - sx0, ch = Math.ceil(vr.y + vr.h) + 3 - sy0
    const angles = []
    for (let a = 3; a <= 21.0001; a += 0.25) angles.push(Math.round(a * 100) / 100)
    const cols = 10, rows = Math.ceil(angles.length / cols)
    const root = makeSheetRoot('qqm-pb-conic', cols * cw + 4, rows * ch + 4)
    angles.forEach((g, i) => {
      const holder = document.createElement('div')
      holder.style.cssText = `position:absolute;left:${2 + (i % cols) * cw}px;top:${2 + Math.floor(i / cols) * ch}px;width:${cw}px;height:${ch}px;overflow:hidden`
      const d = document.createElement('div')
      d.style.cssText = `position:absolute;left:${vr.x - sx0}px;top:${vr.y - sy0}px;right:auto;bottom:auto;width:${vr.w}px;height:${vr.h}px;border-radius:50%;background:repeating-conic-gradient(from ${g}deg,#101117,#292b34 17deg,#585963 27deg,#23252c 41deg,#121216 69deg,#23242b 116deg,#393943 126deg,#131419 137deg,#101117 180deg)`
      holder.append(d)
      root.append(holder)
    })
    P.vinylInfo = P.vinylInfo || {}
    P.vinylInfo.conic = { cw, ch, cols, rows, count: angles.length, ev: evenPos(sx0, sy0) }
    return {
      css: sheetJobCss(''),
      clip: { x: 0, y: 0, width: cols * cw + 4, height: rows * ch + 4, scale: 1 },
      needViewport: { width: Math.max(cols * cw + 4, P.W), height: Math.max(rows * ch + 4, P.H) },
    }
  }

  function buildArmSheet() {
    const arm = document.querySelector('.deck .arm')
    if (!arm) return null
    const ar = relRect(arm.getBoundingClientRect())
    const g = arm.querySelector('g')
    const angles = []
    for (let a = 12.5; a <= 14.3001; a += 0.05) angles.push(Math.round(a * 1000) / 1000)
    const boxes = []
    for (const a of angles) {
      g.setAttribute('transform', `rotate(${a} 279 49)`)
      boxes.push(relRect(g.getBoundingClientRect()))
    }
    const u = boxOfUnion(boxes, 4, P.W, P.H)
    const sx0 = u.x, sy0 = u.y, cw = u.w, ch = u.h
    const cols = 8, rows = Math.ceil(angles.length / cols)
    const root = makeSheetRoot('qqm-pb-arm', cols * cw + 4, rows * ch + 4)
    angles.forEach((a, i) => {
      const holder = document.createElement('div')
      holder.style.cssText = `position:absolute;left:${2 + (i % cols) * cw}px;top:${2 + Math.floor(i / cols) * ch}px;width:${cw}px;height:${ch}px;overflow:hidden`
      const svg = arm.cloneNode(true)
      svg.querySelector('g').setAttribute('transform', `rotate(${a} 279 49)`)
      svg.style.cssText += `;position:absolute;left:${ar.x - sx0}px;top:${ar.y - sy0}px;right:auto;bottom:auto;width:${ar.w}px;height:${ar.h}px`
      holder.append(svg)
      root.append(holder)
    })
    P.vinylInfo = P.vinylInfo || {}
    P.vinylInfo.arm = { cw, ch, cols, rows, count: angles.length, ev: evenPos(sx0, sy0) }
    return {
      css: sheetJobCss('#qqm-pb-arm .arm > circle, #qqm-pb-arm .arm > path{display:none!important}'),
      clip: { x: 0, y: 0, width: cols * cw + 4, height: rows * ch + 4, scale: 1 },
      needViewport: { width: Math.max(cols * cw + 4, P.W), height: Math.max(rows * ch + 4, P.H) },
    }
  }

  function buildCdDiscSheet() {
    const sleeve = document.querySelector('.qm-sleeve[data-media="cd"]')
    if (!sleeve) return null
    // 先测量旋转为 0 时的光盘盒子，获得固定的片元尺寸
    P.pageEl.style.setProperty('--disc', '0deg')
    const discR = relRect(sleeve.querySelector('.qm-record').getBoundingClientRect())
    P.pageEl.style.removeProperty('--disc')
    const sx0 = Math.floor(discR.x) - 6, sy0 = Math.floor(discR.y) - 6
    const cw = Math.ceil(discR.x + discR.w) + 6 - sx0, ch = Math.ceil(discR.y + discR.h) + 6 - sy0
    // disc 每帧旋转 26/(47*fps) 圈；M 取精确整圈数使 disc 相位无缝回绕
    const M = Math.min(1410, Math.max(120, Math.round((47 * P.fps) / gcd(26, P.fps))))
    const cols = Math.max(8, Math.ceil(Math.sqrt((M * ch) / cw)))
    const rows = Math.ceil(M / cols)
    // 精确量取 sleeve 未变换（--tray:0 --fit:1）下的布局框
    P.pageEl.style.setProperty('--tray', '0%')
    P.pageEl.style.setProperty('--fit', '1')
    const home = relRect(sleeve.getBoundingClientRect())
    P.pageEl.style.removeProperty('--tray')
    P.pageEl.style.removeProperty('--fit')
    const batch = sheetBatch(rows, 4)
    const root = makeSheetRoot('qqm-pb-cd-disc', cols * cw + 4, (batch.r1 - batch.r0) * ch + 4)
    for (let j = 0; j < M; j++) {
      const row = Math.floor(j / cols)
      if (row < batch.r0 || row >= batch.r1) continue
      const tj = (P.introFrames + j) / P.fps
      const mt = 0.999 + (tj - P.introDuration) * 0.26
      const cellWrap = document.createElement('div')
      cellWrap.style.cssText = `position:absolute;left:${2 + (j % cols) * cw}px;top:${2 + (row - batch.r0) * ch}px;width:${cw}px;height:${ch}px;overflow:hidden`
      const clone = sleeve.cloneNode(true)
      clone.style.cssText += `;position:absolute;left:${home.x - sx0}px;top:${home.y - sy0}px;right:auto;bottom:auto;width:${home.w}px;height:${home.h}px;margin:0`
      cellWrap.append(clone)
      window.qqmPaintIntro(cellWrap, mt)
      root.append(cellWrap)
    }
    P.cdInfo = P.cdInfo || {}
    P.cdInfo.disc = { cw, ch, cols, rows, count: M, ev: evenPos(sx0, sy0) }
    registerChunkMeta(P.currentFile, P.cdInfo.disc, rows, batch.rowsPerBatch)
    const sheetH = (batch.r1 - batch.r0) * ch + 4
    return {
      css: sheetJobCss(`
        #qqm-pb-cd-disc .qm-sleeve{filter:none!important;background:transparent!important;box-shadow:none!important}
        #qqm-pb-cd-disc .qm-jacket, #qqm-pb-cd-disc .qm-sleeve:after{visibility:hidden!important}
        #qqm-pb-cd-disc .qm-record{visibility:visible!important}
      `),
      clip: { x: 0, y: 0, width: cols * cw + 4, height: sheetH, scale: 1 },
      needViewport: { width: Math.max(cols * cw + 4, P.W), height: Math.max(sheetH, P.H) },
      chunks: batch.count,
    }
  }

  function buildCasBankSheet() {
    const shell = document.querySelector('.qm-tape-shadow')
    if (!shell || !P.casGeom) return null
    const { shellBox, cx0, cy0, cw, ch, N, cols, rows } = P.casGeom
    const batch = sheetBatch(rows, 2)
    const root = makeSheetRoot('qqm-pb-cas-bank', cols * cw + 4, (batch.r1 - batch.r0) * ch + 4)
    for (let k = 0; k < N; k++) {
      const row = Math.floor(k / cols)
      if (row < batch.r0 || row >= batch.r1) continue
      const mt = 1 + k / N
      const cellWrap = document.createElement('div')
      cellWrap.style.cssText = `position:absolute;left:${2 + (k % cols) * cw}px;top:${2 + (row - batch.r0) * ch}px;width:${cw}px;height:${ch}px;overflow:hidden`
      const clone = shell.cloneNode(true)
      clone.style.cssText += `;position:absolute;left:${shellBox.x - cx0}px;top:${shellBox.y - cy0}px;right:auto;bottom:auto;width:${shellBox.w}px;height:${shellBox.h}px;margin:0`
      cellWrap.append(clone)
      window.qqmPaintIntro(cellWrap, mt)
      root.append(cellWrap)
    }
    registerChunkMeta(P.currentFile, P.casInfo?.bank || { cw, ch, cols }, rows, batch.rowsPerBatch)
    const sheetH = (batch.r1 - batch.r0) * ch + 4
    return {
      css: sheetJobCss('#qqm-pb-cas-bank .qm-record:before, #qqm-pb-cas-bank .qm-record:after{visibility:hidden!important}'),
      clip: { x: 0, y: 0, width: cols * cw + 4, height: sheetH, scale: 1 },
      needViewport: { width: Math.max(cols * cw + 4, P.W), height: Math.max(sheetH, P.H) },
      chunks: batch.count,
    }
  }

  function buildCasHubSheet() {
    if (!P.casHubGeom) return null
    const { hcw, hch, HN, hcols, hrows, pseudoCss, hdW, hdH } = P.casHubGeom
    const batch = sheetBatch(hrows, 4)
    const hroot = makeSheetRoot('qqm-pb-cas-hub', hcols * hcw + 4, (batch.r1 - batch.r0) * hch + 4)
    for (let i = 0; i < HN; i++) {
      const row = Math.floor(i / hcols)
      if (row < batch.r0 || row >= batch.r1) continue
      const a = (i * 60) / HN // 齿轮 60° 一周期，0~59.5° 半度步进共 120 格
      const cell = document.createElement('div')
      cell.style.cssText = `position:absolute;left:${2 + (i % hcols) * hcw}px;top:${2 + (row - batch.r0) * hch}px;width:${hcw}px;height:${hch}px;overflow:hidden`
      const hub = document.createElement('div')
      hub.style.cssText = `position:absolute;left:${(hcw - hdW) / 2}px;top:${(hch - hdH) / 2}px;width:${hdW}px;height:${hdH}px;${pseudoCss}rotate:${a}deg`
      cell.append(hub)
      hroot.append(cell)
    }
    registerChunkMeta(P.currentFile, { cw: hcw, ch: hch, cols: hcols }, hrows, batch.rowsPerBatch)
    const sheetH = (batch.r1 - batch.r0) * hch + 4
    return {
      css: sheetJobCss(''),
      clip: { x: 0, y: 0, width: hcols * hcw + 4, height: sheetH, scale: 1 },
      needViewport: { width: Math.max(hcols * hcw + 4, P.W), height: Math.max(sheetH, P.H) },
      chunks: batch.count,
    }
  }

  function prepareCasGeometry() {
    const shell = document.querySelector('.qm-tape-shadow')
    if (!shell) return false
    const pr = P.pageEl.getBoundingClientRect()
    P.prLeft = pr.left; P.prTop = pr.top
    const shellBox = relRect(shell.getBoundingClientRect())
    const m = 26
    const cx0 = Math.floor(shellBox.x) - m, cy0 = Math.floor(shellBox.y) - m
    const cw = Math.ceil(shellBox.x + shellBox.w) + m - cx0, ch = Math.ceil(shellBox.y + shellBox.h) + m - cy0
    const N = 120, cols = 12, rows = Math.ceil(N / cols)
    P.casGeom = { shellBox, cx0, cy0, cw, ch, N, cols, rows }

    const frontSleeve = shell.querySelector('.qm-sleeve[data-media="cassette"]')
    const recordEl = frontSleeve.querySelector('.qm-record')
    const recR = relRect(recordEl.getBoundingClientRect())
    const csB = getComputedStyle(recordEl, '::before')
    const csA = getComputedStyle(recordEl, '::after')
    const hd = parseFloat(csB.width) || recR.h * 0.84
    const hdH = parseFloat(csB.height) || hd
    const hdW = hd
    const lCx = recR.x + parseFloat(csB.left) + hdW / 2
    const lCy = recR.y + parseFloat(csB.top) + hdH / 2
    const rCx = recR.x + recR.w - parseFloat(csA.right) - (parseFloat(csA.width) || hdW) / 2
    const rCy = recR.y + parseFloat(csA.top) + (parseFloat(csA.height) || hdH) / 2
    const pseudoCss = `background-color:${csB.backgroundColor};background-image:${csB.backgroundImage};background-size:${csB.backgroundSize};background-position:${csB.backgroundPosition};background-repeat:${csB.backgroundRepeat};border-radius:${csB.borderRadius};box-shadow:${csB.boxShadow};border:${csB.borderTopWidth} ${csB.borderTopStyle} ${csB.borderTopColor};`
    const hcw = 2 * Math.ceil(Math.max(hdW, hdH) / 2) + 8, hch = hcw
    const HN = 120, hcols = 12, hrows = Math.ceil(HN / hcols)
    const scx = shellBox.x + shellBox.w / 2, scy = shellBox.y + shellBox.h / 2
    P.casHubGeom = { hd: hdW, hdH, hdW, hcw, hch, HN, hcols, hrows, pseudoCss }
    P.casInfo = {
      bank: { cw, ch, cols, n: N, ev: evenPos(cx0, cy0) },
      hub: {
        hcw, hch, cols: hcols, count: HN,
        scx, scy, size: hdW,
        left: { dx: lCx - scx, dy: lCy - scy },
        right: { dx: rCx - scx, dy: rCy - scy },
      },
    }
    return true
  }

  const BUILDERS = {
    lyric_sheet: buildLyricSheet,
    clock: buildClockSheet,
    eq: buildEqSheet,
    chips: buildChipsSheet,
    play: buildPlaySheet,
    art_sheet: buildArtSheet,
    conic_sheet: buildConicSheet,
    arm_sheet: buildArmSheet,
    cd_disc: buildCdDiscSheet,
    cas_bank: buildCasBankSheet,
    cas_hub: buildCasHubSheet,
  }

  window.qqmPrebakeBegin = async (opts) => {
    P.opts = opts || {}
    P.highMemory = !!(opts && opts.highMemory)
    P.fps = Number(opts.fps) || 20
    P.frames = Math.max(1, Number(opts.frames) || Math.round(opts.duration * P.fps))
    P.duration = Number(opts.duration) || P.frames / P.fps
    P.start = Number(opts.start) || 0
    P.end = Number(opts.end) || P.start + P.duration
    P.total = Number(opts.total) || Math.max(P.end, 1)
    P.tempo = Number(opts.mood && opts.mood.tempo) || 1
    P.pageEl = document.querySelector('.page') || document.body

    const mediaStyle = document.querySelector('.qm-sleeve')?.getAttribute('data-media') || 'vinyl'
    P.mediaStyle = mediaStyle === 'cd' ? 'cd' : mediaStyle === 'cassette' ? 'cassette' : 'vinyl'
    P.introSeconds = P.mediaStyle === 'cd' ? 1.7 : 1.15
    P.introFrames = Math.max(8, Math.round(P.introSeconds * P.fps))
    P.introDuration = P.introFrames / P.fps

    document.documentElement.style.margin = '0'
    document.body.style.margin = '0'
    P.pageEl.style.margin = '0'
    document.documentElement.style.width = P.pageEl.getBoundingClientRect().width + 'px'
    const deck = document.querySelector('.deck')
    if (deck) {
      deck.style.backdropFilter = 'none'
      deck.style.webkitBackdropFilter = 'none'
    }
    window.qqmCardVideoFrame(0)
    await raf2()
    const pr0 = P.pageEl.getBoundingClientRect()
    P.W = 2 * Math.floor(pr0.width / 2)
    P.H = 2 * Math.floor(pr0.height / 2)
    P.prLeft = pr0.left; P.prTop = pr0.top
    P.pageEl.style.width = P.W + 'px'
    document.documentElement.style.width = P.W + 'px'

    // 时间轴/逐字元数据：严格复用 lyric-video.js 的匹配与置信度规则
    const lines = Array.isArray(opts.lines) ? opts.lines : []
    const nodes = [...document.querySelectorAll('.lyric-column p')]
    nodes.forEach((n) => { n.style.transform = 'none' })
    const keyOf = (s) => String(s || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
    const wordRows = new Map()
    for (const row of Array.isArray(opts.words) ? opts.words : []) {
      const key = keyOf(row.text)
      if (key && Array.isArray(row.chars) && row.chars.length) {
        if (!wordRows.has(key)) wordRows.set(key, [])
        const confidence = row.confidence == null ? 1 : Number(row.confidence) || 0
        wordRows.get(key).push({ time: Number(row.time) || 0, end: Number(row.end) || 0, chars: row.chars, confidence })
      }
    }
    P.timesFor = nodes.map((_, i) => {
      const own = Number(lines[i] && lines[i].time)
      if (Number.isFinite(own)) return own
      return P.start + ((P.end - P.start) * i) / Math.max(1, lines.length || nodes.length)
    })
    P.lineGeom = nodes.map((node, i) => {
      const pr = P.pageEl.getBoundingClientRect()
      P.prLeft = pr.left; P.prTop = pr.top
      const r = node.getBoundingClientRect()
      const it = {
        index: i, node, x: r.left - P.prLeft, y: r.top - P.prTop, w: r.width, h: r.height,
        credit: node.classList.contains('credit'),
        hasTr: !!node.querySelector('.tr'),
        spans: [], times: [], ends: [], worded: false,
      }
      const text = (lines[i] && lines[i].text) || node.textContent || ''
      const candidates = wordRows.get(keyOf(text))
      const lineTime = Number(lines[i] && lines[i].time) || 0
      const lineEnd = Math.max(
        lineTime + 0.2,
        Number(lines[i] && lines[i].end) || 0,
        i + 1 < lines.length ? Number(lines[i + 1] && lines[i + 1].time) || 0 : P.end
      )
      const row = candidates && candidates.length
        ? candidates.reduce((best, item) => (Math.abs(item.time - lineTime) < Math.abs(best.time - lineTime) ? item : best))
        : null
      let chars = row && row.confidence >= 0.55 ? row.chars : null
      if (chars && keyOf(chars.map((c) => c.text).join('')) !== keyOf(text)) chars = null
      if (chars && chars.length) {
        const spans = [...node.querySelectorAll('.qm-word')]
        for (let k = 0; k < chars.length && k < spans.length; k++) {
          const sr = spans[k].getBoundingClientRect()
          it.spans.push({ x: sr.left - r.left, w: sr.width })
          const char = chars[k]
          const at = Number(char.time) || lineTime
          const nextAt = k + 1 < chars.length ? Number(chars[k + 1].time) : NaN
          const until = Number(char.end) || (Number.isFinite(nextAt) && nextAt > at ? nextAt : Math.min(lineEnd, at + 0.3))
          it.times.push(at)
          it.ends.push(Math.max(at + 0.02, until))
        }
        it.worded = it.spans.length > 0
      }
      return it
    })

    const activeAtFrame = (frameIdx) => {
      const t = Math.min(P.duration, Math.max(0, frameIdx / P.fps))
      const u = Math.min(1, Math.max(0, t / P.duration))
      const song = P.start + (P.end - P.start) * u
      const count = Math.min(nodes.length, lines.length)
      let next = -1
      for (let i = 0; i < count; i++) if (P.timesFor[i] <= song + 0.02) next = i
      return next
    }
    {
      const runs = []
      let cur = activeAtFrame(0), a = 0
      for (let f = 1; f <= P.frames; f++) {
        const v = f < P.frames ? activeAtFrame(f) : -999
        if (v !== cur) { runs.push([a, f, cur]); a = f; cur = v }
      }
      P.runs = runs
    }

    // 进度条 / 缩略圆点几何
    const track = document.querySelector('.track')
    const trackR = relRect(track.getBoundingClientRect())
    const trackClip = {
      x: Math.floor(trackR.x - 20), y: Math.floor(trackR.y - 20),
      w: Math.ceil(trackR.x + trackR.w) + 20 - Math.floor(trackR.x - 20),
      h: Math.ceil(trackR.y + trackR.h) + 20 - Math.floor(trackR.y - 20),
    }
    const fillClip = {
      x: Math.floor(trackR.x), y: Math.floor(trackR.y) - 2,
      w: Math.ceil(trackR.w), h: Math.ceil(trackR.h) + 5,
    }
    const thumbClip = {
      x: Math.round(trackR.x + trackR.w - 10), y: Math.floor(trackR.y) - 6,
      w: 20, h: Math.ceil(trackR.h) + 13,
    }
    P.trackInfo = {
      trackClip, fillClip, thumbClip,
      xBase: trackR.x - 10, w: trackR.w, y: thumbClip.y,
    }

    // 公共截图任务
    addJob({
      id: 'bg_base', file: 'bg_base.png', kind: 'canvas', frame: 0,
      css: 'html,body{background:transparent!important}.page{background:transparent!important;height:' + P.H + 'px!important;min-height:' + P.H + 'px!important}' +
        '.page > *:not(.flow){display:none!important}.flow{transform:none!important;display:block!important;inset:0!important}' +
        '.flow, .flow *{visibility:visible!important}',
      clip: { x: 0, y: 0, w: P.W, h: P.H },
    })
    addJob({
      id: 'overlay', file: 'overlay.png', kind: 'canvas', frame: 0,
      css: BASE + '.deck, .qm-tape-shadow, .hero > .qm-sleeve, .track, .times span:first-child, ' +
        '.lyric-column p, header em svg, .controls .play, .mood-chips{visibility:hidden!important}',
      clip: { x: 0, y: 0, w: P.W, h: P.H },
    })
    addJob({ id: 'lyric_sheet', file: 'lyric_sheet.png', builder: 'lyric_sheet' })
    addJob({ id: 'clock', file: 'p_clock.png', builder: 'clock' })
    if (document.querySelector('header em svg')) addJob({ id: 'eq', file: 'p_eq.png', builder: 'eq' })
    if (document.querySelector('.mood-chips')) addJob({ id: 'chips', file: 'p_chips.png', builder: 'chips' })
    if (document.querySelector('.controls .play')) addJob({ id: 'play', file: 'p_play.png', builder: 'play' })

    addJob({
      id: 'track_base', file: 'raw_track_base.png', kind: 'static', frame: 0,
      css: BASE + HIDE_OUTSIDE_HERO + '.hero .deck, .hero .qm-tape-shadow, .hero > .qm-sleeve{visibility:hidden!important}' +
        '.hero .meta > *:not(.track){visibility:hidden!important}.track{visibility:visible!important}' +
        '.track > i, .track > .qm-hp{visibility:hidden!important}',
      clip: trackClip,
    })
    addJob({
      id: 'track_hp', file: 'raw_track_hp.png', kind: 'static', frame: 0,
      css: BASE + HIDE_OUTSIDE_HERO + '.hero .deck, .hero .qm-tape-shadow, .hero > .qm-sleeve{visibility:hidden!important}' +
        '.hero .meta > *:not(.track){visibility:hidden!important}.track{visibility:visible!important;background:transparent!important}' +
        '.track > i{visibility:hidden!important}.track > .qm-hp{visibility:visible!important}',
      clip: trackClip,
    })
    addJob({
      id: 'track_fill_full', file: 'raw_track_fill.png', kind: 'static', frame: 0,
      css: BASE + HIDE_OUTSIDE_HERO + '.hero .deck, .hero .qm-tape-shadow, .hero > .qm-sleeve{visibility:hidden!important}' +
        '.hero .meta > *:not(.track){visibility:hidden!important}.track{visibility:visible!important;background:transparent!important}' +
        '.track > i{visibility:visible!important;width:100%!important}.track > i:after{display:none!important}' +
        '.track > .qm-hp{visibility:hidden!important}',
      clip: fillClip,
    })
    addJob({
      id: 'track_thumb', file: 'track_thumb.png', kind: 'direct', frame: 0,
      css: BASE + HIDE_OUTSIDE_HERO + '.hero .deck, .hero .qm-tape-shadow, .hero > .qm-sleeve{visibility:hidden!important}' +
        '.hero .meta > *:not(.track){visibility:hidden!important}.track{visibility:visible!important;background:transparent!important}' +
        '.track > i{visibility:visible!important;width:100%!important;background:transparent!important}' +
        '.track > .qm-hp{visibility:hidden!important}.track > i:after{transform:none!important}',
      clip: thumbClip,
    })
    P.ev.tbSrc = 'raw_track_base.png'
    P.ev.hpSrc = 'raw_track_hp.png'
    P.ev.tfSrc = 'raw_track_fill.png'

    // 媒体：开场帧（三种媒体统一整区域逐帧截图）
    const mBoxes = []
    for (let f = 0; f < P.introFrames; f++) mBoxes.push(mediaUnionRect(f))
    const introRegion = boxOfUnion(mBoxes, 24, P.W, P.H)
    // mediaUnionRect 里可能修改 transform，重新记录 pr
    {
      const pr = P.pageEl.getBoundingClientRect()
      P.prLeft = pr.left; P.prTop = pr.top
    }
    for (let f = 0; f < P.introFrames; f++) {
      addJob({
        id: `intro_${f}`, file: `raw_intro_${String(f).padStart(3, '0')}.png`, kind: 'canvas',
        frame: f, css: ONLY_MEDIA, clip: introRegion,
      })
    }
    P.ev.intro = [evenFloor(introRegion.x), evenFloor(introRegion.y)]
    P.introRegion = introRegion

    if (P.mediaStyle === 'vinyl') {
      // 记录 frame 0（reach=0、spin=0）几何
      window.qqmCardVideoFrame(0)
      const deckEl = document.querySelector('.deck')
      const vr = relRect(deckEl.querySelector('.vinyl').getBoundingClientRect())
      const ar = relRect(deckEl.querySelector('.art').getBoundingClientRect())
      const staticBoxes = []
      deckEl.querySelectorAll('.arm > circle').forEach((c) => staticBoxes.push(relRect(c.getBoundingClientRect())))
      const deckRegion = introRegion
      const relToRegion = (b, m) => ({
        bx: Math.floor(b.x - deckRegion.x - m), by: Math.floor(b.y - deckRegion.y - m),
        bw: Math.ceil(b.w) + 2 * m, bh: Math.ceil(b.h) + 2 * m,
      })
      const voCrop = relToRegion(vr, 11)
      const arCrop = relToRegion(ar, 12)
      const spSize = Math.max(16, Math.ceil(ar.w * 0.3))
      const spCrop = {
        bx: Math.round(ar.x + ar.w / 2 - deckRegion.x - spSize / 2),
        by: Math.round(ar.y + ar.h / 2 - deckRegion.y - spSize / 2),
        bw: spSize, bh: spSize,
      }
      const abU = boxOfUnion(staticBoxes.map((b) => ({ ...b })), 10, P.W, P.H)
      const abCrop = {
        bx: abU.x - deckRegion.x, by: abU.y - deckRegion.y, bw: abU.w, bh: abU.h,
      }
      P.vinylInfo = {
        voCrop, arCrop, spCrop, abCrop,
        voAbs: [deckRegion.x + voCrop.bx, deckRegion.y + voCrop.by],
        arAbs: [deckRegion.x + arCrop.bx, deckRegion.y + arCrop.by],
        spAbs: [deckRegion.x + spCrop.bx, deckRegion.y + spCrop.by],
        abAbs: [abU.x, abU.y],
        deckRegion,
      }
      const deckCss = ONLY_MEDIA
      const deckInner = deckCss + '.deck{background:none!important;box-shadow:none!important}' +
        '.deck:before{display:none!important}.deck .arm,.deck .qm-pocket{visibility:hidden!important}'
      addJob({
        id: 'deck_panel', file: 'raw_deck_panel.png', kind: 'canvas',
        frame: P.introFrames,
        css: deckCss + '.deck .vinyl, .deck .arm, .deck .qm-pocket{visibility:hidden!important}',
        clip: deckRegion,
      })
      addJob({
        id: 'deck_vo', file: 'raw_deck_vo.png', kind: 'canvas', frame: 0,
        css: deckInner + '.deck .vinyl{visibility:visible!important;background:repeating-radial-gradient(closest-side,#04050999 0 .65px,#ffffff0d .8px 1px,transparent 1.1px 2.3px)!important}.deck .vinyl .art{visibility:hidden!important}',
        clip: deckRegion, resetTransform: '.deck .vinyl',
      })
      addJob({
        id: 'deck_ar', file: 'raw_deck_ar.png', kind: 'canvas', frame: 0,
        css: deckInner + '.deck .vinyl{visibility:visible!important;background:none!important;box-shadow:none!important}.deck .vinyl:before{display:none!important}.deck .vinyl .art{visibility:visible!important;background:none!important;box-shadow:0 0 0 2px #14151a,0 0 0 3px #ffffff24,0 0 0 8px #12131899!important}.deck .vinyl .art img{visibility:hidden!important}.deck .vinyl .art:after{display:none!important}',
        clip: deckRegion,
      })
      addJob({
        id: 'deck_sp', file: 'raw_deck_sp.png', kind: 'canvas', frame: 0,
        css: deckInner + '.deck .vinyl{visibility:visible!important;background:none!important;box-shadow:none!important}.deck .vinyl:before{display:none!important}.deck .vinyl .art{visibility:visible!important;background:none!important;box-shadow:none!important}.deck .vinyl .art img{visibility:hidden!important}',
        clip: deckRegion,
      })
      addJob({
        id: 'deck_ab', file: 'raw_deck_ab.png', kind: 'canvas', frame: 0,
        css: deckInner + '.deck .arm{visibility:visible!important}.deck .arm > g{display:none!important}',
        clip: deckRegion,
      })
      addJob({ id: 'art_sheet', file: 'p_art.png', builder: 'art_sheet' })
      addJob({ id: 'conic_sheet', file: 'p_conic.png', builder: 'conic_sheet' })
      addJob({ id: 'arm_sheet', file: 'p_arm.png', builder: 'arm_sheet' })
    } else if (P.mediaStyle === 'cd') {
      const settled = Math.min(P.frames - 1, P.introFrames + 2)
      const sr = mediaUnionRect(settled)
      const postRegion = boxOfUnion([sr], 20, P.W, P.H)
      addJob({
        id: 'cd_case', file: 'raw_cd_case.png', kind: 'canvas', frame: settled,
        css: ONLY_MEDIA + '.qm-record, .qm-jacket{visibility:hidden!important}',
        clip: postRegion,
      })
      addJob({
        id: 'cd_jacket', file: 'raw_cd_jacket.png', kind: 'canvas', frame: settled,
        css: ONLY_MEDIA + '.qm-record{visibility:hidden!important}' +
          '.qm-sleeve[data-media="cd"]{background:transparent!important;box-shadow:none!important;filter:none!important}' +
          '.qm-jacket, .qm-jacket *{visibility:visible!important}',
        clip: postRegion,
      })
      addJob({ id: 'cd_disc', file: 'p_cd_disc.png', builder: 'cd_disc', preFrame: settled })
      P.cdInfo = { postRegion, settled }
    } else {
      prepareCasGeometry()
      const settled = Math.min(P.frames - 1, P.introFrames + 2)
      addJob({ id: 'cas_bank', file: 'p_cas_bank.png', builder: 'cas_bank', preFrame: settled })
      addJob({ id: 'cas_hub', file: 'p_cas_hub.png', builder: 'cas_hub', preFrame: settled })
    }

    return {
      width: P.W, height: P.H, fps: P.fps, frames: P.frames,
      introDuration: P.introDuration, introFrames: P.introFrames,
      style: P.mediaStyle,
      jobs: P.jobs.map((j) => ({ id: j.id, file: j.file })),
    }
  }

  window.qqmPrebakePrepareJob = async (id, chunk = 0) => {
    const job = P.jobMap.get(id)
    if (!job) throw new Error('未知预烘焙任务: ' + id)
    P.currentChunk = Math.max(0, Math.round(Number(chunk) || 0))
    P.currentFile = job.file
    document.getElementById(P.sheetStyleId)?.remove()
    if (P.sheetEl) { P.sheetEl.remove(); P.sheetEl = null }

    if (job.preFrame != null) window.qqmCardVideoFrame(job.preFrame)
    else if (job.frame != null) window.qqmCardVideoFrame(job.frame)

    let spec = null
    if (job.builder) {
      spec = BUILDERS[job.builder]()
      if (!spec) throw new Error('预烘焙构建器未产出: ' + job.builder)
    }

    const st = document.createElement('style')
    st.id = P.sheetStyleId
    st.textContent = job.builder ? spec.css : (job.css || '')
    document.head.append(st)
    if (job.resetTransform) {
      document.querySelectorAll(job.resetTransform).forEach((el) => { el.style.transform = 'none' })
    }
    await raf2()
    if (job.builder) {
      return { clip: spec.clip, needViewport: spec.needViewport, chunks: Math.max(1, Number(spec.chunks) || 1) }
    }
    return {
      clip: absClip(job.clip),
      needViewport: { width: P.W, height: P.H },
      chunks: 1,
    }
  }

  window.qqmPrebakeFlush = () => raf2()

  function loadImgFromB64(b64) {
    return new Promise((resolve, reject) => {
      const im = new Image()
      im.onload = () => resolve(im)
      im.onerror = () => reject(new Error('预烘焙素材解码失败'))
      im.src = 'data:image/png;base64,' + String(b64 || '').replace(/^data:image\/png;base64,/, '')
    })
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w))
    c.height = Math.max(1, Math.round(h))
    return c
  }

  async function saveCanvas(canvas, name) {
    // canvas.toDataURL 同步编码本身很快（~5-165ms）；逐张经 exposeFunction 回传会被
    // headless Chrome 后台节流到 ~1.7s/张。这里先全部攒在页面里，phase2 结束时一次批量返回。
    const t0 = performance.now()
    const url = canvas.toDataURL('image/png')
    const b64 = url.slice(url.indexOf(',') + 1)
    if (!window.__qqmAssets) window.__qqmAssets = {}
    window.__qqmAssets[name] = b64
    if (window.__qqmSaveTimings) {
      window.__qqmSaveTimings.push({
        name, w: canvas.width, h: canvas.height, kb: Math.round(b64.length * 0.75 / 1024),
        ms: Math.round(performance.now() - t0),
      })
    }
  }

  // 2px 扩边 + 偶数坐标对齐：源图裁剪框 (bx,by,bw,bh) -> 输出 eName，屏幕位置 (absX, absY)
  function padCropCanvas(img, bx, by, bw, bh, absX, absY) {
    const ex = evenFloor(absX), ey = evenFloor(absY)
    const dx = absX - ex, dy = absY - ey
    const c = makeCanvas(bw + 2, bh + 2)
    const ctx = c.getContext('2d')
    ctx.clearRect(0, 0, c.width, c.height)
    ctx.drawImage(img, bx, by, bw, bh, dx, dy, bw, bh)
    return { canvas: c, ev: [ex, ey] }
  }

  function trimCanvasAlpha(canvas) {
    const w = canvas.width, h = canvas.height
    const data = canvas.getContext('2d').getImageData(0, 0, w, h).data
    let x0 = w, y0 = h, x1 = -1, y1 = -1
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4 + 3]) {
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          if (y > y1) y1 = y
        }
      }
    }
    if (x1 < x0) return { canvas, dx: 0, dy: 0 }
    const tw = x1 - x0 + 1, th = y1 - y0 + 1
    if (tw === w && th === h) return { canvas, dx: 0, dy: 0 }
    const out = makeCanvas(tw, th)
    out.getContext('2d').drawImage(canvas, x0, y0, tw, th, 0, 0, tw, th)
    return { canvas: out, dx: x0, dy: y0 }
  }

  function canvasHasAlpha(canvas) {
    const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    for (let i = 3; i < data.length; i += 4) if (data[i]) return true
    return false
  }

  // 把 sheet 中一块 alpha 蒙版染成半透明白色并画到目标 ctx 的 (ox, oy)
  const tintCache = new WeakMap()
  function drawTintedAlpha(targetCtx, sheetImg, cell, alpha) {
    if (!cell) return
    let byAlpha = tintCache.get(cell)
    if (!byAlpha) { byAlpha = new Map(); tintCache.set(cell, byAlpha) }
    let sc = byAlpha.get(alpha)
    if (!sc) {
      sc = makeCanvas(cell.cw, cell.ch)
      const sctx = sc.getContext('2d')
      sctx.drawImage(sheetImg, cell.cellX, cell.cellY, cell.cw, cell.ch, 0, 0, cell.cw, cell.ch)
      sctx.globalCompositeOperation = 'source-in'
      sctx.fillStyle = `rgba(255,255,255,${alpha})`
      sctx.fillRect(0, 0, cell.cw, cell.ch)
      sctx.globalCompositeOperation = 'source-over'
      byAlpha.set(alpha, sc)
    }
    targetCtx.drawImage(sc, cell.ox, cell.oy)
  }

  window.qqmPrebakePhase2 = async (shotB64, opts = {}) => {
    const fastV2 = !!opts?.fastV2
    const fastV2Fixed = fastV2 && !!opts?.fastV2Fixed
    window.__qqmSaveTimings = opts?.debug ? [] : null
    window.__qqmAssets = {}
    try {
      const getImg = async (name) => {
        if (!shotB64[name]) throw new Error('缺少第一阶段截图: ' + name)
        return loadImgFromB64(shotB64[name])
      }
      // 拼接分批截图的大精灵表：整数坐标、关闭插值，逐像素还原为单张完整 sheet。
      for (const [file, meta] of Object.entries(P.chunkMeta || {})) {
        if (!meta || (meta.chunks || 1) <= 1) continue
        if (!shotB64[chunkFileName(file, 0)]) continue
        const full = makeCanvas(meta.cols * meta.cw + 4, meta.rows * meta.ch + 4)
        const fctx = full.getContext('2d')
        fctx.imageSmoothingEnabled = false
        for (let k = 0; k < meta.chunks; k++) {
          const name = chunkFileName(file, k)
          const tile = await getImg(name)
          const row = Math.min(meta.rows - 1, k * meta.rowsPerBatch)
          fctx.drawImage(tile, 0, row * meta.ch)
          delete shotB64[name]
        }
        await saveCanvas(full, file)
      }
      const { OX0, MW, MH } = P.lyricPlan
      const ev = P.ev
      let tbForStates = null, dpForStates = null

      // 1. flow_big 背景（已含 .flow 与 .page:before 合成）
      let flowBigCanvas = null
      {
        const bgImg = await getImg('bg_base.png')
        const FB_W = P.W + 2 * Math.round(P.W * 0.025)
        const FB_H = P.H + 2 * Math.round(P.H * 0.025)
        const c = makeCanvas(FB_W, FB_H)
        const ctx = c.getContext('2d')
        ctx.imageSmoothingEnabled = true
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(bgImg, 0, 0, P.W, P.H, 0, 0, FB_W, FB_H)
        await saveCanvas(c, 'flow_big.png')
        flowBigCanvas = c
        P.flowBig = {
          w: FB_W, h: FB_H,
          mx: Math.round(P.W * 0.025), my: Math.round(P.H * 0.025),
          ax: P.W * 0.022, ay: P.H * 0.016,
        }
      }

      // 2. 进度条静态层 2px 对齐
      {
        const ti = P.trackInfo
        const tbImg = await getImg('raw_track_base.png')
        const hpImg = await getImg('raw_track_hp.png')
        const tfImg = await getImg('raw_track_fill.png')
        const tb = padCropCanvas(tbImg, 0, 0, tbImg.width, tbImg.height, ti.trackClip.x, ti.trackClip.y)
        ev.tb = tb.ev
        tbForStates = tb.canvas
        const hp = padCropCanvas(hpImg, 0, 0, hpImg.width, hpImg.height, ti.trackClip.x, ti.trackClip.y)
        if (canvasHasAlpha(hp.canvas)) {
          await saveCanvas(hp.canvas, 'e_hp.png')
          ev.hp = hp.ev
        } else {
          ev.hp = null
        }
        const tf = padCropCanvas(tfImg, 0, 0, tfImg.width, tfImg.height, ti.fillClip.x, ti.fillClip.y)
        const tfTrim = trimCanvasAlpha(tf.canvas)
        await saveCanvas(tfTrim.canvas, 'e_tf.png')
        ev.tf = [tf.ev[0] + tfTrim.dx, tf.ev[1] + tfTrim.dy]
        ev.tfDx = ti.fillClip.x - ev.tf[0]
        ev.tfW = ti.fillClip.w
        ev.tfImg = [tfTrim.canvas.width, tfTrim.canvas.height]
      }

      // 3. 开场帧 2px 对齐
      for (let f = 0; f < P.introFrames; f++) {
        const im = await getImg(`raw_intro_${String(f).padStart(3, '0')}.png`)
        const out = padCropCanvas(im, 0, 0, im.width, im.height, P.introRegion.x, P.introRegion.y)
        await saveCanvas(out.canvas, `e_intro_${String(f).padStart(3, '0')}.png`)
      }

      // 4. 各媒体静态层与参数
      if (P.mediaStyle === 'vinyl') {
        const vi = P.vinylInfo
        const dpImg = await getImg('raw_deck_panel.png')
        const dp = padCropCanvas(dpImg, 0, 0, dpImg.width, dpImg.height, vi.deckRegion.x, vi.deckRegion.y)
        ev.dp = dp.ev
        dpForStates = dp.canvas

        const voImg = await getImg('raw_deck_vo.png')
        const vo = padCropCanvas(voImg, vi.voCrop.bx, vi.voCrop.by, vi.voCrop.bw, vi.voCrop.bh, vi.voAbs[0], vi.voAbs[1])
        ev.vo = vo.ev

        const arImg = await getImg('raw_deck_ar.png')
        const arr = padCropCanvas(arImg, vi.arCrop.bx, vi.arCrop.by, vi.arCrop.bw, vi.arCrop.bh, vi.arAbs[0], vi.arAbs[1])
        ev.ar = arr.ev

        const spImg = await getImg('raw_deck_sp.png')
        const sp = padCropCanvas(spImg, vi.spCrop.bx, vi.spCrop.by, vi.spCrop.bw, vi.spCrop.bh, vi.spAbs[0], vi.spAbs[1])
        ev.sp = sp.ev

        const abImg = await getImg('raw_deck_ab.png')
        const ab = padCropCanvas(abImg, vi.abCrop.bx, vi.abCrop.by, vi.abCrop.bw, vi.abCrop.bh, vi.abAbs[0], vi.abAbs[1])
        ev.ab = ab.ev

        // 把静态层与动态转盘/唱臂合成为单张精灵表，减少 ffmpeg 逐帧 overlay 次数（像素顺序与逐层叠加一致）
        const regionOf = (boxes) => {
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
          for (const b of boxes) {
            x0 = Math.min(x0, b[0]); y0 = Math.min(y0, b[1])
            x1 = Math.max(x1, b[0] + b[2]); y1 = Math.max(y1, b[1] + b[3])
          }
          x0 = evenFloor(x0); y0 = evenFloor(y0)
          const w = Math.ceil(x1) - x0 + ((Math.ceil(x1) - x0) & 1)
          const h = Math.ceil(y1) - y0 + ((Math.ceil(y1) - y0) & 1)
          return { x: x0, y: y0, w, h }
        }
        const buildCombined = async (srcName, meta, staticBefore, staticAfter, outName, boxes) => {
          const srcImg = await getImg(srcName)
          const region = regionOf(boxes)
          const cols = meta.cols, rows = meta.rows
          const out = makeCanvas(cols * region.w + 4, rows * region.h + 4)
          const octx = out.getContext('2d')
          for (let i = 0; i < meta.count; i++) {
            const cellX = 2 + (i % cols) * region.w
            const cellY = 2 + Math.floor(i / cols) * region.h
            const dx = cellX + 2 - region.x, dy = cellY + 2 - region.y
            for (const layer of staticBefore) {
              octx.drawImage(layer.canvas, dx + layer.ev[0], dy + layer.ev[1])
            }
            // 动态 cell（沿用原精灵表的裁剪与叠加位置）
            octx.drawImage(
              srcImg,
              (i % meta.cols) * meta.cw + (2 - meta.ev[2]),
              Math.floor(i / meta.cols) * meta.ch + (2 - meta.ev[3]),
              meta.cw + 2, meta.ch + 2,
              dx + meta.ev[0], dy + meta.ev[1], meta.cw + 2, meta.ch + 2
            )
            for (const layer of staticAfter) {
              octx.drawImage(layer.canvas, dx + layer.ev[0], dy + layer.ev[1])
            }
          }
          await saveCanvas(out, outName)
          return {
            cw: region.w, ch: region.h, cols, rows, count: meta.count,
            ev: evenPos(region.x - 2, region.y - 2),
          }
        }
        // 顺序：conic -> e_vo -> e_ar；arm 顺序：e_sp -> e_ab -> p_arm
        const scOld = vi.conic
        const armOld = vi.arm
        const scRegionBoxes = [
          [scOld.ev[0], scOld.ev[1], scOld.cw + 2, scOld.ch + 2],
          [vo.ev[0], vo.ev[1], vo.canvas.width, vo.canvas.height],
          [arr.ev[0], arr.ev[1], arr.canvas.width, arr.canvas.height],
        ]
        vi.conic = await buildCombined('p_conic.png', scOld, [], [vo, arr], 'p_conic.png', scRegionBoxes)
        const armRegionBoxes = [
          [armOld.ev[0], armOld.ev[1], armOld.cw + 2, armOld.ch + 2],
          [sp.ev[0], sp.ev[1], sp.canvas.width, sp.canvas.height],
          [ab.ev[0], ab.ev[1], ab.canvas.width, ab.canvas.height],
        ]
        vi.arm = await buildCombined('p_arm.png', armOld, [sp, ab], [], 'p_arm.png', armRegionBoxes)
      } else if (P.mediaStyle === 'cd') {
        const post = P.cdInfo.postRegion
        const c1 = await getImg('raw_cd_case.png')
        const r1 = padCropCanvas(c1, 0, 0, c1.width, c1.height, post.x, post.y)
        await saveCanvas(r1.canvas, 'e_cdcase.png'); ev.cdcase = r1.ev
        const c2 = await getImg('raw_cd_jacket.png')
        const r2 = padCropCanvas(c2, 0, 0, c2.width, c2.height, post.x, post.y)
        await saveCanvas(r2.canvas, 'e_cdjacket.png'); ev.cdjacket = r2.ev
      }

      // 5. 歌词 sheet -> la_i 与 state 图
      //    fastV2：静态底图 + 轻量歌词带状态图（或固定透明度）+ 预烘焙时间×列亮度表
      let stBand = null
      if (fastV2) {
        const sheetImg = await getImg('lyric_sheet.png')
        const overlayImg = await getImg('overlay.png')
        const lineMetas = P.lyricPlan.cellsByLine

        // 5a. 静态底图：overlay/进度条底/黑胶面板全片只画一次，替代逐 run 的全屏 st_NNN.png
        const baseC = makeCanvas(P.W, P.H)
        const bctx = baseC.getContext('2d')
        bctx.drawImage(overlayImg, 0, 0)
        if (tbForStates) bctx.drawImage(tbForStates, ev.tb[0], ev.tb[1])
        if (dpForStates) bctx.drawImage(dpForStates, ev.dp[0], ev.dp[1])

        // 歌词带边界：只覆盖歌词区域，状态图从 1120x1792 全屏降到约 1028x600 透明带
        let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity
        for (const lm of lineMetas) {
          for (const c of [lm.c1, lm.tr]) {
            if (!c) continue
            bx0 = Math.min(bx0, c.ox); by0 = Math.min(by0, c.oy)
            bx1 = Math.max(bx1, c.ox + c.cw); by1 = Math.max(by1, c.oy + c.ch)
          }
        }
        if (!Number.isFinite(bx0)) { bx0 = 0; by0 = 0; bx1 = 1; by1 = 1 }
        const bandX = evenFloor(Math.max(0, bx0 - 2)), bandY = evenFloor(Math.max(0, by0 - 2))
        const bandW = Math.min(P.W - bandX, Math.ceil(bx1 + 2) - bandX)
        const bandH = Math.min(P.H - bandY, Math.ceil(by1 + 2) - bandY)
        const drawStateLine = (ctx, i, act, oxOff, oyOff) => {
          const lm = lineMetas[i]
          if (!lm || !lm.c1) return
          if (i === act) {
            if (lm.tr) drawTintedAlpha(ctx, sheetImg, { ...lm.tr, ox: lm.tr.ox - oxOff, oy: lm.tr.oy - oyOff }, 0.56)
            return
          }
          const past = i < act
          const it = P.lineGeom[i]
          // 固定透明度档取「已唱/未唱」两档的中值，最小化全曲相对旧逐状态图的平均色差
          const alpha = fastV2Fixed
            ? (it.worded ? 0.48 : 0.43)
            : past ? (it.worded ? 0.62 : 0.55) : (it.credit ? 0.34 : 0.30)
          drawTintedAlpha(ctx, sheetImg, { ...lm.c1, ox: lm.c1.ox - oxOff, oy: lm.c1.oy - oyOff }, alpha)
          if (lm.tr) drawTintedAlpha(ctx, sheetImg, { ...lm.tr, ox: lm.tr.ox - oxOff, oy: lm.tr.oy - oyOff }, fastV2Fixed ? 0.49 : past ? 0.56 : 0.42)
        }
        if (fastV2Fixed) {
          for (let i = 0; i < lineMetas.length; i++) drawStateLine(bctx, i, -1, 0, 0)
          stBand = null
        } else {
          const bandC = makeCanvas(bandW, bandH)
          const bandCtx = bandC.getContext('2d')
          for (let ri = 0; ri < P.runs.length; ri++) {
            const act = P.runs[ri][2]
            bandCtx.clearRect(0, 0, bandW, bandH)
            for (let i = 0; i < lineMetas.length; i++) drawStateLine(bandCtx, i, act, bandX, bandY)
            await saveCanvas(bandC, `stband_${String(ri).padStart(3, '0')}.png`)
          }
          stBand = { x: bandX, y: bandY, w: bandW, h: bandH }
        }
        await saveCanvas(baseC, 'static_base.png')

        // 5a-2. 低端档静态背景：背景不漂移时把 flow 中心区与 static_base 预合成为一张不透明图，
        // ffmpeg 不再逐帧做全屏 crop + RGBA overlay（手机上省约 1/4 合成耗时）
        if (fastV2Fixed && opts?.bgStatic && flowBigCanvas) {
          const bgc = makeCanvas(P.W, P.H)
          const bgctx = bgc.getContext('2d')
          bgctx.drawImage(flowBigCanvas, P.flowBig.mx, P.flowBig.my, P.W, P.H, 0, 0, P.W, P.H)
          bgctx.drawImage(baseC, 0, 0)
          await saveCanvas(bgc, 'flow_static.png')
        }

        // 5b. 活动行字形 alpha 蒙版 la_i 与 white_fill（与旧路径逐像素一致）
        const laC = makeCanvas(MW, MH)
        const laCtx = laC.getContext('2d')
        for (let i = 0; i < lineMetas.length; i++) {
          const { cS } = lineMetas[i]
          if (!cS) continue
          laCtx.clearRect(0, 0, MW, MH)
          drawTintedAlpha(laCtx, sheetImg, { ...cS, ox: cS.ox - OX0, oy: cS.oy - (cS.oy & ~1) }, 1.0)
          await saveCanvas(laC, `la_${i}.png`)
        }
        laCtx.clearRect(0, 0, MW, MH)
        await saveCanvas(laC, 'la_blank.png')
        {
          const black = makeCanvas(MW, 1)
          const bctx = black.getContext('2d')
          bctx.fillStyle = '#000'
          bctx.fillRect(0, 0, MW, 1)
          await saveCanvas(black, 'one_row.png')
          const white = makeCanvas(MW, MH)
          const wctx = white.getContext('2d')
          wctx.fillStyle = '#fff'
          wctx.fillRect(0, 0, MW, MH)
          await saveCanvas(white, 'white_fill.png')
        }

        // 5c. 预烘焙「全局帧 × 列」亮度表 mask_lut.png，替代 ffmpeg 巨型 geq 嵌套 if
        // fastV2Fixed 静底已含活动行字形（alpha a0），此处按 a0+(1-a0)*lut=target 反解活动层亮度，
        // 消除重影且保持点亮曲线；只写活动行跨度内的列，未写列保持 (0,0,0,0)（灰度亮度 0）。
        const lutC = makeCanvas(MW, P.frames)
        const lctx = lutC.getContext('2d')
        const lutImg = lctx.createImageData(MW, P.frames)
        const data = lutImg.data
        const runs = P.runs
        const endSong = Number(P.end)
        const DUR_G = Number(P.duration) || 1
        const lutScale = fastV2Fixed ? 1 : 1.032
        const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v)
        for (let f = 0; f < P.frames; f++) {
          const TG = f / P.fps
          const SG = Number(P.start) + (Number(P.end) - Number(P.start)) * clamp01(TG / DUR_G)
          let ri = 0
          while (ri < runs.length - 1 && runs[ri][1] <= f) ri++
          const act = runs[ri][2]
          const it = act >= 0 ? P.lineGeom[act] : null
          if (!it) continue
          const rowOff = f * MW * 4
          const a0 = fastV2Fixed ? (it.worded ? 0.48 : 0.43) : 0
          const setSpan = (xa, xb, v) => {
            const c = Math.round(255 * clamp01(a0 > 0 ? (v - a0) / (1 - a0) : v))
            if (c <= 0) return
            const x0 = Math.max(0, Math.ceil(xa)), x1 = Math.min(MW - 1, Math.floor(xb))
            for (let x = x0; x <= x1; x++) {
              const o = rowOff + x * 4
              data[o] = c; data[o + 1] = c; data[o + 2] = c; data[o + 3] = 255
            }
          }
          if (!it.worded || !it.spans?.length) {
            const lnW = Math.max(1, Number(it.w) || 100)
            const cx = Number(it.x) + lnW / 2
            const fromT = Number(P.timesFor[act]) || 0
            const nextT = act + 1 < P.timesFor.length ? Number(P.timesFor[act + 1]) : endSong
            const span = Math.max(0.15, nextT - fromT)
            const fx = Math.min(lnW, Math.max(0, (SG - fromT) / span * lnW))
            const half = Math.max(1e-6, 0.01 * lnW)
            const scale = lutScale
            const xOfLx = (lx) => cx + scale * (lx - lnW / 2) - OX0 - 0.5
            const xFade0 = xOfLx(fx), xFade1 = xOfLx(fx + half)
            setSpan(xOfLx(0), xFade0, 1)
            const xa = Math.max(0, Math.ceil(xFade0)), xb = Math.min(MW - 1, Math.ceil(xFade1))
            for (let x = xa; x <= xb; x++) {
              const lx = (OX0 + x + 0.5 - cx) / scale + lnW / 2
              setSpan(x, x, 1 - 0.7 * clamp01((lx - fx) / half))
            }
          } else {
            const scale = lutScale
            const cx = Number(it.x) + Number(it.w) / 2
            const ranges = []
            for (let k = 0; k < it.spans.length && k < it.times.length; k++) {
              const sp = it.spans[k]
              const at = Number(it.times[k])
              const until = Math.max(at + 0.02, Number(it.ends[k]))
              const lx0 = Number(it.x) + Number(sp.x)
              const lx1 = lx0 + Number(sp.w)
              ranges.push([cx + scale * (lx0 - cx), cx + scale * (lx1 - cx), at, until])
            }
            if (ranges.length) {
              setSpan(ranges[0][0] - OX0 - 0.5, ranges[ranges.length - 1][1] - OX0 - 0.5 - 1e-6, 0.3)
              // 与旧 geq「按字序升序找第一个 x1 覆盖当前列」等价：倒序覆盖使靠前字跨度优先
              for (let k = ranges.length - 1; k >= 0; k--) {
                const [x0, x1, at, until] = ranges[k]
                const v = 0.3 + 0.62 * clamp01((SG - at) / Math.max(0.02, until - at))
                setSpan(x0 - OX0 - 0.5, x1 - OX0 - 0.5 - 1e-6, v)
              }
            }
          }
        }
        lctx.putImageData(lutImg, 0, 0)
        await saveCanvas(lutC, 'mask_lut.png')

        // 5d. 进度条填充 1 行/帧的亮度表 tf_lut.png，替代 ffmpeg 每帧 geq（实测单段省约 18%）
        const tfW = ev.tfImg ? ev.tfImg[0] : 1
        const tfH = ev.tfImg ? ev.tfImg[1] : 1
        const tfDx = Number(ev.tfDx) || 0
        const tfFillW = Number(ev.tfW) || tfW
        const tflC = makeCanvas(tfW, P.frames)
        const tflCtx = tflC.getContext('2d')
        const tflImg = tflCtx.createImageData(tfW, P.frames)
        const tfl = tflImg.data
        const SG0 = Number(P.start), SGSpan = Number(P.end) - SG0
        const DUR0 = Number(P.duration) || 1, TOTAL0 = Number(P.total) || Math.max(P.end, 1)
        for (let f = 0; f < P.frames; f++) {
          const SG = SG0 + SGSpan * clamp01((f / P.fps) / DUR0)
          const edge = clamp01(SG / TOTAL0) * tfFillW - tfDx
          const rowOff = f * tfW * 4
          const last = Math.min(tfW - 1, Math.max(-1, Math.ceil(edge) - 1))
          for (let x = 0; x <= last; x++) {
            const o = rowOff + x * 4
            tfl[o] = 255; tfl[o + 1] = 255; tfl[o + 2] = 255; tfl[o + 3] = 255
          }
        }
        tflCtx.putImageData(tflImg, 0, 0)
        await saveCanvas(tflC, 'tf_lut.png')
      } else {
        const sheetImg = await getImg('lyric_sheet.png')
        const overlayImg = await getImg('overlay.png')
        const laC = makeCanvas(MW, MH)
        const laCtx = laC.getContext('2d')
        for (let i = 0; i < P.lyricPlan.cellsByLine.length; i++) {
          const { cS } = P.lyricPlan.cellsByLine[i]
          if (!cS) continue
          laCtx.clearRect(0, 0, MW, MH)
          drawTintedAlpha(laCtx, sheetImg, { ...cS, ox: cS.ox - OX0, oy: cS.oy - (cS.oy & ~1) }, 1.0)
          await saveCanvas(laC, `la_${i}.png`)
        }
        laCtx.clearRect(0, 0, MW, MH)
        await saveCanvas(laC, 'la_blank.png')
        {
          const black = makeCanvas(MW, 1)
          const bctx = black.getContext('2d')
          bctx.fillStyle = '#000'
          bctx.fillRect(0, 0, MW, 1)
          await saveCanvas(black, 'one_row.png')
          const white = makeCanvas(MW, MH)
          const wctx = white.getContext('2d')
          wctx.fillStyle = '#fff'
          wctx.fillRect(0, 0, MW, MH)
          await saveCanvas(white, 'white_fill.png')
        }

        const stC = makeCanvas(P.W, P.H)
        const sctx = stC.getContext('2d')
        const lineMetas = P.lyricPlan.cellsByLine
        for (let ri = 0; ri < P.runs.length; ri++) {
          const act = P.runs[ri][2]
          sctx.globalAlpha = 1
          sctx.clearRect(0, 0, P.W, P.H)
          sctx.drawImage(overlayImg, 0, 0)
          if (tbForStates) sctx.drawImage(tbForStates, ev.tb[0], ev.tb[1])
          if (dpForStates) sctx.drawImage(dpForStates, ev.dp[0], ev.dp[1])
          for (let i = 0; i < P.lineGeom.length; i++) {
            const lm = lineMetas[i]
            if (!lm || !lm.c1) continue
            if (i === act) {
              if (lm.tr) drawTintedAlpha(sctx, sheetImg, lm.tr, 0.56)
              continue
            }
            const past = i < act
            const it = P.lineGeom[i]
            const alpha = past ? (it.worded ? 0.62 : 0.55) : (it.credit ? 0.34 : 0.30)
            drawTintedAlpha(sctx, sheetImg, lm.c1, alpha)
            if (lm.tr) drawTintedAlpha(sctx, sheetImg, lm.tr, past ? 0.56 : 0.42)
          }
          await saveCanvas(stC, `st_${String(ri).padStart(3, '0')}.png`)
        }
      }

      // 清理临时 DOM 与覆盖样式，恢复页面以便回退
      document.getElementById(P.sheetStyleId)?.remove()
      if (P.sheetEl) { P.sheetEl.remove(); P.sheetEl = null }

      return {
        ok: true,
        assets: window.__qqmAssets,
        debugTimings: window.__qqmSaveTimings || undefined,
        style: P.mediaStyle,
        width: P.W, height: P.H, fps: P.fps, frames: P.frames,
        duration: P.duration, start: P.start, end: P.end, total: P.total, tempo: P.tempo,
        introDuration: P.introDuration, introFrames: P.introFrames,
        flowBig: P.flowBig,
        OX0, MW, MH,
        runs: P.runs,
        timesFor: P.timesFor,
        lyrics: P.lineGeom.map((it, i) => {
          const c = P.lyricPlan.cellsByLine[i] || {}
          return {
            x: it.x, y: it.y, w: it.w, h: it.h,
            credit: it.credit, worded: it.worded,
            times: it.times, ends: it.ends, spans: it.spans,
            oyS: c.cS ? c.cS.oy : 0,
          }
        }),
        ev: P.ev,
        track: { thumbA: P.trackInfo.xBase, w: P.trackInfo.w, thumbY: P.trackInfo.y, fillClip: P.trackInfo.fillClip, trackClip: P.trackInfo.trackClip },
        clock: P.clockInfo,
        eq: P.eqInfo,
        chips: P.chInfo,
        play: P.playInfo,
        fastV2,
        bgStatic: Boolean(fastV2Fixed && opts?.bgStatic && flowBigCanvas),
        stBand,
        maskLut: fastV2,
        tfLut: fastV2,
        vinyl: P.vinylInfo ? { art: P.vinylInfo.art || null, conic: P.vinylInfo.conic, arm: P.vinylInfo.arm } : null,
        cd: P.cdInfo ? { disc: P.cdInfo.disc } : null,
        cas: P.casInfo,
      }
    } finally {
      document.getElementById(P.sheetStyleId)?.remove()
      if (P.sheetEl) { P.sheetEl.remove(); P.sheetEl = null }
    }
  }
})()
