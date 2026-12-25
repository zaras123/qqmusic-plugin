import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = process.argv[2] || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
process.env.QQMUSIC_YUNZAI_PATH ||= path.join(root, '../stub-yunzai')
const runtime = fs.existsSync(path.join(root,'utils/api.js')) ? root : path.join(root,'dist')
const load = file => import(pathToFileURL(path.join(runtime,file)).href)
const primary = await load('utils/primary-provider.js')
const { default: Config } = await load('components/Config.js')
const { qqmusicSong } = await load('apps/song.js')
const { qqmusicChart } = await load('apps/chart.js')
const { executeMcpTool } = await load('utils/mcp-tools.js')
const { getSession, getUserSession } = await load('utils/session.js')
const catalog = JSON.parse(fs.readFileSync(path.join(root,'mcp_service/tools.json'),'utf8'))
const cfg = { enable:true, primaryProvider:'netease', unlockV2:true, qqEnabled:true, renderListCard:false, localLibrary:false }
const old = Config.getConfig
Config.getConfig = () => cfg
const calls = []
let oldBackend = false
let emptySearch = false
const server = http.createServer((req,res) => {
  const u = new URL(req.url,'http://fixture'); calls.push(u)
  const source = u.searchParams.get('source') || 'qq'
  const song = { songmid: source === 'netease' ? 'ne_123' : 'qq123', songname:'测试曲', source, singer:[{name:'歌手'}] }
  const data = u.pathname === '/search' ? {list:emptySearch?[]:[song]} : u.pathname === '/top/category' ? [{title:source,list:[{topId:'3778678',label:'热歌榜'}]}] : {list:[song]}
  res.setHeader('content-type','application/json')
  res.end(JSON.stringify({result:100,data,...(!oldBackend ? {source}: {})}))
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
cfg.apiBase=`http://127.0.0.1:${server.address().port}`
test.after(async()=>{ Config.getConfig=old; await new Promise(resolve=>server.close(resolve)) })
const event = (msg,group='')=>({msg,group_id:group,user_id:'alice',self_id:'bot1',text:[],reply:async function(t){this.text.push(t);return true}})

test('global default overrides legacy preferences; explicit provider wins',async()=>{
  const {setPref}=await load('utils/pref.js')
  await setPref('g:u:alice',{source:'qq'})
  assert.equal(await primary.effectiveProvider(event('','g'),cfg),'netease')
  assert.equal(await primary.effectiveProvider(event('','g'),cfg,'QQ音乐'),'qq')
})
test('only master can persist global provider, visible in private/group',async()=>{
  let saved
  await primary.primaryProviderCommand(event('#qqm主提供商 QQ音乐'),cfg, p=>{saved=p})
  assert.equal(saved,undefined)
  const e=event('#qqm主提供商 QQ音乐');e.isMaster=true
  await primary.primaryProviderCommand(e,cfg,p=>{saved=p})
  assert.deepEqual(saved,{primaryProvider:'qq'})
})
test('private and group search/play/chart use same global provider and preserve ne_ identity',async()=>{
  for(const group of ['','g1','g2']){
    calls.length=0
    const song=new qqmusicSong(),chart=new qqmusicChart()
    await song.pickSong(event('#qqm点歌 测试',group))
    assert.ok(calls.some(u=>u.pathname==='/search'&&u.searchParams.get('source')==='netease'))
    let chosen
    song.playOne=async(_e,args)=>{chosen=args.song;return true}
    await song.playDirect(event('#qqm播放 测试',group))
    assert.equal(chosen.source,'netease')
    await chart.chart(event('#qqm排行 热歌榜',group))
    assert.ok(calls.some(u=>u.pathname==='/top'&&u.searchParams.get('source')==='netease'))
    const session=await getUserSession(group||'alice','alice')||await getSession(group||'alice')
    assert.equal(session.data[0].songmid,'ne_123')
  }
})
test('explicit QQ charts and old backend missing source are not relabeled as NetEase',async()=>{
  calls.length=0
  await new qqmusicChart().chart(event('#qqmQQ排行 热歌榜'))
  assert.ok(calls.some(u=>u.pathname==='/top'&&!u.searchParams.has('source')))
  calls.length=0;oldBackend=true
  try {
    const e=event('#qqm排行 热歌榜')
    await new qqmusicChart().chart(e)
    assert.ok(!calls.some(u=>u.pathname==='/top'))
    assert.ok(e.text.some(t=>typeof t==='string'&&/失败|更新/.test(t)))
  }finally{oldBackend=false}
})
test('MCP default search and chart route follow global provider',async()=>{
  calls.length=0
  const e=event('自然语言','mcp-group')
  const result=await executeMcpTool(e,catalog.find(t=>t.name==='qqmusic_search'),{keyword:'测试'},cfg)
  assert.equal(result.songs[0].source,'netease')
  await executeMcpTool(e,catalog.find(t=>t.name==='qqmusic_charts'),{argument:'热歌榜'},cfg)
  assert.ok(calls.some(u=>u.pathname==='/top'&&u.searchParams.get('source')==='netease'))
})
test('explicitly disabled global provider reports error without requests or silent fallback',async()=>{
  cfg.platforms={netease:{enabled:false}};calls.length=0
  try{
    const e=event('#qqm排行')
    await new qqmusicChart().chart(e)
    assert.equal(calls.length,0)
    assert.ok(e.text.some(t=>/未启用|停用/.test(t)))
  }finally{cfg.platforms={};cfg.unlockV2=true}
})
test('unlockV2 off still honors external primary and explicit platform commands',async()=>{
  const prevProvider=cfg.primaryProvider,prevUnlock=cfg.unlockV2
  cfg.primaryProvider='netease';cfg.unlockV2=false;calls.length=0
  try{
    assert.equal((await primary.currentSourceOf(event('','g-lock'),cfg))?.p?.id,'netease')
    const e=event('#qqm点歌 测试','g-lock')
    await new qqmusicSong().pickSong(e)
    assert.ok(calls.some(u=>u.pathname==='/search'&&u.searchParams.get('source')==='netease'),'must search NetEase without unlockV2')
    calls.length=0
    const e2=event('#qqm网易云点歌 测试','g-lock')
    await new qqmusicSong().pickSong(e2)
    assert.ok(calls.some(u=>u.pathname==='/search'&&u.searchParams.get('source')==='netease'),'platform command works without unlockV2')
  }finally{cfg.primaryProvider=prevProvider;cfg.unlockV2=prevUnlock}
})

test('unlockV2 on primaryProvider netease merges local library over legacy API responses',async()=>{
  const listHandler=(req,res)=>{
    const u=new URL(req.url,'http://fixture'); calls.push(u)
    const source=u.searchParams.get('source')||'qq'
    const online={songmid:'ne_123',songname:'在线同名曲',source,external:true,singer:[{name:'歌手'}]}
    const local={songmid:'ne_123',songName:'本地同名曲',songname:'本地同名曲',source:'library',local:true,libraryId:'lib_local1',external:true}
    const data=u.pathname==='/search'?{list:[local,online]}:u.pathname==='/library/list'?{items:[
      {id:'lib_local1',songmid:'ne_123',title:'本地同名曲',artist:'本地歌手',quality:'320k',duration:180,filePresent:true,file:'a.mp3'},
      {id:'lib_local2',songmid:'',title:'纯本地曲目',artist:'歌手乙',quality:'flac',duration:120,filePresent:true,ext:'.flac'},
    ]}:{list:[]}
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({result:100,data}))
  }
  const prevHandler=server.listeners('request')[0]
  server.removeAllListeners('request')
  server.on('request',listHandler)
  const prevProvider=cfg.primaryProvider,prevUnlock=cfg.unlockV2,prevLocal=cfg.localLibrary,prevExtra=cfg.extraSources
  cfg.primaryProvider='netease';cfg.unlockV2=true;cfg.localLibrary=true;cfg.extraSources=false;calls.length=0
  try{
    const e=event('#qqm点歌 本地同名曲','local-merge-group')
    await new qqmusicSong().pickSong(e)
    assert.ok(calls.some(u=>u.pathname==='/search'&&u.searchParams.get('source')==='netease'),'must call NetEase search API')
    assert.ok(calls.some(u=>u.pathname==='/library/list'),'must query local library explicitly')
    const session=await getSession('local-merge-group')
    assert.equal(session.data[0].local,true)
    assert.equal(session.data[0].libraryId,'lib_local1')
    assert.equal(session.data[1].libraryId,'lib_local2')
    assert.equal(session.data.filter(s=>s.songmid==='ne_123'&&!s.local).length,0)
    assert.deepEqual(session.data.map(s=>s.index),session.data.map((_,i)=>i+1))
  }finally{
    server.removeAllListeners('request');server.on('request',prevHandler)
    cfg.primaryProvider=prevProvider;cfg.unlockV2=prevUnlock;cfg.localLibrary=prevLocal;cfg.extraSources=prevExtra
  }
})

test('global QQ respects third-party fill and does not switch platforms on empty results',async()=>{
  cfg.primaryProvider='qq';cfg.extraSources=true;emptySearch=true;calls.length=0
  try{
    await new qqmusicSong().pickSong(event('#qqm点歌 没有这首'))
    assert.equal(calls.filter(u=>u.pathname==='/search').length,1)
    assert.equal(calls.find(u=>u.pathname==='/search').searchParams.get('fill'),'1')
    cfg.extraSources=false;calls.length=0
    await new qqmusicSong().pickSong(event('#qqm点歌 没有这首'))
    assert.equal(calls.find(u=>u.pathname==='/search').searchParams.has('fill'),false)
    assert.equal(calls.some(u=>u.searchParams.has('sources')||u.searchParams.get('source')==='netease'),false)
  }finally{cfg.primaryProvider='netease';emptySearch=false;cfg.extraSources=true}
})
test('existing search reference retains original source after global provider switches',async()=>{
  const e=event('自然语言','reference-group')
  const result=await executeMcpTool(e,catalog.find(t=>t.name==='qqmusic_search'),{keyword:'测试'},cfg)
  cfg.primaryProvider='qq';calls.length=0
  try{
    await executeMcpTool(e,catalog.find(t=>t.name==='qqmusic_play'),{search_id:result.search_id},cfg)
    assert.ok(calls.some(u=>u.pathname==='/song/url'&&u.searchParams.get('id')==='ne_123'))
  }finally{cfg.primaryProvider='netease'}
})
