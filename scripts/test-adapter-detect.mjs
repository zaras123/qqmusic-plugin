import assert from 'node:assert/strict'
import { detectAdapter } from '../dist/utils/adapter.js'

const bot = (adapter, extra = {}) => ({ adapter, ...extra })

// 与 node-karin 的 AdapterStandard / AdapterProtocol 对齐：milky / satori / conwechat
const cases = [
  [bot({ protocol: 'qqbot', standard: 'other', id: 'qqbot', name: 'QQBot' }), 'qqbot'],
  [bot({ protocol: 'icqq', standard: 'icqq', id: 'QQ', name: 'icqq' }), 'icqq'],
  [bot({ protocol: 'napcat', standard: 'onebot11', id: 'QQ', name: 'OneBotv11' }), 'onebot'],
  [bot({ protocol: 'milky', standard: 'milky', id: 'QQ', name: 'Milky' }, { sendApi() {} }), 'milky'],
  [bot({ protocol: 'satori', standard: 'satori', id: 'QQ', name: 'Satori' }, { sendApi() {} }), 'satori'],
  [bot({ protocol: 'conwechat', standard: 'other', id: 'wx', name: 'ComWeChat' }), 'comwechat'],
]

for (const [b, kind] of cases) {
  assert.equal(detectAdapter({ bot: b }).kind, kind)
}

// Milky / Satori 即使暴露 sendApi，也不能被当成 OneBot 走原生音乐卡
const milky = detectAdapter({ bot: cases[3][0] })
assert.equal(milky.supportsNativeMusic, false)
assert.equal(milky.preferSegmentFile, false)

console.log('karin adapter detect ok')
