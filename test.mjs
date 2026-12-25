// Karin 插件功能测试脚本
//
// 顺序有讲究：**先做全量语法检查，再 import 业务模块**。
// 起因（2026-09-20）：card-data.js 里两条语句被粘到同一行（模板字符串后紧跟 const），
// V8 报 `Unexpected token 'const'`；而本测试并不直接 import card-data.js，
// 路由 / 纯函数 / check-scope 全部照常通过 —— 直到用户点歌时才炸。
// 静态 import 会被提前求值，语法错会直接崩掉整个测试文件、什么信息都看不到，
// 所以业务模块改成动态 import，让语法检查先跑。
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const pluginRoot = path.dirname(fileURLToPath(import.meta.url))

/** 递归收集插件自身的 js/mjs（跳过 node_modules / .git / temp） */
function collectJsFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name === 'temp') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) collectJsFiles(p, out)
    else if (/\.(js|mjs)$/.test(e.name)) out.push(p)
  }
  return out
}

console.log('=== 语法检查（所有 js/mjs 能否解析）===\n')
let syntaxBad = 0
for (const f of collectJsFiles(pluginRoot)) {
  try {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' })
  } catch (err) {
    syntaxBad++
    const msg = String(err.stderr || err.message)
      .split('\n')
      .filter((l) => l.trim())
      .slice(0, 3)
      .join('\n    ')
    console.log(`❌ ${path.relative(pluginRoot, f)}\n    ${msg}`)
  }
}
if (syntaxBad) {
  console.log(`\n❌ ${syntaxBad} 个文件语法错误，后续测试无意义，直接退出`)
  process.exit(1)
}
console.log(`✅ ${collectJsFiles(pluginRoot).length} 个文件全部通过\n`)

// ──────────── 异步用法静态体检 ────────────
// 与语法闸同理，纯静态、不 import 业务模块，先跑：不过就没必要看后面的功能用例。
// 钉的是两套框架异步约定不一致带来的坑（详见 utils/async.js 顶部与 scripts/check-async.mjs）。
console.log('=== 异步兼容体检（裸 then/catch、异步定时器）===\n')
let asyncGateOk = true
try {
  const out = execFileSync(
    process.execPath,
    [path.join(pluginRoot, 'scripts/check-async.mjs'), pluginRoot],
    { encoding: 'utf8' }
  )
  console.log(out.trimEnd())
} catch (err) {
  asyncGateOk = false
  console.log(String(err.stdout || '').trimEnd())
  const detail = String(err.stderr || '').trim()
  if (detail) console.log(detail)
}
console.log('')

if (!fs.existsSync(path.join(pluginRoot, 'dist', 'index.js'))) {
  console.error('缺少 dist/ 构建产物：请先执行 `npm run build`，再运行 test.mjs。')
  process.exit(1)
}

/**
 * 离线测试优先借本机 Karin 根目录里的 node-karin（art-template / 类型）。
 * 找不到就继续走 stub，纯函数与路由测试仍然可跑。
 */
function resolveKarinRoot() {
  const candidates = [
    process.env.QQMUSIC_KARIN_PATH,
    path.resolve(pluginRoot, '../karin-project/karin-project'),
    path.resolve(pluginRoot, '../../karin-project/karin-project'),
    path.resolve(pluginRoot, '../../../karin-project/karin-project'),
  ].filter(Boolean)
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'node_modules/node-karin'))) return c
  }
  let base = pluginRoot
  for (let depth = 0; depth < 5; depth++) {
    try {
      for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const dir = path.join(base, entry.name)
        if (fs.existsSync(path.join(dir, 'node_modules/node-karin'))) return dir
      }
    } catch {
      /* ignore */
    }
    const parent = path.dirname(base)
    if (parent === base) break
    base = parent
  }
  return ''
}

const karinRoot = resolveKarinRoot()
if (karinRoot) process.env.QQMUSIC_KARIN_PATH = karinRoot
process.env.QQMUSIC_TEMP_PATH = path.join(pluginRoot, 'temp')
process.env.QQMUSIC_PLUGIN_STATE_PATH = path.join(pluginRoot, 'temp', 'plugin-state')

const { loadPluginBase } = await import('./dist/utils/plugin-base.js')
await loadPluginBase()

const { qqmusicChart } = await import('./dist/apps/chart.js')
const { qqmusicExplore } = await import('./dist/apps/explore.js')
const { qqmusicLogin } = await import('./dist/apps/login.js')
const { qqmusicResolve } = await import('./dist/apps/resolve.js')
const { qqmusicSong } = await import('./dist/apps/song.js')
const { qqmusicTogether } = await import('./dist/apps/together.js')
const { qqmusicAdmin } = await import('./dist/apps/admin.js')
const { qqmusicExtras } = await import('./dist/apps/extras.js')
const { qqmusicTicket } = await import('./dist/apps/ticket.js')
const { qqmusicStats } = await import('./dist/apps/stats.js')
const { qqmusicMedal } = await import('./dist/apps/medal.js')
const { qqmusicListening } = await import('./dist/apps/listening.js')
const { qqmusicManage } = await import('./dist/apps/manage.js')

console.log('=== QQ音乐插件功能测试 ===\n')

const { qqmusicPrimaryProvider } = await import('./dist/apps/provider.js')
const modules = [
  { name: '全局音源', class: qqmusicPrimaryProvider },
  { name: '演出票务', class: qqmusicTicket },
  { name: '排行榜/推荐/电台', class: qqmusicChart },
  { name: '歌手/专辑/歌单/评论', class: qqmusicExplore },
  { name: '扫码登录', class: qqmusicLogin },
  { name: '解析', class: qqmusicResolve },
  { name: '点歌', class: qqmusicSong },
  { name: '一起听', class: qqmusicTogether },
  { name: '管理', class: qqmusicAdmin },
  { name: '试听/海报/订阅/定时', class: qqmusicExtras },
  { name: '听歌统计', class: qqmusicStats },
  { name: '勋章进度', class: qqmusicMedal },
  { name: '平台时长任务', class: qqmusicListening },
  { name: '账号操作', class: qqmusicManage },
]

let allPassed = asyncGateOk
/** 实例化后的规则总表：{ plugin, reg(RegExp), fnc, permission } */
const allRules = []

for (const mod of modules) {
  try {
    const instance = new mod.class()
    console.log(`✅ ${mod.name}: ${instance.name} (priority: ${instance.priority})`)
    for (const r of instance.rule || []) {
      allRules.push({
        plugin: mod.name,
        fnc: r.fnc,
        permission: r.permission || '',
        re: r.reg instanceof RegExp ? r.reg : new RegExp(r.reg),
      })
    }
  } catch (err) {
    console.error(`❌ ${mod.name}: ${err.message}`)
    allPassed = false
  }
}
console.log(`\n规则总数: ${allRules.length}`)

// ──────────── 命令路由测试（直接跑真实规则，不手抄正则，避免与实现漂移）────────────
console.log('\n=== 命令路由测试 ===\n')

/** [命令, 期望命中的 fnc（null=不应被任何规则匹配）] */
const cases = [
  ['#qqm刷歌 QQ 10 晴天 确认', 'listening'],
  ['#qqm刷歌 酷狗 10 确认', 'listening'],
  ['#qqm刷歌计划 QQ 歌手 周杰伦 60 一直 00:05 确认', 'listening'],
  ['#qqm刷歌计划 QQ 专辑 叶惠美 30 20次 01:30 确认', 'listening'],
  ['#qqm刷歌计划列表', 'listening'],
  ['#qqm刷歌状态', 'listening'],
  ['#qqm刷歌帮助', 'listening'],
  ['#qqm刷歌每天 周杰伦 确认', 'listening'],
  ['#qqm刷歌暂停 确认', 'listening'],
  ['#qqm点歌帮助', 'categoryHelp'],
  ['#qqm发现帮助', 'categoryHelp'],
  ['#qqm平台帮助', 'categoryHelp'],
  ['#qqm登录帮助', 'categoryHelp'],
  ['#qqm解析帮助', 'categoryHelp'],
  ['#qqm订阅帮助', 'categoryHelp'],
  ['#qqm统计帮助', 'categoryHelp'],
  ['#qqm一起听帮助', 'categoryHelp'],
  ['#qqm管理帮助', 'categoryHelp'],
  ['#QQM点歌帮助', 'categoryHelp'],
  ['#qq音乐订阅帮助', 'categoryHelp'],
  ['#qqm账号帮助', 'usage'],
  ['#qqm刷歌停止 QQ 确认', 'listening'],
  ['#qqm演唱会', 'ticket'],
  ['#qqm近期演唱会 城市=北京', 'ticket'],
  ['#qqm未来演出', 'ticket'],
  ['#qqm往期演唱会 周杰伦', 'ticket'],
  ['#qqm演出详情1', 'ticket'],
  ['#qqm演出详情 m123', 'ticket'],
  ['#qqm演出下一页', 'ticket'],
  ['#qqm演出同步 北京', 'ticket'],
  ['#qqm演唱会 宋雨琦', 'ticket'],
  ['#qqm演出 未来 宋雨琦', 'ticket'],
  ['#qqm演出同步 宋雨琦', 'ticket'],
  ['#qqm演出同步 北京,上海', 'ticket'],
  // 听歌统计（本地记账）/ 勋章进度（只读平台查询）
  ['#qqm听歌', 'myStats'],
  ['#qqm听歌统计', 'myStats'],
  ['#qqm听歌榜', 'board'],
  ['#qqm听歌榜 本周', 'board'],
  ['#qqm听歌 榜 今日', 'board'],
  ['#qqm听歌排行 总', 'board'],
  ['#qqm勋章', 'medal'],
  ['#qqm勋章任务', 'medal'],
  ['#qqm勋章进度', 'medal'],
  ['#qqm成就', 'medal'],
  ['#qqm成就进度', 'medal'],
  // 点歌 / 选曲
  // 点歌 + 播放合成一条规则（onSongCmd），动词由解析决定动作
  ['#qqm点歌 晴天', 'onSongCmd'],
  ['#qqm 点歌 晴天', 'onSongCmd'],
  ['#点歌 晴天', 'pickSongDefault'], // 无前缀：Karin WebUI 开关关着时该 handler 返回 false 放行
  ['#qqm听1', 'chooseSong'],
  ['#听3', 'chooseSong'],
  ['#qqm播放 晴天', 'onSongCmd'],
  ['#qqm歌词 晴天', 'getLyric'],
  ['#qqm歌词1', 'getLyric'],
  ['#qqm网易歌词 晴天', 'getLyric'], // 2.0：歌词也吃平台前缀
  ['#qqmB站歌词 晴天', 'getLyric'],
  ['#qqm热搜', 'hotSearch'],
  ['#qqm帮助', 'help'],
  ['#qm帮助', 'help'],
  // 2.0 多平台点歌（**规则一直挂着**，闸门在 handler 里判断：未解锁时 handler 返回 false，
  // 表现与老版本一模一样；这样打开开关不用重启机器人）
  // 2.0 多平台点歌：**与 #qqm点歌 同一条规则**（可选平台前缀），所以 fnc 还是 pickSong
  ['#qqm网易云点歌 晴天', 'onSongCmd'],
  ['#qqm网易云 点歌 晴天', 'onSongCmd'],
  ['#qqm网易点歌 晴天', 'onSongCmd'],
  ['#qqm网易云音乐点歌 晴天', 'onSongCmd'],
  ['#qqmB站点歌 晴天', 'onSongCmd'],
  ['#qqm哔哩哔哩点歌 晴天', 'onSongCmd'],
  ['#qqm酷狗点歌 晴天', 'onSongCmd'],
  ['#qqm酷狗音乐点歌 晴天', 'onSongCmd'],
  ['#qqm汽水点歌 晴天', 'onSongCmd'],
  ['#qqm咪咕点歌 晴天', 'onSongCmd'],
  ['#qqmYouTube点歌 晴天', 'onSongCmd'],
  ['#qqmApple Music点歌 晴天', 'onSongCmd'],
  ['#qqmKUGOU点歌 晴天', 'onSongCmd'], // 大小写不敏感（reg 传 RegExp 对象才保得住 i 标志）
  ['#qqmNetease点歌 晴天', 'onSongCmd'],
  // 最短写法：**动词可省**（平台 + 关键词）
  ['#qqm网易 晴天', 'onSongCmd'],
  ['#qqmB站 晴天', 'onSongCmd'],
  ['#qqmyt 晴天', 'onSongCmd'],
  ['#qqmam 晴天', 'onSongCmd'],
  // 播放：同样吃平台前缀
  ['#qqm网易云播放 晴天', 'onSongCmd'],
  ['#qqmB站播放 晴天', 'onSongCmd'],
  ['#qqmYouTube播放 晴天', 'onSongCmd'],
  ['#qqm平台', 'platformList'],
  ['#qqm平台状态', 'platformsStatusCard'],
  ['#qqm网易状态', 'platformStatusCard'],
  ['#qqm酷狗登录状态', 'platformStatusCard'],
  ['#qqmB站音源状态', 'platformStatusCard'],
  ['#qqm音源状态', 'platformsStatusCard'],
  ['#qqm源', 'provider'],
  ['#qqm源 网易', 'provider'],
  ['#qqm源 默认', 'provider'],
  // 一起听（全员两条 + 主人探测一条；全员必须排在 master 之前，见 apps/together.js 注释）
  ['#qqm一起听 1', 'togetherPick'],
  ['#qqm一起听5', 'togetherPick'],
  ['#qqm一起听 状态', 'togetherState'],
  ['#qqm一起听 探测', 'togetherProbe'],
  ['#qqm一起听 探测 写入', 'togetherProbe'], // 主动开房探测
  // 发现
  ['#qqm排行 飙升', 'chart'],
  ['#qqm推荐', 'recommend'],
  ['#qqm推荐听2', 'recommendListen'],
  ['#qqm来首歌', 'randomSong'],
  ['#qqm电台', 'radio'],
  ['#qqm日推', 'daily'],
  ['#qqm收藏', 'favorites'],
  ['#qqm新歌', 'newSongs'],
  ['#qqm新歌 3', 'newSongs'],
  ['#qqmMV', 'mv'],
  ['#qqmMV 播放 1', 'mv'],
  ['#qqm歌手 周杰伦', 'artist'],
  ['#qqm专辑 叶惠美', 'album'],
  ['#qqm歌单 华语', 'playlist'],
  ['#qqm评论 晴天', 'getComment'],
  // 四件套：试听 / 海报 / 订阅 / 定时（apps/extras.js）
  ['#qqm试听 晴天', 'previewCmd'],
  ['#qqm试听2', 'previewCmd'], // 序号走点歌会话（与 #qqm听2 同源）
  ['#qqm试听', 'previewCmd'], // 不带参数 → 回用法提示，不静默
  ['#qqm海报 晴天', 'posterCmd'],
  ['#qqm海报3', 'posterCmd'],
  ['#qqm订阅 周杰伦', 'subAdd'],
  ['#qqm关注 周杰伦', 'subAdd'],
  ['#qqm退订 1', 'subDel'],
  ['#qqm退订 周杰伦', 'subDel'],
  ['#qqm订阅列表', 'subList'],
  ['#qqm我的订阅', 'subList'],
  ['#qqm定时 8:30 晴天', 'schedAdd'],
  ['#qqm定时 8点半 晴天', 'schedAdd'],
  ['#qqm定时 20:00 七里香', 'schedAdd'],
  ['#qqm定时列表', 'schedList'],
  ['#qqm定时任务', 'schedList'],
  ['#qqm取消定时 1', 'schedDel'],
  ['#qqm删除定时 2', 'schedDel'],
  // 登录 / 账号
  ['#qqm登录', 'startWebQrLogin'],
  ['#QQ音乐登录', 'startWebQrLogin'],
  // 2026-09-16：微信改走 QQ音乐 App 扫码（原来走网页微信码）。
  // 原因是浏览器换码通道拿不到「播放票据」(psrf_*) 与 wid，播放链恒 104003。
  // 这两条断言以前期望 startWebQrLogin —— 是**旧行为**，随入口一起改。
  ['#qqm登录微信', 'startQrLogin'],
  ['#qqm登录wx', 'startQrLogin'],
  // 2.0：外部平台扫码登录（规则挂在 login.js，限主人）
  ['#qqm网易登录', 'platformQrLogin'],
  ['#qqm网易云登录', 'platformQrLogin'],
  ['#qqm酷狗登录', 'platformQrLogin'],
  ['#qqm汽水登录', 'platformQrLogin'],
  ['#qqmB站登录', 'platformQrLogin'], // 能匹配到规则（handler 会说明"这家没有扫码通道"）
  // 2.0：粘贴凭据（#qqm<平台>ck …）—— 不能扫码的那几家唯一的通道，规则挂在 login.js
  // ⚠️ 平台名与 ck **必须紧挨着**：留了空格会被点歌规则的"平台 + 空格 + 关键词"分支吃掉
  ['#qqm网易ck MUSIC_U=xxx; __csrf=yyy', 'platformSetCookie'],
  ['#qqm酷我ck Hm_Iuvt_x=y', 'platformSetCookie'],
  ['#qqm汽水ck sessionid=z', 'platformSetCookie'],
  ['#qqmappleck .music.apple.com\tTRUE\t/\tmedia-user-token\tAAA', 'platformSetCookie'],
  ['#qqmamck multi=line', 'platformSetCookie'], // 最短平台名（apple → am）
  ['#qqm网易 ck MUSIC_U=x', 'onSongCmd'], // 带空格的写法是**搜索**（写在负例里会误导，这里钉住实际行为）
  ['#qqm网易清ck', 'platformClearCookie'],
  ['#qqm酷狗清除cookie', 'platformClearCookie'],
  ['#qqm登录qq', 'startQrLogin'],
  ['#qqm登录app', 'startQrLogin'],
  ['#qqm状态', 'loginStatus'],
  ['#qms', 'loginStatus'],
  ['#qqm登出', 'logout'],
  ['#qqm同步', 'syncFromApi'],
  ['#qqm刷新', 'refreshKey'],
  ['#qqm绑定 qqmusic://x', 'bindManual'],
  ['qqmusic://x', 'importDeepLink'],
  // 管理
  ['#qqm设置', 'showConfig'],
  ['#qqm api http://127.0.0.1:3300', 'setApi'],
  ['#qqm 音质 flac', 'setQuality'],
  ['#qqm 开启点歌', 'toggle'],
  ['#qqm 关闭解析', 'toggle'],
  ['#qqm 默认点歌 开', 'toggleExtra'],
  ['#qqm 补充曲 关', 'toggleExtra'],
  ['#qqm补充曲开', 'toggleExtra'],
  ['#qqm 测试', 'ping'],
  // 界面（主题）
  ['#qqm界面', 'themeCmd'],
  ['#qqm界面 apple', 'themeCmd'],
  ['#qqm主题 深色', 'themeCmd'],
  ['#qqmui', 'themeCmd'],
  ['#qqm更新', 'update'],
  ['#qqm强制更新', 'forceUpdate'],
  ['#qqm更新日志', 'updateLog'],
  ['#qqm账号', 'listAccounts'],
  // 账号写操作（24 个写接口；鉴权在 API，确认词在 handler 里二次校验）
  ['#qqm歌单新建 测试歌单 确认', 'playlistWrite'],
  ['#qqm歌单删除 123 确认', 'playlistWrite'],
  ['#qqm歌单加歌 123 456:1 确认', 'playlistWrite'],
  ['#qqm歌单删歌 123 456:1 确认', 'playlistWrite'],
  ['#qqm喜欢歌曲 123:1 确认', 'playlistWrite'],
  ['#qqm取消喜欢 123:1 确认', 'playlistWrite'],
  ['#qqm收藏歌单 7011,7012 确认', 'playlistWrite'],
  ['#qqm收藏歌单取消 7011 确认', 'playlistWrite'],
  ['#qqm收藏专辑 9001,9002 确认', 'playlistWrite'],
  ['#qqm收藏专辑取消 9001 确认', 'playlistWrite'],
  ['#qqm不喜欢歌曲 123 确认', 'dislikeWrite'],
  ['#qqm取消不喜欢歌手 888 确认', 'dislikeWrite'],
  ['#qqm清空不喜欢 确认', 'dislikeWrite'],
  ['#qqm发评论 歌曲 123 好听 确认', 'commentWrite'],
  ['#qqm删评论 cm_123 确认', 'commentWrite'],
  ['#qqm音响力点赞 10001 确认', 'soundpowerWrite'],
  ['#qqm音响力取消点赞 10001 确认', 'soundpowerWrite'],
  ['#qqm音响力隐私 1 确认', 'soundpowerWrite'],
  ['#qqm私信发送 10001 1 你好 确认', 'privateWrite'],
  ['#qqm私信删除会话 s_1 确认', 'privateWrite'],
  ['#qqm私信删除消息 s_1 m_1 确认', 'privateWrite'],
  ['#qqm私信清空会话 s_1 确认', 'privateWrite'],
  ['#qqm私信设置 1 open 确认', 'privateWrite'],
  ['#qqm私信全部已读 enc_1 确认', 'privateWrite'],
  ['#qqm私信卡片操作 10001 1 m_1 确认', 'privateWrite'],
  ['#qqm账号操作', 'usage'],
]

/** 负例：这些不应被任何规则匹配（否则会误触发回复） */
const negative = [
  // `#qqm点歌`（不带关键词）现在会命中 onSongCmd 回一句用法提示，见下面的解析用例
  '#qqm听0',
  '#qqm',
  '#qqm不存在',
  '#qqm一起听',
  '#qqm一起听0',
  '#qqm一起听 全部',
  // 注意：`#qqm网易云` / `#qqm网易云点歌` 这类"给了平台但没给关键词"的写法
  // **会**命中 onSongCmd，由它回一句用法提示（比沉默友好）——所以不放在负例里。
  // 负例只放"任何规则都不该接管"的：
  '#qqm网易云歌词',
  '#qqm歌词',
  '#qqm听',
  '#qqmqq',
  // 听歌统计 / 勋章：只收固定形状，多写尾巴不该被吞
  '#qqm听歌榜单',
  '#qqm听歌榜 本周 额外',
  '#qqm勋章榜',
  '#qqm勋章 进度 额外',
]

let routeOk = 0
let routeBad = 0
for (const [input, expectFnc] of cases) {
  const hits = allRules.filter((r) => r.re.test(input))
  const ok = expectFnc ? hits.some((h) => h.fnc === expectFnc) : hits.length === 0
  if (ok) {
    routeOk++
    console.log(`✅ ${input} → ${hits.map((h) => h.fnc).join('/') || '(无)'}`)
  } else {
    routeBad++
    allPassed = false
    console.log(
      `❌ ${input} → 期望 ${expectFnc}，实际 ${hits.map((h) => h.plugin + '.' + h.fnc).join('/') || '(无)'}`
    )
  }
}

console.log('')
for (const input of negative) {
  const hits = allRules.filter((r) => r.re.test(input))
  if (hits.length === 0) {
    routeOk++
    console.log(`✅ ${input} → 正确跳过`)
  } else {
    routeBad++
    allPassed = false
    console.log(`❌ ${input} → 不该匹配，却命中 ${hits.map((h) => h.fnc).join('/')}`)
  }
}

// ──────────── 票务命令解析：自然写法（裸词=关键词，同步非城市转检索）────────────
//
// 用户不想写 `艺人=宋雨琦`；裸词必须直接当关键词/城市查，`同步` 也不能因为不是城市就把人劝退。
console.log('\n=== 票务命令解析 ===\n')
{
  const T = await import('./dist/utils/ticket.js')
  const parseCases = [
    // [输入, 期望 action, 期望关键字段]
    ['#qqm演唱会', 'list', { group: 'concert', status: 'upcoming', q: '' }],
    ['#qqm演唱会 宋雨琦', 'list', { group: 'concert', q: '宋雨琦' }],
    ['#qqm演出 北京', 'list', { group: '', q: '北京' }],
    ['#qqm演出 未来 宋雨琦', 'list', { status: 'upcoming', q: '宋雨琦' }],
    ['#qqm演出 艺人=宋雨琦', 'list', { artist: '宋雨琦' }],
    ['#qqm演出同步 北京', 'sync', { city: '北京' }],
    ['#qqm演出同步 宋雨琦', 'sync', { city: '宋雨琦' }], // 非城市也放行，交给上游判定后回退检索
    ['#qqm演出同步 北京,上海', 'sync', { city: '北京,上海' }],
  ]
  let tok = 0
  let tbad = 0
  for (const [input, action, want] of parseCases) {
    const got = T.parseTicketCommand(input)
    const match = got && got.action === action && Object.entries(want).every(([k, v]) => {
      const actual = k in got ? got[k] : got.filters?.[k]
      return actual === v
    })
    if (match) tok++
    else {
      tbad++
      allPassed = false
      console.log(`❌ 票务解析 ${input} → ${JSON.stringify(got)}，期望 ${action} ${JSON.stringify(want)}`)
    }
  }
  // 带 艺人= 的同步输入要给出可读错误，而不是静默当城市
  const badSync = T.parseTicketCommand('#qqm演出同步 艺人=宋雨琦')
  if (badSync?.error) tok++
  else { tbad++; allPassed = false; console.log(`❌ 票务解析：#qqm演出同步 艺人=宋雨琦 应报错，实际 ${JSON.stringify(badSync)}`) }
  if (!tbad) console.log(`✅ 票务命令解析 ${tok}/${parseCases.length + 1} 符合预期（裸词/艺人=等价，同步非城市转检索）`)
  routeOk += tok
  routeBad += tbad
}

