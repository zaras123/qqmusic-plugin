import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import {pathToFileURL,fileURLToPath} from 'node:url'
const root=path.resolve(process.argv[2]||fileURLToPath(new URL('../',import.meta.url))),runtime=fs.existsSync(path.join(root,'utils/api.js'))?root:path.join(root,'dist')
const load=p=>import(pathToFileURL(path.join(runtime,p)).href)
global.logger={info(){},warn(){},error(){},debug(){}}
global.segment={video:(file,name)=>({type:'video',file,name}),file:(file,name)=>({type:'file',file,name})}
const {default:Config}=await load('components/Config.js')
const {platformFeatures,RE_PLATFORM_FEATURES}=await load('utils/platform-features.js')
const {pickSession,setSession}=await load('utils/session.js')
const {qqmusicPlatformFeatures}=await load('apps/music-platform.js')
let calls=[],wrongSource=false
const cfg={enable:true,unlockV2:true,primaryProvider:'netease',platforms:{},forceMasterAccount:true,publicAccount:'owner',renderListCard:false,keepFileSec:1}
cfg.tempDir=fileURLToPath(new URL('../temp/platform-features-tests',import.meta.url))
const server=http.createServer((req,res)=>{
 const u=new URL(req.url,cfg.apiBase);calls.push(u);res.setHeader('Content-Type','application/json')
 const ok=data=>res.end(JSON.stringify({result:100,data}))
 if(u.pathname==='/video') {res.setHeader('Content-Type','video/mp4');const b=Buffer.alloc(512);b.write('ftyp',4);res.end(b);return}
 if(u.pathname==='/music-platform/bilibili-mv')return ok({source:'bilibili',url:cfg.apiBase+'/video'})
 if(u.pathname==='/search'){const source=u.searchParams.get('source')||'qq';return ok({list:[{source,songid:'123',songmid:source==='bilibili'?'bi_BV1xx411c7mD_p2':source==='netease'?'ne_123':'ku_'+'A'.repeat(32),songName:'fixture'}]})}
 const source=u.searchParams.get('source'),action=u.searchParams.get('action')
 if(wrongSource)return ok({source:'qq',songs:[]})
 if(action==='mv')return ok({source,kind:'videos',items:[{id:source==='netease'?'123':'A'.repeat(32),name:'MV',source}]})
 if(action==='mv_url')return ok({source,url:cfg.apiBase+'/video'})
 if(['new','daily','playlist','album','artist'].includes(action))return ok({source,kind:'songs',songs:[{source,songmid:source==='netease'?'ne_123':'ku_'+'A'.repeat(32),songName:'fixture'}]})
 return ok({source,kind:'playlist',items:[{id:'123',name:'playlist'}]})
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));cfg.apiBase='http://127.0.0.1:'+server.address().port
Config.getConfig=()=>cfg
const replies=[]
const event=msg=>({msg,user_id:'caller',group_id:'feature-g',reply:async m=>{replies.push(m);return true}})
let selected
const present=async args=>{selected=args.list;return true}
try {
 for(const [alias,source]of[['网易','netease'],['酷狗','kugou']]){
  for(const verb of ['新歌','日推','歌单详情 123','专辑详情 123','歌手详情 123']){
   assert.equal(await platformFeatures(event('#qqm'+alias+verb),cfg,present),true)
   assert.equal(selected[0].source,source)
  }
 }
 await platformFeatures(event('#qqm日推'),cfg,present)
 assert.equal(calls.at(-1).searchParams.get('userKey'),'caller')
 for(const alias of ['网易','酷狗','B站']){
  await platformFeatures(event('#qqm'+alias+'MV fixture'),cfg,present)
  const {session}=await pickSession('feature-g','caller');assert.equal(session.type,'mvList')
  const source=session.source
  await platformFeatures(event('#qqm'+alias+'MV下载 1'),cfg,present)
  assert.equal(replies.at(-1).type,'file')
  cfg.primaryProvider=source==='netease'?'kugou':'netease'
  await platformFeatures(event('#qqmMV播放 1'),cfg,present)
  assert.equal(replies.at(-1).type,'video')
 }
 wrongSource=true
 await platformFeatures(event('#qqm网易日推'),cfg,present);assert.match(replies.at(-1),/不会改用 QQ/);wrongSource=false
 const before=calls.length
 await platformFeatures(event('#qqmB站歌单 fixture'),cfg,present);assert.match(replies.at(-1),/仅接入点歌和 MV/);assert.equal(calls.length,before)
 await setSession('feature-g',{type:'mvList',source:'netease',data:[{id:'123',name:'MV'}],user_id:'caller'})
 await platformFeatures(event('#qqm酷狗MV播放 1'),cfg,present);assert.match(replies.at(-1),/查询失败/)
 const app=new qqmusicPlatformFeatures()
 assert.equal(typeof app.query,'function')
 await app.query(event('#qqm网易新歌'))
 assert.equal((await pickSession('feature-g','caller')).session.data[0].source,'netease')
 assert.ok(RE_PLATFORM_FEATURES.test('#qqm网易云音乐专辑详情 123'))
 assert.equal(RE_PLATFORM_FEATURES.test('#qqm网易点歌 fixture'),false)
 const authCalls=[]
 const auth=async(source,action)=>{authCalls.push({source,action})}
 const privateOwner=msg=>({...event(msg),group_id:'',isMaster:true})
 for(const source of ['netease','kugou']){
  cfg.primaryProvider=source
  for(const cmd of ['热搜','新歌','日推','推荐','歌单 fixture','专辑 fixture','歌手 fixture','评论 fixture']){
   await platformFeatures(event('#qqm'+cmd),cfg,present,auth)
   assert.equal(calls.at(-1).searchParams.get('source'),source,cmd)
  }
  await platformFeatures(privateOwner('#qqm登录'),cfg,present,auth)
  assert.deepEqual(authCalls.at(-1),{source,action:'login'})
  await platformFeatures(event('#qqm状态'),cfg,present,auth)
  assert.deepEqual(authCalls.at(-1),{source,action:'status'})
  await platformFeatures(privateOwner('#qqm登出'),cfg,present,auth)
  assert.deepEqual(authCalls.at(-1),{source,action:'logout'})
 }
 await platformFeatures(privateOwner('#qqm网易登录'),cfg,present,auth)
 assert.equal(authCalls.at(-1).source,'netease')
 const count=authCalls.length
 await platformFeatures(event('#qqm登录'),cfg,present,auth)
 assert.match(replies.at(-1),/主人/);assert.equal(authCalls.length,count)
 const beforeRefresh=calls.length
 await platformFeatures(privateOwner('#qqm刷新'),cfg,present,auth)
 assert.match(replies.at(-1),/尚未接入/);assert.equal(calls.length,beforeRefresh)
 assert.equal(await platformFeatures(privateOwner('#qqm登录qq'),cfg,present,auth),false)
 cfg.primaryProvider='netease'
 await platformFeatures(event('#qqm推荐'),cfg,present,auth)
 cfg.primaryProvider='kugou'
 await platformFeatures(event('#qqm推荐听1'),cfg,present,auth)
 assert.equal(calls.at(-1).searchParams.get('source'),'netease')
 assert.equal(calls.at(-1).searchParams.get('action'),'playlist')
 const {qqmusicLogin}=await load('apps/login.js')
 const originalLogin=qqmusicLogin.prototype.platformQrLogin
 let delegated
 qqmusicLogin.prototype.platformQrLogin=async e=>{delegated=e.msg;return true}
 try{
  const e=privateOwner('#qqm登录');await app.query(e)
  assert.equal(delegated,'#qqmkugou登录');assert.equal(e.msg,'#qqm登录')
 }finally{qqmusicLogin.prototype.platformQrLogin=originalLogin}
 await platformFeatures(event('#qqm帮助'),cfg,present,auth)
 assert.match(replies.at(-1),/酷狗/)
 const groupOwner={...event('#qqm登录'),isMaster:true}
 const authCount=authCalls.length
 await platformFeatures(groupOwner,cfg,present,auth)
 assert.match(replies.at(-1),/私聊/);assert.equal(authCalls.length,authCount)
 cfg.primaryProvider='netease'
 await app.query(event('#qqm推荐'))
 cfg.primaryProvider='kugou'
 await app.query(event('#qqm听1'))
 assert.equal((await pickSession('feature-g','caller')).session.data[0].source,'netease')
 const {qqmusicSong}=await load('apps/song.js')
 for(const source of ['netease','kugou']){
  cfg.primaryProvider=source
  const mark=calls.length
  await new qqmusicSong().getLyric(event('#qqm歌词 晴天'))
  const queries=calls.slice(mark),searches=queries.filter(u=>u.pathname==='/search')
  assert.equal(searches.length,1,'platform lyric must not be overwritten by a second QQ search')
  assert.equal(searches[0].searchParams.get('source'),source)
  assert.equal(queries.find(u=>u.pathname==='/lyric').searchParams.get('songmid'),source==='netease'?'ne_123':'ku_'+'A'.repeat(32))
 }
 console.log('PASS automatic source switch for browse/auth/help and source-preserving entity selection')
 console.log('PASS source browse, requester isolation, 3-source MV binary delivery, source-preserving selection, route boundaries')
}finally{
 server.closeAllConnections();await new Promise(resolve=>server.close(resolve))
 for(const m of replies.filter(m=>m&&typeof m==='object'&&m.file)){
   if(path.dirname(m.file)===cfg.tempDir)try{fs.unlinkSync(m.file)}catch{}
 }
}
// node-karin's standalone compatibility layer owns unrelated long-lived handles.
process.exit(0)
