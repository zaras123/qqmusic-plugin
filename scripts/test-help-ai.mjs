import test from 'node:test'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {pathToFileURL,fileURLToPath} from 'node:url'
const root=process.argv[2]||path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
process.env.QQMUSIC_YUNZAI_PATH||=path.join(root,'../stub-yunzai')
const runtime=fs.existsSync(path.join(root,'utils/api.js'))?root:path.join(root,'dist')
const load=p=>import(pathToFileURL(path.join(runtime,p)).href)
const {default:Config}=await load('components/Config.js')
const old=Config.getConfig;let cfg={enable:true,mcpEnable:true,mcpPort:0,mcpToken:'',unlockV2:true,enabledSources:['netease','kugou','subsonic']};Config.getConfig=()=>cfg
const {navigationData,HELP_RE}=await load('utils/help-navigation.js')
const {buildHelpCardData,buildGuideCardData,buildCategoryHelpCardData}=await load('utils/help-card.js')
const {MCPHost,mcpHost,adapterSources,installAdapterFiles,publicTool}=await load('utils/ai-host.js')
const {createMcpBridge,mcpCatalog}=await load('utils/mcp-bridge.js')
test.after(()=>{Config.getConfig=old})
const e=(group='',user='alice')=>({user_id:user,self_id:'bot1',group_id:group,isMaster:true,reply:async()=>true})
test('help directory covers every category and full manual is complete and paginated',()=>{
 const event={...e(),msg:'#qqm帮助'};let d=navigationData(event,cfg)
 for(const key of ['AI','自建','平台','管理'])assert.ok(d.sections.some(s=>s.items.some(i=>i.example==='#qqm'+key+'帮助')),key)
 assert.ok(d.sections.flatMap(s=>s.items).length<=9)
 assert.ok(d.sections.flatMap(s=>s.items).every(i=>!i.desc))
 const full=buildGuideCardData(event,{full:true});let observed=0
 const total=full.sections.reduce((n,s)=>n+s.items.length,0)
 for(let page=1;page<=Math.ceil(total/12);page++){d=navigationData({...event,msg:'#qqm帮助 全部 '+page},cfg);const n=d.sections.reduce((n,s)=>n+s.items.length,0);assert.ok(n<=12);observed+=n}
 assert.equal(observed,total)
 assert.ok(HELP_RE.test('#qqmMCP帮助'));assert.ok(HELP_RE.test('#qqm自建帮助 2'))
 assert.ok(navigationData({...event,msg:'#qqmAI帮助'},cfg).sections.some(s=>s.items.some(i=>i.example==='#qqmMCP 开启')))
})
test('member help has no master actions and text/card share the same complete catalog',()=>{
 for(const msg of ['#qqm帮助','#qqm帮助 全部','#qqmAI帮助','#qqm账号帮助']){
  const d=navigationData({isMaster:false,msg},cfg)
  assert.ok(!d.sections.some(s=>s.items.some(i=>i.master)))
  assert.ok(!JSON.stringify(d.sections).includes('#qqmMCP 开启'))
 }
 assert.ok(buildCategoryHelpCardData(e(),'自建').sections.length)
 assert.ok(buildCategoryHelpCardData(e(),'AI').sections.length)
})
test('original theme designs preserved byte for byte',()=>{
 const expected={"classic/help": "7e8b5171f73cc63ef0b08d18a9fc7763ddc6fea98cd1a145b7afe69cca98fc57", "classic/guide": "e1c4e755fd05a97c45ef3ba79e9d98bf1103ec24640dfeb14d8db8a08255271a", "apple/help": "f1723de8dcd491032b7772e45969652f5c6e32a573bb4f90a3659a0805c574fe", "apple/guide": "724303c45d78a2aa2cec3647d6f09ae98f59336ac92bd32b136d8b4aa508d836", "nebula/help": "d01e7035113796a48579b136cb2245505344886a7f3c87979838b7f8959364c7", "nebula/guide": "fb7e52897049720411c80c623448fb911ca422413624a287c5c1ebf97a6e5b5e", "multi/help": "63cca8c02483a2f74e2512194c90c77d011bfc55ffc9081355a061d5f476cece", "multi/guide": "3578a3dd52ef0b607fd07b0a255389a1477797ffdca6b971773f7510cc9f8c7c"}
 for(const [key,digest] of Object.entries(expected)){const [theme,type]=key.split('/');assert.equal(createHash('sha256').update(fs.readFileSync(path.join(root,`resources/themes/${theme}/qqmusic-${type}.html`))).digest('hex'),digest)}
})