// ──────────── 权限抽查：master 命令是否都标注了 permission ────────────
// ──────────── 规则冲突体检（多平台加进来后最容易出的问题）────────────
//
// 症状：**一条消息命中两条以上规则** → 两个 handler 都回话，或按数组顺序被前一条吞掉
// （用户体感："命令冲突 / 回两次 / 时好时坏"）。
// 起因：2.0 第一版把 `#qqm点歌` 与 `#qqm<平台>点歌` 写成**两条规则**，
//       而平台前缀那截完全可以被同一条规则的可选捕获组吃掉 —— 现在就是这么做的。
console.log('\n=== 规则冲突体检 ===\n')
{
  // ① 先看一条硬约束：**每个 apps/*.ts 只能导出一个函数**（插件类）
  //   加载器是用 `Object.keys(mod).find(k => typeof mod[k] === 'function')` 找类的；
  //   apps 里多导出一个辅助函数 → 它被当成插件类 → 该模块的规则**全部消失**（实测踩过）
  {
    const badApps = []
    for (const f of fs.readdirSync(path.join(pluginRoot, 'apps')).filter((x) => x.endsWith('.ts'))) {
      const mod = await import(`./dist/apps/${f.replace(/\.ts$/, '.js')}`)
      const fns = Object.keys(mod).filter((k) => typeof mod[k] === 'function')
      if (fns.length !== 1) badApps.push(`${f}: ${fns.join(',') || '(无)'}`)
    }
    if (!badApps.length) {
      routeOk++
      console.log('✅ apps 契约：每个模块只导出一个函数（插件类），辅助函数都在 utils/')
    } else {
      routeBad++
      allPassed = false
      for (const b of badApps) console.log(`❌ apps 导出异常 ${b}`)
    }
  }

  const { platformAliasPattern, PLATFORMS: ALLP } = await import('./dist/utils/platforms.js')
  const aliasList = ALLP.filter((p) => !p.own).flatMap((p) => p.aliases.slice(0, 2))
  const corpus = [
    '#qqm点歌 晴天', '#qqm 点歌 晴天', '#点歌 晴天',
    '#qqm播放 晴天', '#qqm歌词 晴天', '#qqm听1', '#听3', '#qqm热搜', '#qqm帮助', '#qm帮助', '#qqm平台',
    '#qqm歌手 周杰伦', '#qqm专辑 叶惠美', '#qqm歌单 华语', '#qqm评论 晴天', '#qqm排行 飙升',
    '#qqm推荐', '#qqm推荐听2', '#qqm来首歌', '#qqm电台', '#qqm日推', '#qqm收藏', '#qqm新歌', '#qqm新歌 3',
    '#qqmMV', '#qqmMV 播放 1', '#qqm登录', '#qqm登录微信', '#qqm状态', '#qms', '#qqm设置',
    '#qqm歌单新建 测试 确认', '#qqm喜欢歌曲 123:1 确认', '#qqm不喜欢歌曲 123 确认',
    '#qqm发评论 歌曲 123 好听 确认', '#qqm音响力点赞 10001 确认',
    '#qqm私信发送 10001 1 你好 确认',
    '#qqm 音质 flac', '#qqm 开启点歌', '#qqm一起听 1', '#qqm一起听 状态', '#qqm更新', '#qqm测试',
    ...aliasList.flatMap((a) => [`#qqm${a}点歌 晴天`, `#qqm${a}播放 晴天`]),
    '#qqm点歌 网易云的歌', '#qqm播放 网易云', '#qqm歌单 网易云',
    '#qqm网易 晴天', '#qqmB站 晴天', '#qqmyt 晴天', '#qqmam 晴天', '#qqm源', '#qqm源 网易',
    // 凭据命令在这段语料里每条只能命中 1 条规则（与点歌规则的边界最容易出双命中）
    '#qqm网易ck MUSIC_U=x; __csrf=y', '#qqmappleck .music.apple.com\tTRUE\t/\tmedia-user-token\tA',
    '#qqm网易清ck', '#qqm酷狗清除ck', '#qqm网易 ck MUSIC_U=x', '#qqm网易 清ck',
    'https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV',
  ]
  const hitsOf = (msg, list = allRules) => list.filter((r) => r.re.test(msg))

  // 检测器自检：注入一条"改之前"的旧式平台规则，必须能看到双命中，否则 0 冲突不可信
  const oldStyle = {
    plugin: 'selftest',
    fnc: 'OLD_pickSongPlatform',
    re: new RegExp(`^#?(?:qq|QQ)m\\s*(${platformAliasPattern()})\\s*点歌\\s*(.+)$`, 'i'),
  }
  const probeHits = hitsOf('#qqm网易云点歌 晴天', [...allRules, oldStyle])
  if (probeHits.length > 1) {
    routeOk++
    console.log(`✅ 冲突检测器自检：注入旧式平台规则后命中 ${probeHits.length} 条（${probeHits.map((h) => h.fnc).join(' + ')}）`)
  } else {
    routeBad++
    allPassed = false
    console.log('❌ 冲突检测器自检失败：注入旧规则也没发现双命中，下面的结论不可信')
  }

  const doubles = corpus.filter((m) => hitsOf(m).length > 1)
  if (!doubles.length) {
    routeOk++
    console.log(`✅ 规则无冲突：${corpus.length} 条真实命令各只命中 1 条规则（规则共 ${allRules.length} 条）`)
  } else {
    routeBad++
    allPassed = false
    for (const m of doubles) console.log(`❌ 双命中 ${m} → ${hitsOf(m).map((h) => `${h.plugin}.${h.fnc}`).join(' + ')}`)
  }
}

console.log('\n=== 权限抽查 ===\n')
const masterFnc = [
  'startQrLogin',
  'startWebQrLogin',
  'logout',
  'syncFromApi',
  'refreshKey',
  'bindManual',
  'importDeepLink',
  'showConfig',
  'setApi',
  'setQuality',
  'toggle',
  'toggleExtra',
  'themeCmd', // 换界面是全局设置，限主人
  'ping',
  'update',
  'forceUpdate',
  'updateLog',
  'listAccounts',
  'togetherProbe', // 探测会回显群成员 uin 与房间内部 id，必须限主人
  'playlistWrite',
  'dislikeWrite',
  'commentWrite',
  'soundpowerWrite',
  'privateWrite',
  'usage', // #qqm账号操作：入口也仅主人
]
for (const fnc of masterFnc) {
  const rules = allRules.filter((r) => r.fnc === fnc)
  const allMaster = rules.length > 0 && rules.every((r) => r.permission === 'master')
  if (allMaster) {
    console.log(`✅ ${fnc} → master`)
  } else {
    allPassed = false
    console.log(`❌ ${fnc} → 权限标注异常: ${rules.map((r) => r.permission || '(未标注)').join(',')}`)
  }
}

// 处理函数变量作用域检查（见 scripts/check-scope.mjs）
// 起因：改文案时把变量 codes 误用到 startQrLogin，用户扫码后才报 codes is not defined；
// 路由测试只看正则，抓不到这类问题
console.log('\n=== 变量作用域检查 ===\n')
try {
  const { execFileSync } = await import('node:child_process')
  const { fileURLToPath } = await import('node:url')
  // 用相对本文件的路径（测试可能从框架根目录运行，cwd 不是插件目录）
  const script = fileURLToPath(new URL('./scripts/check-scope.mjs', import.meta.url))
  execFileSync(process.execPath, [script], { stdio: 'inherit' })
} catch {
  allPassed = false
  console.log('❌ 变量作用域检查未通过（见上表）')
}

