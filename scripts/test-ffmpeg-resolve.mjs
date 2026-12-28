import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const modUrl = pathToFileURL(path.join(root, 'dist/utils/ffmpeg.js')).href

function runProbe(env) {
  const code = `
    const m = await import(${JSON.stringify(modUrl)})
    console.log(JSON.stringify({ ffmpeg: await m.ffmpegBin(), ffprobe: await m.ffprobeBin(), candidates: await m.ffmpegCandidates() }))
  `
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    env,
    encoding: 'utf8',
    timeout: 30000,
    windowsHide: true,
  })
  return JSON.parse(out.trim().split(/\r?\n/).pop())
}

const cleanEnv = { ...process.env }
delete cleanEnv.FFMPEG_PATH
delete cleanEnv.FFPROBE_PATH
delete cleanEnv.QQMUSIC_KARIN_PATH

// 1) 没有任何官方来源：回落到裸命令（交给 PATH）
{
  const got = runProbe({ ...cleanEnv, QQMUSIC_KARIN_PATH: '' })
  assert.equal(got.ffmpeg, 'ffmpeg')
  assert.equal(got.ffprobe, 'ffprobe')
  assert.equal(got.candidates[0], 'ffmpeg')
}

// 2) .env 的 FFMPEG_PATH / FFPROBE_PATH（node-karin config.ffmpegPath() 读的就是它）
{
  const got = runProbe({ ...cleanEnv, QQMUSIC_KARIN_PATH: '', FFMPEG_PATH: '/opt/ff/ffmpeg', FFPROBE_PATH: '/opt/ff/ffprobe' })
  assert.equal(got.ffmpeg, '/opt/ff/ffmpeg')
  assert.equal(got.ffprobe, '/opt/ff/ffprobe')
  assert.equal(got.candidates[0], '/opt/ff/ffmpeg')
}

// 3) @karinjs/plugin-ffmpeg（Karin 官方 ffmpeg 插件）优先于 .env
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qqm-karin-ff-'))
  try {
    fs.mkdirSync(path.join(tmp, 'plugins'))
    fs.writeFileSync(path.join(tmp, 'index.mjs'), '')
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'fake-karin', version: '0.0.0' }))
    const pkgDir = path.join(tmp, 'node_modules', '@karinjs', 'plugin-ffmpeg')
    fs.mkdirSync(pkgDir, { recursive: true })
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({
      name: '@karinjs/plugin-ffmpeg',
      version: '1.0.0',
      type: 'module',
      main: 'index.js',
    }))
    fs.writeFileSync(path.join(pkgDir, 'index.js'),
      "export default { ffmpegPath: '/plugin/ffmpeg', ffprobePath: '/plugin/ffprobe' }\n")
    const got = runProbe({ ...cleanEnv, QQMUSIC_KARIN_PATH: tmp, FFMPEG_PATH: '/env/ffmpeg', FFPROBE_PATH: '/env/ffprobe' })
    assert.equal(got.ffmpeg, '/plugin/ffmpeg')
    assert.equal(got.ffprobe, '/plugin/ffprobe')
    assert.equal(got.candidates[0], '/plugin/ffmpeg')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

console.log('karin ffmpeg resolve ok')
