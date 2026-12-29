import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

process.env.QQMUSIC_YUNZAI_PATH = process.env.QQMUSIC_YUNZAI_PATH || 'D:/zhuomian/项目/机器人框架/Miao-Yunzai'
const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)))
const { default: Config } = await import(pathToFileURL(path.join(root, 'dist/components/Config.js')).href)
const { buildSchemas } = await import(pathToFileURL(path.join(root, 'dist/web/schemas.js')).href)
const { buildKarinComponents, groupSchemas } = await import(pathToFileURL(path.join(root, 'dist/web/components.js')).href)

const oldCfg = Config.getConfig('qqmusic') || {}
Config.setConfig('qqmusic', { ...oldCfg, unlockV2: true })
try {
  const schemas = buildSchemas()
  const groups = schemas.filter((s) => s.component === 'SOFT_GROUP_BEGIN')
  assert.ok(groups.length >= 8, `expected >= 8 groups, got ${groups.length}`)
  for (const g of groups) {
    assert.ok(typeof g.subtitle === 'string' && g.subtitle.trim().length > 0, `empty subtitle for ${g.label}`)
    assert.ok(g.subtitle.length <= 24, `subtitle too long for mobile: ${g.label} -> ${g.subtitle}`)
    assert.ok(!g.subtitle.includes('手风琴默认副标题'))
  }
  const parsed = groupSchemas(schemas)
  assert.equal(parsed.length, groups.length)
  assert.ok(parsed.every((g) => g.subtitle && g.subtitle.length <= 24))

  const items = []
  const stub = {
    accordion: {
      create: (key, opts) => ({ key, opts }),
      createItem: (key, opts) => { items.push(opts); return { key, opts } },
    },
    input: { string: () => ({}), password: () => ({}), number: () => ({}) },
    switch: { create: () => ({}) },
    select: { create: () => ({}), createItem: () => ({}) },
    divider: { create: () => ({}) },
  }
  await buildKarinComponents(stub, schemas, {})
  assert.equal(items.length, groups.length)
  for (const item of items) {
    assert.ok(item.subtitle && item.subtitle.length <= 24, 'Karin accordion item subtitle set')
    assert.ok(item.classNames?.subtitle?.includes('line-clamp-2'), 'mobile subtitle clamp class')
    assert.ok(item.classNames?.subtitle?.includes('sm:line-clamp-none'), 'desktop subtitle full class')
    assert.ok(item.classNames?.title?.includes('text-sm sm:text-base'), 'responsive title size')
  }
  console.log(`PASS Karin WebUI subtitles (${groups.length} groups) and mobile description adaptation`)
} finally {
  Config.setConfig('qqmusic', oldCfg)
}
process.exit(0)
