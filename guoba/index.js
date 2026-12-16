import pluginInfo from './pluginInfo.js'
import configInfo from './configInfo.js'
import { registerConsole, registerNextConsole } from './console-server.js'

// Next scans guoba/index.js separately from guoba.support.js.
export function init(ctx) {
  registerNextConsole(ctx)
}

export function supportGuoba() {
  try {
    registerConsole()
  } catch {
    // 页面注册失败不能影响原有锅巴配置页
  }
  return {
    pluginInfo,
    configInfo,
  }
}