// ──────────── 纯函数抽查（链接解析 / 文件名 / 命令识别）────────────
// 起因：这三类 bug 路由测试都抓不到 ——
//  ① /n/ryqq/albumDetail/<mid>（PC 端标准专辑链接）解析为空 → 专辑链接识别整条静默失效
//  ② #qms 不在 isPluginCommandMsg 里 → 解析守卫认不出自家命令
//  ③ 文件名里那句非法字符替换是死分支（cleanTrackText 已先把它们换成空格）
console.log('\n=== 纯函数抽查 ===\n')
let pureOk = 0
let pureBad = 0
try {
  const { parseQQMusicExtendedIds, parseQQMusicCard, buildPlayFailMessage, loginRenewHint, isPerUserScopePath, isAppleScopedRequest } =
    await import('./dist/utils/api.js')
  const { buildMusicFileName, formatSize, sniffAudioContainer } = await import('./dist/utils/send.js')
  const { isPluginCommandMsg } = await import('./dist/utils/common.js')
  const { detectAdapter } = await import('./dist/utils/adapter.js')
  const { collectMessageText, isQQMusicMessage } = await import('./dist/utils/resolve-text.js')
  // 一起听：插件侧只剩「协议端识别 + 开关」。
  // 协议字段、编排、限流、文案全在 API 侧（qqmusic-api-enhanced/scripts/test-together.js 有 48 项单测），
  // 插件这边如果还残留可复刻的协议实现，就是这套架构白改了。
  const { togetherAdapter, togetherGate, autoSyncTogether } = await import('./dist/utils/together.js')
  // 自定义背景：来源识别、图片 API 的 JSON 解析、缓存过期判定
  const { classifyBgInput, pickImageUrl, shouldRefresh } = await import('./dist/utils/background.js')
  // 主题（多套 UI）：语法糖是「丢个目录就能加主题」，所以这里测的是解析与回落规则
  const {
    listThemeIds,
    resolveTheme,
    templateFile,
    normalizeManifest,
    pageBgOf,
    viewportWidthOf,
    fileChanged,
    timePeriodOf,
    darkPrefOf,
    CARDS: CARD_LIST,
  } = await import('./dist/utils/theme.js')
  // 四件套（试听/海报/订阅/定时）的可测逻辑全在 utils/extras.js —— 纯函数，不碰框架
  const { parseScheduleTime, chorusSegment, pickLyricLines, parseLrcLines, dueSchedules, dayKey, diffNewSongs } =
    await import('./dist/utils/extras.js')
  // 账号写操作解析（24 个写接口）：确认词是硬门槛，用例密一点
  const {
    splitConfirm,
    upstreamWriteError,
    parseSongSpecs,
    parsePlaylistCmd,
    parseDislikeCmd,
    parseCommentCmd,
    parseSoundPowerCmd,
    parsePrivateMsgCmd,
  } = await import('./dist/utils/manage.js')
  const themeIds = listThemeIds()
  const classicTheme = resolveTheme({ uiTheme: 'classic' })
  const fallbackTheme = resolveTheme({ uiTheme: '__不存在的主题__' })
  const classicDark = resolveTheme({ uiTheme: 'classic', uiDark: true })
  /** 把时间钉死在某个整点，避免测试依赖「跑测试时是几点」 */
  const atHour = (h) => {
    const d = new Date()
    d.setHours(h, 0, 0, 0)
    return d
  }

  // 热更新：mtime 变了才要重新编译模板。用临时文件验，不碰仓库里的真模板
  const scratch = new URL('./temp/_theme-mtime-test.html', import.meta.url)
  const { mkdirSync, writeFileSync, unlinkSync, utimesSync } = await import('node:fs')
  mkdirSync(path.dirname(fileURLToPath(scratch)), { recursive: true })
  writeFileSync(scratch, 'a')
  const firstSeen = fileChanged(scratch) // 首次必然 true（反正也要编译）
  const secondSeen = fileChanged(scratch) // 没动过 → false
  const past = new Date(Date.now() - 5000)
  utimesSync(scratch, past, past) // 改动 mtime（模拟编辑了模板）
  const afterTouch = fileChanged(scratch)
  unlinkSync(scratch)
  const mkEvent = (name, { withSendApi = true, group = '100' } = {}) => ({
    group_id: group,
    bot: Object.assign(
      { adapter: { id: 'QQ', name } },
      withSendApi ? { sendApi: async () => '' } : {}
    ),
  })
  const icqqEv = mkEvent('icqq', { withSendApi: false })
  const napcatEv = mkEvent('napcat')
  const snowlumaEv = mkEvent('SnowLuma')
  const qqbotEv = mkEvent('qqbot', { withSendApi: false })
  const privateEv = mkEvent('icqq', { withSendApi: false, group: null })
  const karinEv = (protocol, standard = '') => ({
    contact: { scene: 'group', peer: '100' },
    bot: {
      sendMsg: async () => ({}),
      adapter: { protocol, standard, name: protocol },
    },
  })
  const karinNapcatEv = karinEv('napcat', 'onebot11')
  const karinIcqqEv = karinEv('icqq', 'icqq')
  const karinQqbotEv = karinEv('qqbot')
  const resolveRule = new qqmusicResolve().rule[0]
  const resolveRe =
    resolveRule.reg instanceof RegExp ? resolveRule.reg : new RegExp(String(resolveRule.reg))
  const cardText = collectMessageText({
    msg: '',
    rawMessage: '',
    elements: [
      {
        type: 'json',
        data: '{"app":"com.tencent.structmsg","meta":{"music":{"title":"晴天","desc":"周杰伦","musicUrl":"https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV"}}}',
      },
    ],
  })

  const pure = [
    // 专辑链接三种分享形态都要认得（少一种 = 那类链接用户发了没反应）
    [
      '专辑 /albumDetail/ 链接解析',
      parseQQMusicExtendedIds('https://y.qq.com/n/ryqq/albumDetail/002fRO0N4FftzY').albummid,
      '002fRO0N4FftzY',
    ],
    [
      '专辑 /album/ 链接解析',
      parseQQMusicExtendedIds('https://y.qq.com/n/ryqq/album/002fRO0N4FftzY').albummid,
      '002fRO0N4FftzY',
    ],
    [
      '专辑 ?albummid= 链接解析',
      parseQQMusicExtendedIds(
        'https://i.y.qq.com/n2/m/share/details/album.html?albummid=002fRO0N4FftzY'
      ).albummid,
      '002fRO0N4FftzY',
    ],
    [
      '歌单链接解析',
      parseQQMusicExtendedIds('https://y.qq.com/n/ryqq/playlist/7286029431').disstid,
      '7286029431',
    ],
    [
      '歌手链接解析',
      parseQQMusicExtendedIds('https://y.qq.com/n/ryqq/singer/001fNHEf1SFEFN').singermid,
      '001fNHEf1SFEFN',
    ],
    // 文件名：非法路径字符要换下划线（原来这里是死分支，会留空格）
    [
      '文件名非法字符换下划线',
      buildMusicFileName({ singer: 'a/b', title: 'c:d', ext: '.flac' }),
      'a_b-c_d.flac',
    ],
    [
      '文件名扩展名非法兜底 .mp3',
      buildMusicFileName({ singer: 'x', title: 'y', ext: '../x' }).endsWith('.mp3'),
      true,
    ],
    ['文件名空标题兜底', buildMusicFileName({ singer: 'x', title: '', ext: '.flac' }), 'x-未知歌曲.flac'],
    ['formatSize 0 → 空', formatSize(0), ''],
    ['formatSize 1KB 边界', formatSize(1024), '1.0 KB'],
    // 自家命令识别：漏一个就会拿去当普通消息抽链接
    ['识别 #qms', isPluginCommandMsg('#qms'), true],
    ['识别 #QMS', isPluginCommandMsg('#QMS'), true],
    ['识别 #QQ状态', isPluginCommandMsg('#QQ状态'), true],
    ['识别 #qqm点歌', isPluginCommandMsg('#qqm点歌 晴天'), true],
    // 一起听指令若不被识别为自家命令，resolve 守卫会把它当普通消息去抽链接
    ['识别 #qqm一起听', isPluginCommandMsg('#qqm一起听 1'), true],
    ['识别 #qqm一起听 探测', isPluginCommandMsg('#qqm一起听 探测'), true],
    ['普通聊天不算命令', isPluginCommandMsg('今天天气不错'), false],
    // Karin 把底层协议挂在 adapter.protocol/standard，不能再统一吞成 karin
    ['Karin 协议端识别：NapCat', detectAdapter(karinNapcatEv).kind, 'onebot'],
    ['Karin 协议端识别：ICQQ', detectAdapter(karinIcqqEv).kind, 'icqq'],
    ['Karin 协议端识别：QQBot', detectAdapter(karinQqbotEv).kind, 'qqbot'],
    ['Karin 协议端识别：NapCat 支持一起听', togetherAdapter(karinNapcatEv), 'onebot'],
    ['Karin 协议端识别：ICQQ 支持一起听', togetherAdapter(karinIcqqEv), 'icqq'],
    ['Karin 协议端识别：QQBot 不支持一起听', togetherAdapter(karinQqbotEv), ''],
    // Karin JSON 卡片：e.msg 为空，正文只在 e.elements
    ['解析：Karin 元素消息能提取 QQ 音乐 JSON', isQQMusicMessage(cardText), true],
    ['解析：Karin 元素消息能真正解析出歌曲', parseQQMusicCard(cardText)?.title, '晴天'],
    [
      '解析：普通图片元素不误判成 QQ 音乐',
      isQQMusicMessage(
        collectMessageText({
          msg: '',
          elements: [{ type: 'image', file: 'https://example.com/a.jpg' }],
        })
      ),
      false,
    ],
    ['解析规则：空文本消息仍会进入解析器', resolveRe.test(''), true],
    // DRM 曲目：服务端只说「仅提供加密文件」，此时再追加「需会员播放，请 #qqm登录」是自相矛盾
    [
      'DRM 曲不追加「需会员播放」（登录/会员都解决不了）',
      /需会员播放/.test(
        buildPlayFailMessage({ drm: true, errMsg: '该曲仅提供加密文件 DRM' }, { pay_play: 1 }, ['flac:no-url'])
      ),
      false,
    ],
    [
      'DRM 判定也认文案里的「加密文件」（不依赖 drm 字段）',
      /需会员播放/.test(buildPlayFailMessage({ errMsg: '仅提供加密文件' }, { pay_play: 1 }, [])),
      false,
    ],
    [
      '普通会员曲仍保留「需会员播放」提示',
      /需会员播放/.test(buildPlayFailMessage({ errMsg: '无链' }, { pay_play: 1 }, [])),
      true,
    ],
    // 续期提示：以登录时**实测**结果为准 —— 微信 PC 流程有 refresh_key 也续不了（实测全形状 1000），
    // 光看「有没有材料」会写出假承诺
    [
      '实测续期被拒：不谎称「可自动续期」',
      /不支持自动续期/.test(
        loginRenewHint({ login: true, hasRefresh: true, refreshChecked: true, refreshable: false, keyExpiresIn: 259200 })
      ),
      true,
    ],
    [
      '实测续期被拒：带上实际有效期（259200 秒 → 3 天）',
      /3 天/.test(
        loginRenewHint({ login: true, hasRefresh: true, refreshChecked: true, refreshable: false, keyExpiresIn: 259200 })
      ),
      true,
    ],
    [
      '实测可续期：才说「可自动续期」',
      /可自动续期/.test(
        loginRenewHint({ login: true, hasRefresh: true, refreshChecked: true, refreshable: true, keyExpiresIn: 259200 })
      ),
      true,
    ],
    [
      '没实测过时退回看材料：无 refresh 才提示需重扫',
      /无 refresh/.test(loginRenewHint({ login: true, hasRefresh: false })),
      true,
    ],
    ['未登录时不输出续期提示', loginRenewHint({ login: false, hasRefresh: true }), ''],
    // 一起听：插件侧只剩协议端识别 + 开关。协议字段/编排/限流/文案都在 API 侧
    // （那边有独立单测）；插件这边若还残留可复刻的协议实现，这套架构就白改了。
    ['协议端识别：icqq', togetherAdapter(icqqEv), 'icqq'],
    ['协议端识别：NapCat', togetherAdapter(napcatEv), 'onebot'],
    ['协议端识别：SnowLuma', togetherAdapter(snowlumaEv), 'onebot'],
    ['协议端识别：QQBot 官方（无原始发包）', togetherAdapter(qqbotEv), ''],
    ['开关关着不放行', togetherGate(icqqEv, {}).ok, false],
    ['  未启用文案', /未启用/.test(togetherGate(icqqEv, {}).reason), true],
    ['私聊不放行', /仅支持群聊/.test(togetherGate(privateEv, { togetherEnable: true }).reason), true],
    ['协议端不支持时不放行', /协议端/.test(togetherGate(qqbotEv, { togetherEnable: true }).reason), true],
    ['能力齐全才放行', togetherGate(icqqEv, { togetherEnable: true }).ok, true],
    // 自动同步必须**同时**满足两个开关。只看 togetherAuto 会让
    // 「总开关关着、单独开了自动同步」的配置照样把歌发进房间。
    // （只在返回 null 的路径上断言，避免单测触网）
    [
      '自动同步：总开关关着 → 不动作',
      await autoSyncTogether(icqqEv, { songmid: 'm' }, { togetherEnable: false, togetherAuto: true }),
      null,
    ],
    [
      '自动同步：自动同步开关关着 → 不动作',
      await autoSyncTogether(icqqEv, { songmid: 'm' }, { togetherEnable: true, togetherAuto: false }),
      null,
    ],
    // 界面（多套 UI）：主题解析与回落规则 —— 「丢个目录就能加主题」全靠这些规则兜住
    ['主题：内置 classic 在列', themeIds.includes('classic'), true],
    ['主题：不填就是 classic', resolveTheme({}).id, 'classic'],
    ['主题：名字不存在时回落 classic', fallbackTheme.id, 'classic'],
    ['主题：回落要标记出来（设置页会显示 ⚠️）', fallbackTheme.fallback, true],
    ['主题：classic 不支持深色（uiDark 对它不生效）', classicDark.dark, false],
    ['主题：classic 底色保持原样（回归）', pageBgOf(classicTheme), '#e6f6ee'],
    [
      '主题：视口宽度保持旧行为（status 580 / list 640）',
      [viewportWidthOf(classicTheme, 'qqmusic-status'), viewportWidthOf(classicTheme, 'qqmusic-list')],
      [580, 640],
    ],
    ['主题：模板解析到主题目录', templateFile(classicTheme, 'qqmusic-list').from, 'classic'],
    [
      '主题：卡片不存在时返回 null（让调用方报错，而不是渲染空卡）',
      templateFile(classicTheme, '__不存在的卡__').file,
      null,
    ],
    ['主题：manifest 缺字段有安全默认', normalizeManifest('x', {}).viewportWidth, 640],
    // 热更新：模板 mtime 变了才重新编译（art-template 默认按文件名永久缓存）
    ['热更新：首次判为需编译', firstSeen, true],
    ['热更新：没改动就不重复编译', secondSeen, false],
    ['热更新：mtime 变了要重新编译', afterTouch, true],
    // 底色跟随时段：边界要准，否则一天里会有一段时间是错的配色
    ['时段：5 点 = 清晨', timePeriodOf(atHour(5)), 'dawn'],
    ['时段：7 点 = 清晨', timePeriodOf(atHour(7)), 'dawn'],
    ['时段：8 点 = 白天（边界）', timePeriodOf(atHour(8)), 'day'],
    ['时段：16 点 = 白天', timePeriodOf(atHour(16)), 'day'],
    ['时段：17 点 = 黄昏（边界）', timePeriodOf(atHour(17)), 'dusk'],
    ['时段：19 点 = 黄昏', timePeriodOf(atHour(19)), 'dusk'],
    ['时段：20 点 = 夜晚（边界）', timePeriodOf(atHour(20)), 'night'],
    ['时段：凌晨 4 点 = 夜晚', timePeriodOf(atHour(4)), 'night'],
    // 深浅色偏好归一
    ['深浅：true = dark', darkPrefOf(true), 'dark'],
    ['深浅：false = light', darkPrefOf(false), 'light'],
    ['深浅：auto = 跟随时间', darkPrefOf('auto'), 'auto'],
    ['深浅：中文「自动」也认', darkPrefOf('自动'), 'auto'],
    [
      '跟随时间：夜里是深色',
      resolveTheme({ uiTheme: 'apple', uiDark: 'auto' }, { now: atHour(22) }).dark,
      true,
    ],
    [
      '跟随时间：白天是浅色',
      resolveTheme({ uiTheme: 'apple', uiDark: 'auto' }, { now: atHour(12) }).dark,
      false,
    ],
    ['显式浅色：夜里也保持浅色', resolveTheme({ uiTheme: 'apple', uiDark: 'light' }, { now: atHour(22) }).dark, false],
    ['classic 不支持深色：跟随时间也不变深', resolveTheme({ uiTheme: 'classic', uiDark: 'auto' }, { now: atHour(22) }).dark, false],
    ['关掉时段配色 → 固定白天', resolveTheme({ uiTheme: 'apple', uiTimeColor: false }, { now: atHour(22) }).period, 'day'],
    ['开着时段配色 → 用真实时段', resolveTheme({ uiTheme: 'apple' }, { now: atHour(22) }).period, 'night'],
    // 自定义背景：来源自动识别（Win/Linux 路径 vs 链接）
    ['背景来源：https 直链 → remote', classifyBgInput('https://example.com/a.jpg'), 'remote'],
    ['背景来源：http 直链 → remote', classifyBgInput('http://example.com/a.jpg'), 'remote'],
    ['背景来源：Windows 路径 → file', classifyBgInput('D:\\图片\\a.jpg'), 'file'],
    ['背景来源：Linux 路径 → file', classifyBgInput('/root/pics/a.jpg'), 'file'],
    ['背景来源：空 → 不启用', classifyBgInput('   '), ''],
    // 图片 API 的 JSON 形状很多，这几种是最常见的
    ['背景 API：{url}', pickImageUrl({ url: 'https://a/1.jpg' }), 'https://a/1.jpg'],
    ['背景 API：{data:{url}}', pickImageUrl({ data: { url: 'https://a/2.jpg' } }), 'https://a/2.jpg'],
    ['背景 API：{data:[{url}]}', pickImageUrl({ data: [{ url: 'https://a/3.jpg' }] }), 'https://a/3.jpg'],
    ['背景 API：{imgurl}', pickImageUrl({ imgurl: 'https://a/4.jpg' }), 'https://a/4.jpg'],
    ['背景 API：裸 URL 字符串', pickImageUrl('https://a/5.jpg'), 'https://a/5.jpg'],
    ['背景 API：没有图片地址 → 空', pickImageUrl({ ok: true, msg: 'no image' }), ''],
    // 缓存：同一批卡片共用一张图，过了窗口才重取
    ['背景缓存：没记录过 → 要取', shouldRefresh(null, 10, 1000), true],
    ['背景缓存：窗口内 → 不重取', shouldRefresh({ at: 0 }, 10, 60_000), false],
    ['背景缓存：过窗口 → 重取', shouldRefresh({ at: 0 }, 10, 11 * 60_000), true],
    ['背景缓存：ttl=0 → 每次都取', shouldRefresh({ at: 0 }, 0, 1), true],
    // 只有声明了 bg 能力的主题才接管背景配置
    ['主题能力：apple 支持自定义背景', resolveTheme({ uiTheme: 'apple' }).manifest.bg, true],
    ['主题能力：classic 不支持', resolveTheme({ uiTheme: 'classic' }).manifest.bg, false],
    // 凭据接口必须按"发命令的人"取槽位 —— 否则大家传的 cookie 都写进主人那一槽（串号）
    // 2026-09-24 修：`#qqmappleck` 之前就落到了主人槽位，根因是它不在这个名单里
    ['槽位：Apple 凭据上传按本人', isPerUserScopePath('/apple/cookies'), true],
    ['槽位：平台凭据上传按本人', isPerUserScopePath('/kugou/cookies'), true],
    ['槽位：平台凭据清除按本人', isPerUserScopePath('/kugou/cookies/clear'), true],
    ['槽位：平台状态按本人（看自己配没配）', isPerUserScopePath('/kugou/status'), true],
    ['槽位：登录类按本人', isPerUserScopePath('/login/status'), true],
    ['槽位：播放不在名单里（继续走主人账号）', isPerUserScopePath('/song/url'), false],
    ['槽位：搜索不在名单里', isPerUserScopePath('/search'), false],
    // Apple 音源按请求者本人（每人一个号一个 cookie）；没配的人由 sidecar 共享回落兜住
    ['Apple：ap_ 曲目算 Apple', isAppleScopedRequest('/song/url', { mediaId: 'ap_1721464906' }), true],
    ['Apple：/apple 接口算 Apple', isAppleScopedRequest('/apple/status'), true],
    ['Apple：source=apple 算 Apple', isAppleScopedRequest('/resolve/apple', { source: 'apple' }), true],
    ['Apple：QQ 曲目不算 Apple', isAppleScopedRequest('/song/url', { mediaId: '0039MnYb0qxYhV' }), false],
    ['Apple：普通搜索不算 Apple', isAppleScopedRequest('/search', { key: '晴天' }), false],
    // 音频容器嗅探：**下载成功 ≠ 拿到的是音频**
    // 起因（2026-09-30 用户反馈"ffmpeg 识别不了母带格式 → 发不出语音"）：高规格档
    // （母带/全景声）上游常只给加密的 .mflac/.mgg，一旦哪条路把密文原样落盘成 .flac，
    // ffmpeg 只会回一句 Invalid data found，而日志里看不出"这份文件根本不该能用"。
    // 所以下载后按魔数体检：认不出 = 当下载失败，绝不交给 ffmpeg / 协议端。
    ['嗅探：flac 头', sniffAudioContainer(Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(20)])), 'flac'],
    ['嗅探：ogg 头（解密出来的全景声）', sniffAudioContainer(Buffer.concat([Buffer.from('OggS'), Buffer.alloc(20)])), 'ogg'],
    ['嗅探：wav（RIFF+WAVE）', sniffAudioContainer(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE'), Buffer.alloc(8)])), 'wav'],
    ['嗅探：ape（Monkey）', sniffAudioContainer(Buffer.concat([Buffer.from('MAC '), Buffer.alloc(20)])), 'ape'],
    ['嗅探：webm（YouTube 那路 opus）', sniffAudioContainer(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)])), 'webm'],
    ['嗅探：m4a/mp4（ftyp 在偏移 4）', sniffAudioContainer(Buffer.concat([Buffer.alloc(4), Buffer.from('ftypM4A '), Buffer.alloc(20)])), 'mp4'],
    // 带 ID3 的 flac 很常见：要跳过 ID3 头里**声明的长度**再看里面是什么
    //（头固定 10 字节：`ID3` + 版本 3 + 长度 4；这里声明长度 6，再垫 6 字节，fLaC 落 16）
    [
      '嗅探：带 ID3 的 flac（跳过头再看里层）',
      sniffAudioContainer(
        Buffer.concat([
          Buffer.from('ID3'),
          Buffer.alloc(3),
          Buffer.from([0, 0, 0, 6]),
          Buffer.alloc(6),
          Buffer.from('fLaC'),
          Buffer.alloc(20),
        ])
      ),
      'flac',
    ],
    ['嗅探：裸 mp3 帧同步（无 ID3）', sniffAudioContainer(Buffer.concat([Buffer.from([0xff, 0xfb]), Buffer.alloc(20)])), 'mp3'],
    // ⭐ 这条是整件事的关键：QMC2 密文没有任何魔数，必须**认不出**
    //（认得出就等于放它一路走到 ffmpeg 和协议端 —— 那正是用户遇到的那条语音发不出去）
    ['嗅探：加密密文认不出（不能当音频放行）', sniffAudioContainer(Buffer.from('9f3c7a1d24e5b806a1c93f7d20be45aa', 'hex')), ''],
    ['嗅探：太短认不出（不足 12 字节）', sniffAudioContainer(Buffer.from('fLaC')), ''],
    // ── 四件套（试听/海报/订阅/定时）的纯函数 ──
    // 海报卡要进 CARDS（内置主题"必须实现全卡"的闸会顺带拦住缺模板的主题）
    ['海报卡：已登记 CARDS', CARD_LIST.includes('qqmusic-poster'), true],
    // 定时点歌的时间解析：中国用户最顺手的几种写法都要认
    ['定时时间：HH:MM', parseScheduleTime('08:30')?.text, '08:30'],
    ['定时时间：H:MM', parseScheduleTime('8:05')?.text, '08:05'],
    ['定时时间：全角冒号', parseScheduleTime('8：30')?.text, '08:30'],
    ['定时时间：X点Y分', parseScheduleTime('8点30分')?.text, '08:30'],
    ['定时时间：X点半', parseScheduleTime('8点半')?.text, '08:30'],
    ['定时时间：X点整', parseScheduleTime('8点')?.text, '08:00'],
    ['定时时间：非法小时拒绝', parseScheduleTime('25:00'), null],
    ['定时时间：非法分钟拒绝', parseScheduleTime('8:60'), null],
    ['定时时间：乱写拒绝', parseScheduleTime('早上'), null],
    // 副歌窗口：流行歌 40% 进度起；短歌收紧、未知时长兜底
    ['试听片段：4 分钟歌取 40%', chorusSegment(240, { sec: 30 }).start, 96],
    ['试听片段：dur 封顶 30 秒', chorusSegment(240, { sec: 30 }).dur, 30],
    ['试听片段：临近结尾往回收', chorusSegment(40, { sec: 30 }).start, 10],
    ['试听片段：比片段还短的歌从头放', chorusSegment(20, { sec: 30 }).start, 0],
    ['试听片段：未知时长从 60s 起', chorusSegment(0).start, 60],
    // 歌词海报选句：LRC 时间戳 + QRC 字级标签 + 元数据行都要处理对
    [
      '海报选句：按副歌窗口取连续几句',
      pickLyricLines(
        '[00:10.00]前奏就一句\n[01:36.50]副歌第一句<00:01.00>字\n[01:41.00]副歌第二句\n[01:46.00]副歌第三句\n作词 : 某人\n[02:10.00]尾声',
        240,
        { max: 3 }
      ),
      ['副歌第一句字', '副歌第二句', '副歌第三句'],
    ],
    ['海报选句：无时间戳取中段', pickLyricLines('一\n二\n三\n四\n五\n六\n七\n八', 0, { max: 2 }), ['五', '六']],
    ['海报选句：纯歌词为空回空数组', pickLyricLines('', 240), []],
    ['LRC 解析：一行双时间戳拆两行', parseLrcLines('[00:10.0][01:20.0]副歌').length, 2],
    // 定时触发窗口：到点才响、当天只响一次、晚到 10 分钟内补发、过了窗口不补
    [
      '定时触发：到点该响',
      dueSchedules([{ time: '08:00' }], new Date('2026-10-01T08:01:00')).length,
      1,
    ],
    [
      '定时触发：未到点不响',
      dueSchedules([{ time: '08:00' }], new Date('2026-10-01T07:59:00')).length,
      0,
    ],
    [
      '定时触发：今天发过不重响',
      dueSchedules([{ time: '08:00', lastDate: '2026-10-01' }], new Date('2026-10-01T08:01:00')).length,
      0,
    ],
    [
      '定时触发：晚到 10 分钟内补发',
      dueSchedules([{ time: '08:00' }], new Date('2026-10-01T08:09:00')).length,
      1,
    ],
    [
      '定时触发：过窗口不补发',
      dueSchedules([{ time: '08:00' }], new Date('2026-10-01T08:11:00')).length,
      0,
    ],
    [
      '定时触发：跨零点窗口（23:56 的任务 00:02 补发）',
      dueSchedules([{ time: '23:56' }], new Date('2026-10-02T00:02:00')).length,
      1,
    ],
    ['定时触发：停用的不响', dueSchedules([{ time: '08:00', enabled: false }], new Date('2026-10-01T08:01:00')).length, 0],
    ['日期键：本地日期', dayKey(new Date('2026-10-01T23:59:59')), '2026-10-01'],
    // 订阅扫描：按 songmid 找增量
    [
      '订阅：能认出新歌',
      diffNewSongs(
        [{ songmid: 'a' }, { songmid: 'b' }],
        [{ songmid: 'a' }]
      ).map((s) => s.songmid),
      ['b'],
    ],
    ['订阅：没有增量就是空', diffNewSongs([{ songmid: 'a' }], [{ songmid: 'a' }]).length, 0],

    // ──────────── 账号写操作（24 个写接口）解析 ────────────
    // 确认词是硬门槛：不带确认词的写命令必须判成"只回用法、不执行"
    ['写操作：确认词中文结尾', splitConfirm('123:1 确认'), { ok: true, rest: '123:1' }],
    ['写操作：确认词英文结尾', splitConfirm('123:1 confirm'), { ok: true, rest: '123:1' }],
    ['写操作：确认词在中间不算', splitConfirm('确认一下 123:1'), { ok: false, rest: '确认一下 123:1' }],
    ['写操作：没有确认词不算', splitConfirm('123:1'), { ok: false, rest: '123:1' }],
    // 外层 result=100 不代表业务成功：data.code 非 0 必须按失败处理
    ['写操作：data.code=0 通过', upstreamWriteError({ code: 0 }), ''],
    ['写操作：data.code="0" 通过', upstreamWriteError({ code: '0' }), ''],
    ['写操作：业务码失败并取 errMsg', upstreamWriteError({ code: 123, errMsg: '失败' }), '失败'],
    ['写操作：业务码失败无文案时保留 code', upstreamWriteError({ code: '-1' }), '上游返回 code=-1'],
    ['写操作：没有 code 不误判', upstreamWriteError({ message: '普通返回' }), ''],
    // 歌曲规格：缺 type 默认 1；非法片段丢弃
    ['歌曲规格：能补默认 type', parseSongSpecs('123 456:2,789'), ['123:1', '456:2', '789:1']],
    ['歌曲规格：非法片段丢弃', parseSongSpecs('abc 123:x'), []],
    // 歌单：新建 / 删除 / 加歌 / 删歌
    ['歌单新建：解析名称', parsePlaylistCmd('#qqm歌单新建 我的歌单 确认'), { action: 'playlistCreate', name: '我的歌单', dirId: 0, ids: [], songs: [], ok: true, usage: '' }],
    ['歌单新建：没确认词不执行', parsePlaylistCmd('#qqm歌单新建 我的歌单').ok, false],
    ['歌单删除：解析 dirId', parsePlaylistCmd('#qqm歌单删除 123 确认').dirId, 123],
    ['歌单加歌：dirId + 歌曲', parsePlaylistCmd('#qqm歌单加歌 123 456:1 789 确认').songs, ['456:1', '789:1']],
    ['歌单加歌：缺 dirId 回用法', parsePlaylistCmd('#qqm歌单加歌 确认').usage, '用法：#qqm歌单加歌 <dirId> <songId[:type]> 确认'],
    ['歌单删歌：解析成功', parsePlaylistCmd('#qqm歌单删歌 123 456:1 确认').action, 'playlistDelSongs'],
    // 「我喜欢」与外部歌单收藏
    ['喜欢歌曲：解析歌曲', parsePlaylistCmd('#qqm喜欢歌曲 123:1 456 确认').songs, ['123:1', '456:1']],
    ['取消喜欢：解析成功', parsePlaylistCmd('#qqm取消喜欢 123:1 确认').action, 'unlikeSong'],
    ['收藏歌单：解析多个 id', parsePlaylistCmd('#qqm收藏歌单 7011,7012 确认').ids, [7011, 7012]],
    ['收藏歌单取消：优先于收藏歌单匹配', parsePlaylistCmd('#qqm收藏歌单取消 7011 确认').action, 'unfavSonglist'],
    ['收藏专辑：解析多个 id', parsePlaylistCmd('#qqm收藏专辑 9001,9002 确认').ids, [9001, 9002]],
    ['收藏专辑取消：解析成功', parsePlaylistCmd('#qqm收藏专辑取消 9001 确认').action, 'unfavAlbum'],
    // 不喜欢：三种类型 + 清空
    ['不喜欢：歌曲类型', parseDislikeCmd('#qqm不喜欢 歌曲 123,456 确认').type, 1],
    ['不喜欢：歌手类型', parseDislikeCmd('#qqm不喜欢 歌手 888 确认').type, 2],
    ['不喜欢：风格类型', parseDislikeCmd('#qqm不喜欢 风格 9 确认').type, 3],
    ['取消不喜欢：解析成功', parseDislikeCmd('#qqm取消不喜欢 歌曲 123 确认').action, 'cancelDislike'],
    ['清空不喜欢：确认执行', parseDislikeCmd('#qqm清空不喜欢 确认').action, 'cancelAllDislike'],
    ['不喜欢：没确认词不执行', parseDislikeCmd('#qqm不喜欢 歌曲 123').ok, false],
    // 评论
    ['发评论：歌曲', parseCommentCmd('#qqm发评论 歌曲 123 好听 确认').biztype, 1],
    ['发评论：MV', parseCommentCmd('#qqm发评论 MV 456 好看 确认').biztype, 5],
    ['发评论：内容可带空格', parseCommentCmd('#qqm发评论 歌曲 123 真的 好听 确认').content, '真的 好听'],
    ['发评论：没确认词不执行', parseCommentCmd('#qqm发评论 歌曲 123 好听').ok, false],
    ['删评论：解析 cmId', parseCommentCmd('#qqm删评论 cm_123 确认').cmId, 'cm_123'],
    // 音响力
    ['音响力点赞：解析 uin', parseSoundPowerCmd('#qqm音响力点赞 10001 确认').action, 'soundpowerLike'],
    ['音响力取消点赞：解析 uin', parseSoundPowerCmd('#qqm音响力取消点赞 10001 确认').action, 'soundpowerUnlike'],
    ['音响力隐私：隐藏', parseSoundPowerCmd('#qqm音响力隐私 1 确认').status, 1],
    ['音响力隐私：非法值回用法', parseSoundPowerCmd('#qqm音响力隐私 2 确认').ok, false],
    // 私信 7 个
    ['私信发送：userId + msgType + 文本', parsePrivateMsgCmd('#qqm私信发送 10001 1 你好 确认').args, { userId: '10001', msgType: 1, content: '你好' }],
    ['私信删除会话：sessionId', parsePrivateMsgCmd('#qqm私信删除会话 s_1 确认').args, { sessionId: 's_1' }],
    ['私信删除消息：sessionId + msgId', parsePrivateMsgCmd('#qqm私信删除消息 s_1 m_1 确认').args, { sessionId: 's_1', msgId: 'm_1' }],
    ['私信清空会话：sessionId', parsePrivateMsgCmd('#qqm私信清空会话 s_1 确认').action, 'privateClearSession'],
    ['私信设置：configType + value', parsePrivateMsgCmd('#qqm私信设置 1 open 确认').args, { configType: 1, configValue: 'open' }],
    ['私信全部已读：encryptUin', parsePrivateMsgCmd('#qqm私信全部已读 enc_1 确认').args, { encryptUin: 'enc_1', cmdFlag: 1 }],
    ['私信卡片操作：targetUserId + msgType + msgId', parsePrivateMsgCmd('#qqm私信卡片操作 10001 1 m_1 确认').action, 'privateCardAction'],
    ['私信发送：没确认词不执行', parsePrivateMsgCmd('#qqm私信发送 10001 1 你好').ok, false],
  ]

  for (const [name, got, want] of pure) {
    if (JSON.stringify(got) === JSON.stringify(want)) {
      pureOk++
      console.log(`✅ ${name}`)
    } else {
      pureBad++
      allPassed = false
      console.log(`❌ ${name} → 期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)
    }
  }
} catch (err) {
  allPassed = false
  pureBad++
  console.log(`❌ 纯函数抽查异常: ${err.message}`)
}

// ──────────── 2.0：多平台 + 神秘开关（？？？）────────────
//
// 命令解析先单独验：**歧义**都堵在这一个纯函数里（点歌/播放/平台前缀/动词可省），
// 它错了后面全错，所以这里的用例最密。
console.log('\n=== 命令解析（点歌/播放/平台前缀）===\n')
{
  const { parseSongCmd } = await import('./dist/utils/command.js')
  const cases = [
    // [输入, 期望平台, 期望动词, 期望关键词]
    ['#qqm点歌 七里香', '', '点歌', '七里香'],
    ['#qqm 点歌 七里香', '', '点歌', '七里香'],
    ['#qqm播放 七里香', '', '播放', '七里香'],
    ['#qqm网易 七里香', '网易', '', '七里香'], // 省动词
    ['#qqm网易云点歌 七里香', '网易云', '点歌', '七里香'],
    ['#qqm网易云播放 七里香', '网易云', '播放', '七里香'],
    ['#qqm网易云音乐点歌 七里香', '网易云音乐', '点歌', '七里香'], // 长别名优先
    ['#qqmB站 晴天', 'B站', '', '晴天'],
    ['#qqmyt 晴天', 'yt', '', '晴天'],
    ['#qqmam 晴天', 'am', '', '晴天'],
    ['#qqmKUGOU点歌 晴天', 'KUGOU', '点歌', '晴天'], // 大小写不敏感
    // 关键词里带平台名/动词：不能被误切
    ['#qqm点歌 网易云的歌', '', '点歌', '网易云的歌'],
    ['#qqm播放 网易云', '', '播放', '网易云'],
    ['#qqm点歌 播放列表', '', '点歌', '播放列表'], // QQ 写法动词必写 → 关键词可以动词开头
    // 不该被点歌吞掉的（留给专门规则/其它插件）
    ['#qqm歌词 晴天', '', '', ''],
    ['#qqm网易歌词 晴天', '', '', ''], // 省动词分支排除动词开头的关键词
    ['#qqm歌手 周杰伦', '', '', ''],
    ['#qqm平台', '', '', ''],
    ['#qqm源 网易', '', '', ''],
    // 给了平台/动词但没关键词：**匹配到**（好回一句用法提示），关键词为空
    ['#qqm网易', '网易', '', ''],
    ['#qqm网易云点歌', '网易云', '点歌', ''],
    ['#qqm网易云播放', '网易云', '播放', ''],
    ['#qqm点歌', '', '点歌', ''],
    // 省动词写法**必须带空格**：不带就跟"平台+动词"打架（会切成"网易"+"云点歌"）
    ['#qqm网易七里香', '', '', ''],
  ]
  let ok = 0
  let bad = 0
  for (const [input, plat, verb, kw] of cases) {
    const got = parseSongCmd(input)
    const want = { plat, verb, keyword: kw }
    if (JSON.stringify(got) === JSON.stringify(want)) {
      ok++
    } else {
      bad++
      allPassed = false
      console.log(`❌ 解析 ${input} → ${JSON.stringify(got)}，期望 ${JSON.stringify(want)}`)
    }
  }
  if (!bad) console.log(`✅ 命令解析 ${ok}/${cases.length} 全部符合预期（含"不该被吞"的负例）`)
  routeOk += ok
  routeBad += bad

  // 歌词命令的解析（也吃平台前缀；数字序号与关键词都算 key）
  const { parseLyricCmd } = await import('./dist/utils/command.js')
  const lyricCases = [
    ['#qqm歌词 晴天', '', '晴天'],
    ['#qqm歌词1', '', '1'],
    ['#qqm歌词 1', '', '1'],
    ['#qqm网易歌词 晴天', '网易', '晴天'],
    ['#qqm网易云音乐歌词 晴天', '网易云音乐', '晴天'],
    ['#qqmyt歌词 hello', 'yt', 'hello'],
    ['#qqm网易歌词', '', ''], // 半截命令不该命中
    ['#qqm点歌 晴天', '', ''],
  ]
  let lok = 0
  let lbad = 0
  for (const [input, plat, key] of lyricCases) {
    const got = parseLyricCmd(input)
    if (got.plat === plat && got.key === key) lok++
    else {
      lbad++
      allPassed = false
      console.log(`❌ 歌词解析 ${input} → ${JSON.stringify(got)}，期望 ${JSON.stringify({ plat, key })}`)
    }
  }
  if (!lbad) console.log(`✅ 歌词解析 ${lok}/${lyricCases.length} 符合预期`)
  routeOk += lok
  routeBad += lbad
}

// ──────────── 异步兼容层（utils/async.js · plugin-base 并发去重 · Karin 初始化入口）────────────
console.log('\n=== 异步兼容层 ===\n')
let asyncOk = 0
let asyncBad = 0
function asyncCheck(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    asyncOk++
    console.log(`✅ ${name}`)
  } else {
    asyncBad++
    allPassed = false
    console.log(`❌ ${name} → 期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)
  }
}

