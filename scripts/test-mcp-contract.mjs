import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = process.env.QQM_CONTRACT_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const karin = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name.startsWith('karin-')
const runtime = karin ? path.join(root, 'dist') : root

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-contract-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});fs.writeFileSync(path.join(dir,file),text) }
  put('package.json', '{"type":"module"}')
  put('utils/mcp-tools.js',fs.readFileSync(path.join(runtime,'utils/mcp-tools.js'),'utf8'))
  put('utils/session.js','export const sessionNamespace={run:(_,fn)=>fn()};export const setSession=async()=>{}')
  put('utils/v2.js','export const enabledPlatforms=()=>[];export const qqSourceEnabled=()=>true;export const platformQualityPref=()=>""')
  put('utils/platforms.js','export const platformIdOf=s=>s')
  put('utils/primary-provider.js','export const effectiveProvider=async()=>"";export const switchProvider=async()=>({ok:true})')
  put('components/Config.js','export default {mergeConfig(){}}')
  put('utils/subsonic.js','export const querySubsonic=async()=>({})')
  put('apps/song.js', 'export class Fixture {async help(){await this.e.reply("actual help");return true}}')
  put('apps/extras.js', 'export class Fixture {async previewCmd(){if(this.e.mediaCase==="uploaded")this.e.qqmusicMcpReceipt({ok:true,downloaded:true,audioSent:true});else await this.e.reply({type:this.e.mediaCase||"image"});return true}}')
  const module = await import(pathToFileURL(path.join(dir,'utils/mcp-tools.js')).href)
  return {execute:module.executeMcpTool, event:{self_id:'bot',user_id:'user',group_id:'g',reply:async()=>true}}
}

test('readonly action has a boolean success receipt',async t=>{
  const f=await fixture(t)
  const result=await f.execute(f.event,{operation:'action',action:'help'},{},{})
  assert.equal(result.ok,true);assert.equal(result.status,'response');assert.match(result.text,/actual help/)
})
test('image-only media action is not playback success',async t=>{
  const f=await fixture(t)
  const result=await f.execute(f.event,{operation:'action',action:'preview'},{argument:'song'},{})
  assert.equal(result.ok,false);assert.equal(result.audioSent,false);assert.equal(result.status,'failed')
})
test('verified upload receipt counts even without a reply segment',async t=>{
  const f=await fixture(t);f.event.mediaCase='uploaded'
  const result=await f.execute(f.event,{operation:'action',action:'preview'},{argument:'song'},{})
  assert.equal(result.ok,true);assert.equal(result.audioSent,true)
})

test('rejected records and unrelated videos never confirm preview audio', async t => {
  const f = await fixture(t)
  for (const kind of ['record', 'video']) {
    f.event.mediaCase = kind
    f.event.reply = async () => kind === 'record' ? {status:'failed'} : {status:'ok'}
    const result = await f.execute(f.event, {operation:'action',action:'preview'}, {argument:'song'}, {})
    assert.equal(result.audioSent, false)
    assert.equal(result.ok, false)
  }
})
