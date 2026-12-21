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
test('disabled global provider reports error without requests or silent fallback',async()=>{
  cfg.unlockV2=false;calls.length=0
  try{
    const e=event('#qqm排行')
    await new qqmusicChart().chart(e)
    assert.equal(calls.length,0)
    assert.ok(e.text.some(t=>/未启用/.test(t)))
  }finally{cfg.unlockV2=true}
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
