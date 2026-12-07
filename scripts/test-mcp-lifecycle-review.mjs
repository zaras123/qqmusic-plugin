import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import fs from 'node:fs'
import path from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')
process.env.QQMUSIC_YUNZAI_PATH||=path.join(root,'../stub-yunzai')
const runtime=fs.existsSync(path.join(root,'utils/ai-host.js'))?root:path.join(root,'dist')
const {MCPHost}=await import(pathToFileURL(path.join(runtime,'utils/ai-host.js')))
const {mcpCatalog}=await import(pathToFileURL(path.join(runtime,'utils/mcp-bridge.js')))
function child(){const c=new EventEmitter();c.stdin=new PassThrough();c.stdout=new PassThrough();c.stderr=new PassThrough();c.unref=()=>{};c.kill=()=>c.emit('exit',0);return c}
const cfg={enable:true,mcpEnable:true,mcpToken:'fixture-token-'.repeat(4)}
function hostWith(children,duplicate=false){return new MCPHost({config:()=>cfg,bridge:{start:async()=>{},server:{address:()=>({port:1})},issueContext:()=> 'fixture-context'},spawnProcess:()=>{const c=children.shift();setImmediate(()=>c.stdout.write(JSON.stringify({type:'ready',names:duplicate?mcpCatalog.map(()=>mcpCatalog[0].name):mcpCatalog.map(t=>t.name)})+'\n'));return c}})}
test('old process exit never clears replacement or pending new requests',async()=>{
 const old=child(),fresh=child(),host=hostWith([old]);await host.start()
 host.child=fresh;host.connected=true
 let resolved=false;const timer=setTimeout(()=>{},5000);host.pending.set('new',{timer,resolve:()=>{resolved=true}})
 old.emit('exit',0);assert.equal(host.child,fresh);assert.equal(host.connected,true);assert.equal(resolved,false)
 clearTimeout(timer);host.pending.clear();host.child=null;old.stdin.destroy();old.stdout.destroy();old.stderr.destroy()
})
test('duplicate ready names cannot masquerade as the complete tool catalog',async()=>{
 const c=child(),host=hostWith([c],true);c.stdin.on('finish',()=>c.emit('exit',0))
 await assert.rejects(host.start());assert.equal(host.connected,false)
})
test('synchronous pipe failure returns explicit failure instead of rejecting',async()=>{
 const c=child(),host=hostWith([c]);await host.start();c.stdin.write=()=>{throw Error('private-value')}
 const event={self_id:'bot',user_id:'alice',reply:async()=>true}
 const result=await host.call(event,'qqmusic_play',{keyword:'test'})
 assert.equal(result.ok,false);assert.equal(result.code,'WRITE_FAILED_NO_RETRY');assert.equal(host.pending.size,0)
 assert.ok(!host.status().includes('private-value'));host.child=null;c.stdout.destroy();c.stderr.destroy();c.stdin.destroy()
})

test('pre-dispatch identity failure is visible without message or credentials',async()=>{const host=hostWith([]);const result=await host.call({},'qqmusic_play',{keyword:'test'});assert.equal(result.code,'CONTEXT_REQUIRED');assert.match(host.status(),/CONTEXT_REQUIRED/);assert.equal(host.calls,0);assert.ok(!host.status().includes(cfg.mcpToken))})
