// A single normalized timeline drives both Playwright and Puppeteer captures.
(() => {
  if (!document.querySelector('.qm-sleeve, .deck')) return false
  const style = document.createElement('style')
  style.textContent = `
    .qm-sleeve[data-media="vinyl"] .qm-record { translate:var(--draw) 0 }
    .qm-sleeve[data-media="vinyl"] .qm-sticker,.deck .art {rotate:var(--spin)}
    .deck .arm {z-index:3}
    .deck .vinyl {transform:translateX(var(--reach))}
    .qm-pocket {position:absolute;inset:-8% -3% -9% -12%;z-index:2;overflow:hidden;
      mask-image:linear-gradient(90deg,transparent,#000 4%)}
    .qm-pocket .qm-jacket {
      top:12%;height:75%;left:0;bottom:auto;transform:translateX(var(--pocket)) rotate(-4deg);
      border-radius:2%;background:#eee
    }
    .qm-pocket {filter:drop-shadow(4px 7px 5px #080d184d)}
    .qm-pocket img {position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
    .qm-sleeve[data-media="cd"] {transform:translateX(var(--tray)) scale(var(--fit))}
    .qm-sleeve[data-media="cd"] .qm-jacket {
      transform-origin:left center;transform:perspective(1200px) rotateY(var(--hinge));
      overflow:visible;box-shadow:inset 0 0 0 1px #ffffffbc,0 2px 0 #96a3b4,0 8px 14px -5px #060d1c73;
      background:linear-gradient(128deg,#fff2,transparent 52%,#ffffff26)
    }
    .qm-sleeve[data-media="cd"] .qm-jacket img {
      display:block;inset:3% 5% 3% 7%;width:88%;height:94%;transform:scaleX(-1);
      opacity:var(--inside);background:#eee
    }
    .qm-sleeve[data-media="cd"] .qm-jacket:before {
      content:"";position:absolute;inset:0;border-radius:inherit;opacity:var(--inside);
      background:linear-gradient(90deg,#5a6673,#eef4ff 4%,#8893a1 7%,#f2f6fa 92%,#a2afbc 99%)
    }
    .qm-sleeve[data-media="cd"] .qm-record {rotate:var(--disc)}
    .qm-sleeve[data-media="cd"] .qm-sticker:after {rotate:calc(-1 * var(--disc))}
    .qm-sleeve[data-media="cd"] .qm-record:after {
      content:"";position:absolute;inset:0;border-radius:50%;mix-blend-mode:screen;
      background:repeating-conic-gradient(from var(--prism),transparent 0deg 36deg,#809dfa3b 45deg,
        #ce8bfd66 51deg,#ff89bc7a 55deg,#ffd58785 59deg,#ffffffe3 61deg,#92ffd077 64deg,
        #84dfff66 69deg,transparent 86deg 180deg);
      mask-image:radial-gradient(closest-side,transparent 23%,#0005 38%,#0009 75%,#000 92%)
    }

    .qm-sleeve[data-media="cd"] .qm-jacket:after {
      background:linear-gradient(90deg,#828d9f99,#fff8 3%,#16203555 5%,transparent 8%),
        linear-gradient(118deg,transparent 34%,#fff4 48%,#fff1 50%,transparent 65%) var(--sweep) 0/260% 100%
    }
    .qm-tape-body {position:relative;flex:none;transform-style:preserve-3d;
      transform:perspective(860px) rotateZ(var(--bank)) rotateX(var(--flip))}
    .qm-tape-body > .qm-sleeve[data-media="cassette"] {
      position:absolute;inset:0;width:100%;height:100%;backface-visibility:hidden;
      transform:translateZ(var(--depth));filter:none;box-shadow:inset 0 0 0 1px #fff,inset 0 0 0 3px #65728055,inset 0 0 0 4px #fffa;
    }
    .qm-tape-body > .qm-sleeve[data-media="cassette"].qm-back {
      transform:rotateX(180deg) translateZ(var(--depth));--face:"B"
    }
    .qm-back .qm-jacket img:last-child {object-position:50% 75%}
    .qm-tape-body .qm-record:before {rotate:var(--feed)}
    .qm-tape-body .qm-record:after {rotate:var(--take)}
    .qm-edge {position:absolute;left:3%;width:94%;height:calc(2 * var(--depth));
      top:calc(99.5% - var(--depth));transform:rotateX(-90deg);border-radius:5%;border:1px solid #eef3fb;
      background:linear-gradient(90deg,#a8b2bf,#e8edf3 10%,#7e8a99 19%,#252932 20% 31%,#cad5df 32% 38%,
        #302522 39% 61%,#cad5df 62% 68%,#252932 69% 80%,#7e8a99 81%,#e8edf3 90%,#a8b2bf)}
    .qm-edge:after {content:"";position:absolute;inset:8% 3%;border-radius:3px;
      background:linear-gradient(0deg,#20283644,transparent 13%,#ffffff48 42%,#10142255 48%,transparent 57%,#fff7);
      box-shadow:inset 0 0 0 1px #27354944}
    .qm-edge.top {top:calc(.5% - var(--depth));background:linear-gradient(#778394,#d6dfe8 38%,#8592a5 50%,#d6dfe8 65%,#7e8a99)}
    .qm-tape-shadow {filter:drop-shadow(0 8px 7px #080d1938);flex:none}
  `
  document.head.append(style)
  const deck = document.querySelector('.deck')
  if (deck) {
    const pocket = document.createElement('div')
    pocket.className = 'qm-pocket'
    const jacket = document.createElement('div')
    jacket.className = 'qm-jacket'
    for (const img of deck.querySelectorAll('.art img')) jacket.append(img.cloneNode())
    pocket.append(jacket)
    deck.append(pocket)
  }
  // Opposite faces and two actual edges keep the cassette visible at 90 degrees.
  for (const tape of document.querySelectorAll('.qm-sleeve[data-media="cassette"]')) {
    const {width,height} = tape.getBoundingClientRect()
    const shell = document.createElement('div')
    shell.className = 'qm-tape-shadow'
    shell.style.cssText = 'width:'+width+'px;height:'+height+'px;--depth:'+width*.045+'px'
    const body = document.createElement('div')
    body.className = 'qm-tape-body'
    body.style.height = '100%'
    const back = tape.cloneNode(true)
    back.classList.add('qm-back')
    tape.replaceWith(shell)
    shell.append(body)
    body.append(tape,back)
    for (const edge of ['top','bottom']) {
      const side = document.createElement('div')
      side.className = 'qm-edge '+edge
      body.append(side)
    }
  }
  const large = !!document.querySelector('.qm-player')
  const ease = x => {const v = Math.min(1,Math.max(0,x));return v*v*(3-2*v)}
  function paint(tile,t) {
    const arm = tile.querySelector('.arm > g')
    const ramp = (a,b) => ease((t-a)/(b-a))
    const wave = Math.sin(2*Math.PI*t)
    // Open once. The printed disc turns under a stationary retaining hub.
    const open = ramp(.02,.46)
    const discOpen = ramp(.12,59/60)
    // CD 盒打开后光盘持续匀速旋转（与黑胶 1 圈/秒一致），不再转一圈就停
    const disc = 360*(t <= 59/60 ? discOpen : 1 + (t-59/60)/.47)
    const hinge = 169*open
    // Reframe only as the lid extends beyond the hinge.
    const extension = ease((open-.28)/.59)
    // One-way cue: pull the record out, seat it, then start the platter and lower the arm.
    const draw = ramp(.04,.45)
    const sleeve = ramp(.08,.51)
    const reach = ramp(.04,.27)*(1-ramp(.28,.50))
    const park = 1-ramp(.55,.78)
    // Integrate a short acceleration into steady clockwise rotation.
    const elapsed = Math.max(0,t-.47)
    const turn = (elapsed < .12 ? elapsed*elapsed/.24 : elapsed-.06)/.47
    const flip = ramp(.09,.44)+ramp(.60,.96)
    const travel = Math.sin(Math.PI*t)**2
    const spec = {
      hinge: -hinge+'deg',inside: hinge>90 ? 1 : 0,
      tray: (large?29:24)*extension+'%', fit: 1-(large ? .39 : .515)*extension,
      disc: disc+'deg',prism: (180*t-35-disc)+'deg',sweep: 100*(1-ease(t))+'%',
      draw: -42*(1-draw)+'%',
      pocket:(21-131*sleeve)+'%',reach:18*reach+'%',
      spin:360*turn+'deg',groove:12+9*Math.sin(2*Math.PI*turn)+'deg',
      flip:180*flip+'deg',bank:-3*wave+'deg',feed:720*t+'deg',take:1080*t+'deg',
      left:43-15*travel+'%',right:25+15*travel+'%',
    }
    for (const [key,value] of Object.entries(spec)) tile.style.setProperty('--'+key,String(value))
    if (arm) arm.setAttribute('transform','rotate('+(13-19*park)+' 279 49)')
  }
  // Snapshot the immutable artwork once; composite only the moving rectangle.
  const card = document.querySelector('.page') || document.querySelector('.card') || document.body
  const rect = card.getBoundingClientRect()
  const width = Math.ceil(rect.width), height = Math.ceil(rect.height)
  const parts = [...card.querySelectorAll('.deck,.qm-tape-shadow,.qm-sleeve:not([data-media="cassette"])')].map(node => {
    const box = node.getBoundingClientRect()
    const x = box.left-rect.left, y = box.top-rect.top
    return {node,x,y,w:box.width,h:box.height}
  }).filter(p => p.w && p.h)
  if (!parts.length) return false
  const margin = parts.some(p => p.w>180) ? 50 : 24
  const even = n => 2*Math.floor(n/2)
  const x = Math.max(0,even(Math.min(...parts.map(p => p.x))-margin))
  const y = Math.max(0,even(Math.min(...parts.map(p => p.y))-margin))
  const w = even(Math.min(width,Math.max(...parts.map(p => p.x+p.w))+margin)-x)
  const h = even(Math.min(height,Math.max(...parts.map(p => p.y+p.h))+margin)-y)
  // Limit the working surface on low-memory machines. Every batch divides 60.
  const [cols,rows] = [[5,3],[5,2],[4,1],[2,1],[1,1]].find(([c,r]) =>
    c*w<=4096 && r*h<=4096 && c*r*w*h<=1600000 && c*r*parts.length<=80) || [1,1]
  for (const p of parts) p.node.style.visibility = 'hidden'
  const tiles = []
  window.qqmAtlas = async png => {
    const bg = new Image()
    bg.src = 'data:image/png;base64,'+png
    await bg.decode()
    const atlas = document.createElement('div')
    atlas.style.cssText = 'position:absolute;top:0;left:0;display:grid;grid-template-columns:repeat('+cols+','+w+'px)'
    for (let i=0; i<cols*rows; i++) {
      const tile = document.createElement('div')
      tile.style.cssText = 'position:relative;overflow:hidden;width:'+w+'px;height:'+h+'px'
      tile.style.backgroundImage = 'url('+bg.src+')'
      tile.style.backgroundPosition = -x+'px '+(-y)+'px'
      for (const p of parts) {
        const copy = p.node.cloneNode(true)
        Object.assign(copy.style,{position:'absolute',visibility:'visible',margin:0,
          left:(p.x-x)+'px',top:(p.y-y)+'px',width:p.w+'px',height:p.h+'px'})
        tile.append(copy)
      }
      atlas.append(tile)
      tiles.push(tile)
    }
    document.body.replaceChildren(atlas)
    await Promise.allSettled([...atlas.querySelectorAll('img')].map(img => img.decode()))
  }
  window.qqmBatch = async offset => {
    tiles.forEach((tile,i)=>paint(tile,(offset+i)/60))
    // Let Chromium commit every tile, including offscreen composited layers.
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  }
  // Standalone video cards reuse the same opening/playing timeline on the live card.
  window.qqmMotionRoot = card
  window.qqmPaintIntro = (root,t) => paint(root,t)
  return {x,y,w,h,cols,rows,base:{x:rect.left+scrollX,y:rect.top+scrollY,width,height,scale:1}}
})()
