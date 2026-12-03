import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
process.env.QQMUSIC_YUNZAI_PATH||=path.join(root,'../stub-yunzai')
const runtime=fs.existsSync(path.join(root,'utils/api.js'))?root:path.join(root,'dist')
const load=f=>import(pathToFileURL(path.join(runtime,f)).href)
const {primaryProviderCommand,switchProvider}=await load('utils/primary-provider.js')
const {executeMcpTool}=await load('utils/mcp-tools.js')
const {mcpCatalog,validateArguments}=await load('utils/mcp-bridge.js')
const {searchPlatformSongs}=await load('utils/api.js')
const {subsonicCommand}=await load('utils/subsonic.js')
const {default:Config}=await load('components/Config.js')
const cfg={enable:true,unlockV2:true,renderListCard:false,mcpEnable:true,primaryProvider:'qq'}
const oldGet=Config.getConfig,oldSave=Config.mergeConfig
Config.getConfig=()=>cfg;Config.mergeConfig=(_name,p)=>Object.assign(cfg,p)
const e=(msg='',group='')=>({msg,group_id:group,user_id:'alice',self_id:'bot1',texts:[],reply:async function(t){this.texts.push(t);return true}})
const api=http.createServer((req,res)=>{const u=new URL(req.url,'http://fixture');res.setHeader('content-type','application/json');res.end(JSON.stringify({result:100,source:'subsonic',data:u.pathname.endsWith('/status')?{configured:true,connected:true}:{songs:[{songmid:'ss_dDE',songName:'自建歌曲',singerName:'歌手',source:'subsonic',external:true}]}}))})
await new Promise(r=>api.listen(0,'127.0.0.1',r));cfg.apiBase=`http://127.0.0.1:${api.address().port}`
test.after(async()=>{Config.getConfig=oldGet;Config.mergeConfig=oldSave;api.closeAllConnections();await new Promise(r=>api.close(r))})
test('#qqm源 is global, supports kugou/Navidrome, and only master can write',async()=>{
 for(const [value,id] of [['酷狗','kugou'],['Navidrome','subsonic'],['QQ音乐','qq']]){const event=e('#qqm源 '+value);event.isMaster=true;await primaryProviderCommand(event,cfg,p=>Object.assign(cfg,p));assert.equal(cfg.primaryProvider,id)}
 await primaryProviderCommand(e('#qqm源 网易云'),cfg,p=>Object.assign(cfg,p));assert.equal(cfg.primaryProvider,'qq')
})
test('MCP source requires real owner and boolean confirmation, save failure rolls back',async()=>{
 const tool=mcpCatalog.find(t=>t.name==='qqmusic_source');assert.ok(tool)
 assert.equal(validateArguments(tool,{provider:'kugou',confirm:true}),true)
 assert.equal(validateArguments(tool,{provider:'kugou',confirm:1}),false)
 assert.equal((await executeMcpTool(e(),tool,{provider:'kugou',confirm:true},cfg)).code,'FORBIDDEN')
 const owner=e();owner.isMaster=true
 assert.equal((await executeMcpTool(owner,tool,{provider:'kugou'},cfg)).code,'CONFIRM_REQUIRED')
 assert.equal((await executeMcpTool(owner,tool,{provider:'kugou',confirm:true},cfg)).ok,true)
 assert.equal(cfg.primaryProvider,'kugou')
 const result=await switchProvider(owner,cfg,'subsonic',true,async()=>{throw Error('private-path')})
 assert.equal(result.code,'SAVE_FAILED');assert.equal(cfg.primaryProvider,'kugou')
})
test('self-hosted MCP returns scoped playback references in private and group',async()=>{
 const tool=mcpCatalog.find(t=>t.name==='qqmusic_subsonic_random');assert.ok(tool)
 for(const group of ['','g']){const event=e('natural',group);const result=await executeMcpTool(event,tool,{limit:3},cfg);assert.equal(result.ok,true);assert.ok(result.search_id);assert.equal(result.songs[0].source,'subsonic')
  const other={...event,user_id:'bob'};const denied=await executeMcpTool(other,mcpCatalog.find(t=>t.name==='qqmusic_play'),{search_id:result.search_id},cfg);assert.equal(denied.code,'SEARCH_EXPIRED')}
})
test('ordinary self-hosted command remains usable with MCP disabled',async()=>{
 cfg.mcpEnable=false;try{const event=e('#qqm自建 随机');await subsonicCommand(event,cfg);assert.ok(event.texts.some(x=>String(x).includes('自建歌曲')))}finally{cfg.mcpEnable=true}
})
test('owner can switch away from a source that has since been disabled',async()=>{
 cfg.primaryProvider='netease';cfg.platforms={netease:{enabled:false}}
 const owner=e();owner.isMaster=true
 try{const result=await switchProvider(owner,cfg,'qq',true,p=>Object.assign(cfg,p));assert.equal(result.ok,true);assert.equal(cfg.primaryProvider,'qq')}
 finally{cfg.platforms={}}
})

test('old API search results cannot masquerade as private-library songs',async()=>{
 const old=cfg.apiBase
 const server=http.createServer((_req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify({result:100,data:{list:[{songmid:'qq123',songName:'QQ song',source:'qq'}]}}))})
 await new Promise(r=>server.listen(0,'127.0.0.1',r))
 try{cfg.apiBase=`http://127.0.0.1:${server.address().port}`;const result=await searchPlatformSongs('test','subsonic');assert.deepEqual(result.list,[]);assert.match(result.error,/更新配套API/)}
 finally{cfg.apiBase=old;server.closeAllConnections();await new Promise(r=>server.close(r))}
})
