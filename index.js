/**
 * qqmusic-plugin 入口
 * 放到 Yunzai/plugins/qqmusic-plugin/
 * 适配 TRSS-Yunzai：ICQQ / OneBotv11 WS / QQBot-Plugin(ts-yf)
 */
import fs from 'node:fs'
import path from 'node:path'
import { pluginPath } from './utils/path.js'
import { ensureSegment } from './utils/adapter.js'
import { hardenPlugin } from './utils/async.js'
import { startScheduler } from './utils/scheduler.js'
import Config from './components/Config.js'
import { startMcpBridge } from './utils/mcp-bridge.js'

const log = global.logger || console

await ensureSegment()

// 启动即生成/补全 config/config/*.yaml（删除后重启也会重新生成）
Config.init()

const appsDir = path.join(pluginPath, 'apps')
const files = fs.readdirSync(appsDir).filter((f) => f.endsWith('.js'))

let ret = []
files.forEach((file) => {
  ret.push(import(`./apps/${file}`))
})
ret = await Promise.allSettled(ret)

const apps = {}
for (let i = 0; i < files.length; i++) {
  const name = files[i].replace(/\.js$/, '')
  if (ret[i].status !== 'fulfilled') {
    log.error?.(`[qqmusic-plugin] 载入失败: ${name}`)
    log.error?.(ret[i].reason)
    continue
  }
  const mod = ret[i].value
  const key = Object.keys(mod).find((k) => typeof mod[k] === 'function') || Object.keys(mod)[0]
  // 异步护栏（utils/async.js）：处理函数返回值统一成 Promise 且永不 reject，
  // 并在事件进业务代码前补好回复通道。两套框架都优先拿本文件当入口，
  // 所以这里是「一处上锁、两边生效」的唯一位置。
  apps[name] = hardenPlugin(mod[key], name)
}

const msg = `qqmusic-plugin 已加载（${Object.keys(apps).length} 个模块 · ICQQ/OneBot/QQBot）`
if (log.green && typeof log.info === 'function') log.info(log.green(msg))
else if (typeof log.info === 'function') log.info(msg)
else console.log(msg)

// 定时调度器（定时点歌触发 + 歌手新歌订阅扫描）：30s 一跳、幂等、防重入
startScheduler()
await startMcpBridge()

export { apps }
