import { lyric } from './api.js'
import { renderCard } from './render.js'
import { logWarn } from './log.js'
import { cardOutputModeOf } from './theme.js'

const clock = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
const META = /\[(?:ar|al|ti|by|offset|length|re|ve|ver|id|language|kana|hash|sign|tool|encoding|au|composer|publisher|bpm|total):[^\]]*\]/gi
const WIDTHS = [920,1120,1440]
const TWO_COLUMN_LIMIT = 88

function decodeEntities(raw) {
  const named={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',copy:'©',hellip:'…',mdash:'—',ndash:'–',lsquo:'‘',rsquo:'’',ldquo:'“',rdquo:'”'}
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,(all,key)=>{
    if(key[0]!=='#')return named[key.toLowerCase()]??all
    const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):parseInt(key.slice(1),10)
    return String.fromCodePoint(n<=0||n>0x10ffff||(n>=0xd800&&n<=0xdfff)?0xfffd:n)
  })
}
export function lyricRecords(raw) {
  const text=decodeEntities(String(raw||'')).replace(/\ufeff/g,'').replace(/<br\s*\/?>/gi,'\n').replace(META,'')
  const records=[]
  for(let line of text.split(/\r\n?|\n/)){
    line=line.trim();const times=[];let m
    while((m=line.match(/^\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\]/))){
      times.push(+m[1]*60 + +m[2]+Number('0.'+(m[3]||'0')))
      line=line.slice(m[0].length).trimStart()
    }
    line=line.replace(/<\d+,\d+(?:,\d+)?>|<\d{1,4}:\d{2}(?:[.:]\d{1,3})?>/g,'').replace(/<\/?(?:font|span|b|i)(?:\s[^>]*)?>/gi,'').trim()
    if(line)for(const time of times.length?times:[null])records.push({time,text:line})
  }
  if(records.every(row=>row.time!=null))records.sort((a,b)=>a.time-b.time)
  return records
}
function balancedColumns(rows,count){
  const columns=[];let start=0,remaining=rows.reduce((n,r)=>n+r.cost,0)
  for(let index=0;index<count;index++){
    const left=count-index
    if(left===1){columns.push(rows.slice(start));break}
    const target=remaining/left;let used=0,best=start+1,distance=Infinity
    for(let stop=start+1;stop<=rows.length-left+1;stop++){
      used+=rows[stop-1].cost;const delta=Math.abs(used-target)
      if(delta<distance){best=stop;distance=delta}
    }
    const column=rows.slice(start,best);columns.push(column)
    remaining-=column.reduce((n,r)=>n+r.cost,0);start=best
  }
  return columns
}
export function playerPages(song,raw){
  const records=lyricRecords(raw),pages=[[]];let units=0
  for(const {time,text} of records){
    const chars=Array.from(text),credit=/^(?:作词|作曲|编曲|制作人|混音|录音|词|曲)\s*[:：]/.test(text)
    for(let pos=0;pos<chars.length;pos+=360){
      const part=chars.slice(pos,pos+360),width=part.reduce((n,c)=>n+(/\s/.test(c)?7:c.codePointAt(0)<=255?11:20),0)
      const cost=Math.max(1,Math.ceil(width/380))
      if(pages.at(-1).length&&units+cost>384){pages.push([]);units=0}
      pages.at(-1).push({text:part.join(''),time,cost,credit});units+=cost
    }
  }
  const duration=String(song.duration||'').match(/^(\d+):(\d{2})$/)
  const total=Math.max(0,Math.floor(Number(song.interval)||0))||(duration?+duration[1]*60 + +duration[2]:0)
  return pages.map((rows,number)=>{
    const count=Math.min(rows.length || 1, rows.reduce((n,r)=>n+r.cost,0) > TWO_COLUMN_LIMIT ? 3 : 2)
    let columns=balancedColumns(rows,count)
    for(const column of columns){
      let last=0,previous=null
      column.forEach((row,i)=>{
        const time=row.time,gap=time!=null&&previous!=null&&time-previous>=7
        if(!row.credit&&(i===0||column[i-1].credit||gap||i-last>=6)){
          row.lead=true;row.mark=time==null?'':clock(Math.floor(time));last=i
        }
        previous=time
      })
    }
    if(!rows.length)columns=[[{text:'暂无可用歌词'}]]
    return {
      songName:song.songName||'未知歌曲',singerName:song.singerName||'未知歌手',albumName:song.albumName||'',
      cover:/^https?:\/\//i.test(song.cover)?song.cover:'',duration:total?clock(total):'--:--',
      columns,columnCount:count,cardWidth:WIDTHS[count-1],lyricFontSize:count===1?24:22,
      left:columns[0],right:columns.slice(1).flat(),lines:rows.length?rows.map(r=>r.text):['暂无可用歌词'],
      countLabel:records.length?'共 '+records.length+' 行':'',
      footer:pages.length>1?String(number+1).padStart(2,'0')+' / '+String(pages.length).padStart(2,'0'):''
    }
  })
}

