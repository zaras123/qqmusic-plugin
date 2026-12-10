/**
 * 音质名按**平台自己的口径**（QQ 只是结构参考，不是通用叫法）
 *
 * 纯函数 + 内存断言：不起服务、不写盘、不需要 API。
 * ⚠️ 与其它 scripts/test-*.mjs 一样跑在**构建产物**上（dist/）—— 改了 utils/*.ts
 *    要先 `npm run build` 再跑本文件，否则测的是旧码。
 * 覆盖 2026-12-11 两处改动：
 *   1. utils/quality.ts 的 platformQualityLabel（替代"拿 QQ 表套所有平台"）
 *   2. utils/platforms.ts 的 B站 六档（大会员账号真人登录实测）
 */
import assert from 'node:assert/strict'
import { platformQualityLabel, QUALITY_LABEL } from '../dist/utils/quality.js'
import { platformQualities } from '../dist/utils/platforms.js'

let n = 0
const check = (name, fn) => { fn(); n++; console.log('PASS ' + name) }

check('API 回的 qualityLabel 优先（各平台原生名）', () => {
  assert.equal(platformQualityLabel({ quality: 'lossless', qualityLabel: '网易云 无损' }), '网易云 无损')
  assert.equal(platformQualityLabel({ quality: 'dolby', qualityLabel: 'B站 杜比全景声' }), 'B站 杜比全景声')
})

check('qualityOptions 里按 value 取 label（老 API 没回 qualityLabel 时）', () => {
  assert.equal(platformQualityLabel({ quality: 'lossless', qualityOptions: [{ value: 'lossless', label: '无损' }] }), '无损')
  assert.equal(platformQualityLabel({ quality: 'flac', qualityOptions: [{ value: 'flac', label: 'B站 FLAC 无损' }] }), 'B站 FLAC 无损')
  assert.equal(platformQualityLabel({ quality: 'HQ', qualityOptions: [{ value: 'hq', label: 'HQ 320K（要 VIP）' }] }), 'HQ 320K（要 VIP）')
})

check('QQ 官方表只兜底（老 API 且没有 options）', () => {
  assert.equal(platformQualityLabel({ quality: 'flac' }), '无损 FLAC')
  assert.equal(platformQualityLabel({ quality: 'hires' }), 'Hi-Res')
  assert.equal(QUALITY_LABEL['atmos_master'], '臻品母带4.0')
})

check('认不出的值原样回显，不硬翻', () => {
  assert.equal(platformQualityLabel({ quality: 'weird' }), 'weird')
  assert.equal(platformQualityLabel({}), '')
  assert.equal(platformQualityLabel(null), '')
  assert.equal(platformQualityLabel('not-an-object'), '')
})

check('B站 档位表 = 2026-12-11 大会员账号真人登录实测六档', () => {
  assert.deepEqual(
    platformQualities('bilibili').map((x) => x.value),
    ['auto', '64', '132', '192', 'dolby', 'flac']
  )
  const labels = Object.fromEntries(platformQualities('bilibili').map((x) => [x.value, x.label]))
  assert.equal(labels['dolby'], '杜比全景声（要大会员）')
  assert.equal(labels['flac'], 'FLAC 无损（要大会员）')
  assert.equal(labels['192'], '192K（免登录最高档）')
  assert.equal(labels['64'], '64K')
})

console.log('RESULT: ' + n + ' passed')