test('real official SDK managed MCP client binds private/group events and refuses injected identities',async()=>{
 let executions=0
 const bridge=createMcpBridge({config:()=>cfg,execute:async(event,tool,args)=>{executions++;return {ok:true,group:event.group_id,user:event.user_id,tool:tool.name,keyword:args.keyword}}})
 const python=process.env.QQMUSIC_TEST_PYTHON||'python'
 const host=new MCPHost({config:()=>cfg,save:p=>Object.assign(cfg,p),bridge,python,clientPath:path.join(root,'mcp_service/client.py')})
 try{
  for(const group of ['','group1']){const result=await host.call(e(group),'qqmusic_search',{keyword:'北京欢迎你'});assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.group,group);assert.equal(result.user,'alice')}
  assert.equal((await host.call(e(),'qqmusic_search',{keyword:'x',user_id:'bob'})).code,'INVALID_ARGUMENT')
  assert.equal((await host.call({},'qqmusic_search',{keyword:'x'})).code,'CONTEXT_REQUIRED')
  assert.equal(executions,2)
  assert.ok(!host.status().includes(cfg.mcpToken))
  assert.ok(cfg.mcpToken.length>=32)
  const before=host.child;await host.start();assert.equal(host.child,before)
 }finally{await host.close();await bridge.close()}
 assert.equal(host.child,null)
})
test('adapter schemas hide context, execute only native events and refuse foreign file overwrites',async()=>{
 const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'qqmusic-ai-adapter-'))
 try{
  for(const kind of ['chatai','agents','chaite']){
   const sources=adapterSources(kind,'file:///fixture/ai-host.js');assert.equal(Object.keys(sources).length,kind==='agents'?1:39)
   for(const source of Object.values(sources)){assert.ok(source.startsWith('// qqmusic-mcp-adapter v1'));assert.ok(!source.includes('mcpToken'));assert.ok(!source.includes('"_context"'));assert.ok(!source.includes('user_id:'))}
  }
  assert.equal(installAdapterFiles('chatai',scratch),39)
  fs.writeFileSync(path.join(scratch,'qqmusic_play.js'),'// someone else owns this file')
  assert.throws(()=>installAdapterFiles('chatai',scratch),/FOREIGN_FILE_CONFLICT/)
  assert.equal(fs.readFileSync(path.join(scratch,'qqmusic_play.js'),'utf8'),'// someone else owns this file')
 }finally{assert.ok(path.resolve(scratch).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(scratch,{recursive:true,force:true})}
})

// Execute generated adapters against native context contracts without running third-party plugins.
test('generated AI adapters forward the exact native event in group and private contexts',async()=>{
 const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'qqmusic-ai-contract-'))
 const oldCall=mcpHost.call;const calls=[]
 mcpHost.call=async(event,name,args)=>{calls.push({event,name,args});return {ok:Boolean(event),code:event?'OK':'CONTEXT_REQUIRED'}}
 try{
  fs.writeFileSync(path.join(scratch,'package.json'),JSON.stringify({type:'module'}))
  for(const kind of ['chatai','agents','chaite']){
   const sources=adapterSources(kind,pathToFileURL(path.join(runtime,'utils/ai-host.js')).href)
   for(const [filename,source] of Object.entries(sources))fs.writeFileSync(path.join(scratch,kind+'-'+filename),source)
   const mod=await import(pathToFileURL(path.join(scratch,kind+'-'+(kind==='agents'?'qqmusic-mcp.js':'qqmusic_play.js'))).href)
   const tool=kind==='agents'?mod.default.find(t=>t.name==='qqmusic_play'):mod.default
   const run=kind==='agents'?tool.execute:tool.run
   for(const group of ['', 'contract-group']){
    const event=e(group);const args={keyword:'北京欢迎你'};const ctx=kind==='agents'?{e:event}:{getEvent:()=>event}
    const result=await run(args,ctx);assert.equal((typeof result==='string'?JSON.parse(result):result).ok,true)
    assert.equal(calls.at(-1).event,event);assert.equal(calls.at(-1).args,args);assert.equal(calls.at(-1).name,'qqmusic_play')
   }
   await run({keyword:'x'},{});assert.equal(calls.at(-1).event,undefined)
  }
 }finally{mcpHost.call=oldCall;assert.ok(path.resolve(scratch).startsWith(path.resolve(os.tmpdir())+path.sep));fs.rmSync(scratch,{recursive:true,force:true})}
})