function firstTimedRow(page) {
  for (const column of page.columns || [page.left || []]) {
    for (const row of column || []) {
      if (row && row.time != null) return Number(row.time)
    }
  }
  return null
}

/**
 * 给播放器页补上视频卡片所需的时间边界（interval / pageStart / pageEnd）。
 * 只在发送播放器时附加，playerPages() 的输出保持与 Python lyric_layout.py 对拍测试一致。
 */
export function addTimelineBounds(pages, total) {
  const normalizedTotal = Math.max(0, Math.floor(Number(total) || 0))
  const bounds = []
  pages.forEach((page, index) => {
    let start = firstTimedRow(page)
    if (start === null) start = bounds.length ? bounds[bounds.length - 1][1] : 0
    const next = index + 1 < pages.length ? firstTimedRow(pages[index + 1]) : null
    let end
    if (next !== null && next > start) end = next
    else if (normalizedTotal > start) end = normalizedTotal
    else {
      let last = start
      for (const column of page.columns || [page.left || []]) {
        for (const row of column || []) {
          if (row && row.time != null) last = Math.max(last, Number(row.time))
        }
      }
      end = Math.max(last, start) + 30
    }
    bounds.push([start, Math.max(end, start + 1)])
  })
  return pages.map((page, index) => ({
    ...page,
    interval: normalizedTotal,
    pageStart: bounds[index][0],
    pageEnd: bounds[index][1],
  }))
}

function windowOf(page) {
  if (!page) return 8
  return Math.min(8, Math.max(3, Number(page.pageEnd || 0) - Number(page.pageStart || 0)))
}

export async function sendLyricPlayer(e, song, cfg) {
  if (cfg.renderPlayerCard === false || e.qqmusicMcpCapture || e.qqmusicMcpFallback) return
  let raw = song.lyric || ''
  if (!raw && song.songmid && !song.local) {
    let timer
    try {
      const result = await Promise.race([
        lyric(song.songmid, String(e.user_id || '')),
        new Promise(resolve => { timer = setTimeout(() => resolve(null), 2500) })
      ])
      raw = result?.lyric || ''
    } catch { /* 无歌词时仍展示封面和播放信息 */ }
    finally { clearTimeout(timer) }
  }
  try {
    const duration = String(song.duration || '').match(/^(\d+):(\d{2})$/)
    const total =
      Math.max(0, Math.floor(Number(song.interval) || 0)) ||
      (duration ? +duration[1] * 60 + +duration[2] : 0)
    const pages = addTimelineBounds(playerPages(song, raw), total)
    let audio = null
    if (cardOutputModeOf(cfg) === 'video' && (song.songmid || song.media_mid)) {
      try {
        const { prepareVideoAudio } = await import('./card-audio.js')
        audio = await prepareVideoAudio({
          songmid: song.songmid || song.media_mid,
          mediaId: song.media_mid,
          userKey: String(e.user_id || ''),
          start: pages[0]?.pageStart || 0,
          duration: windowOf(pages[0]),
          rawLyric: raw,
          cfg,
        })
      } catch {
        /* 无声视频兜底 */
      }
    }
    try {
      for (const page of pages) {
        if (audio) {
          page.videoAudio = { file: audio.file, start: page.pageStart || 0 }
          if (audio.mood) page.videoMood = audio.mood
          // 逐字时间戳按首页窗口计算；后续页仍按行级时间轴，避免错误对齐
          if (audio.words && page === pages[0]) page.videoWords = audio.words
        }
        const image = await renderCard(e, page, 'qqmusic-player')
        if (image) await e.reply(image)
      }
    } finally {
      audio?.release?.()
    }
  } catch {
    logWarn('歌词播放器卡片发送失败，继续音频投递')
  }
}