{
  const A = await import('./dist/utils/async.js')
  const PB = await import('./dist/utils/plugin-base.js')
  const L = await import('./dist/utils/log.js')

  // ── 归一化：同步值 / Promise / 同步抛，一律能当 Promise 用 ──
  asyncCheck('isThenable：Promise 是、同步值不是', [A.isThenable(Promise.resolve(1)), A.isThenable(false), A.isThenable(undefined), A.isThenable('x')].join(','), 'true,false,false,false')
  asyncCheck('isThenable：类 Promise 对象也算（不只是 instanceof Promise）', A.isThenable({ then() {} }), true)
  asyncCheck('toPromise：同步值也变 Promise', A.toPromise(123) instanceof Promise, true)
  asyncCheck('toPromise：Promise 被吸收', await A.toPromise(Promise.resolve('ok')), 'ok')
  asyncCheck('thenSafe：挂同步值不炸', await A.thenSafe(false, (v) => `got:${v}`), 'got:false')
  asyncCheck('thenSafe：reject 走 onRejected', await A.thenSafe(Promise.reject(new Error('x')), null, () => 'caught'), 'caught')
  asyncCheck('invoke：函数不存在 → reject（不是同步抛）', await A.invoke(undefined, null).then(() => 'resolve', (e) => `reject:${e instanceof TypeError}`), 'reject:true')
  asyncCheck('invoke：函数同步抛 → reject', await A.invoke(() => { throw new Error('sync') }, null).then(() => 'resolve', (e) => `reject:${e.message}`), 'reject:sync')
  asyncCheck('invoke：正常返回照样透传', await A.invoke(async () => 7, null), 7)

  // ── 回复通道：缺 reply 时按适配器能力退化，且永远不抛 ──
  const sentTo = (bucket) => ({ sendMsg: (msg) => { bucket.push(msg); return Promise.resolve({ message_id: 1 }) } })
  const bucket = []
  const eNoReply = { group_id: 123, user_id: 456, group: sentTo(bucket) }
  const patched = A.ensureReply(eNoReply)
  asyncCheck('ensureReply：装完 e.reply 是函数且返回 Promise', [typeof patched.reply, patched.reply('hi') instanceof Promise].join(','), 'function,true')
  await new Promise((r) => setTimeout(r, 10))
  asyncCheck('ensureReply：真的退化到 group.sendMsg', bucket.join('|'), 'hi')
  asyncCheck('ensureReply：幂等（不重复包装）', A.ensureReply(eNoReply).reply === patched.reply, true)
  const keepOrig = () => 1
  const eHasReply = { group_id: 1, reply: keepOrig }
  A.ensureReply(eHasReply)
  asyncCheck('ensureReply：本来有 reply 的事件不动它', eHasReply.reply === keepOrig, true)

  asyncCheck('replySafe：没通道 → false，且不抛', await A.replySafe({ group_id: 1, user_id: 2 }, 'x'), false)
  asyncCheck('replySafe：空消息 → false', await A.replySafe(eNoReply, ''), false)
  asyncCheck('replySafe：同步 false 的 reply 也吃得住', await A.replySafe({ reply: () => false }, 'x'), true)
  asyncCheck('replySafe：reject 的 reply → false（不抛）', await A.replySafe({ reply: () => Promise.reject(new Error('boom')) }, 'x'), false)
  asyncCheck('replySafe：正常通道 → true', await A.replySafe({ reply: async () => ({ message_id: 9 }) }, 'x'), true)

  // ── 定时器：异步回调抛错被接住，不变成 unhandledRejection ──
  let unhandled = 0
  const onUnhandled = () => { unhandled++ }
  const quietLogger = { info() {}, warn() {}, error() {}, mark() {} }
  process.on('unhandledRejection', onUnhandled)
  L.setLogger(quietLogger)
  try {
    A.setSafeTimeout(async () => { throw new Error('timer boom') }, 1, '测试定时器')
    await new Promise((r) => setTimeout(r, 40))
  } finally {
    process.removeListener('unhandledRejection', onUnhandled)
    L.setLogger(null)
  }
  asyncCheck('setSafeTimeout：回调抛错被接住（0 次 unhandledRejection）', unhandled, 0)

  // ── 插件类护栏：处理函数永不 reject；事件进业务前先补回复通道 ──
  class FakeBase {
    constructor(cfg = {}) { Object.assign(this, cfg) }
    async accept() { return true }
  }
  class FakePlugin extends FakeBase {
    constructor() { super({ name: 'fake', rule: [{ reg: /^x$/, fnc: 'boom' }, { reg: /^y$/, fnc: 'syncBoom' }, { reg: /^z$/, fnc: 'ok' }] }) }
    async boom() { throw new Error('async boom') }
    syncBoom() { throw new Error('sync boom') }
    ok() { return 'ok' }
    async okAsync() { return 'okAsync' }
  }
  const H = A.hardenPlugin(FakePlugin, 'fake')
  const inst = new H()
  asyncCheck('hardenPlugin：子类语义不变（instanceof 原类）', inst instanceof FakePlugin, true)
  asyncCheck('hardenPlugin：幂等（同一个类包两次还是它）', A.hardenPlugin(H, 'fake') === H, true)
  // 下面两条走的是护栏的错误分支，日志静音一下 —— 不然梯子里会刷两条 Error
  //（护栏「记日志 + 返回 false」这件事本身由 utils/async.js 保证，这里只钉返回值）
  L.setLogger(quietLogger)
  const boomRet = await inst.boom()
  const syncRet = inst.syncBoom()
  L.setLogger(null)
  asyncCheck('hardenPlugin：async 处理函数 reject → false（不抛）', boomRet, false)
  asyncCheck('hardenPlugin：同步抛 → false（不抛）', syncRet, false)
  asyncCheck('hardenPlugin：非 thenable 返回值原样透传（框架要靠 res===false 判"没处理"）', inst.ok(), 'ok')
  asyncCheck('hardenPlugin：thenable 返回值仍是 Promise', inst.okAsync() instanceof Promise, true)
  asyncCheck('hardenPlugin：await 得到原值', await inst.okAsync(), 'okAsync')

  const guarded = []
  class ReplyPlugin extends FakeBase {
    constructor() { super({ name: 'replyfake', rule: [{ reg: /^x$/, fnc: 'r' }] }) }
    async r(e) { await e.reply('guarded'); return true }
  }
  const ev = { group_id: 9, user_id: 8, group: sentTo(guarded) }
  const rOk = await new (A.hardenPlugin(ReplyPlugin, 'replyfake'))().r(ev)
  asyncCheck('hardenPlugin：处理前补齐回复通道（e.reply 缺失也能发出去）', [rOk, guarded.join('|')].join(','), 'true,guarded')

  // 真实 app 类也要包得住（test.mjs 顶部已经 import 了这 8 个）
  const hardenedClasses = modules.map((m) => A.hardenPlugin(m.class, m.name))
  asyncCheck('hardenPlugin：全部 app 类都能包', hardenedClasses.length, modules.length)
  asyncCheck('hardenPlugin：包装后 instanceof 原类不变', hardenedClasses.every((c, i) => new c() instanceof modules[i].class), true)
  asyncCheck('hardenPlugin：原始类留了痕（__qqmBase）', hardenedClasses.every((c, i) => c.__qqmBase === modules[i].class), true)
  const indexSrc = fs.readFileSync(path.join(pluginRoot, 'index.ts'), 'utf8')
  asyncCheck('index.ts：导出 Karin 生命周期入口', /export const KARIN_PLUGIN_INIT/.test(indexSrc), true)
  asyncCheck('index.ts：不再包含旧 Yunzai 加载器', /旧 Yunzai 加载器|apps\[name\]\s*=\s*hardenPlugin/.test(indexSrc), false)

  // ── plugin-base：并发加载收敛成同一次（7 个 app 是同时被 import 的）──
  const p1 = PB.loadPluginBase()
  const p2 = PB.loadPluginBase()
  asyncCheck('loadPluginBase：并发/重复调用返回同一个 Promise', p1 === p2, true)
  const base = await p1
  asyncCheck('loadPluginBase：拿到的是插件基类（原型上有 reply）', typeof base.prototype?.reply, 'function')
  asyncCheck('loadPluginBase：同步读口子能看到已加载的基类', PB.pluginBaseSync() === base, true)
}

