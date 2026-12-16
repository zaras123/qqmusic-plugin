import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import Config from '../dist/components/Config.js'
import { createMcpBridge } from '../dist/utils/mcp-bridge.js'
import { qqmusicMcp } from '../dist/apps/mcp.js'

test('sing: scoped MCP, direct command, three HTTP contracts and local model CLI fixtures',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qqm-sing-'))
  const previous=Config.getConfig
  const python=execFileSync(process.env.QQM_TEST_PYTHON || 'python',['-c','import sys;print(sys.executable)'],{encoding:'utf8'}).trim()
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','sine=frequency=440:duration=1','-f','wav',path.join(dir,'sample.wav')])
  const audio=fs.readFileSync(path.join(dir,'sample.wav'))
  let mode='mimo', base, calls=[], leaked=false
  const server=http.createServer(async(req,res)=>{
    if(req.url==='/audio'){
      if(req.headers.authorization) leaked=true
      res.setHeader('content-type','audio/wav')
      return res.end(audio)
    }
    if(req.url.startsWith('/v1/')){
      let raw=''
      for await(const chunk of req) raw+=chunk
      calls.push(JSON.parse(raw))
      if(req.headers['x-api-token'] || req.headers.authorization!=='Bearer fixture-sing') leaked=true
      if(mode==='speech') return res.end(audio)
      const message=mode==='mimo'?{audio:{data:audio.toString('base64')}}:
        {content:JSON.stringify({type:'audio',source:{url:mode==='blocked'?'https://bad.invalid/x':base+'/audio'}})}
      return res.end(JSON.stringify({choices:[{message}]}))
    }
    res.setHeader('content-type','application/json')
    const data=req.url.startsWith('/search')?{list:[{songmid:'fixtureMID',songname:'测试',singer:[{name:'歌手'}]}]}:
      req.url.startsWith('/lyric')?{lyric:'[00:00.01]测试歌词'}:{url:base+'/audio',quality:'128'}
    res.end(JSON.stringify({result:100,data}))
  })
  t.after(()=>{Config.getConfig=previous;server.close();fs.rmSync(dir,{recursive:true,force:true})})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  base='http://127.0.0.1:'+server.address().port
  const cfg={apiBase:base,mcpEnable:true,mcpAllowPlay:true,enableSongRequest:true,qqEnabled:true,
    aiSingEnabled:true,aiSingKey:'fixture-sing',aiSingModel:'demo.pth',aiSingVoice:'demo',aiSingBase:base+'/v1',
    aiSingPython:python,aiSingRvcRoot:dir,sendVocal:true,uploadFile:true,tempDir:dir,keepFileSec:0}
  Config.getConfig=()=>cfg
  const bridge=createMcpBridge({config:()=>cfg})
  const call=(event,args={keyword:'测试'})=>bridge.dispatch({name:'qqmusic_sing',arguments:args,context:bridge.issueContext(event,'qqmusic_sing')})
  const event={self_id:'1234',user_id:'123',group_id:'456',reply:async()=>true}
  assert.equal((await call(event)).code,'SING_DISABLED')
  assert.equal((await call(event,{keyword:'测试',aiSingPython:'bad'})).code,'INVALID_ARGUMENT')
  for(const d of ['assets/weights','tools','demucs'])fs.mkdirSync(path.join(dir,d),{recursive:true})
  const write=(name,s)=>fs.writeFileSync(path.join(dir,name),s)
  write('assets/weights/demo.pth','')
  write('demucs/__init__.py','')
  write('demucs/separate.py','import sys,pathlib,shutil\np=pathlib.Path(sys.argv[-1]);d=p.parent/"htdemucs/clip";d.mkdir(parents=True)\nfor name in ["vocals.wav","no_vocals.wav"]: shutil.copy(p,d/name)')
  write('tools/infer_cli.py','import sys,shutil\narg=lambda k:sys.argv[sys.argv.index(k)+1]\nassert arg("--model_name")=="demo.pth"\nshutil.copy(arg("--input_path"),arg("--opt_path"))')
  for(mode of ['mimo','speech','gateway','blocked','rvc']){
    cfg.aiSingProvider=mode==='blocked'?'gateway':mode
    const msgs=[],files=[]
    const e={...event,isMaster:true,user_id:mode,msg:'#qqm翻唱 测试',bot:{adapter:{name:'OneBot'}},
      group:{sendFile:async file=>{files.push(fs.statSync(file).size);return true}},
      reply:async msg=>{msgs.push(msg);return true}}
    if(mode==='speech'){
      await qqmusicMcp.prototype.sing(e)
      assert.match(msgs[0],/已受理/)
    }else{
      const r=await call(e)
      assert.equal(r.status,'queued',JSON.stringify(r))
      assert.equal(r.audioSent,false)
      assert.equal((await call(e)).ok,false)
    }
    for(let n=0;n<200&&!files.length&&!msgs.some(x=>String(x).includes('失败'));n++)await wait(30)
    await wait(70)
    if(mode==='blocked'){
      assert.match(msgs.join(''),/未授权/)
      assert.equal(files.length,0)
    }else { assert.ok(files[0]>1024,mode+JSON.stringify(msgs));assert.ok(msgs.some(m=>m?.type==='record'),JSON.stringify(msgs).slice(0,250)) }
    assert.equal(fs.readdirSync(dir).filter(x=>x.startsWith('sing-')).length,0)
  }
  assert.equal(calls.length,4)
  assert.equal(calls[0].messages[1].content,'(唱歌)测试歌词')
  assert.equal(calls[1].input,'测试歌词')
  assert.equal(JSON.parse(calls[2].messages[0].content).duration,60)
  assert.equal(leaked,false)
})
