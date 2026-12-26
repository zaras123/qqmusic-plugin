import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {fileURLToPath} from 'node:url'
process.env.QQMUSIC_YUNZAI_PATH ||= fileURLToPath(new URL('../../stub-yunzai', import.meta.url))
const { default: Config } = await import('../dist/components/Config.js')
const cfg = {enable:true,unlockV2:true,quality:'ape',platforms:{netease:{maxList:6},kugou:{fill:false}},renderListCard:false}
Config.getConfig = () => cfg
Config.mergeConfig = (_,patch) => Object.assign(cfg,patch)
const {providerId,primaryProviderCommand,switchProvider} = await import('../dist/utils/primary-provider.js')
const {buildPlatformCardData,buildListCardData} = await import('../dist/utils/card-data.js')
const {qqmusicAdmin} = await import('../dist/apps/admin.js')
const {qqmusicSong} = await import('../dist/apps/song.js')
const {qualityCommand,songQuality} = await import('../dist/utils/source-quality.js')
const {isPerUserScopePath,songUrlBest} = await import('../dist/utils/api.js')
const {RE_SONG_CMD} = await import('../dist/utils/command.js')
const event = msg => ({msg,isMaster:true,user_id:'fixture',reply:async()=>true})
test('switch aliases, owner and enablement guards',async()=>{
  for (const [name,id] of [['B','bilibili'],['B站','bilibili'],['bili','bilibili'],['WYY','netease'],['kg','kugou'],['ss','subsonic'],['qs','qishui']]) assert.equal(providerId(name),id)
  assert.equal((await switchProvider({},cfg,'b',true)).code,'FORBIDDEN')
  assert.equal((await switchProvider(event(),{...cfg,platforms:{bilibili:false}},'b',true)).code,'SOURCE_DISABLED')
  await primaryProviderCommand(event('#qqm切换音源 B'),cfg,p=>Object.assign(cfg,p))
  assert.equal(cfg.primaryProvider,'bilibili')
})
test('current, explicit, invalid and QQ tiers do not clobber sibling config',async()=>{
  const a=new qqmusicAdmin()
  for (const msg of ['#qqm音质 192','#qqm网易音质 无损','#qqmKG音质 320k']) await a.setQuality(event(msg))
  assert.equal(cfg.quality,'ape')
  assert.deepEqual(cfg.platforms.netease,{quality:'lossless',maxList:6})
  assert.deepEqual(cfg.platforms.kugou,{quality:'320',fill:false})
  assert.equal(cfg.platforms.bilibili.quality,'192')
  assert.equal(qualityCommand('#qqm网易音质 杜比',cfg).patch,undefined)
  assert.equal(qualityCommand('#qqmQQ音质 hires',cfg).patch.quality,'hires')
  assert.equal(qualityCommand('#qqmwy音质 320',cfg).patch.platforms.netease.quality,'exhigh')
  assert.equal(RE_SONG_CMD.test('#qqm网易 音质 320'),false)
})
test('login changes candidate tiers, not the saved preference',()=>{
  for (const name of ['netease','kugou']) {
    const card = loggedIn => buildPlatformCardData({list:[{kind:'credential',name,loggedIn,quality:'128k'}]},name).row
    assert.doesNotMatch(card(false).tiers,/Hi-Res/)
    assert.match(card(true).tiers,/320K.*无损.*Hi-Res/)
    assert.equal(card(false).quality,card(true).quality)
  }
  assert.ok(isPerUserScopePath('/qishui/login/status?token=fixture'))
  const list=buildListCardData('test',[{source:'netease',songmid:'ne_1',quality:'128k'}])
  assert.equal(list.quality,'无损')
  assert.equal(list.songs[0].sourceTagShort,'偏好 无损')
  assert.ok(isPerUserScopePath('/platforms'))
  assert.ok(!isPerUserScopePath('/song/url'))
})
test('B default playback searches bilibili; selected tiers reach /song/url and report fallback',async()=>{
  const calls=[]
  const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://fixture')
    calls.push(u)
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({result:100,data:u.pathname==='/search'?
      {list:[{songmid:'bi_BVfixture',songName:'歌曲',source:'bilibili',external:true}]}:
      {external:true,url:'https://example.invalid/audio',quality:'128',qualityNote:'实际返回 128'}}))
  })
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  cfg.apiBase='http://127.0.0.1:'+server.address().port
  try {
    const song=new qqmusicSong()
    let chosen
    song.playOne=async(_,a)=>{chosen=a.song;return true}
    await song.playDirect(event('#qqm播放 测试'))
    assert.equal(calls[0].searchParams.get('source'),'bilibili')
    assert.equal(chosen.songmid,'bi_BVfixture')
    for(const [songmid,q] of [['ne_1','lossless'],['ku_fixture','320'],[chosen.songmid,'192']]){
      const play=await songUrlBest(songmid,{quality:songQuality(cfg,{songmid}),probe:false,local:false})
      assert.equal(calls.at(-1).pathname,'/song/url')
      assert.equal(calls.at(-1).searchParams.get('quality'),q)
      assert.equal(play.degradeNote,'实际返回 128')
    }
  }finally{server.closeAllConnections();server.close()}
})

