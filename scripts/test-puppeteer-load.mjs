import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)))
const renderEntry = path.join(root, 'dist/utils/render.js')

/**
 * Karin 宿主装的是 puppeteer 25.x（type=module，纯 ESM）：
 * - 旧实现只做 require('puppeteer')，在 pnpm 隔离下解析不到宿主的包，视频卡直接回落静态图
 * - 即使解析到，25.x 的 ESM 入口在 lib/puppeteer/puppeteer.js，不是 lib/esm/...
 * 这里用临时目录搭一个 Karin 式 pnpm 布局，验证 loadPuppeteer / loadPuppeteerAsync 都能拿到 launch。
 */
function makeKarinLayout() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-karin-'))
  const karin = path.join(tmp, 'karin')
  const pnpmDir = path.join(karin, 'node_modules/.pnpm/puppeteer@25.3.0/node_modules/puppeteer')
  const libDir = path.join(pnpmDir, 'lib/puppeteer')
  fs.mkdirSync(libDir, { recursive: true })
  fs.mkdirSync(path.join(karin, 'node_modules'), { recursive: true })
  fs.writeFileSync(path.join(karin, 'package.json'), JSON.stringify({ name: 'kara', type: 'module', dependencies: { puppeteer: '^25.0.0' } }))
  fs.writeFileSync(
    path.join(pnpmDir, 'package.json'),
    JSON.stringify({
      name: 'puppeteer',
      version: '25.3.0',
      type: 'module',
      main: './lib/puppeteer/puppeteer.js',
      exports: { '.': { import: './lib/puppeteer/puppeteer.js', require: './lib/puppeteer/puppeteer.js' } },
    })
  )
  fs.writeFileSync(path.join(libDir, 'puppeteer.js'), 'export function launch() { return "launched" }\nexport default { launch }\n')
  try {
    fs.symlinkSync(pnpmDir, path.join(karin, 'node_modules/puppeteer'), 'junction')
  } catch {
    /* 无权限建链接也无妨：.pnpm 扫描路径照样找得到 */
  }
  return { tmp, karin }
}

/** 子进程里跑：render.js 的 karinPath 在模块加载时按 env 定型 */
function runLoad(karinDir) {
  const code = `
    import { pathToFileURL } from 'node:url'
    const m = await import(pathToFileURL(${JSON.stringify(renderEntry)}).href)
    const sync = m.loadPuppeteer()
    const asyncMod = await m.loadPuppeteerAsync()
    console.log(JSON.stringify({
      sync: sync ? typeof sync.launch : null,
      async: asyncMod ? typeof asyncMod.launch : null,
      same: sync && asyncMod ? sync === asyncMod : false,
    }))
    process.exit(0)
  `
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...process.env, QQMUSIC_KARIN_PATH: karinDir },
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(r.status, 0, `child failed: ${r.stderr}`)
  return JSON.parse(r.stdout.trim().split('\n').pop())
}

test('ESM-only puppeteer in pnpm-isolated Karin host loads via require and ESM fallback', () => {
  const { tmp, karin } = makeKarinLayout()
  try {
    const res = runLoad(karin)
    assert.equal(res.sync, 'function', 'loadPuppeteer should find puppeteer via pnpm layout')
    assert.equal(res.async, 'function', 'loadPuppeteerAsync should resolve puppeteer')
    assert.equal(res.same, true, 'async path should reuse the cached module')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('without any puppeteer in host, loader returns null instead of throwing', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-karin-empty-'))
  const karin = path.join(tmp, 'karin')
  fs.mkdirSync(path.join(karin, 'node_modules'), { recursive: true })
  fs.writeFileSync(path.join(karin, 'package.json'), JSON.stringify({ name: 'kara', type: 'module' }))
  try {
    const res = runLoad(karin)
    // 插件自身 node_modules 里有 puppeteer-core，所以仍应拿到 function；宿主无包不得抛错
    assert.equal(res.async, 'function')
    assert.equal(res.sync, 'function')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

/** 子进程里跑：render.js 的 cachedExecutablePath 在模块加载时按 env 定型 */
function resolveChrome(env) {
  const code = `
    import { pathToFileURL } from 'node:url'
    const m = await import(pathToFileURL(${JSON.stringify(renderEntry)}).href)
    console.log(JSON.stringify({ exec: m.resolveExecutablePath() || null }))
    process.exit(0)
  `
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(r.status, 0, `child failed: ${r.stderr}`)
  return JSON.parse(r.stdout.trim().split('\n').pop()).exec
}

test('puppeteer-core finds cached Chromium in puppeteer cache dirs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-chrome-'))
  const puppeteerChrome = path.join(tmp, '.cache', 'puppeteer', 'chrome', 'linux-140.0.7339.207', 'chrome-linux64', 'chrome')
  fs.mkdirSync(path.dirname(puppeteerChrome), { recursive: true })
  fs.writeFileSync(puppeteerChrome, 'binary')
  try {
    const exec = resolveChrome({
      HOME: tmp,
      USERPROFILE: tmp,
      PUPPETEER_EXECUTABLE_PATH: '',
      QQM_CHROME_CACHE_ROOT: path.join(tmp, '.cache', 'puppeteer'),
    })
    assert.equal(exec, puppeteerChrome, 'should locate cached puppeteer chrome')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('explicit PUPPETEER_EXECUTABLE_PATH overrides cache scan', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-chrome-env-'))
  const explicit = path.join(tmp, 'my-chrome')
  fs.writeFileSync(explicit, 'binary')
  try {
    const exec = resolveChrome({ HOME: tmp, USERPROFILE: tmp, PUPPETEER_EXECUTABLE_PATH: explicit })
    assert.equal(exec, explicit)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
