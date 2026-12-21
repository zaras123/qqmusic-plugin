import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 完整构建可能被正在运行的真实 bot 锁住（Windows 上已加载的 dist 文件不可覆写），
 * 这里把 plugin-base 及其依赖单独编译到临时目录，专测「测试模式开关 + 正式诊断」。
 */
async function compileFixture(t, { withFakeKarin = false } = {}) {
  const build = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-pb-build-'))
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  const compiled = spawnSync(process.execPath, [tsc,
    path.join(root, 'utils', 'plugin-base.ts'),
    '--ignoreConfig', '--outDir', build,
    '--target', 'es2022', '--module', 'nodenext', '--moduleResolution', 'nodenext',
    '--esModuleInterop', '--skipLibCheck', '--strict', 'false',
  ], { encoding: 'utf8' })
  t.after(() => fs.rmSync(build, { recursive: true, force: true }))
  assert.ok(fs.existsSync(path.join(build, 'utils', 'plugin-base.js')), 'plugin-base.js emitted')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-pb-run-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}')
  // Keep the compiled relative imports; isolate host settings from the loader fixture.
  fs.cpSync(path.join(build, 'utils'), path.join(dir, 'utils'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'components'))
  fs.writeFileSync(path.join(dir, 'components', 'Config.js'), 'export default { getConfig: () => ({}) }')
  if (withFakeKarin) {
    fs.mkdirSync(path.join(dir, 'node_modules', 'node-karin'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'node_modules', 'node-karin', 'package.json'), '{"name":"node-karin","type":"module","main":"index.js"}')
    fs.writeFileSync(path.join(dir, 'node_modules', 'node-karin', 'index.js'), 'export class Plugin {}\n')
  }
  return dir
}

/** 在隔离子进程里驱动 loadPluginBase，避免父进程缓存 node-karin 解析结果。 */
function runLoader(dir, env = {}) {
  const script = [
    `const { loadPluginBase, isStubBase } = await import(${JSON.stringify(pathToFileURL(path.join(dir, 'utils', 'plugin-base.js')).href)})`,
    'try {',
    '  const base = await loadPluginBase()',
    '  console.log(JSON.stringify({ ok: true, stub: isStubBase(), name: base?.name }))',
    '} catch (err) {',
    '  console.log(JSON.stringify({ ok: false, message: err?.message }))',
    '}',
  ].join('\n')
  const file = path.join(dir, 'runner.mjs')
  fs.writeFileSync(file, script)
  const result = spawnSync(process.execPath, [file], { cwd: dir, env: { ...process.env, ...env }, encoding: 'utf8' })
  const line = result.stdout.trim().split('\n').filter(Boolean).pop() || '{}'
  return { result, parsed: JSON.parse(line) }
}

test('stub is allowed only when the explicit test flag is set', async (t) => {
  const dir = await compileFixture(t)
  const allowed = runLoader(dir, { QQM_ALLOW_STUB_BASE: '1' })
  assert.equal(allowed.result.status, 0)
  assert.equal(allowed.parsed.ok, true)
  assert.equal(allowed.parsed.stub, true)

  const denied = runLoader(dir)
  assert.equal(denied.parsed.ok, false)
  assert.match(denied.parsed.message, /QQM_ALLOW_STUB_BASE/)
  assert.match(denied.parsed.message, /node-karin/)
})

test('a resolvable node-karin host wins over the stub regardless of mode', async (t) => {
  const dir = await compileFixture(t, { withFakeKarin: true })
  const real = runLoader(dir)
  assert.equal(real.result.status, 0)
  assert.equal(real.parsed.ok, true)
  assert.equal(real.parsed.stub, false)
  assert.equal(real.parsed.name, 'QQMusicPluginBase')
})