test('Qishui poll retries a transient error, does not treat missing credential as success',async t=>{
  const {qqmusicLogin}=await import('../dist/apps/login.js')
  const fs=await import('node:fs')
  const os=await import('node:os')
  const path=await import('node:path')
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qqm-test-'))
  cfg.tempDir=dir
  const responses=[
    {result:100,data:{token:'fixture',qrcode:'YQ==',expiresInMs:299000}},
    {result:502,errMsg:'transient'},
    {result:100,data:{status:'scanned',scanned:true}},
    {result:100,data:{status:'success',loggedIn:false}},
    {result:100,data:{status:'success',loggedIn:true}},
  ]
  const texts=[]
  const server=http.createServer((req,res)=>{
    res.setHeader('content-type','application/json')
    // 扫码登录前插件会探测 /health（共享登录能力），不能吃掉扫码响应的队列
    if(new URL(req.url,'http://fixture').pathname==='/health'){res.end(JSON.stringify({ok:true}));return}
    res.end(JSON.stringify(responses.shift()||{result:410,errMsg:'expired'}))
  })
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  cfg.apiBase='http://127.0.0.1:'+server.address().port
  const timeout=global.setTimeout
  t.mock.method(global,'setTimeout',(fn,ms,...args)=>timeout(fn,ms===5000?1:ms,...args))
  try {
    await new qqmusicLogin().platformQrLogin({...event('#qqm汽水登录'),reply:async msg=>{
      if(typeof msg==='string') texts.push(msg)
      return true
    }})
    assert.equal(responses.length,0)
    assert.ok(texts.some(msg=>msg.includes('等待汽水返回登录凭据')))
    assert.equal(texts.filter(msg=>msg.includes('汽水 登录成功')).length,1)
  }finally{
    server.closeAllConnections()
    server.close()
    for(const name of fs.readdirSync(dir)) if(/^qr_\d+\.png$/.test(name)) fs.unlinkSync(path.join(dir,name))
    fs.rmdirSync(dir)
    delete cfg.tempDir
  }
})


test('Apple distinguishes deployment and subscription, including private login guidance', async () => {
  for (const [loggedIn, stateText] of [[false,'订阅未生效'],[true,'已登录']]) {
    const row=buildPlatformCardData({list:[{name:'apple',kind:'apple',configured:true,loggedIn,stateText}]},'apple').row
    assert.equal(row.ready,loggedIn)
    assert.equal(row.stateText,stateText)
  }
  const {qqmusicLogin}=await import('../dist/apps/login.js')
  const texts=[]
  const server=http.createServer((req,res)=>{
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({result:100,data:req.url.includes('appleStatus=1') ?
      {list:[{name:'apple',configured:true,stateText:'未登录'}]} : {subscription:false}}))
  })
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  const old=cfg.apiBase
  cfg.apiBase='http://127.0.0.1:'+server.address().port
  try {
    const login=new qqmusicLogin()
    const e={...event('#qqm苹果登录'),reply:async text=>texts.push(text)}
    await login.platformQrLogin(e)
    assert.match(texts.pop(),/苹果ck/)
    await login.platformSetCookie({...e,msg:'#qqm苹果ck fixture'})
    assert.match(texts.pop(),/订阅未验证通过/)
    await login.platformQrLogin({...e,group_id:'group'})
    assert.match(texts.pop(),/私聊/)
  } finally {
    cfg.apiBase=old
    server.closeAllConnections()
    server.close()
  }
})

test('current Netease fills other enabled sources, explicit and disabled requests stay scoped', async () => {
  const calls = []
  const server = http.createServer((req, res) => {
    const q = new URL(req.url, 'http://fixture').searchParams
    calls.push(q)
    const main = { songmid: 'ne_1', source: 'netease', songName: '主曲' }
    const extra = { songmid: 'kw_2', source: 'kuwo', songName: '补曲' }
    const list = q.has('sources') ? [main, extra, extra, {source:'kugou',songmid:'ku_3'}] : [main]
    res.setHeader('content-type','application/json')
    res.end(JSON.stringify({ result: 100, data: { list } }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const old = { ...cfg }
  try {
    Object.assign(cfg, { apiBase: 'http://127.0.0.1:' + server.address().port, primaryProvider:'netease', extraSources:true })
    const app = new qqmusicSong()
    let rows
    app.presentList = async (_, data) => { rows = data.list; return true }
    await app.pickSong(event('#qqm点歌 测试'))
    assert.deepEqual(rows.map(x => [x.songmid, x.index]), [['ne_1',1], ['kw_2',2]])
    const ids = calls.find(q => q.has('sources')).get('sources').split(',')
    assert.ok(ids.includes('kuwo') && !ids.includes('kugou') && !ids.includes('netease'))
    await app.pickSong(event('#qqm网易云点歌 测试'))
    cfg.extraSources = false
    await app.pickSong(event('#qqm点歌 测试'))
    assert.equal(calls.filter(q => q.has('sources')).length, 1)
    assert.equal(calls.filter(q => q.get('source') === 'netease').length, 3)
  } finally {
    Object.assign(cfg, old)
    server.closeAllConnections()
    server.close()
  }
})
