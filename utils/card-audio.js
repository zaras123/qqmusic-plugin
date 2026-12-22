/**
 * 为视频卡片准备与歌词时间轴同步的真实音频片段（下载一次、编码完即删）。
 * 拿不到音频（未配置 API / 会员曲 / 网络失败）时返回 null，由调用方生成无声视频。
 */
import fs from 'node:fs'
import { songUrlBest } from './api.js'
import { downloadAudio, downloadUrlFor, getTempDir } from './send.js'
import { logWarn } from './log.js'

function withTimeout(promise, ms, label) {
  let timer
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} 超时`)), ms)
      timer.unref?.()
    }),
  ]).finally(() => clearTimeout(timer))
}

export async function prepareVideoAudio({ songmid, mediaId, userKey = '', start = 0, cfg = {} }) {
  if (!songmid) return null
  try {
    const play = await withTimeout(
      songUrlBest(songmid, {
        quality: '128',
        mediaId: mediaId || songmid,
        fallback: true,
        probe: false,
        userKey,
        local: cfg.localLibrary !== false,
      }),
      12000,
      '音频地址解析'
    )
    const url = await downloadUrlFor(play, userKey)
    const dl = await withTimeout(
      downloadAudio(url, getTempDir(), 'qqmv', 20000, play.quality, play.ext),
      25000,
      '音频下载'
    )
    const file = dl?.filePath
    if (!file || !fs.existsSync(file)) return null
    return {
      file,
      start: Math.max(0, Number(start) || 0),
      release: () => {
        try {
          fs.unlinkSync(file)
        } catch {
          /* ignore */
        }
      },
    }
  } catch (err) {
    logWarn(`[qqmusic-plugin] 视频卡片音频准备失败，按无声视频生成: ${err.message}`)
    return null
  }
}
