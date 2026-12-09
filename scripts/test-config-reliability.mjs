import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const karin = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).name.startsWith('karin-')
const source = karin ? path.join(root, 'dist') : root
const yaml = pathToFileURL(createRequire(import.meta.url).resolve('yaml')).href

async function fixture(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qqm-config-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const put=(name,text)=>{const p=path.join(dir,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,text)}
  put('package.json','{"type":"module"}')
  put('utils/atomic-file.js',fs.readFileSync(path.join(source,'utils/atomic-file.js'),'utf8'))
  put('utils/path.js',`import path from 'node:path'; export const pluginPath=${JSON.stringify(dir)}; export const pluginConfigPath=path.join(pluginPath,'config/config'); export const resolvePluginStateFile=(kind,name)=>path.join(kind==='config'?pluginConfigPath:path.join(pluginPath,kind),name)`)
  put('utils/log.js','export const logWarn=()=>{}; export const logError=()=>{}; export const logInfo=()=>{}')
  put('components/Config.js',fs.readFileSync(path.join(source,'components/Config.js'),'utf8').replace("from 'yaml'",`from ${JSON.stringify(yaml)}`))
  put('config/default_config/test.yaml','enable: true\nvolume: 1\n')
  put('config/config/test.yaml','enable: false\nvolume: 2\n')
  const Config=(await import(pathToFileURL(path.join(dir,'components/Config.js')).href)).default
  return {Config,dir,put,file:path.join(dir,'config/config/test.yaml')}
}

test('invalid YAML retains last good config and original bytes; repair is immediately visible',async t=>{
  const f=await fixture(t)
  assert.equal(f.Config.getConfig('test').enable,false)
  for(const raw of ['broken: [\n','- array\n','not-an-object\n']){
    fs.writeFileSync(f.file,raw)
    assert.deepEqual(f.Config.getConfig('test'),{enable:false,volume:2})
    assert.equal(fs.readFileSync(f.file,'utf8'),raw)
  }
  fs.writeFileSync(f.file,'enable: true\nvolume: 3\n')
  assert.deepEqual(f.Config.getConfig('test'),{enable:true,volume:3})
})

test('cold start with invalid user YAML keeps file and falls back to defaults',async t=>{
  const f=await fixture(t)
  fs.writeFileSync(f.file,'broken: [\n')
  assert.deepEqual(f.Config.getConfig('test'),{enable:true,volume:1})
  assert.equal(fs.readFileSync(f.file,'utf8'),'broken: [\n')
})

test('failed config replacement preserves original and cached values',async t=>{
  const f=await fixture(t)
  f.Config.getConfig('test')
  const before=fs.readFileSync(f.file,'utf8')
  const stub=t.mock.method(fs,'renameSync',()=>{throw new Error('disk failure')})
  assert.throws(()=>f.Config.setConfig('test',{enable:true,volume:99}),/disk failure/)
  stub.mock.restore()
  assert.equal(fs.readFileSync(f.file,'utf8'),before)
  assert.deepEqual(f.Config.getConfig('test'),{enable:false,volume:2})
  assert.deepEqual(fs.readdirSync(path.dirname(f.file)),['test.yaml'])
})

test('successful config replacement and missing-file regeneration remain supported',async t=>{
  const f=await fixture(t)
  f.Config.setConfig('test',{enable:false,volume:7})
  assert.equal(f.Config.getConfig('test').volume,7)
  fs.unlinkSync(f.file)
  assert.deepEqual(f.Config.getConfig('test'),{enable:true,volume:1})
})