//
// 这一段钉的是"**默认什么都不变**"这条硬约束：
//   · 开关关着 → 多平台命令不响应、帮助还是老卡、Karin WebUI 里看不到平台分组
//   · 开关打开 → 平台命令/帮助 / Karin WebUI 分组一起出现，且**不用重启机器人**
// 顺带验配置读写：嵌套字段（platforms.<平台>.enabled）必须落成嵌套对象。
console.log('\n=== 2.0 平台与神秘开关 ===\n')
let v2Ok = 0
let v2Bad = 0
function v2Check(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    v2Ok++
    console.log(`✅ ${name}`)
  } else {
    v2Bad++
    allPassed = false
    console.log(`❌ ${name} → 期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)
  }
}

{
  // 配置是真会写盘的 —— 先备份用户配置，跑完原样恢复（与 data/tokens 的处理同思路）
  const cfgFile = path.join(pluginRoot, 'temp', 'plugin-state', 'config', 'qqmusic.yaml')
  const cfgBackup = fs.existsSync(cfgFile) ? fs.readFileSync(cfgFile, 'utf8') : null
  /**
   * ⚠️ 这是一段会改**真实用户配置**的测试，还原必须成对且可验证。
   * 2026-09-23 出过事：某次没还原干净，之后每次"备份"都带着 unlockV2: true，
   * 于是测试开关被留在用户配置里（而且是"越滚越多"）。
   * 现在：开跑前若发现备份里有测试键就报警，跑完比对是否逐字节还原。
   *
   * ⚠️⚠️ 还有一个坑：**别和 temp/e2e-v2.mjs 之类的脚本并行跑** ——
   * 两边都会"备份→改→还原"同一份 config/config/qqmusic.yaml，交错执行会把
   * 对方的备份/写入互相覆盖（2026-09-23 实测：并行跑完留下 38 键的脏配置）。
   * 真要一起跑就串行。
   */
  const TEST_KEYS = ['unlockV2', 'platforms', 'qqEnabled', 'uiThemeV2']
  const dirty = TEST_KEYS.filter((k) => new RegExp(`^${k}:`, 'm').test(cfgBackup || ''))
  if (dirty.length) {
    console.log(
      `⚠️ 用户配置里已有测试键 [${dirty.join(', ')}] —— 上次可能没还原干净。\n` +
        '   本次会按备份还原；想顺手清掉：node temp/clean-config.mjs\n'
    )
  }
  const restoreCfg = () => {
    try {
      if (cfgBackup !== null) {
        fs.writeFileSync(cfgFile, cfgBackup, 'utf8')
        if (fs.readFileSync(cfgFile, 'utf8') !== cfgBackup) {
          console.log('❌ 配置还原后与备份不一致（请检查 temp/plugin-state/config/qqmusic.yaml）')
          allPassed = false
        }
      }
      else if (fs.existsSync(cfgFile)) fs.unlinkSync(cfgFile)
    } catch (e) {
      console.log(`⚠️ 配置恢复失败（请检查 temp/plugin-state/config/qqmusic.yaml）：${e.message}`)
    }
  }

  try {
    const P = await import('./dist/utils/platforms.js')
    const V = await import('./dist/utils/v2.js')
    const HC = await import('./dist/utils/help-card.js')
    const R = await import('./dist/utils/render.js')
    const { buildSchemas, setConfigData, getConfigData, schemaUiKey } = await import('./dist/web/schemas.js')
    const WC = await import('./dist/web/components.js')
    const { default: Config2 } = await import('./dist/components/Config.js')
    const setCfg = (patch) => Config2.setConfig('qqmusic', { ...Config2.getConfig('qqmusic'), ...patch })
    const cfgNow = () => Config2.getConfig('qqmusic')

    // ── 平台注册表 ──
    v2Check('注册表：每家都有 id/label/别名/音质', P.PLATFORMS.every((p) => p.id && p.label && p.quality && Array.isArray(p.aliases)), true)
    v2Check('注册表：id 不重复', new Set(P.PLATFORMS.map((p) => p.id)).size === P.PLATFORMS.length, true)
    v2Check('别名：中文认得出', [P.platformIdOf('网易云'), P.platformIdOf('B站'), P.platformIdOf('哔哩哔哩')].join(','), 'netease,bilibili,bilibili')
    v2Check('别名：大小写不敏感', [P.platformIdOf('KUGOU'), P.platformIdOf('YouTube')].join(','), 'kugou,youtube')
    v2Check('别名：认不出回空（不瞎猜）', P.platformIdOf('不存在的平台'), '')
    v2Check(
      '长别名优先（「网易云」不会被切成「网易」+ 关键词"云点歌"）',
      (() => {
        const re = new RegExp(`^(${P.platformAliasPattern()})\\s*点歌\\s*(.+)$`)
        const m = '网易云点歌 晴天'.match(re)
        return m ? `${m[1]}|${m[2]}` : ''
      })(),
      '网易云|晴天'
    )
    v2Check('QQ 本体不在平台别名里（走老的 #qqm点歌）', new RegExp(`^(?:${P.platformAliasPattern()})$`).test('qq'), false)
    v2Check('外部平台 = 注册表去掉 QQ 本体', P.SEARCH_PLATFORMS.length === P.PLATFORMS.length - 1 && P.SEARCH_PLATFORMS.every((p) => !p.own), true)
    v2Check('未登记的来源也不空白（原样返回）', [P.platformLabel('xxx'), P.platformIcon('xxx'), P.platformColor('xxx')].join('|'), 'xxx||#8a8a8e')

    // ── 闸门：关着 = 与 1.x 一致 ──
    setCfg({ unlockV2: false, platforms: {} })
    v2Check('闸门：默认关', V.isV2Unlocked(), false)
    v2Check('闸门：关着时可用平台为空', V.enabledPlatforms(cfgNow()).length, 0)
    const songApp = new qqmusicSong()
    const silentReplies = []
    const silent = { msg: '#qqm网易云点歌 晴天', user_id: 'u1', group_id: '', reply: async (m) => { silentReplies.push(m) } }
    const httpModS = await import('node:http')
    const srvS = httpModS.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ result: 100, data: req.url.startsWith('/search') ? { list: [{ songmid: 'ne_s1', songname: '晴天', source: 'netease', external: true, singer: [{ name: '周杰伦' }] }] } : { items: [] } }))
    })
    await new Promise((r) => srvS.listen(0, '127.0.0.1', r))
    const prevBaseS = cfgNow().apiBase
    setCfg({ apiBase: 'http://127.0.0.1:' + srvS.address().port, localLibrary: true, renderListCard: false })
    try {
      v2Check('多音源开放：无需 unlockV2，#qqm网易云点歌 直接响应并请求网易云', [await songApp.pickSongPlatform(silent), silentReplies.some((x) => String(x).includes('网易云') || String(x).includes('晴天'))].join('|'), 'true|true')
    } finally {
      setCfg({ apiBase: prevBaseS })
      await new Promise((r) => srvS.close(r))
    }
    v2Check('闸门：关着时 #qqm平台 不响应', await songApp.platformList(silent), false)
    v2Check('闸门：关着时帮助仍是老卡（没有"多平台音源"段）', HC.buildHelpCardData({}).sections.every((s) => s.title !== '多平台音源'), true)
    const lockedSchemas = buildSchemas()
    const lockedGroups = lockedSchemas.filter((s) => s.component === 'SOFT_GROUP_BEGIN').map((s) => s.label)
    v2Check('Karin WebUI：关着时看不到平台分组', !lockedSchemas.some((s) => /音源平台（2\.0）/.test(s.label || '')), true)
    v2Check('Karin WebUI：关着时也没有 platforms.* 字段', !lockedSchemas.some((s) => String(s.field || '').startsWith('platforms.')), true)
    v2Check('Karin WebUI：？？？开关一直在（关着时才需要它）', lockedSchemas.some((s) => s.field === 'unlockV2' && s.label === '？？？'), true)
    v2Check('Karin WebUI：给 ??？ 的默认值是布尔（不然开关显示不对）', getConfigData().unlockV2, false)
    // 分组粒度：用户反馈"太细了" —— 锁定时必须只有 4 组（基础设置/界面与外观/发送与下载/？？？）
    v2Check('Karin WebUI：分组收敛到 4 组（不再按功能拆 7 组）', lockedGroups.join(' | '), '① 基础设置 | ② 界面与外观 | ③ 发送与下载 | ？？？')
    v2Check(
      'Karin WebUI：接口/开关/音质/点歌/一起听 都合并进「① 基础设置」',
      ['apiBase', 'enableSongRequest', 'quality', 'defaultPickSong', 'togetherEnable'].every((f) =>
        lockedSchemas.slice(0, lockedSchemas.findIndex((s) => s.label === '② 界面与外观')).some((s) => s.field === f)
      ),
      true
    )

    // ── 闸门：打开 = 2.0 ──
    setCfg({ unlockV2: true, platforms: {} })
    v2Check('闸门：打开后立即生效（不用重启）', V.isV2Unlocked(), true)
    v2Check('闸门：打开后可用平台 = 可见外部平台', V.enabledPlatforms(cfgNow()).length, P.VISIBLE_PLATFORMS.length - 1)
    const unlockedSchemas = buildSchemas()
    const unlockedGroups = unlockedSchemas.filter((s) => s.component === 'SOFT_GROUP_BEGIN').map((s) => s.label)
    // 2.0 的平台是**每家一个页签**（与 R 插件的 B站/抖音/油管/网易云 页签同款）
    const platformTabs = P.VISIBLE_PLATFORMS.filter((p) => !p.own).map((p) => p.label)
    v2Check(
      'Karin WebUI：打开后每家平台一个页签（基础 4 个 + 平台 8 个）',
      unlockedGroups.join(' | '),
      [...lockedGroups, ...platformTabs].join(' | ')
    )
    v2Check(
      'Karin WebUI：每个平台页签里有「启用 + 条数」两项（自己的设置只在自己页签里）',
      (() => {
        const ids = P.VISIBLE_PLATFORMS.filter((p) => !p.own).map((p) => p.id)
        const fields = unlockedSchemas.map((s) => s.field).filter(Boolean)
        return ids.every((id) => fields.includes(`platforms.${id}.enabled`) && fields.includes(`platforms.${id}.maxList`))
      })(),
      true
    )
    v2Check(
      'Karin WebUI：页签顺序 = 注册表顺序（QQ 本体不占页签）',
      unlockedGroups.slice(lockedGroups.length).join(','),
      P.VISIBLE_PLATFORMS.filter((p) => !p.own)
        .map((p) => p.label)
        .join(',')
    )
    v2Check(
      'Karin WebUI：每个平台页签都带用法提示（**最短写法**在最前：`#qqm<短名> 关键词`）',
      P.VISIBLE_PLATFORMS.filter((p) => !p.own).every((p) =>
        unlockedSchemas.some(
          (s) => s.component === 'Divider' && String(s.label || '').includes(`用法：#qqm${p.short || p.label} 关键词`)
        )
      ),
      true
    )
    v2Check(
      'Karin WebUI：需要凭据的平台在页签里标了 ⚠️（酷狗/汽水/YouTube/Apple）',
      P.VISIBLE_PLATFORMS.filter((p) => !p.own && p.needsCredential).every((p) =>
        unlockedSchemas.some((s) => s.component === 'Divider' && String(s.label || '').includes(p.label) && /需要 API 侧先配好凭据/.test(s.label))
      ),
      true
    )
    v2Check(
      'Karin WebUI：不再有"多选一栏装所有平台"那种字段（那是上一版，用户要按平台分）',
      unlockedSchemas.some((s) => s.field === 'enabledPlatforms'),
      false
    )
    // ── 每个平台页签里要有"这一家自己的功能"（不只是启用/条数）──
    v2Check(
      'Karin WebUI：每家页签都有"参与跨平台补歌"开关（不想被某家占位就关掉）',
      P.VISIBLE_PLATFORMS.filter((p) => !p.own).every((p) => unlockedSchemas.some((s) => s.field === `platforms.${p.id}.fill`)),
      true
    )
    v2Check(
      'Karin WebUI：只有**真有多档**的平台才显示"音质档位"（不给假开关）',
      (() => {
        const withQuality = P.VISIBLE_PLATFORMS.filter((p) => !p.own && P.platformHasQualityChoice(p.id)).map((p) => p.id).sort()
        const schemaHas = unlockedSchemas
          .map((s) => String(s.field || ''))
          .filter((f) => /^platforms\..+\.quality$/.test(f))
          .map((f) => f.split('.')[1])
          .sort()
        return JSON.stringify(withQuality) === JSON.stringify(schemaHas)
      })(),
      true
    )
    v2Check(
      'Karin WebUI：档位里标清"要账号/会员"（点之前就知道）',
      /要账号|要会员/.test(JSON.stringify(P.platformQualities('netease'))) && /要账号|要会员/.test(JSON.stringify(P.platformQualities('kugou'))),
      true
    )
// 酷我/YouTube 是真·单档（给选择器只会骗人）；B站 2026-12-11 大会员账号真人登录实测补全六档
    v2Check('Karin WebUI：酷我支持多档，YouTube 仍为自动', [P.platformHasQualityChoice('kuwo'), P.platformHasQualityChoice('youtube')].join(','), 'true,false')
v2Check('Karin WebUI：B站 的档位选择器与 API QUALITY_OPTIONS 对齐（auto/64/132/192/dolby/flac）', P.platformQualities('bilibili').map((x) => x.value).join(','), 'auto,64,132,192,dolby,flac')
    // ── 前缀识别（外源曲不能被当成 QQ 曲）──
    v2Check(
      '前缀认平台：把所有外源前缀都覆盖到（别只认 ne_/kw_/bi_）',
      ['ne_', 'kw_', 'bi_', 'qs_', 'ku_', 'mg_', 'yt_', 'ap_', 'js_']
        .map((pf) => P.platformOfMid(`${pf}123`)?.id || '?')
        .join(','),
      'netease,kuwo,bilibili,qishui,kugou,migu,youtube,apple,jiosaavn'
    )
    v2Check('QQ 曲的 mid 不算外源（认不出来）', P.isExternalMid('0039MnYb0qxYhV'), false)
    v2Check('注册表前缀与 API provider 一致（ne_/kw_/bi_/qs_/ku_/mg_/yt_/ap_/js_）', P.PLATFORMS.filter((p) => !p.own).every((p) => /^[a-z]{2}_$/.test(p.prefix)), true)
    // ── 档位偏好 / 补歌开关的取值逻辑 ──
    v2Check('档位偏好：没配 = auto', V.platformQualityPref({}, 'kugou'), 'auto')
    v2Check('档位偏好：配了合法值就用它', V.platformQualityPref({ platforms: { kugou: { quality: 'flac' } } }, 'kugou'), 'flac')
    v2Check('档位偏好：非法值回 auto（不把脏值带去 API）', V.platformQualityPref({ platforms: { kugou: { quality: 'atmos_master' } } }, 'kugou'), 'auto')
    v2Check('档位偏好：大小写不敏感且归一成注册表写法', V.platformQualityPref({ platforms: { kugou: { quality: 'FLAC' } } }, 'kugou'), 'flac')
    // 注意：隐藏平台（JioSaavn）**也**参与补歌（它只是不在帮助 / Karin WebUI 里露脸），所以用 SEARCH_PLATFORMS
    v2Check('补歌：默认全部参与', V.fillSourceIds({}).length, P.SEARCH_PLATFORMS.length)
    v2Check(
      '补歌：关掉某家的"参与"后它不在补歌来源里（但平台仍可用）',
      (() => {
        const cfg = { platforms: { kuwo: { fill: false } } }
        return !V.fillSourceIds(cfg).includes('kuwo') && V.platformEnabled(cfg, 'kuwo')
      })(),
      true
    )
    v2Check(
      '补歌：整家关掉时更不应该参与补歌',
      V.fillSourceIds({ platforms: { bilibili: { enabled: false } } }).includes('bilibili'),
      false
    )
    // ── "QQ 不是唯一主干"：QQ 音源可关，关掉后 #qqm点歌 走其它平台 ──
    v2Check('QQ 音源：默认是开的（老行为不变）', V.qqSourceEnabled({}), true)
    v2Check('QQ 音源：显式关掉才关', V.qqSourceEnabled({ qqEnabled: false }), false)
    v2Check(
      'QQ 音源：可单独点歌的平台 = 开着的那几家（未解锁时为空，跟 v2 闸门一致）',
      [V.standaloneSourceIds({ platforms: {} }).length, V.standaloneSourceIds({ unlockV2: true, platforms: {} }).length].join(','),
      `0,${P.VISIBLE_PLATFORMS.length - 1}`
    )
    v2Check(
      'Karin WebUI：基础设置里有「启用 QQ 音乐音源」且说明"关掉就只用其它平台"',
      (() => {
        const f = unlockedSchemas.find((s) => s.field === 'qqEnabled')
        return Boolean(f) && /只用其它平台/.test(f.bottomHelpMessage || '')
      })(),
      true
    )
    // qqEnabled 是 **2.0 的开关**（"QQ 不是主营"是 2.0 才有的设定）：
    // 关着？？？时必须**看不见、也不生效**，否则"没开？？？ = 和 2.0 之前一样"就不成立
    v2Check(
      'Karin WebUI：关着？？？时看不到「启用 QQ 音乐音源」（2.0 专属字段）',
      lockedSchemas.some((s) => s.field === 'qqEnabled'),
      false
    )
    v2Check(
      '行为：QQ 音源开关受闸门管（未解锁一律当"开着"，与 2.0 之前逐字一致）',
      (() => {
        const src = fs.readFileSync(path.join(pluginRoot, 'apps', 'song.ts'), 'utf8')
        // 关键就是这一个判断：`isV2Unlocked(cfg) && !qqSourceEnabled(cfg)`
        // —— 少了前半句，老用户 yaml 里留着的 qqEnabled:false 会让点歌突然只搜外源
        const gated = /isV2Unlocked\(cfg\) && !qqSourceEnabled\(cfg\)/.test(src)
        const fallbacksUsePlatforms = (src.match(/standaloneSourceIds\(cfg\)\.length/g) || []).length >= 2
        return gated && fallbacksUsePlatforms && /pickAcrossPlatforms/.test(src)
      })(),
      true
    )
    v2Check(
      '跨平台兜底的门槛是"有没有可用平台"（未解锁 = 平台清单为空，1.x 行为不变）',
      V.standaloneSourceIds({ qqEnabled: false }).length === 0 &&
        V.standaloneSourceIds({ unlockV2: true, qqEnabled: false, platforms: {} }).length > 0,
      true
    )
    // ── 版本号：解锁显示 2.0；未解锁**任何发版阶段**都不能露出 2.0 ──
    {
      const U = await import('./dist/utils/update.js')
      const pkgVersion = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8')).version
      // 四个象限：闸门（开/关）× 发版（前/后）
      v2Check('版本（纯函数）：发版前 + 没解锁 = 当时的包版本', U.pickDisplayVersion('1.10.5', false), '1.10.5')
      v2Check('版本（纯函数）：发版前 + 解锁 = 2.0 占位号', U.pickDisplayVersion('1.10.5', true), U.V2_DISPLAY_VERSION)
      v2Check('版本（纯函数）：发版后 + 解锁 = 真实包版本', U.pickDisplayVersion('2.0.0', true), '2.0.0')
      v2Check('版本（纯函数）：2.x 的小版本照样透传', U.pickDisplayVersion('2.1.3', true), '2.1.3')
      // 2026-09-24 改：发版后**照实显示**（不再按闸门冻结成 1.x —— 那会把主人自己也骗到：
      // 「更新完了，帮助卡右上角版本号却没动」就是这么来的）
      v2Check('版本（纯函数）：发版后 + 没解锁 = 照实显示包版本', U.pickDisplayVersion('2.0.0', false), '2.0.0')
      v2Check('版本（纯函数）：发版后没解锁也不装成 1.x', /^1\./.test(U.pickDisplayVersion('2.0.2', false)), false)
      v2Check('版本（纯函数）：包版本读不出来（?）不炸，按没发版算', U.pickDisplayVersion('?', true), U.V2_DISPLAY_VERSION)
      // 真机口径（走配置文件，不看纯函数）
      setCfg({ unlockV2: false })
      v2Check('版本：关着？？？也显示真实包版本（发版后）', U.displayVersion(cfgNow()), `v${U.getLocalVersion()}`)
      v2Check('版本：关着时帮助卡上的版本号同样是真的', HC.buildHelpCardData({}).version, `v${U.getLocalVersion()}`)
      // 闸门管功能（命令/帮助卡/Karin WebUI 分组），版本号照实说 —— 所以关着时也应该是 v2.x
      v2Check('版本：关着时照实露出 2.x', /^v2\./.test(U.displayVersion(cfgNow())), true)
      setCfg({ unlockV2: true })
      v2Check('版本：打开？？？显示 2.0 专属版本', U.displayVersion(cfgNow()), `v${U.getLocalVersion()}`)
      v2Check('版本：2.0 帮助卡用的是展示版本', HC.buildGuideCardData({}).version, `v${U.getLocalVersion()}`)
      v2Check('版本：已发版（package.json 进 2.x）', /^2\./.test(pkgVersion), true)
      v2Check('版本：展示口径与包版本同源（打包时别只改一处）', U.getLocalVersion(), pkgVersion)
      v2Check(
        '更新模式：有 .git 优先按 Git 更新',
        U.classifyUpdateMode({
          hasGit: true,
          pluginDir: '/srv/karin/node_modules/karin-plugin-qqmusic',
          karinDir: '/srv/karin',
          packageName: 'karin-plugin-qqmusic',
        }),
        'git'
      )
      v2Check(
        '更新模式：node_modules 安装识别为 npm',
        U.classifyUpdateMode({
          hasGit: false,
          pluginDir: '/srv/karin/node_modules/.pnpm/karin-plugin-qqmusic@2.1.4/node_modules/karin-plugin-qqmusic',
          karinDir: '/srv/karin',
          packageName: 'karin-plugin-qqmusic',
        }),
        'npm'
      )
      v2Check(
        '更新模式：根 package.json 依赖也能识别 npm',
        U.classifyUpdateMode({
          hasGit: false,
          pluginDir: '/srv/cache/pkg',
          karinDir: '/srv/karin',
          packageName: 'karin-plugin-qqmusic',
          rootPackage: { dependencies: { 'karin-plugin-qqmusic': '^2.1.4' } },
        }),
        'npm'
      )
      v2Check(
        '更新模式：无法识别时不冒充 Git',
        U.classifyUpdateMode({
          hasGit: false,
          pluginDir: '/tmp/qqmusic-plugin',
          karinDir: '/srv/karin',
          packageName: 'karin-plugin-qqmusic',
          rootPackage: { dependencies: {} },
        }),
        'unknown'
      )
      setCfg({ unlockV2: true, platforms: {} })

      // ── 更新器的"诚实"守卫 ──
      // 2026-10-01 用户反馈：`#qqm更新` 回了「更新成功 / 包版本: v2.0.3 / 提交: -」，
      // 一查才发现**那次什么都没拉下来**。来路是：git 读不到提交号时（空串），
      // 「已是最新」的判据 `oldCommit && newCommit && oldCommit === newCommit && …` 必然为假，
      // 于是顺手落进「更新成功」那一支 —— 一句谎话，比报错难查得多。
      {
        const usrc = fs.readFileSync(path.join(pluginRoot, 'utils', 'update.ts'), 'utf8')
        v2Check('更新：读提交号要把 git 的报错一起拿回来', /async function readCommit\(\)/.test(usrc), true)
        v2Check(
          '更新：读不到提交号就**中止并报错**，绝不再回「更新成功」',
          /if \(!oldCommit\) \{[\s\S]{0,900}?ok: false/.test(usrc),
          true
        )
        // 「退出码 0 但一个字都没输出」也要当失败 —— 这一条正是"假 git"骗出「更新成功」的入口
        v2Check(
          '更新：git 退出码 0 却没输出也算失败（假 git 不许骗过守卫）',
          /r\.ok && r\.stdout/.test(usrc) && /退出码是 0 却没有任何输出/.test(usrc),
          true
        )
        v2Check(
          '更新：更新完读不到新提交号 → 明说"结果无法确认"',
          /if \(!newCommit\) \{[\s\S]{0,400}?ok: false/.test(usrc),
          true
        )
        v2Check(
          '更新：「已是最新」不再依赖"两个提交号都存在"这种必然为假的组合',
          /already \|\| oldCommit === newCommit/.test(usrc),
          true
        )
        v2Check(
          '更新：npm 安装调用 node-karin updatePkg',
          /async function updateNpmPlugin/.test(usrc) && /karin\.updatePkg\(pluginPackageName, 'latest'\)/.test(usrc),
          true
        )
        v2Check(
          '更新：npm 更新后要求重启',
          /安装方式: npm \/ pnpm[\s\S]{0,100}请发送 #重启/.test(usrc),
          true
        )
      }
    }
    // ── 2.0 是一套**新 UI**（多平台主题），且不能污染 1.9 ──
    {
      const T = await import('./dist/utils/theme.js')
      v2Check('主题：1.9（未解锁）仍用 uiTheme', T.resolveTheme({ uiTheme: 'classic' }).id, 'classic')
      v2Check('主题：1.9 选了 apple 也照旧', T.resolveTheme({ uiTheme: 'apple' }).id, 'apple')
      v2Check('主题：2.0（解锁）默认用「星云」', T.resolveTheme({ uiTheme: 'classic', unlockV2: true }).id, 'nebula')
      v2Check('主题：2.0 里想用老皮肤可以显式选', T.resolveTheme({ unlockV2: true, uiThemeV2: 'apple' }).id, 'apple')
      v2Check('主题：2.0 主题名写错时回落 classic（不炸）', T.resolveTheme({ unlockV2: true, uiThemeV2: 'nosuch' }).id, 'classic')
      v2Check('主题：multi 已登记在主题清单里', T.listThemeIds().includes('multi'), true)
      const multiDir = path.join(pluginRoot, 'resources', 'themes', 'multi')
      // 内置主题（跟插件一起分发的这几套）**必须**把全部卡片都实现：缺一张就会在渲染时
      // 回落 classic —— 内容是这个主题的，皮肤却是经典绿，等于两套 UI 拼一起。
      // 2026-09-23 实测踩过：apple 缺 qqmusic-platform/platforms 两张 2.0 卡，
      // 于是 2.0 下切到苹果皮肤时，平台卡整套变成经典绿（断言当时只查了 multi，没拦住）。
      // 用户自己丢进来的主题**不在**这个断言里：按契约，第三方主题可以只实现部分卡片。
      const BUILTIN_THEMES = ['classic', 'apple', 'nebula', 'multi']
      v2Check(
        '主题：内置主题把全部卡片都实现了（缺一张就会回落 classic，看着像两套 UI 拼的）',
        BUILTIN_THEMES.every((id) =>
          T.CARDS.every((c) => fs.existsSync(path.join(pluginRoot, 'resources', 'themes', id, `${c}.html`)))
        ),
        true
      )
      v2Check(
        '主题：内置四套都在主题清单里（带 theme.json）',
        BUILTIN_THEMES.every((id) => T.listThemeIds().includes(id)),
        true
      )
      const dts = T.describeThemes()
      v2Check(
        '主题：每套主题都报出卡片总数（文案里的分母别写死 8 —— 卡片已从 8 涨到 11）',
        dts.length > 0 && dts.every((t) => t.cardsTotal === T.CARDS.length && t.cards <= t.cardsTotal),
        true
      )
      v2Check(
        '主题：支持自定义背景的不止 apple（2.0 的星云/多平台也支持）',
        dts.filter((t) => t.bg).map((t) => t.id).sort().join(','),
        'apple,multi,nebula'
      )
      // #qqm界面 的提示以前写死"仅 apple 支持背景"，切到 2.0 主题后就成了假话 —— 现在按主题能力算
      const adminSrc = fs.readFileSync(path.join(pluginRoot, 'apps', 'admin.ts'), 'utf8')
      v2Check(
        '界面命令：背景提示按主题能力算（不写死 apple）',
        /const bgIds =/.test(adminSrc) && !/仅 apple 主题支持/.test(adminSrc),
        true
      )
      v2Check('主题：multi 有 theme.json（名称/深色/底色）', fs.existsSync(path.join(multiDir, 'theme.json')), true)
      // 复制模板最容易犯的错：模板里的 <link> 还指向**别的主题**的 _base.css
      // （实测踩过：multi 复制 apple 的 5 张卡，结果那 5 张套着苹果皮肤渲，等于两套 UI 拼一起）
      v2Check(
        '主题：每个模板只引用**自己**主题的 _base.css',
        (() => {
          for (const id of T.listThemeIds()) {
            const dir = path.join(pluginRoot, 'resources', 'themes', id)
            if (!fs.existsSync(dir)) continue
            for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.html'))) {
              const src = fs.readFileSync(path.join(dir, f), 'utf8')
              for (const m of src.matchAll(/resources\/themes\/([a-z0-9_-]+)\/_base\.css/g)) {
                if (m[1] !== id) return false
              }
            }
          }
          return true
        })(),
        true
      )

      // 预览夹具（scripts/preview-samples.mjs）与模板会**各自漂移**：模板里新写了
      // {{data.payInfo}}，夹具里没有这个键，art-template 就把空值原样画出去 ——
      // 星云详情卡那颗"空胶囊"就是这么来的（真机数据由 card-data.js 构建、字段齐全，
      // 所以只有预览在骗人，肉眼评审时还以为是主题画错了）。
      // 这里把漂移变成构建期报错：模板读的每个 data.X 都必须是该卡夹具的顶层键。
      const { samples: fixtures } = await import('./scripts/preview-samples.mjs')
      v2Check(
        '预览夹具：每张卡片都有夹具（没有就会从预览里整张消失）',
        T.CARDS.every((c) => fixtures[c] && typeof fixtures[c] === 'object'),
        true
      )
      v2Check(
        '预览夹具：模板读的每个 data 字段夹具里都有（缺了就是"预览画空、真机正常"）',
        (() => {
          for (const id of T.listThemeIds()) {
            const dir = path.join(pluginRoot, 'resources', 'themes', id)
            if (!fs.existsSync(dir)) continue
            for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.html'))) {
              const fix = fixtures[f.replace(/\.html$/, '')]
              if (!fix) continue
              const src = fs.readFileSync(path.join(dir, f), 'utf8')
              const used = new Set()
              for (const m of src.matchAll(/\bdata\s*\.\s*([A-Za-z_$][\w$]*)/g)) used.add(m[1])
              for (const m of src.matchAll(/\bdata\s*\[\s*['"]([^'"]+)['"]\s*\]/g)) used.add(m[1])
              // 区分大小写：data.sourceShort 与 data.sourceshort 在 art-template 里是两个键
              for (const k of used) if (!(k in fix)) return false
            }
          }
          return true
        })(),
        true
      )

      // ── 版式陷阱 + 像素预算（2026-09-30 用户报"帮助渲染不全" + "弱服务器渲染过慢"）──
      {
        const RS = await import('./dist/utils/render.js')
        const guideHtml = fs.readFileSync(
          path.join(pluginRoot, 'resources', 'themes', 'apple', 'qqmusic-guide.html'),
          'utf8'
        )
        // ⚠️ `1fr` = `minmax(auto, 1fr)`：轨道**最小**宽度 = 条目 min-content，而条目里的
        //    `.row-sub` 是 nowrap 的，min-content 就是**整串文案** —— 任何一条长说明都会把
        //    网格顶宽，第二列被推到卡片外、被 .card 的 overflow:hidden 整条裁掉。
        //    真机实测（54 条 / 7 段，容器 542px）：内容最宽 1572px，"粘贴 cookie"那条被推到
        //    卡片外 **1001px**，卡片上完全看不见 —— 用户截图里的"渲染不全"就是它。
        v2Check(
          '主题：保留 Apple 原双列布局并限制轨道最小宽度',
          /grid-template-columns: minmax\(0, 1fr\) minmax\(0, 1fr\)/.test(guideHtml),
          true
        )
        // 平台凭据沿用原主题的 wide 行，不强迫所有主题改用统一布局。
        v2Check(
          '帮助卡：平台凭据保留且使用原主题的整行说明',
          HC.buildGuideCardData({ isMaster: true }, { full: true }).sections.find((s) => s.title === '平台凭据')?.wide === true &&
            /\{\{each section\.items item\}\}/.test(guideHtml) &&
            /group-body--wide/.test(guideHtml) && /\{\{if !section\.wide\}\} truncate/.test(guideHtml),
          true
        )
        // 预览夹具得跟真机同形：漏了 wide，预览会把"整行铺开"画成半列截断，评图看走眼
        const { samples: fx } = await import('./scripts/preview-samples.mjs')
        v2Check(
          '预览夹具：平台凭据那段也标了 wide（与真机数据同形）',
          (fx['qqmusic-guide'].sections.find((s) => s.title === '平台凭据') || {}).wide,
          true
        )
        // 像素预算（实测：dpr3 → 1944×6345 = 1230 万像素 / 897KB；dpr2 → 548 万像素 / 494KB）
        v2Check(
          '卡片 dpr：长卡按像素预算降到 2，短卡保持 3（小字要锐）',
          [
            RS.deviceScaleFor(648, 2115), // 2.0 帮助卡（真机数据）→ 12.3M 像素
            RS.deviceScaleFor(648, 1539), // 2.0 设置卡 → 9.0M
            RS.deviceScaleFor(648, 1068), // 列表卡 → 6.2M，不该降
            RS.deviceScaleFor(648, 674), // 状态卡 → 3.9M
            RS.deviceScaleFor(0, 0), // 量不到尺寸 → 保持老行为，别猜
          ].join(','),
          '2,2,3,3,3'
        )
      }

      // 详情卡的「付费/免费」徽章必须跟着 payplay 走。apple 以前写成
      // `{{if data.showPay || data.payplay}}付费曲{{/if}}` 而输出是**固定文案**，
      // 于是每一首（包括免登录就能播的外源曲）都被标成"付费曲" —— showPay 的语义是
      // "要不要显示这枚徽章"（MV 卡传 false），不是"这歌要付费"。
      // 这里不查模板源码，而是把模板真的渲出来看结果：预览与真机走的就是这条路径。
      const R = await import('./dist/utils/render.js')
      const freeSong = fixtures['qqmusic-detail']
      const paidSong = { ...freeSong, payplay: true, payInfo: '会员' }
      const rendered = (data, id) =>
        fs.readFileSync(
          R.renderHtmlFile(data, 'qqmusic-detail', T.resolveTheme({ unlockV2: true, uiThemeV2: id })).outFile,
          'utf8'
          // 模板里的注释也带"付费/会员"这些字（说明文案），查正文前先剥掉
        ).replace(/<!--[\s\S]*?-->/g, '')
      v2Check(
        '详情卡：徽章跟着 payplay 走（免费曲不能被标成"付费"，会员曲也不能不标）',
        T.listThemeIds()
          .filter((id) => fs.existsSync(path.join(pluginRoot, 'resources', 'themes', id, 'qqmusic-detail.html')))
          .every((id) => {
            const free = rendered(freeSong, id)
            const paid = rendered(paidSong, id)
            return !/付费|会员/.test(free) && /付费|会员/.test(paid)
          }),
        true
      )
    }
    // ── 新 UI 依赖的数据（来源色标）必须由 builder 提供，否则模板只能画灰的 ──
    {
      const CD = await import('./dist/utils/card-data.js')
      const mix = [
        { songmid: 'qq1', songName: '晴天', singerName: '周杰伦', payplay: true },
        { source: 'netease', songmid: 'ne_1', songName: '晴天(深情版)', singerName: 'Lucky小爱', quality: '128k', external: true },
        { source: 'bilibili', songmid: 'bi_1', songName: '【Hi-Res】晴天', singerName: 'VV', quality: '192k', external: true },
      ]
      const list = CD.buildListCardData('晴天', mix)
      v2Check('列表卡：每首歌带来源色/短名（模板据此上色）', [list.songs[0].sourceColor, list.songs[1].sourceColor, list.songs[1].sourceShort].join('|'), '#31c27c|#c62f2f|网易')
      v2Check('列表卡：按来源统计条数（头部彩色 chip）', list.sourceCounts.map((c) => `${c.label}${c.n}`).join(','), 'QQ官方1,填充 · 网易云1,填充 · B站1')
      v2Check('列表卡：有外源时标记 hasExternal（页脚会多一句说明）', list.hasExternal, true)
      const detail = CD.buildDetailCardData(mix[1], { qualityLabel: '网易云 128k', source: '网易云 128k', hasUrl: true })
      v2Check('详情卡：来源色/是否外源也带上', [detail.sourceColor, detail.sourceShort, detail.sourceIsExternal].join('|'), '#c62f2f|网易|true')
      const guide = HC.buildGuideCardData({}, { currentSource: '当前音源：网易云' })
      v2Check('帮助卡：音源清单带 short/color/需凭据标记', (() => {
        const p = guide.sources.find((x) => x.id === 'netease')
        return p && p.short === '网易' && p.color === '#c62f2f' && p.needsCredential === false
      })(), true)
      v2Check('帮助卡：需要凭据的平台被标出来（酷狗/汽水/YouTube/Apple）', P.VISIBLE_PLATFORMS.filter((x) => x.needsCredential).every((x) => guide.sources.find((s) => s.id === x.id)?.needsCredential === true), true)
      // 凭据小标要**两种形状都有**：老的平台条（sections[0].platforms）与新的音源清单（sources）
      // —— 四套主题分别吃这两份数据，缺一处就有主题看不见"哪几家能扫码"
      v2Check('帮助卡：平台条与音源清单都带凭据小标（可扫码/仅粘贴/免凭据）', (() => {
        const bar = guide.sections[0].platforms.find((x) => x.id === 'bilibili')
        const src = guide.sources.find((x) => x.id === 'bilibili')
        return [bar?.tag, src?.tag, bar?.tone, src?.tone].join('|')
      })(), '可扫码|可扫码|qr|qr')
      v2Check('帮助卡：小标不会覆盖平台品牌色（toneColor 是独立字段）', (() => {
        const bar = guide.sections[0].platforms.find((x) => x.id === 'bilibili')
        return bar.color === P.platformColor('bilibili') && bar.toneColor !== bar.color
      })(), true)
      v2Check('帮助卡：统计口径含 QQ（8 家外源 → 9 个可用音源）', guide.statPlatformsTotal, String(P.VISIBLE_PLATFORMS.length))
      v2Check('帮助卡：音质显示人话（不再出现 AUTO）', guide.statQuality, '自动')
    v2Check('帮助卡：默认每段最多 8 条（太长 QQ 里看不清），full 可展开', [HC.buildGuideCardData({ isMaster: true }).full, HC.buildGuideCardData({ isMaster: true }, { full: true }).full].join(','), 'false,true')
    }
    // ── 单平台状态卡（#qqm网易状态 / #qqm酷狗状态 …）──
    {
      const CD2 = await import('./dist/utils/card-data.js')
      const fake = { list: [
        { name: 'netease', label: '网易云', kind: 'credential', canQr: true, loggedIn: true, source: 'user', sourceText: '自己那份', quality: '128k', owners: ['a'] },
        { name: 'qq', label: 'QQ音乐', kind: 'account', canQr: true, loggedIn: true, detail: { uin: '1152****' } },
        { name: 'bilibili', label: 'B站', kind: 'credential', canQr: true, loggedIn: false, quality: '192k' },
        { name: 'migu', label: '咪咕', kind: 'anonymous', quality: '128k' },
      ] }
      const one = CD2.buildPlatformCardData(fake, '网易云')
      v2Check('单平台卡：认中文别名（网易云 → netease 行）', [one.row.name, one.row.label, one.row.stateText].join('|'), 'netease|网易云|已登录')
      v2Check('单平台卡：命令清单齐（点歌/播放/歌词/音质/设为当前音源/扫码登录/看全部平台）', one.commands.map((c) => c.name).join(','), '点歌,播放,歌词,音质选择（主人）,设为当前音源,扫码登录,看全部平台')
      v2Check('单平台卡：最短写法在示例里（#qqm网易 关键词）', one.commands[0].example, '#qqm网易 关键词')
      v2Check('单平台卡：QQ 用 QQ 的命令写法', CD2.buildPlatformCardData(fake, 'qq').commands[0].example, '#qqm点歌 关键词')
      // B站 不是匿名平台了（2026-09-24 起：匿名能播、登录能拿大会员 FLAC）→ 单平台卡要给出扫码命令
      v2Check('单平台卡：B站 现在会给扫码命令（注册表说了它能扫码）', CD2.buildPlatformCardData(fake, 'bilibili').commands.some((c) => c.example === '#qqmB站登录'), true)
      v2Check('单平台卡：真正的匿名平台（咪咕）不给扫码命令', CD2.buildPlatformCardData(fake, 'migu').commands.every((c) => c.example !== '#qqm咪咕登录'), true)
      v2Check('单平台卡：认不出的平台回 null（不炸）', CD2.buildPlatformCardData(fake, 'nosuch'), null)
    }

    // ── 3 处一致性修复的回归（2026-09-23）──
    // ── 凭据通道（扫码 / 粘贴 cookie）：注册表是唯一事实来源 ──────────────
    {
      const CD3 = await import('./dist/utils/card-data.js')
      const CMD = await import('./dist/utils/command.js')
      const loginApp = new qqmusicLogin()
      const quoted = []
      const fakeE = (msg, extra = {}) => ({ msg, user_id: 'u1', reply: async (t) => quoted.push(String(t)), ...extra })

      // ① 能力矩阵：与 API 侧**实际有的接口**对齐（API：只有 qq/netease/kugou/qishui 有 qrcode 模块）
      v2Check('凭据：能扫码的外部平台 = 网易云/B站/酷狗/汽水', P.qrPlatforms().filter((x) => !x.own).map((x) => x.id).join(','), 'netease,bilibili,kugou,qishui')
      v2Check('凭据：酷我**不能**扫码（曾经错标成能扫，用户照着帮助发命令只得到"没这条通道"）', P.platformCanQrLogin('kuwo'), false)
      v2Check('凭据：酷狗**能**扫码（曾经漏标，帮助 / Karin WebUI 都不提它）', P.platformCanQrLogin('kugou'), true)
      v2Check('凭据：B站**能**扫码也能粘贴（曾经是 mode:none —— 命令/帮助 / Karin WebUI 三处都不提它有通道）', [P.platformCanQrLogin('bilibili'), P.platformCanCookie('bilibili')].join(','), 'true,true')
      v2Check('凭据：能粘贴的外部平台 = 网易云/酷我/B站/酷狗/汽水/YouTube/Apple', P.cookiePlatforms().filter((x) => !x.own).map((x) => x.id).join(','), 'netease,kuwo,bilibili,kugou,qishui,youtube,apple')
      // ⚠️ YouTube 2026-09-24 起**收 cookie**（yt-dlp 的 --cookies 能过机器人校验/会员曲）——
      //    以前写的是"配 cookie 没用"，那句是错的
      v2Check('凭据：YouTube 能粘贴 cookies 但**不能**扫码（账号体系在 Google 那边）', [P.platformCanCookie('youtube'), P.platformCanQrLogin('youtube')].join(','), 'true,false')
      v2Check('凭据：真·匿名平台（咪咕/JioSaavn）不收凭据', ['migu', 'jiosaavn'].map((id) => P.platformCanCookie(id)).join(','), 'false,false')
      // "能不能配"与"没配能不能用"是两件事：B站/网易云/酷我都是"配了更强"，不能标成"没配用不了"
      v2Check('凭据：B站 属"配了更强"（needsCredential=false，状态卡不能画成红牌未配置）', P.platformNeedsCredential('bilibili'), false)
      // YouTube 从"没配用不了"挪到"配了更强"：它卡的是**代理**（网络层），不是凭据
      v2Check('凭据：酷狗/汽水/Apple 才是"没配用不了"（YouTube 卡的是代理，不是凭据）', ['kugou', 'qishui', 'apple'].map((id) => P.platformNeedsCredential(id)).join(','), 'true,true,true')
      v2Check('凭据：YouTube 属"配了更强"（状态卡不能画成红牌未配置）', P.platformNeedsCredential('youtube'), false)
      v2Check('凭据：YouTube 的说明点出代理仍是硬前提（别让人以为配个 cookie 就通）', /YOUTUBE_PROXY/.test(P.platformAuthOf('youtube').note), true)
      // 帮助卡上的凭据小标（回答"哪几家能扫码"）：三档取值
      v2Check('凭据小标：可扫码/仅粘贴/免凭据 三档取值正确', ['netease', 'kuwo', 'apple', 'migu', 'bilibili', 'youtube'].map((id) => P.platformAuthTag(id).tag).join(','), '可扫码,仅粘贴,仅粘贴文件,免凭据,可扫码,仅粘贴')
      // ⚠️ 色值字段必须叫 toneColor —— 叫 color 会覆盖平台条上的**品牌色**（写出来过又抓回来）
      v2Check('凭据小标：色值不叫 color（会覆盖平台品牌色）', ['bilibili', 'kuwo'].every((id) => !('color' in P.platformAuthTag(id)) && /^#[0-9a-f]{6}$/i.test(P.platformAuthTag(id).toneColor)), true)
      // API 侧 audius 早就注册了（前缀 au_），插件注册表以前没登记 → au_xxx 被当成 QQ 曲
      v2Check('凭据：audius（au_）也登记进注册表（认得出外源曲）', P.platformOfMid('au_123')?.id, 'audius')

      // ② 上传路径 / 字段名 / 清除方式必须与 API 的接口一致（Apple 的例外就藏在这组里）
      const wantCk = {
        netease: ['/netease/cookies', 'cookie', '/netease/cookies/clear', 'post'],
        kugou: ['/kugou/cookies', 'cookie', '/kugou/cookies/clear', 'post'],
        qishui: ['/qishui/cookies', 'cookie', '/qishui/cookies/clear', 'post'],
        kuwo: ['/kuwo/cookies', 'cookie', '/kuwo/cookies/clear', 'post'],
        bilibili: ['/bilibili/cookies', 'cookie', '/bilibili/cookies/clear', 'post'],
        youtube: ['/youtube/cookies', 'cookie', '/youtube/cookies/clear', 'post'],
        apple: ['/apple/cookies', 'cookies', '/apple/cookies', 'delete'], // 字段是 cookies、清除是 DELETE
      }
      v2Check('凭据：上传路径/字段名/清除方式与 API 一致', Object.entries(wantCk).every(([id, w]) => {
        const c = P.platformCookieOf(id)
        return c && [c.post, c.field, c.clear.path, c.clear.method].join('|') === w.join('|')
      }), true)
      // ③ 命令写法（帮助 / Karin WebUI / 卡片 / handler 共用同一份）：用**最短平台名**
      v2Check(
        '凭据：命令用最短平台名（#qqm网易登录 / #qqmB站登录 / #qqmamck / #qqm网易清ck）',
        [
          P.platformQrOf('netease').command,
          P.platformQrOf('bilibili').command,
          P.platformCookieOf('netease').command,
          P.platformCookieOf('netease').clearCommand,
          P.platformQrOf('apple'), // Apple **没有**扫码命令（空档位就是这条断言）
          P.platformCookieOf('apple').command,
        ].join('|'),
        '#qqm网易登录|#qqmB站登录|#qqm网易ck|#qqm网易清ck||#qqmamck'
      )
      // ④ Apple 的多行 cookies 全文：换行不能被吃掉
      v2Check('凭据：Apple 的多行 cookies 全文能整段解析', CMD.parsePlatformCkCmd('#qqmamck # Netscape HTTP Cookie File\n.music.apple.com\tTRUE\t/\tmedia-user-token\tAAA').cookie, '# Netscape HTTP Cookie File\n.music.apple.com\tTRUE\t/\tmedia-user-token\tAAA')
      // ⑤ Apple 的凭据"怎么拿"：以前写的是"tools/apple-dl 的导出脚本"——**那个脚本不存在**，
      //    用户照着找不到（2026-09-25 直接问"apple 这个凭证我怎么拿"）
      v2Check(
        '凭据：Apple 的出处写的是真做得到的步骤（F12 里复制 media-user-token 的值）',
        (() => {
          const w = P.platformCookieOf('apple').where
          return /F12/.test(w) && /media-user-token/.test(w) && !/导出脚本/.test(w)
        })(),
        true
      )
      v2Check(
        '凭据：Apple 的"该贴什么"提示是"值（或整份文件）"，不是只认整份文件',
        /media-user-token 的值（或整份 cookies 文件）/.test(P.platformCookieValueHint('apple')) &&
          P.platformCookieValueHint('netease') === '<cookie>',
        true
      )
      // ⑤b 上传失败的回执（2026-09-25 实撞：「⚠️ 凭据上传失败：…；保存成功」——
      //     一边说失败一边说保存成功，还没说凭据到底存没存）
      {
        const webSchemaSrc = fs.readFileSync(path.join(pluginRoot, 'web', 'schemas.ts'), 'utf8')
        const apiSrc = fs.readFileSync(path.join(pluginRoot, 'utils', 'api.ts'), 'utf8')
        const loginSrc3 = fs.readFileSync(path.join(pluginRoot, 'apps', 'login.ts'), 'utf8')
        v2Check('Karin WebUI：上传失败说的是"凭据**没传上去**"（不再只说"上传失败"就完事）', /凭据\*\*没传上去\*\*/.test(webSchemaSrc), true)
        v2Check('Karin WebUI：把 API 的 tip 与 howto 分步清单一起显示（照着做就行）', /e\.tip/.test(webSchemaSrc) && /Array\.isArray\(e\.howto\)/.test(webSchemaSrc), true)
        v2Check('Karin WebUI：提醒粘贴框不保留内容（修好后要重新粘一次）', /粘贴框不保留内容/.test(webSchemaSrc), true)
        v2Check('聊天命令：失败回执也带 tip/howto（以前只有一句 errMsg）', /err\.tip \? String\(err\.tip\)/.test(loginSrc3) && /Array\.isArray\(err\.howto\)/.test(loginSrc3), true)
        v2Check('插件请求层把 howto 挂到 Error 上（不然上面两处拿不到）', /err\.howto = data\.howto/.test(apiSrc), true)
        v2Check('扫码：非主人触发时给出权限提示', /authFailMsg:/.test(loginSrc3), true)
        v2Check('扫码：请求 API 前先回执“正在获取二维码”', /正在获取\$\{p\.label\}二维码/.test(loginSrc3), true)
      }

      setCfg({ enable: true, unlockV2: true, platforms: {} })
      // ⑤ handler：不能再扫码的那家要说清"怎么粘贴"（用户原来就是卡在这一步）
      let h = await loginApp.platformQrLogin(fakeE('#qqm酷我登录', { isMaster: true }))
      v2Check('凭据：酷我发"登录"时给出粘贴命令（不再只有一句"没通道"）', h === true && /#qqm酷我ck/.test(quoted.join('\n')), true)
      quoted.length = 0
      // ⚠️ B站 已经不是"匿名、没通道"了（2026-09-24 起能扫码）→ 这条换成真·匿名平台咪咕
      h = await loginApp.platformQrLogin(fakeE('#qqm咪咕登录', { isMaster: true }))
      v2Check('凭据：真·匿名平台（咪咕）发"登录"时说清"没有扫码通道"', h === true && /没有扫码通道/.test(quoted.join('\n')), true)
      // ⑦' 扫码命令表 × 注册表：加一家平台却忘了同步 apps/login.js 的表 = 用户发命令"没反应"
      //     （文案里一直写着"test.mjs 有断言钉着"，这次真的钉上）
      quoted.length = 0
      {
        const loginSrc = fs.readFileSync(path.join(pluginRoot, 'apps', 'login.ts'), 'utf8')
        const tableIds = [...loginSrc.matchAll(/^ {2}(\w+): \{ start: '(\/[^']+)'/gm)].map((m) => m[1]).sort()
        v2Check(
          '凭据：扫码命令表与注册表一一对应（少一家 = 命令没反应）',
          tableIds.join(','),
          // QQ 除外：它的登录命令是 #qqm登录/#qqm登录微信（在 apps/login.js 里各写一条），
          // 不走 `#qqm<平台>登录` 这条通配规则
          P.qrPlatforms().filter((x) => !x.own).map((x) => x.id).sort().join(',')
        )
        v2Check('凭据：B站 的扫码路径指向 API 的 B站 模块', /bilibili: \{ start: '\/bilibili\/login\/qrcode'/.test(loginSrc), true)
      }
      // ⑥ 群里发凭据一律拒收（凭据按人存，群里发等于给全群用）——并且**不能**打到 API
      quoted.length = 0
      h = await loginApp.platformSetCookie(fakeE('#qqm网易ck MUSIC_U=xxx', { isGroup: true, group_id: 'g1' }))
      v2Check('凭据：群里发 ck 被拒收（提示改私聊）', h === true && /私聊/.test(quoted.join('\n')), true)
      quoted.length = 0
      h = await loginApp.platformClearCookie(fakeE('#qqm网易清ck', { isGroup: true, group_id: 'g1' }))
      v2Check('凭据：群里发"清ck"也被拒收', h === true && /私聊/.test(quoted.join('\n')), true)
      quoted.length = 0
      h = await loginApp.platformSetCookie(fakeE('#qqm咪咕ck whatever'))
      v2Check('凭据：给真·匿名平台发 ck 时说清它不需要凭据', h === true && /不需要凭据/.test(quoted.join('\n')), true)
      quoted.length = 0
      // B站 现在收凭据：只发命令不带内容 → 回用法 + 关键字段（SESSDATA，来自注册表）
      h = await loginApp.platformSetCookie(fakeE('#qqmB站ck'))
      v2Check('凭据：B站 的用法提示点出关键字段 SESSDATA（不让用户去猜粘什么）', h === true && /用法：#qqmB站ck/.test(quoted.join('\n')) && /SESSDATA/.test(quoted.join('\n')), true)
      quoted.length = 0
      // YouTube 现在收 cookies 了（2026-09-24）→ 用法提示要点出 SID/HSID 这几个关键字段
      h = await loginApp.platformSetCookie(fakeE('#qqmytck'))
      v2Check('凭据：YouTube 的用法提示点出 SID/HSID（以前这条命令根本不存在）', h === true && /用法：#qqmytck/.test(quoted.join('\n')) && /SID/.test(quoted.join('\n')), true)
      quoted.length = 0
      h = await loginApp.platformSetCookie(fakeE('#qqm网易ck'))
      v2Check('凭据：只发 #qqm网易ck（没带内容）时回用法与出处', h === true && /用法：#qqm网易ck/.test(quoted.join('\n')) && /MUSIC_U/.test(quoted.join('\n')), true)
      // ⑦ 多音源开放：无需？？？即可粘贴/清除/发起扫码；用本地 mock HTTP 服务返回 200 正常数据
      setCfg({ unlockV2: false })
      quoted.length = 0
      {
        const httpMod = await import('node:http')
        const mockReqs = []
        const mockSrv = httpMod.createServer((req, res) => {
          mockReqs.push(req.method + ' ' + req.url.split('?')[0])
          let data = {}
          if (req.url.startsWith('/netease/login/qrcode')) data = { key: '', img: '' }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ result: 100, data }))
        })
        await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r))
        const oldBase = cfgNow().apiBase
        setCfg({ apiBase: 'http://127.0.0.1:' + mockSrv.address().port })
        try {
          const credResults = [
            await loginApp.platformSetCookie(fakeE('#qqm网易ck MUSIC_U=x')),
            await loginApp.platformClearCookie(fakeE('#qqm网易清ck')),
          ]
          const qrResult = await loginApp.platformQrLogin(fakeE('#qqm网易登录', { isMaster: true }))
          const joined = quoted.join('\n')
          v2Check(
            '凭据：无需？？？也能粘贴/清除/发起扫码并真正请求 API（且不泄露 cookie、不提示开？？？）',
            [credResults.join(','), qrResult, mockReqs.length, !joined.includes('MUSIC_U=x') && !joined.includes('打开「？？？」')].join('|'),
            'true,true|true|3|true'
          )
        } finally {
          setCfg({ apiBase: oldBase })
          await new Promise((r) => mockSrv.close(r))
        }
      }
      setCfg({ unlockV2: true, enable: false })
      const disabledQr = await loginApp.platformQrLogin(fakeE('#qqm网易登录', { isMaster: true }))
      v2Check(
        '扫码：插件停用时明确提示，而不是无反应',
        disabledQr === true && /插件当前未启用/.test(quoted.join('\n')),
        true
      )
      setCfg({ enable: true, unlockV2: true, platforms: {} })

      // ⑧ 帮助卡：两条通道都列出来；扫码那条是主人专属（rule 上就是 permission: master）
      // 条目要**跨段**找：凭据那两条在独立的「平台凭据」段里（见下一条断言）
      const itemsOf = (g) => g.sections.flatMap((s) => s.items).map((i) => `${i.name}|${i.example}|${i.desc || String()}`).join(' ; ')
      const masterItems = itemsOf(HC.buildCategoryHelpCardData({ isMaster: true }, '登录'))
      const memberItems = itemsOf(HC.buildCategoryHelpCardData({}, '登录'))
      v2Check('帮助卡：主人看到扫码条目（示例给最短写法）', /扫码登录（主人）\|#qqm网易登录/.test(masterItems), true)
      v2Check('帮助卡：粘贴凭据也列出来（注明私聊 + 支持哪几家）', /粘贴 cookie（私聊）\|#qqm网易ck <cookie>/.test(masterItems) && /酷我/.test(masterItems), true)
      v2Check('帮助卡：成员看不到扫码条目（master 命令）', /扫码登录/.test(memberItems), false)
      v2Check('帮助卡：条目里不残留内部标记 master', /master/.test(masterItems), false)
      // ⚠️ 凭据那两条**不能**待在第 0 段的 items 里 —— 第 0 段在四套主题里都被渲染成"平台彩条"，
      //    它自己的 items 一个都不会被画出来（配凭据这一步会在帮助卡上彻底隐身）
      const guideMaster = HC.buildGuideCardData({ isMaster: true }, { full: true })
      v2Check('帮助卡：凭据独立成段且不在第 0 段（否则四个主题都看不见）',
        [guideMaster.sections[0].title, guideMaster.sections[1].title, guideMaster.sections[0].items.some((i) => /扫码登录/.test(i.name))].join('|'),
        '多平台音源|平台凭据|false')
      const guideMember = HC.buildGuideCardData({}, { full: true })
      v2Check('帮助卡：成员那份"平台凭据"段仍在（只剩粘贴那条），没被整段丢掉',
        [guideMember.sections.some((s) => s.title === '平台凭据'), guideMember.sections.flatMap((s) => s.items).some((i) => /粘贴 cookie/.test(i.name))].join('|'),
        'true|true')

      // ⑨ 状态卡：下一步发的是**聊天命令**，不再是运维接口 POST /x/cookies
      const rows = CD3.buildPlatformsCardData({
        list: [
          { name: 'netease', label: '网易云', kind: 'credential', canQr: true, loggedIn: true, quality: '128k' },
          { name: 'kuwo', label: '酷我', kind: 'credential', canQr: false, loggedIn: false, quality: '128k' },
          { name: 'kugou', label: '酷狗', kind: 'credential', canQr: false, loggedIn: false, quality: '128k' },
          { name: 'apple', label: 'Apple Music', kind: 'apple', configured: false, quality: '256k' },
          { name: 'bilibili', label: 'B站', kind: 'credential', canQr: true, optional: true, loggedIn: false, quality: '192k' },
          { name: 'migu', label: '咪咕', kind: 'anonymous', quality: '128k' },
        ],
      }).rows
      const rowOf = (id) => rows.find((r) => r.name === id)
      v2Check('状态卡：下一步是聊天命令（酷我=粘贴、酷狗=扫码、Apple=粘贴）', [rowOf('kuwo').action, rowOf('kugou').action, rowOf('apple').action].join('|'), '#qqm酷我ck|#qqm酷狗登录|#qqmamck')
      // ⚠️ B站 是"配了更强"：**不能**画成红牌"未配置"，也不能把扫码塞进"下一步"（那不是必须做的）
      v2Check('状态卡：B站 没配时是"免登录可用"而不是"未配置"（它是能用的）', [rowOf('bilibili').ready, rowOf('bilibili').stateText, rowOf('bilibili').action].join('|'), 'true|免登录可用|')
      v2Check('状态卡：B站 的 detail 里点出"可选扫码拿更高档"', /可选：#qqmB站登录/.test(rowOf('bilibili').detail), true)
      v2Check('状态卡：真·匿名平台仍是"匿名可用"且无下一步', [rowOf('migu')?.stateText, rowOf('migu')?.action].join('|'), '匿名可用|')
      // ⚠️ 说明行里的平台名单必须**按这张卡的数据算**：以前写死"（B站/咪咕/YouTube 这类）"，
      //    B站 转成"配了更强"那类之后这句话就成假话了
      const tipsOf = (list) => CD3.buildPlatformsCardData({ list }).tips
      const anonTip = tipsOf([
        { name: 'bilibili', label: 'B站', kind: 'credential', canQr: true, optional: true, loggedIn: false, quality: '192k' },
        { name: 'migu', label: '咪咕', kind: 'anonymous', quality: '128k' },
      ])[0]
      v2Check('状态卡：说明行的名单是算出来的（B站 不再出现在"匿名"那句里）', [/B站/.test(anonTip), /咪咕/.test(anonTip)].join(','), 'false,true')
      v2Check('状态卡：有"配了更强"的平台时补一句说明它的状态词', tipsOf([{ name: 'bilibili', label: 'B站', kind: 'credential', optional: true, loggedIn: false, quality: '192k' }]).some((t) => /免登录可用/.test(t)), true)
      v2Check('状态卡：能不能扫码也按注册表算（酷狗能、酷我不能）', [rowOf('kugou').canQr, rowOf('kuwo').canQr].join(','), 'true,false')
      v2Check('状态卡：苹果没配时也提示贴凭据（以前是空的，只能自己去 curl）', /#qqmamck/.test(CD3.formatPlatformsText({ rows, title: 'x', readyCount: 1, total: 5 })), true)
      v2Check('单平台卡：QQ 不会拼出 #qqmQQ音乐登录 这种不存在的命令', CD3.buildPlatformCardData({ list: [{ name: 'qq', label: 'QQ音乐', kind: 'account', canQr: true, loggedIn: true }] }, 'qq').commands.every((c) => !/#qqmQQ音乐登录/.test(c.example)), true)

      // ⑨b 状态卡底部"还没配的"那句：平台名单与命令**全从注册表拼**
      //     （以前是手写的「其余（酷我/Apple）」——注册表一变就成假话；且只有粘贴通道的要标"私聊发"）
      const platTips = CD3.buildPlatformsCardData({
        list: [
          { name: 'netease', label: '网易云', kind: 'credential', loggedIn: true, quality: '128k' },
          { name: 'kuwo', label: '酷我', kind: 'credential', loggedIn: false, quality: '128k' },
          { name: 'kugou', label: '酷狗', kind: 'credential', loggedIn: false, quality: '128k' },
          { name: 'apple', label: 'Apple Music', kind: 'apple', configured: false, quality: '256k' },
          { name: 'youtube', label: 'YouTube', kind: 'credential', optional: true, loggedIn: false, quality: '128k' },
        ],
      }).tips.join(' | ')
      v2Check('状态卡："还没配的"按注册表拼（酷狗→扫码命令、酷我/Apple→私聊粘贴）',
        /酷我 私聊 #qqm酷我ck/.test(platTips) && /酷狗 扫码 #qqm酷狗登录/.test(platTips) && /Apple Music 私聊 #qqmamck/.test(platTips), true)
      // ⚠️ 这条断言的意思变了：从前是"没通道的（YouTube）别进'还没配的'（等于教人白配）"，
      //    现在 YouTube 有 cookies 通道了 —— 但它是**可选**的（卡的是代理不是凭据），
      //    所以仍然不该被催着配。判据从"有没有通道"变成"是不是可选的"（API 的 optional）
      v2Check('状态卡：可选凭据的平台（YouTube/B站）不进"还没配的"（它们不配也能用）', /YouTube (私聊|扫码|见)/.test(platTips), false)

      // ⑩ Karin WebUI：凭据段按平台独立（能粘贴的才有输入框），且**绝不落盘**
      const ckIds = P.cookiePlatforms().filter((x) => !x.own && !x.hidden).map((x) => x.id).sort()
      const schemaCkIds = unlockedSchemas
        .map((s) => String(s.field || ''))
        .filter((f) => /^platforms\.[^.]+\.ck$/.test(f))
        .map((f) => f.split('.')[1])
        .sort()
      v2Check('Karin WebUI：只有能粘贴凭据的平台页签才有凭据输入框', schemaCkIds.join(','), ckIds.join(','))
      v2Check('Karin WebUI：每个凭据框旁边都有"清除"开关', ckIds.every((id) => unlockedSchemas.some((s) => s.field === `platforms.${id}.ckClear`)), true)
      v2Check('Karin WebUI：凭据默认值是空串/关（不是 undefined）', [getConfigData().platforms.netease.ck, getConfigData().platforms.netease.ckClear, getConfigData().platforms.kuwo.ck].join('|'), '|false|')
      v2Check('Karin WebUI：能扫码的页签里写了扫码命令', P.qrPlatforms().filter((x) => !x.own).every((x) => unlockedSchemas.some((s) => s.component === 'Divider' && String(s.label || '').includes(`#qqm${P.platformShort(x.id)}登录`))), true)
      v2Check('Karin WebUI：能粘贴的页签里写了粘贴命令且注明"私聊"', P.cookiePlatforms().filter((x) => !x.own).every((x) => unlockedSchemas.some((s) => s.component === 'Divider' && String(s.label || '').includes(`#qqm${P.platformShort(x.id)}ck`) && /私聊/.test(String(s.label)))), true)
      // B站 与 YouTube 都不是匿名了（有凭据通道）→ 这条只对真·匿名的两家成立
      v2Check('Karin WebUI：真·匿名页签里写清"不用配凭据"', ['migu', 'jiosaavn'].every((id) => unlockedSchemas.some((s) => s.component === 'Divider' && String(s.label || '').includes('不用配凭据'))), true)
      v2Check('Karin WebUI：B站 页签里既有扫码命令也有粘贴命令（与 #qqmB站登录/#qqmB站ck 同一份事实）', ['#qqmB站登录', '#qqmB站ck'].every((cmd) => unlockedSchemas.some((s) => s.component === 'Divider' && String(s.label || '').includes(cmd))), true)
      v2Check('Karin WebUI：YouTube 页签里给出粘贴命令（以前写的是"不用配凭据"）', unlockedSchemas.some((s) => s.component === 'Divider' && String(s.label || '').includes('#qqmytck')), true)
      v2Check('Karin WebUI：YouTube 页签里没有任何"扫码"命令（它没有扫码通道）', unlockedSchemas.some((s) => s.component === 'Divider' && String(s.label || '').includes('#qqmyt登录')), false)
      // "卡的是代理不是凭据"这件事必须能在页签上看见（光看"免登录 128k"看不出来）
      v2Check('Karin WebUI：YouTube 页签里点出"必须配 YOUTUBE_PROXY"（代理才是硬前提）', unlockedSchemas.some((s) => s.component === 'Divider' && /YouTube/.test(String(s.label || '')) && /YOUTUBE_PROXY/.test(String(s.label || ''))), true)
      // ── 页签瘦身（2026-09-24，用户反馈"Karin WebUI 显得太杂乱"）──────────────────
      //    以前同一段"从哪拿"在**凭据提示行**和**粘贴框的说明**里各写一遍，
      //    加上三行长的开关说明，一个页签能堆到 700+ 字。这里的阈值是防回归的：
      //    再加文案时先想想"这句是不是已经在别处说过了"。
      {
        const tabRows = (p) => {
          const i = unlockedSchemas.findIndex((s) => s.component === 'SOFT_GROUP_BEGIN' && s.label === p.label)
          if (i < 0) return []
          const rest = unlockedSchemas.slice(i + 1)
          const end = rest.findIndex((s) => s.component === 'SOFT_GROUP_BEGIN')
          return end < 0 ? rest : rest.slice(0, end)
        }
        const others = P.VISIBLE_PLATFORMS.filter((p) => !p.own)
        v2Check(
          'Karin WebUI：页签里的"从哪拿"只出现一次（以前在提示行与粘贴框里各写一遍 = 看着杂乱的主因）',
          others.every((p) => {
            const ck = P.platformCookieOf(p.id)
            if (!ck?.where) return true
            const text = tabRows(p).map((r) => `${r.label || ''} ${r.bottomHelpMessage || ''}`).join(' ')
            return text.split(ck.where).length - 1 === 1
          }),
          true
        )
        v2Check(
          'Karin WebUI：粘贴框的说明里不再复述命令（命令归上面那行"凭据："）',
          others.every((p) => {
            const ck = P.platformCookieOf(p.id)
            if (!ck) return true
            const row = tabRows(p).find((r) => r.field === `platforms.${p.id}.ck`)
            return row && !String(row.bottomHelpMessage || '').includes(ck.command)
          }),
          true
        )
        const sizes = others.map((p) => {
          const text = tabRows(p).map((r) => `${r.label || ''} ${r.bottomHelpMessage || ''}`).join(' ')
          return { label: p.label, rows: tabRows(p).length, len: text.length }
        })
        v2Check(
          'Karin WebUI：每个平台页签 ≤ 9 行、说明文字 ≤ 500 字（一眼能看完；现在最长 489）',
          sizes.every((s) => s.rows <= 9 && s.len <= 500),
          true
        )
        // 粘贴框的占位提示以前**所有平台都写网易云的** `MUSIC_U=xxx; __csrf=yyy` ——
        // B站 / 酷狗 / 汽水 / YouTube 页签里那个例子是错的（Karin WebUI 截图里一眼就看得出来）
      v2Check(
        'Karin WebUI：粘贴框的占位提示是这家自己的字段（不再是所有平台都写着 MUSIC_U）',
          others.every((p) => {
            const ck = P.platformCookieOf(p.id)
            if (!ck) return true
            const row = tabRows(p).find((r) => r.field === `platforms.${p.id}.ck`)
            const ph = String(row?.componentProps?.placeholder || '')
            if (!ph) return false
            const first = String(ck.keys || '').split(/[/、,，\s]+/).filter(Boolean)[0] || ''
            if (!first) return true
            // file 型（Apple）现在给的是"只贴 media-user-token 值"的例子（整份 Netscape 文件也认）
            if (ck.file) return ph.includes(first) || /Netscape/.test(ph)
            // 通配型字段名（Hm_Iuvt_*）比前缀，其余要求字段名原样出现在占位里
            return first.endsWith('*') ? ph.startsWith(first.slice(0, -1)) : ph.includes(first)
          }),
          true
        )
      }
      // ── 扫码轮询的节奏（2026-09-25：汽水上游限流把一次成功扫码拖成失败）──────
      //    用户日志：status=scanned 之后上游一路回 error_code=7 访问太频繁 ——
      //    我们 3s 一次的轮询把自己打限流，最后报"登录失败"。
      //    API 侧已改成退避并把节奏写在 retryAfterMs 里，
      //    插件这几条断言钉的是"客户端确实照它走"。
      {
        const loginSrc = fs.readFileSync(path.join(pluginRoot, 'apps', 'login.ts'), 'utf8')
        v2Check('扫码轮询：间隔读 API 的 retryAfterMs（节奏由 API 一处定）', /waitMs = clampPollMs\(d\.retryAfterMs\)/.test(loginSrc), true)
        v2Check('扫码轮询：间隔夹在 2~20s（上限跟着 API 的退避上限走）', /QR_POLL_MIN_MS = 2000/.test(loginSrc) && /QR_POLL_MAX_MS = 20000/.test(loginSrc), true)
        v2Check('扫码轮询：默认 5s 一轮（3s 会烧光上游预算，实测扫码后立刻被限流）', /const QR_POLL_MS = 5000/.test(loginSrc), true)
        v2Check('扫码轮询：用**总时长**封顶而不是固定次数（退避会把"多少次"算爆）', /QR_TOTAL_MS = 240000/.test(loginSrc) && /Date\.now\(\) < deadline/.test(loginSrc), true)
        v2Check('扫码轮询：次数上限 ≥ 总时长/最小间隔（否则计数器先于总时长收工）', Number(loginSrc.match(/QR_MAX_TRIES = (\d+)/)?.[1]) >= 300000 / 2000, true)
        v2Check('扫码轮询：上局限流轻提醒只一次（不刷屏）', /rateWarnedOnce = true/.test(loginSrc) && /if \(d\.rateLimited === true\)/.test(loginSrc), true)
        // 2026-10-03 归因修正：限流来自上游 App 自己的确认请求，不是我们轮询打出来的，
        // 所以重提醒不再劝"等 1~2 分钟"，而是让用户继续点确认 + 给粘贴凭据的兜底。
        v2Check('扫码轮询：持续限流时给第二次（更明确）提醒', /rateLimitHits \|\| 0\) >= 3/.test(loginSrc) && /rateHardWarned/.test(loginSrc) && /上游在忙/.test(loginSrc) && /实在等不来再私聊粘贴凭据/.test(loginSrc), true)
        v2Check('扫码轮询：超时提示让人直接重发，并给粘贴凭据兜底', /直接重发即可/.test(loginSrc) && /也可以直接粘贴凭据/.test(loginSrc), true)
        v2Check('扫码轮询：不再有"固定 40 次 × 3s"的老写法（超时按它算会拖到二维码过期后）', !/QR_MAX_TRIES \* \(QR_POLL_MS/.test(loginSrc), true)
      }
      await setConfigData({ 'platforms.netease.ck': 'definitely-not-a-cookie' }, {})
      v2Check('Karin WebUI：凭据不写进配置（明文 cookie 不进 yaml）', JSON.stringify(cfgNow()).includes('definitely-not-a-cookie'), false)
      v2Check('Karin WebUI：保存后 ck/ckClear 两个界面键都不存在', [cfgNow().platforms?.netease?.ck, cfgNow().platforms?.netease?.ckClear].join('|'), '|')
    }

    {
      const src = fs.readFileSync(path.join(pluginRoot, 'apps', 'song.ts'), 'utf8')
      // ① 播放也要认「当前音源」：以前只有点歌认，用户设完音源去播放还是搜 QQ
      v2Check(
        '播放认当前音源（与点歌同口径）',
        /async playDirect\(e\)[\s\S]{0,2200}?currentSourceOf\(e, cfg\)/.test(src) && /playDirectOnPlatform\(e, cur\.p\.id, keyword, \{ viaSource: true \}\)/.test(src),
        true
      )
      // ② 歌词也吃平台前缀/当前音源
      v2Check('歌词认平台前缀与当前音源', /lyricPlat/.test(src) && /searchPlatformSongs\(key, lyricPlat\.id/.test(src), true)
      // ③ 当前音源按身份分作用域：主人写群键、成员写自己那份
      v2Check(
        '当前音源：主人设全群、成员只设自己（不会互相覆盖）',
        /function ownPrefScopeOf/.test(src) && /isMaster === true \|\| !uid \? group : `\$\{group\}:u:\$\{uid\}`/.test(src) && /prefScopesToRead/.test(src),
        true
      )
    }
    // 文本兜底（渲染失败时才看到）也要跟卡片一致：最短写法 + 提 #qqm源
    {
      const txt = HC.formatGuideText({ isMaster: true })
      v2Check('文本兜底：教最短写法（#qqm网易 关键词）而不是长写法', /#qqm网易 关键词/.test(txt) && !/#qqm网易云点歌/.test(txt), true)
      v2Check('文本兜底：提到当前音源 #qqm源', /#qqm源/.test(txt), true)
      v2Check('文本兜底：不再写"QQ 音乐本体"（多平台后不是唯一主干）', !/QQ 音乐本体/.test(txt), true)
    }
    v2Check(
      'Karin WebUI：基础区仅前置平台音质，账号和开关保留在各自页签',
      (() => {
        const basic = unlockedSchemas.slice(0, unlockedSchemas.findIndex((s) => s.component === 'SOFT_GROUP_BEGIN' && /界面与外观/.test(s.label || '')))
        const platforms = basic.filter(s => String(s.field || '').startsWith('platforms.'))
        return !platforms.some(s => s.field === 'platforms.netease.quality') ||
          platforms.some(s => !s.field.endsWith('.quality'))
      })(),
      false
    )
    v2Check(
      'Karin WebUI：老字段一个没少（重构只分组、不动字段）',
      ['apiBase', 'apiToken', 'quality', 'uiTheme', 'maxList', 'sendVocal', 'togetherEnable', 'extraSources', 'defaultPickSong'].every((f) =>
        unlockedSchemas.some((s) => s.field === f)
      ),
      true
    )
    v2Check(
      'Karin WebUI：平台页签标题带上"免登录档位"（选哪家时心里有数）',
      P.VISIBLE_PLATFORMS.filter((p) => !p.own).every((p) => unlockedSchemas.some((s) => s.component === 'Divider' && String(s.label || '').includes(`${p.label} · 免登录 ${p.quality}`))),
      true
    )
    v2Check(
      'Karin WebUI：分组用 R 插件同款写法（label + SOFT_GROUP_BEGIN）',
      unlockedSchemas.filter((s) => s.component === 'SOFT_GROUP_BEGIN').every((s) => typeof s.label === 'string' && s.label),
      true
    )

    // ── 单平台开关 ──
    setCfg({ unlockV2: true, platforms: { kuwo: { enabled: false } } })
    v2Check('平台开关：关掉酷我后它不在可用清单', V.enabledPlatforms(cfgNow()).some((p) => p.id === 'kuwo'), false)
    const quoted = []
    const offHandled = await new qqmusicSong().pickSongPlatform({
      msg: '#qqm酷我点歌 晴天',
      reply: async (t) => quoted.push(t),
    })
    v2Check('平台开关：关掉的平台点歌会明说（不是静默失败）', offHandled === true && /已被关闭/.test(quoted.join('')), true)
    v2Check('平台开关：maxList 留空时回落全局', V.platformMaxList({ maxList: 7 }, 'netease'), 7)
    v2Check('平台开关：maxList 有值时用它（上限 20）', V.platformMaxList({ maxList: 7, platforms: { netease: { maxList: 50 } } }, 'netease'), 20)

    // ── 2.0 帮助 ──
    setCfg({ unlockV2: true, platforms: {} })
    const guide = HC.buildGuideCardData({})
    v2Check('2.0 帮助：第一段是"多平台音源"且带彩条数据', guide.sections[0].title === '多平台音源' && Array.isArray(guide.sections[0].platforms), true)
    v2Check('2.0 帮助：统计里的平台数与实际一致', guide.statPlatforms, String(V.enabledPlatforms(cfgNow()).length))
    // 文本兜底跟着卡片改成了**最短写法**（`#qqm网易 关键词`），断言同步
    v2Check('2.0 帮助：文本兜底含平台命令（最短写法）', /#qqm网易 关键词/.test(HC.formatGuideText({})), true)
    v2Check('2.0 帮助：非主人看不到主人段', guide.sections.every((s) => s.title !== '主人管理'), true)
    v2Check('2.0 帮助：主人能看到主人段', HC.buildCategoryHelpCardData({ isMaster: true }, '管理').sections.some((s) => s.title === '主人管理'), true)
    v2Check('2.0 帮助：非主人看不到账号操作段', guide.sections.every((s) => s.title !== '账号操作'), true)
    v2Check('2.0 帮助：主人能看到账号操作段', HC.buildManageCardData({ isMaster: true }).sections.some((s) => s.title === '账号操作'), true)
    const manageCard = HC.buildManageCardData({ isMaster: true })
    v2Check('账号操作卡片：使用 guide 的 manage 模式', manageCard.kind === 'manage' && manageCard.title === '账号操作', true)
    v2Check(
      '账号操作卡片：含账号操作段与命令示例',
      manageCard.sections.some((s) => s.title === '账号操作' && s.items.some((i) => /#qqm收藏专辑/.test(i.example || ''))),
      true
    )
    v2Check('账号操作卡片：不渲染平台音源清单', manageCard.sources.length === 0, true)
    v2Check(
      '账号操作卡片：四套 guide 模板都支持 manage 模式',
      ['classic', 'apple', 'nebula', 'multi'].every((t) =>
        fs.readFileSync(path.join(pluginRoot, 'resources', 'themes', t, 'qqmusic-guide.html'), 'utf8').includes("data.kind")
      ),
      true
    )
    const k1 = R.guideCacheKey(guide, 'classic')
    v2Check('帮助缓存：同输入稳定命中', k1 === R.guideCacheKey(HC.buildGuideCardData({}), 'classic'), true)
    v2Check('帮助缓存：换主题就换键（别发过期图）', k1 !== R.guideCacheKey(guide, 'apple'), true)
    setCfg({ uiTheme: 'apple' })
    v2Check('帮助缓存：改配置就换键', k1 !== R.guideCacheKey(guide, 'classic'), true)
    v2Check('模板就位：两个主题都有 2.0 帮助模板', ['classic', 'apple'].every((t) => fs.existsSync(path.join(pluginRoot, 'resources', 'themes', t, 'qqmusic-guide.html'))), true)
    v2Check('模板已登记（theme.js 的 CARDS）', (await import('./dist/utils/theme.js')).CARDS.includes('qqmusic-guide'), true)

    // ── 1.x 老帮助卡也必须走缓存 ──
    // 2026-09-30「2C2G 上帮助图渲染过慢」：默认配置（没开「？？？」）走的是**老帮助卡**，
    // 而缓存以前只挂在 2.0 那条路上 —— 老卡一遍一遍现截（592×3654 CSS，本机 ~1s、2C2G 更久）。
    {
      const rsrc = fs.readFileSync(path.join(pluginRoot, 'utils', 'render.ts'), 'utf8')
      v2Check(
        '帮助缓存：renderHelpCard 也走缓存（1.x 老卡不许每次现截）',
        /export async function renderHelpCard\(e, data\) \{\s*return renderHelpCardCached\(e, data, 'qqmusic-help'\)/.test(rsrc),
        true
      )
      v2Check(
        '帮助缓存：两张帮助卡共用一套缓存',
        /export async function renderGuideCard\(e, data\) \{\s*return renderHelpCardCached\(e, data, 'qqmusic-help'\)/.test(rsrc),
        true
      )
      // 键里必须带模板指纹：`#qqm更新` 拉了新模板而进程没重启时，光看配置是发现不了的
      v2Check('帮助缓存：键里带模板指纹（改了模板不发过期图）', /templateStamp\(theme, card\)/.test(rsrc), true)
      v2Check('帮助缓存：有上限（改一次 Karin WebUI 多一个键，别无限长）', /HELP_CACHE_MAX/.test(rsrc), true)
      // 老帮助卡的数据也要算得出稳定的键：同输入同键、换身份换键
      const h1 = HC.buildHelpCardData({ isMaster: true })
      v2Check(
        '帮助缓存：1.x 帮助卡同输入稳定命中',
        R.guideCacheKey(h1, 'classic') === R.guideCacheKey(HC.buildHelpCardData({ isMaster: true }), 'classic'),
        true
      )
      v2Check(
        '帮助缓存：主人/成员两种身份不同键（别把主人的图发给成员）',
        R.guideCacheKey(h1, 'classic') !== R.guideCacheKey(HC.buildHelpCardData({}), 'classic'),
        true
      )

      // 键必须跟着**模板看得到的东西**走。这三处原来都漏在键外（手抄字段必然漏）：
      //   full        → nebula/multi 靠它决定「每段只列 8 条」，漏了就会把"全部"那张截断图发出去
      //   currentSource → nebula/multi 顶上那颗 pill 显示的就是它（按群/按人变）
      //   apiHint     → 页脚那行 API 提示
      const mkKey = (opts, extra, themeId = 'nebula') =>
        R.guideCacheKey(HC.buildGuideCardData({ isMaster: true }, { ...opts, ...extra }), themeId)
      v2Check(
        '帮助缓存：#qqm帮助 全部 与默认版不同键（nebula 的截断就靠 full）',
        mkKey({}) !== mkKey({ full: true }),
        true
      )
      v2Check(
        '帮助缓存：换「当前音源」就换键（nebula/multi 顶上那颗 pill）',
        mkKey({}, { currentSource: '当前音源：网易' }) !== mkKey({}, { currentSource: '当前音源：QQ 曲库' }),
        true
      )
      setCfg({ apiBase: 'http://127.0.0.1:3300' })
      const keyApiOn = R.guideCacheKey(HC.buildHelpCardData({ isMaster: true }), 'classic')
      setCfg({ apiBase: '' })
      v2Check(
        '帮助缓存：API 提示变了也换键（页脚那行）',
        keyApiOn !== R.guideCacheKey(HC.buildHelpCardData({ isMaster: true }), 'classic'),
        true
      )
    }

    // ── 落定方式：不许再用固定 sleep 赌（见 utils/render.js waitFrames） ──
    {
      const rsrc = fs.readFileSync(path.join(pluginRoot, 'utils', 'render.ts'), 'utf8')
      v2Check(
        '截图：落定改成等帧（rAF），不再 setTimeout 死等',
        /function waitFrames\(page, n = 2/.test(rsrc) &&
          /await waitFrames\(page\)/.test(rsrc) &&
          !/new Promise\(\(r\) => setTimeout\(r, \d+\)\)/.test(rsrc),
        true
      )
    }

    // ── 配置读写：嵌套字段 ──
    setCfg({ unlockV2: true, platforms: {} })
    await setConfigData({ 'platforms.netease.enabled': false, 'platforms.kuwo.maxList': 5, unlockV2: true }, {})
    const saved = cfgNow()
    v2Check('保存：嵌套开关落成对象', saved.platforms?.netease?.enabled, false)
    v2Check('保存：条数按数字存', Number(saved.platforms?.kuwo?.maxList), 5)
    v2Check('保存：不产生 "platforms.x.y" 这种字面量键（开关会"弹回去"的元凶）', Object.keys(saved).some((k) => k.includes('.')), false)
    await setConfigData({ 'platforms.kuwo.maxList': '' }, {})
    v2Check('保存：条数留空 → 删键（跟随全局）', cfgNow().platforms?.kuwo?.maxList, undefined)
    // 页签里的开关/条数：与老配置同一个存储路径（platforms.<平台>.enabled / maxList）
    setCfg({ unlockV2: true, platforms: {} })
    await setConfigData({ 'platforms.netease.enabled': true, 'platforms.kuwo.enabled': false, 'platforms.bilibili.maxList': 6 }, {})
    v2Check('保存：页签里的开关落成 platforms.<平台>.enabled', [cfgNow().platforms?.netease?.enabled, cfgNow().platforms?.kuwo?.enabled].join(','), 'true,false')
    v2Check('保存：关掉的那家从可用清单里消失', V.enabledPlatforms(cfgNow()).some((p) => p.id === 'kuwo'), false)
    v2Check('保存：页签里的条数生效', V.platformMaxList(cfgNow(), 'bilibili'), 6)
    await setConfigData({ evil: 1, 'evil.key': 1 }, {})
    v2Check('保存：非白名单字段不落盘', cfgNow().evil, undefined)

    // ── Karin WebUI 真实组件树 / 保存载荷 ──
    setCfg({ unlockV2: true, platforms: {} })
    const currentSchemas = buildSchemas()
    const fieldSchema = (field) => {
      const index = currentSchemas.findIndex((item) => item.field === field)
      return { schema: currentSchemas[index], key: schemaUiKey(currentSchemas[index], index) }
    }
    const fakeComponents = {
      input: {
        string: (key, options) => ({ componentType: 'input', key, ...options }),
        password: (key, options) => ({ componentType: 'input', key, ...options }),
        number: (key, options) => ({ componentType: 'input', key, ...options }),
      },
      switch: {
        create: (key, options) => ({ componentType: 'switch', key, ...options }),
      },
      select: {
        create: (key, options) => ({ componentType: 'select', key, ...options }),
        createItem: (key, options) => ({ componentType: 'select-item', key, ...options }),
      },
      divider: {
        create: (key, options) => ({ componentType: 'divider', key, ...options }),
      },
      accordion: {
        create: (key, options) => ({ componentType: 'accordion', key, ...options }),
        createItem: (key, options) => ({ componentType: 'accordion-item', key, ...options }),
      },
    }
    const webTree = await WC.buildKarinComponents(fakeComponents, currentSchemas, getConfigData())
    v2Check('Karin WebUI：根节点使用标准 accordion', webTree[0]?.componentType, 'accordion')
    v2Check('Karin WebUI：配置组全部是 accordion-item', webTree[0]?.children.every((item) => item.componentType === 'accordion-item'), true)
    v2Check(
      'Karin WebUI：表单控件放在 accordion-item.children，不直接塞进 accordion',
      webTree[0]?.children.every((item) => Array.isArray(item.children) && item.children.every((child) => child.componentType !== 'accordion-item')),
      true
    )
    const uiComponentKeys = webTree[0].children.flatMap((item) => item.children.map((child) => child.key))
    v2Check('Karin WebUI：组件 key 不含点号（避免 React Hook Form 拆成嵌套路径）', uiComponentKeys.every((key) => !String(key).includes('.')), true)
    v2Check('Karin WebUI：主人账号 publicAccount 已暴露', currentSchemas.some((item) => item.field === 'publicAccount'), true)
    const appleCkKey = fieldSchema('platforms.apple.ck').key
    const appleCk = webTree[0].children.flatMap((item) => item.children).find((child) => child.key === appleCkKey)
    v2Check('Karin WebUI：多行凭据框 height 是纯数字（不能拼成 h-160pxpx）', appleCk?.height, '160')

    // 与 Karin 1.18 前端 getComponentResult 的输出同形：顶层 key 下是分组数组。
    const webPayload = {
      'qqmusic-settings': [
        {
          [fieldSchema('apiBase').key]: 'https://web.example.com',
          [fieldSchema('unlockV2').key]: true,
          [fieldSchema('publicAccount').key]: '10001',
        },
        {
          [fieldSchema('platforms.netease.enabled').key]: false,
          [fieldSchema('platforms.kuwo.maxList').key]: 7,
        },
      ],
    }
    await setConfigData(webPayload, {})
    const webSaved = cfgNow()
    v2Check('Karin 保存载荷：分组数组能还原顶层字段', [webSaved.apiBase, webSaved.publicAccount].join('|'), 'https://web.example.com|10001')
    v2Check('Karin 保存载荷：平台字段映射回真实嵌套路径', [webSaved.platforms?.netease?.enabled, webSaved.platforms?.kuwo?.maxList].join('|'), 'false|7')
    v2Check('Karin 保存载荷：不残留 UI 组件 key', Object.keys(webSaved).some((key) => key.startsWith('qqmusic-')), false)
  } catch (err) {
    allPassed = false
    v2Bad++
    console.log(`❌ 2.0 抽查异常: ${err.message}`)
  } finally {
    restoreCfg()
  }
}

// ──────────── 自带字体（裸 Linux 渲染兜底）────────────────────────────────
//
// 起因（2026-09-25）：卡片是**宿主机 Chromium** 渲染的，精简 Linux 容器常常一个中文字体
// 都没有 —— 表现是中文变方块、或笔画残缺，浏览器还不报错。
// 这里钉四件事（少任何一条都会在裸机上悄悄变方块）：
//   ① 四套主题的**正文字体栈**都带 `QQM CJK`（自带字体）
//   ② 四套主题的**等宽字体栈**也带它 —— 等宽元素里同样有中文（`#qqm点歌` 这种）
//   ③ 自带字体的 @font-face 与文件在位（含 OFL 许可）
//   ④ 卡片（模板 + 卡数据）里**不许有自带字体画不出来的字** —— 判据不是"猜 emoji 码位"，
//      而是复算 build-fonts.py 的覆盖集（声明的 unicode 区间 ∪ GBK 全集）：清单里没有的
//      字，裸机就是方块。图标一律用内联 SVG 或共享矢量图标（.ic-*），
//      纯文本兜底用 `● ○ 注意：` 这类**一定画得出来**的字（emoji 也不进兜底文本）
console.log('\n=== 自带字体覆盖 ===\n')
let fontOk = 0
let fontBad = 0
function fontCheck(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    fontOk++
    console.log(`✅ ${name}`)
  } else {
    fontBad++
    allPassed = false
    console.log(`❌ ${name} → 期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)
  }
}
{
  const fontsDir = path.join(pluginRoot, 'resources/fonts')
  const fontCss = fs.readFileSync(path.join(fontsDir, 'qqm-cjk.css'), 'utf8')
  fontCheck(
    '自带字体文件齐（Regular/Medium/Bold + OFL 许可）',
    ['QQM-CJK-Regular.woff2', 'QQM-CJK-Medium.woff2', 'QQM-CJK-Bold.woff2', 'LICENSE-NotoSansSC.txt'].filter((f) =>
      fs.existsSync(path.join(fontsDir, f))
    ).length,
    4
  )
  fontCheck(
    '三个字重都有 @font-face（400 / 500-600 / 700 —— 少一个就会拿合成粗体，笔画发糊）',
    [400, '500 600', 700].every((w) => new RegExp(`font-weight:\\s*${w}`).test(fontCss)),
    true
  )
  fontCheck('字体名固定为 "QQM CJK"（栈里、@font-face 里必须是同一个）', (fontCss.match(/font-family:\s*"QQM CJK"/g) || []).length, 3)

  const THEMES = ['classic', 'apple', 'nebula', 'multi']
  const noCssComment = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')
  // classic 的样式**内联在 11 个模板里**（每张卡是独立文档，各自都要能兜底）；其余三套共用 _base.css
  const classicDir = path.join(pluginRoot, 'resources/themes/classic')
  const classicTpls = fs
    .readdirSync(classicDir)
    .filter((f) => f.endsWith('.html'))
    .map((f) => [f, fs.readFileSync(path.join(classicDir, f), 'utf8')])
  const baseCss = ['apple', 'nebula', 'multi'].map((t) => [
    `${t}/_base.css`,
    fs.readFileSync(path.join(pluginRoot, 'resources/themes', t, '_base.css'), 'utf8'),
  ])
  // ⚠️ 模板是**页面**：渲染器会把产物写到 <yunzai>/temp/html/<插件>/<主题>/ 下，所以模板里引
  //    资源必须写成 `resources/...`（这种写法会被改写成绝对 file:// URL）。写成 `../../fonts/...`
  //    是按**页面**位置解析的 → 落到 temp/html/fonts/ 下，那儿没有这个文件。
  //    2026-09-25 实测过这个坑：classic 11 个模板原本全是 `../../fonts/`，@import 全 404、
  //    document.fonts 里一个 QQM CJK 都没有 —— 字体随包发了却根本没接到卡上。
  //    （CSS 文件里反过来要用 `../..`：CSS 自己是按绝对 URL 加载的，见下面三套主题。）
  const CLASSIC_FONT_IMPORT = /@import\s+url\((['"])resources\/fonts\/qqm-cjk\.css\1\)/
  fontCheck(
    `classic：${classicTpls.length} 个模板**逐个**引了自带字体，且用的是渲染器认得的写法（resources/fonts/...）`,
    classicTpls.filter(([, s]) => !CLASSIC_FONT_IMPORT.test(s)).map(([f]) => f).join(','),
    ''
  )
  fontCheck('classic：每个模板的正文栈都带 QQM CJK', classicTpls.filter(([, s]) => !/"QQM CJK"/.test(s)).map(([f]) => f).join(','), '')
  const fontVarOf = (s) => noCssComment(s).match(/--font\s*:[^;}]*/g) || []
  // CSS 里的 @import 是**按 CSS 自己的位置**解析的，所以判据可以更硬：把每条本地 @import
  // 解析一遍，确认那个文件真在（路径写错 = 字体/图标静默失效，浏览器只报一个 404）
  const localImports = (s) =>
    (s.match(/@import\s+url\(([^)]*)\)/g) || [])
      .map((d) => d.replace(/.*url\(\s*(["']?)([^"')]+)\1\s*\).*/, '$2'))
      .filter((u) => !/^(https?:|data:)/.test(u))
  for (const [unit, css] of baseCss) {
    const baseDir = path.resolve(pluginRoot, 'resources/themes', path.dirname(unit))
    const dead = localImports(css).filter((u) => !fs.existsSync(path.resolve(baseDir, u)))
    fontCheck(`${unit}：@import 的路径都落在真实文件上（写错＝字体/图标静默失效）`, dead.join(','), '')
    fontCheck(`${unit}：引了自带字体（@import .../fonts/qqm-cjk.css）`, /fonts\/qqm-cjk\.css/.test(css), true)
    fontCheck(`${unit}：正文字体栈带 QQM CJK`, /"QQM CJK"/.test(css), true)
    // 正文兜底的**实际机制**是 --font 这个变量（模板里是 font-family: var(--font)）
    fontCheck(`${unit}：--font 变量里带 QQM CJK（正文兜底就靠它）`, /"QQM CJK"/.test(fontVarOf(css)[0] || ''), true)
  }
  // 等宽栈：判据是"一条声明里出现 monospace（`ui-monospace` 也算，它是个字体名）就必须出现
  // QQM CJK" —— 别拿 `/monospace(?!, "QQM CJK")/` 去数：`ui-monospace` 会被它误伤。
  // 两种写法都要认：模板里的内联 `font-family: ...` 和三套主题 _base.css 里的 `--mono: ...`
  const monoOf = (s) => (noCssComment(s).match(/(?:font-family|--mono)\s*:[^;}]*/g) || []).filter((d) => /monospace/.test(d))
  // apple 的等宽栈是**写在模板里**的（_base.css 里没有 --mono），所以模板也要逐个扫
  const allTpls = THEMES.flatMap((t) => {
    const dir = path.join(pluginRoot, 'resources/themes', t)
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.html'))
      .map((f) => [t, `${t}/${f}`, fs.readFileSync(path.join(dir, f), 'utf8')])
  })
  const monoAll = [...allTpls, ...baseCss.map(([u, s]) => [u.split('/')[0], u, s])].flatMap(([t, u, s]) =>
    monoOf(s).map((d) => [t, u, d])
  )
  fontCheck('等宽字体栈确实存在（别让下面那条空转）', new Set(monoAll.map(([t]) => t)).size, 4)
  fontCheck(
    '每条等宽字体栈都带 QQM CJK（等宽元素里的中文同样要兜底）',
    monoAll.filter(([, , d]) => !/"QQM CJK"/.test(d)).map(([, u, d]) => `${u}: ${d}`).join(' | '),
    ''
  )
  // ── 覆盖集：字体是照 build-fonts.py 的清单切的，所以"清单里没有的字 = 画不出来" ──
  // （清单 = 声明的 unicode 区间 ∪ GBK 全集。它比字体**实际** cmap 宽 462 个生僻空格/箭头，
  //   但对"别把 emoji 混进卡片"这个目的足够，而且纯 Node 就能算，不用解析 woff2。）
  const fontPy = fs.readFileSync(path.join(pluginRoot, 'scripts/build-fonts.py'), 'utf8')
  const uniRanges = [...fontPy.matchAll(/U\+([0-9A-Fa-f]{4,6})-([0-9A-Fa-f]{4,6})/g)].map((m) => [parseInt(m[1], 16), parseInt(m[2], 16)])
  fontCheck('build-fonts.py 的 unicodes 清单读到了（下面几条判据全靠它）', uniRanges.length >= 10, true)
  const gbk = new Set()
  {
    const dec = new TextDecoder('gbk', { fatal: false })
    for (let b1 = 0x81; b1 <= 0xff; b1++) {
      for (let b2 = 0x40; b2 <= 0xff; b2++) {
        const s = dec.decode(new Uint8Array([b1, b2]))
        if (s.length === 1 && s !== '\uFFFD') gbk.add(s.codePointAt(0))
      }
    }
  }
  fontCheck('GBK 全集能在 Node 里复算（TextDecoder 要有 gbk 解码器）', gbk.size > 20000, true)
  const covered = (cp) =>
    cp === 9 ||
    cp === 10 ||
    cp === 13 ||
    (cp >= 0x20 && cp <= 0x7e) ||
    uniRanges.some(([a, b]) => cp >= a && cp <= b) ||
    gbk.has(cp)
  // 注释里可以写 emoji 讲历史，**渲染出来的文字**不行
  const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '')
  const uncoverable = (text) => {
    const bad = new Map()
    for (const ch of text) {
      const cp = ch.codePointAt(0)
      if (!covered(cp)) bad.set(ch, (bad.get(ch) || 0) + 1)
    }
    return [...bad].map(([c, n]) => `U+${c.codePointAt(0).toString(16).toUpperCase()}x${n}`)
  }
  const badTemplates = []
  for (const [, unit, src] of allTpls) {
    const bad = uncoverable(stripComments(src))
    if (bad.length) badTemplates.push(`${unit}[${bad.join(' ')}]`)
  }
  fontCheck('四套主题的模板里没有画不出的字（图标一律走 SVG / .ic-*）', badTemplates.join(','), '')
  const badSrc = ['utils/card-data.ts', 'utils/help-card.ts']
    .map((f) => [f, uncoverable(stripComments(fs.readFileSync(path.join(pluginRoot, f), 'utf8')))])
    .filter(([, bad]) => bad.length)
    .map(([f, bad]) => `${f}[${bad.join(' ')}]`)
  fontCheck('卡片数据源里也没有画不出的字（card-data / help-card）', badSrc.join(','), '')
  // 上面两条是源码级（换成常量拼接就绕得过去）—— 这里把卡数据**真建出来**再扫一遍
  {
    const CD = await import('./dist/utils/card-data.js')
    const platList = [
      { name: 'netease', label: '网易云', kind: 'credential', canQr: true, loggedIn: true, quality: '128k' },
      { name: 'kuwo', label: '酷我', kind: 'credential', loggedIn: false, quality: '128k', unreliable: '上游偶尔抽风' },
      { name: 'apple', label: 'Apple Music', kind: 'apple', configured: false, quality: '256k' },
      { name: 'migu', label: '咪咕', kind: 'anonymous', quality: '128k' },
    ]
    const built = JSON.stringify([
      CD.buildPlatformsCardData({ list: platList }).rows,
      CD.buildPlatformsCardData({ list: platList }).tips,
      CD.buildPlatformCardData({ list: platList }, 'kuwo').tips,
    ])
    fontCheck('平台卡/状态卡**建出来的数据**里也没有画不出的字', uncoverable(built).join(','), '')
  }
}

// ──────────── 2.0 重构收口（账号口径 / 配置缓存 / 列表卡 / 渲染复用）────────────
//
// 这一段钉的是「抄了多份 → 分叉」和「每次现算 → 拖慢整机」这两类问题：
//   · 主人账号的回落链原本三处各一份，Karin WebUI 那份漏了 lastLoginUin（设置卡说已生效、Karin WebUI 说没启用）
//   · getConfig 每次同步读+解析**两份** yaml（实测 ~4.2ms），一条命令里会被叫好几次
//   · 列表卡的「动态 import + 渲染 → 文本兜底」在 6 个命令里各抄一遍
//   · 渲染每张卡都 launch/close 一个 Chromium（实测单张 ~3.3s → 复用后 ~1.65s）
console.log('\n=== 2.0 重构收口 ===\n')
let refactorOk = 0
let refactorBad = 0
function refactorCheck(name, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) {
    refactorOk++
    console.log(`✅ ${name}`)
  } else {
    refactorBad++
    allPassed = false
    console.log(`❌ ${name} → 期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`)
  }
}

{
  // ── 主人账号：回落链只此一份（别在别处再写 cfg.publicAccount || ...）──
  const { publicAccountOf, resolvePublicAccount, isAutoPublicAccount } = await import('./dist/utils/account.js')
  refactorCheck('账号：没填也没登录过 → 空', resolvePublicAccount({}), '')
  refactorCheck('账号：手填优先于任何回落值', resolvePublicAccount({ publicAccount: '12345', lastLoginUin: '888' }), '12345')
  refactorCheck('账号：手填带空格 → trim', publicAccountOf({ publicAccount: '  12345  ' }), '12345')
  refactorCheck('账号：没手填 → 回落登录会话键', resolvePublicAccount({ lastLoginUserKey: 'k_u1' }), 'k_u1')
  refactorCheck('账号：会话键优先于备注 uin', resolvePublicAccount({ lastLoginUserKey: 'k_u1', lastLoginUin: '888' }), 'k_u1')
  refactorCheck('账号：只剩备注 uin（老配置）也能回落', resolvePublicAccount({ lastLoginUin: '888' }), '888')
  refactorCheck('账号：手填 = 不是自动', isAutoPublicAccount({ publicAccount: '1' }), false)
  refactorCheck('账号：没手填但有回落 = 自动（设置卡要标注）', isAutoPublicAccount({ lastLoginUin: '888' }), true)
  refactorCheck('账号：彻底没有 = 也不是自动', isAutoPublicAccount({}), false)
  // 历史死别名：yaml 与 Karin WebUI schema 里从来没有过，删了就得焊死（否则又长出第二个口径）
  // 正则**拼字符串**是为了别让这段检查命中自己（本文件里也会出现那个字面量）
  const deadAlias = new RegExp('\\.' + 'public' + '_account\\b')
  const aliasHits = collectJsFiles(pluginRoot).filter((f) => deadAlias.test(fs.readFileSync(f, 'utf8')))
  refactorCheck('账号：全仓没有 public_account 死别名', aliasHits.length, 0)

  // ── 列表卡：6 个命令共用一个出口，且卡片模块必须**惰性**（别把 Puppeteer 拽进启动）──
  const commonSrc = fs.readFileSync(path.join(pluginRoot, 'utils/common.ts'), 'utf8')
  const { replyListCardOrText } = await import('./dist/utils/common.js')
  refactorCheck('列表卡：统一出口已导出', typeof replyListCardOrText, 'function')
  refactorCheck(
    '列表卡：common.js 不静态引卡片模块（Puppeteer 不在启动时加载）',
    /^\s*import[\s\S]*?from\s*'\.\/(card-data|render)\.js'/m.test(commonSrc),
    false
  )
  refactorCheck('列表卡：出口内部用动态 import 卡片模块', /await import\('\.\/card-data\.js'\)/.test(commonSrc), true)
  const listSites = ['apps/chart.ts', 'apps/explore.ts', 'apps/song.ts'].map((f) =>
    (fs.readFileSync(path.join(pluginRoot, f), 'utf8').match(/replyListCardOrText\(/g) || []).length
  )
  refactorCheck('列表卡：排行/新歌/歌手/专辑/歌单/点歌全走统一出口', listSites.join(','), '2,3,1')

  // ── 渲染：共用浏览器 + 不再等 networkidle0 ──
  const renderSrc = fs.readFileSync(path.join(pluginRoot, 'utils/render.ts'), 'utf8')
  refactorCheck('渲染：不再是每张卡 launch 一个浏览器（单例 + 空闲回收）', /sharedBrowser/.test(renderSrc), true)
  refactorCheck('渲染：浏览器空闲/退出都会收（不留孤儿 Chromium）', /process\.once\('exit'/.test(renderSrc), true)
  refactorCheck("渲染：goto 用 waitUntil: 'load'（模板里没有任何 script，后面仍等 fonts.ready）", /waitUntil:\s*'load'/.test(renderSrc), true)
  refactorCheck("渲染：代码里不再回退到 networkidle0（注释里那句「别改回去」不算）", /waitUntil:\s*['"]networkidle0['"]/.test(renderSrc), false)
  refactorCheck('渲染：每张图都显式关 page（page?.close?.() 这种可选调用也算）', /page\??\.close\??\.?\(\)/.test(renderSrc), true)
  refactorCheck('渲染：新增 closeDirectBrowser 出口', /export\s+async\s+function\s+closeDirectBrowser/.test(renderSrc), true)
  refactorCheck(
    '渲染：预览脚本收尾关浏览器（否则进程挂着不退）',
    /closeDirectBrowser\(\)/.test(fs.readFileSync(path.join(pluginRoot, 'scripts/preview-cards.mjs'), 'utf8')),
    true
  )
  // ── 图片格式：默认 jpeg（实测同一张卡 4.98s/9.75MB → 0.56s/1.44MB）──
  {
    const R = await import('./dist/utils/render.js')
    refactorCheck('图片格式：默认 jpeg（别再默认回 PNG 的大图）', R.DEFAULT_IMAGE_FORMAT, 'jpeg')
    refactorCheck(
      '图片格式：配置没写 / 写错 → 都回 jpeg；显式 png 才走 png',
      [R.imageFormatOf({}), R.imageFormatOf({ imageFormat: 'PNG' }), R.imageFormatOf({ imageFormat: 'webp' })].join(','),
      'jpeg,png,jpeg'
    )
    refactorCheck('图片格式：screenshotDirect 支持 format/quality 两个入参', /format = 'png', quality = IMAGE_QUALITY/.test(renderSrc), true)
    refactorCheck('图片格式：截图时按格式给 type（jpeg 才带 quality）', /type === 'jpeg' \? \{ quality:/.test(renderSrc), true)
    refactorCheck('图片格式：落地那份调试副本的**扩展名跟着格式走**（JPEG 不许写成 .png）', /\.\$\{format === 'png' \? 'png' : 'jpg'\}/.test(renderSrc), true)
    refactorCheck('图片格式：预览/展示图固定 PNG（素材要看细节）', /format: 'png'/.test(fs.readFileSync(path.join(pluginRoot, 'scripts/preview-cards.mjs'), 'utf8')), true)
    refactorCheck('渲染：旧 Yunzai puppeteer 兜底已移除', /lib\/puppeteer\/puppeteer\.js|imgType: 'png'/.test(renderSrc), false)
  }

  // ── 登录态落盘：四处逐字重复收成一个函数 ──
  const loginSrc = fs.readFileSync(path.join(pluginRoot, 'apps/login.ts'), 'utf8')
  refactorCheck('登录：落盘收进 writeLoginState', /function writeLoginState/.test(loginSrc), true)
  refactorCheck('登录：登出走全清（reset）', /writeLoginState\(\{\s*reset:\s*true\s*\}\)/.test(loginSrc), true)

  // ── 配置缓存：靠**文件指纹**失效，不靠「读一次写死」──
  //  用一份临时配置验（跑完 finally 删掉），绝不碰真配置
  const fsMod = await import('node:fs')
  const { default: Config } = await import('./dist/components/Config.js')
  const scratchDef = path.join(pluginRoot, 'config/default_config/__cachetest.yaml')
  const scratchUsr = path.join(pluginRoot, 'temp/plugin-state/config/__cachetest.yaml')
  const scratchBadDef = path.join(pluginRoot, 'config/default_config/__badtest.yaml')
  const scratchBadUsr = path.join(pluginRoot, 'temp/plugin-state/config/__badtest.yaml')
  const scratchDotDef = path.join(pluginRoot, 'config/default_config/__dottest.yaml')
  const scratchDotUsr = path.join(pluginRoot, 'temp/plugin-state/config/__dottest.yaml')
  const origRead = fsMod.default.readFileSync
  const reads = []
  fsMod.default.readFileSync = function (p, ...rest) {
    if (String(p).includes('__cachetest')) reads.push(String(p))
    return origRead.call(this, p, ...rest)
  }
  try {
    fsMod.default.mkdirSync(path.dirname(scratchUsr), { recursive: true })
    fsMod.default.writeFileSync(scratchDef, 'a: 1\n', 'utf8')
    fsMod.default.writeFileSync(scratchUsr, 'b: 2\n', 'utf8')

    const first = Config.getConfig('__cachetest')
    refactorCheck('配置：默认 + 用户两份合并', [first.a, first.b].join(','), '1,2')
    const readsMiss = reads.length
    refactorCheck('配置：首次未命中确实读盘', readsMiss > 0, true)

    const second = Config.getConfig('__cachetest')
    refactorCheck('配置：命中缓存 → 一次盘都不读（提速就来自这里）', reads.length - readsMiss, 0)
    refactorCheck('配置：命中值一致', JSON.stringify(second), JSON.stringify({ a: 1, b: 2 }))

    first.a = '我改我自己'
    delete first.b
    const third = Config.getConfig('__cachetest')
    refactorCheck('配置：返回独立副本（改调用方那份不污染缓存）', [third.a, third.b].join(','), '1,2')

    const onEdit = reads.length
    fsMod.default.writeFileSync(scratchUsr, 'b: 3\nc: 4\n', 'utf8')
    const edited = Config.getConfig('__cachetest')
    refactorCheck('配置：手改 yaml → 立刻生效（指纹失效，不是读一次写死）', [edited.b, edited.c].join(','), '3,4')
    refactorCheck('配置：失效后确实重读了盘', reads.length - onEdit > 0, true)

    Config.setConfig('__cachetest', { b: '9' })
    refactorCheck('配置：setConfig 之后立刻可见', Config.getConfig('__cachetest').b, '9')

    fsMod.default.unlinkSync(scratchUsr)
    fsMod.default.writeFileSync(scratchDef, 'a: 7\n', 'utf8')
    refactorCheck('配置：默认配置被更新覆盖 → 同样失效', Config.getConfig('__cachetest').a, 7)

    fsMod.default.writeFileSync(scratchBadDef, 'fallback: true\n', 'utf8')
    fsMod.default.writeFileSync(scratchBadUsr, 'broken: [\n', 'utf8')
    refactorCheck('配置：用户 YAML 损坏时保留文件并回落默认值', Config.getConfig('__badtest').fallback, true)
    refactorCheck('配置：损坏的 YAML 不会被静默覆盖', fsMod.default.readFileSync(scratchBadUsr, 'utf8'), 'broken: [\n')

    fsMod.default.writeFileSync(scratchDotDef, 'platforms: {}\n', 'utf8')
    fsMod.default.writeFileSync(scratchDotUsr, 'platforms.netease.enabled: false\n', 'utf8')
    const dotted = Config.getConfig('__dottest')
    refactorCheck('配置：历史点号字面量键迁回嵌套对象', dotted.platforms?.netease?.enabled, false)
    refactorCheck('配置：迁移后根节点不再残留点号键', Object.keys(dotted).some((key) => key.includes('.')), false)

    const fakeKarin = path.join(pluginRoot, 'temp', '__karin-path-test')
    fsMod.default.rmSync(fakeKarin, { recursive: true, force: true })
    fsMod.default.mkdirSync(path.join(fakeKarin, 'plugins'), { recursive: true })
    fsMod.default.writeFileSync(path.join(fakeKarin, 'index.mjs'), "import('node-karin/start')\n", 'utf8')
    fsMod.default.writeFileSync(
      path.join(fakeKarin, 'package.json'),
      JSON.stringify({ type: 'module', dependencies: { 'node-karin': '^1.18.0' } }),
      'utf8'
    )
    const pathOut = execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "const p=await import('./dist/utils/path.js'); console.log(JSON.stringify({config:p.pluginConfigPath,data:p.pluginDataPath}))",
      ],
      {
        cwd: pluginRoot,
        env: { ...process.env, QQMUSIC_KARIN_PATH: fakeKarin, QQMUSIC_PLUGIN_STATE_PATH: '' },
        encoding: 'utf8',
      }
    ).trim()
    const pathInfo = JSON.parse(pathOut)
    refactorCheck('Karin 路径：用户配置在 @karinjs/<插件名>/config', pathInfo.config.endsWith(path.join('@karinjs', 'karin-plugin-qqmusic', 'config')), true)
    refactorCheck('Karin 路径：运行期数据在 @karinjs/<插件名>/data', pathInfo.data.endsWith(path.join('@karinjs', 'karin-plugin-qqmusic', 'data')), true)
    fsMod.default.rmSync(fakeKarin, { recursive: true, force: true })
  } finally {
    fsMod.default.readFileSync = origRead
    for (const f of [scratchDef, scratchUsr, scratchBadDef, scratchBadUsr, scratchDotDef, scratchDotUsr]) {
      try {
        fsMod.default.unlinkSync(f)
      } catch {}
    }
  }
}

console.log(
    `\n=== 测试结果: ${allPassed ? '全部通过 ✅' : '有失败 ❌'} ===` +
    `\n命令路由 ${routeOk} 通过 / ${routeBad} 失败` +
    `\n纯函数 ${pureOk} 通过 / ${pureBad} 失败` +
    `\n异步兼容 ${asyncOk} 通过 / ${asyncBad} 失败` +
    `\n重构收口 ${refactorOk} 通过 / ${refactorBad} 失败` +
    `\n2.0（平台 + ？？？）${v2Ok} 通过 / ${v2Bad} 失败` +
    `\n自带字体覆盖 ${fontOk} 通过 / ${fontBad} 失败`
)
process.exit(allPassed ? 0 : 1)
