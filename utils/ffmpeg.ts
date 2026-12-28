/**
 * FFmpeg / FFprobe 可执行文件解析：Karin 官方来源优先。
 *
 * node-karin 自己解析 ffmpeg 的顺序（node-karin dist 的 system/ffmpeg.ts）：
 *   1. 插件市场安装的 @karinjs/plugin-ffmpeg 导出的 ffmpegPath / ffprobePath
 *   2. config.ffmpegPath() / config.ffprobePath()（读 .env 的 FFMPEG_PATH / FFPROBE_PATH）
 *   3. 裸命令 ffmpeg / ffprobe（由 PATH 解析）
 * 这里保持同一顺序。
 *
 * 需要流式进度、超时和取消的长任务（歌词视频 / 实况照片 / 语音校验）仍然用
 * child_process 直接 spawn 解析到的可执行文件：官方的 ffmpeg() 是 shell 字符串
 * 封装，拿不到进度流，也不便逐参数转义。
 */
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { karinPath } from './path.js'

interface OfficialPaths {
  ffmpeg: string
  ffprobe: string
}

let pluginPathsPromise: Promise<Partial<OfficialPaths> | null> | null = null

function clean(value: unknown): string {
  return String(value ?? '').trim()
}

/**
 * @karinjs/plugin-ffmpeg（Karin 官方 ffmpeg 插件）导出的 ffmpegPath / ffprobePath。
 * 和 node-karin 一样从 Karin 根目录解析（插件自己的 node_modules 不一定看得到它）。
 */
async function pluginFfmpegPaths(): Promise<Partial<OfficialPaths> | null> {
  if (pluginPathsPromise) return pluginPathsPromise
  pluginPathsPromise = (async () => {
    if (!karinPath) return null
    try {
      const req = createRequire(path.join(karinPath, 'package.json'))
      const entry = req.resolve('@karinjs/plugin-ffmpeg')
      const mod: any = await import(pathToFileURL(entry).href)
      const exp = mod?.default || mod
      const ffmpeg = clean(exp?.ffmpegPath)
      const ffprobe = clean(exp?.ffprobePath)
      if (ffmpeg || ffprobe) return { ffmpeg, ffprobe }
    } catch {
      /* 没装官方 ffmpeg 插件，走 .env / PATH */
    }
    return null
  })()
  return pluginPathsPromise
}

/**
 * 当前生效的官方来源。
 * node-karin 的 config.ffmpegPath() 读的就是 process.env.FFMPEG_PATH（.env 由 dotenv 写入），
 * 所以这里直接读环境变量，避免为了取路径去 import 整个 node-karin。
 */
async function officialPaths(): Promise<OfficialPaths> {
  const plugin = (await pluginFfmpegPaths()) || {}
  return {
    ffmpeg: clean(plugin.ffmpeg) || clean(process.env.FFMPEG_PATH),
    ffprobe: clean(plugin.ffprobe) || clean(process.env.FFPROBE_PATH),
  }
}

/** ffmpeg 候选：官方插件 → 官方 .env → PATH 里的 ffmpeg（找带 libx264 的那个用） */
export async function ffmpegCandidates(): Promise<string[]> {
  const { ffmpeg } = await officialPaths()
  const list: string[] = []
  if (ffmpeg) list.push(ffmpeg)
  list.push('ffmpeg')
  for (const dir of new Set(String(process.env.PATH || '').split(path.delimiter))) {
    if (!dir || !path.isAbsolute(dir)) continue
    list.push(path.join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'))
  }
  return [...new Set(list)]
}

/** 解析到的 ffmpeg 路径；没有官方来源时就是 'ffmpeg'（交给 PATH） */
export async function ffmpegBin(): Promise<string> {
  return (await officialPaths()).ffmpeg || 'ffmpeg'
}

/** 解析到的 ffprobe 路径；没有官方来源时就是 'ffprobe'（交给 PATH） */
export async function ffprobeBin(): Promise<string> {
  return (await officialPaths()).ffprobe || 'ffprobe'
}

/** 测试用：清掉官方插件路径的解析缓存 */
export function resetFfmpegPathCache() {
  pluginPathsPromise = null
}
