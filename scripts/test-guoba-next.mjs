import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { init, supportGuoba } from '../guoba/index.js'
import { consoleHandler } from '../guoba/console-server.js'

execFileSync(process.execPath,[fileURLToPath(new URL('./build-guoba-next.mjs',import.meta.url)), '--check'])
let legacy = 0
global.Guoba = {GI: async () => ({CustomPagesMap:new Map()}), app:{use(){legacy++}}}
supportGuoba()
await new Promise(resolve=>setTimeout(resolve,100))
assert.equal(legacy,0)
const pages = [], routes = new Map()
init({
  registerPage: p => pages.push(p),
  registerApi: (method,route,handler) => routes.set(method+' '+route,handler),
})
assert.equal(pages.length,1)
assert.equal(pages[0].id,'qqmusic-console')
assert.equal(pages[0].src,'qqmusic.html')
assert.deepEqual([...routes.keys()].sort(),['get /api-config','get /groups','get /job','get /search','post /api-config','post /send'])
const res={headers:{},setHeader(k,v){this.headers[k]=v},end(body){this.data=JSON.parse(body)}}
const req={method:'GET',originalUrl:'/custom-prefix/api/custom/renamed-plugin/groups',headers:{}}
await routes.get('get /groups')(req,res)
assert.equal(res.statusCode,200)
assert.equal(res.data.ok,true)
assert.equal(res.headers['Set-Cookie'],undefined)
await consoleHandler(req,res)
assert.equal(res.statusCode,403)
console.log('Guoba Next registration, authenticated route separation and bundle OK')
