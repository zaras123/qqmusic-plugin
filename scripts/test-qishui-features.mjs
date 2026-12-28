/**
 * 汽水扩展功能离线测试（本地 HTTP fixture 模拟 API，不发外网请求、不写真实配置）
 * 运行：QQMUSIC_YUNZAI_PATH=<stub-yunzai路径> node scripts/test-qishui-features.mjs
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const load = (f) => import(pathToFileURL(path.join(root, f)).href)
global.logger = global.logger || { info() {}, warn() {}, error() {}, debug() {} }

// 自建极简 Yunzai 基类 stub：避免在 Miao-Yunzai(TS) 或纯目录安装自检时因 lib/plugins/plugin.js 加载失败而误回滚。
// 必须在动态 load() 任何项目模块之前设置环境变量（utils/path.js 首次加载时读取）。
const baseStubRoot = path.join(root, 'temp', '.qs-test-yunzai-stub')
fs.mkdirSync(path.join(baseStubRoot, 'lib', 'plugins'), { recursive: true })
fs.writeFileSync(path.join(baseStubRoot, 'lib', 'plugins', 'plugin.js'), 'export default class Plugin { constructor(o = {}) { Object.assign(this, o) } }\n')
process.env.QQMUSIC_YUNZAI_PATH = baseStubRoot

const { default: Config } = await load('dist/components/Config.js')
const cfg = {
  enable: true,
  unlockV2: true,
  enableResolve: true,
  resolveLinks: true,
  resolveExternal: true,
  renderListCard: false,
  forceMasterAccount: true, // 故意开启「一律走主人账号」，验证汽水个人曲库接口按本人 asUser 取槽位
  publicAccount: 'owner_q',
  maxList: 10,
  tempDir: path.join(root, 'temp', 'qishui-test-tmp'),
  apiBase: '',
  apiToken: 'test-token',
}
fs.mkdirSync(cfg.tempDir, { recursive: true })
Config.getConfig = () => cfg

const { detectExternalRef, isExternalMusicMessage, resolveExternalRef } = await load('dist/utils/external-resolve.js')
const { platformFeatures } = await load('dist/utils/platform-features.js')
const { setSession, pickSession } = await load('dist/utils/session.js')
const { qqmusicResolve } = await load('dist/apps/resolve.js')
const { qqmusicLogin } = await load('dist/apps/login.js')

let pass = 0
const check = (name, cond) => {
  assert.ok(cond, name)
  pass += 1
  console.log(`PASS ${name}`)
}

const calls = []
const track1 = { id: '7649216965722589222', songmid: 'qs_7649216965722589222', name: '如愿', artists: '王菲', album: '如愿', cover: 'https://img.test/c.jpg', duration: 250000 }
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1')
  let raw = ''
  for await (const chunk of req) raw += chunk.toString('utf8')
  const body = raw ? JSON.parse(raw) : {}
  const params = { ...Object.fromEntries(u.searchParams), ...body }
  calls.push({ method: req.method, path: u.pathname, params, headerUser: req.headers['x-qqmusic-user'] || '' })
  res.setHeader('Content-Type', 'application/json')
  const ok = (data) => res.end(JSON.stringify({ result: 100, data }))

  if (u.pathname === '/qishui/resolve') {
    if (String(params.url || '').includes('playlist')) return ok({ type: 'playlist', id: '7096700219496368135' })
    return ok({ type: 'track', id: track1.id, songmid: track1.songmid, track: track1 })
  }
  if (u.pathname === '/qishui/playlist') {
    return ok({ playlist: { id: '7096700219496368135', title: '摇滚精选', trackCount: 2, cover: '' }, tracks: [track1, { ...track1, id: '111', songmid: 'qs_111', name: '第二首' }], hasMore: false })
  }
  if (u.pathname === '/qishui/like' && req.method === 'POST') {
    return ok({ ids: [String(params.id)], liked: params.liked })
  }
  if (u.pathname === '/music-platform') {
    const action = params.action
    if (action === 'playlists') return ok({ source: 'qishui', kind: 'playlist', items: [{ id: '7096700219496368135', name: '摇滚精选', content: '2首' }] })
    if (action === 'playlist') return ok({ source: 'qishui', kind: 'songs', songs: [{ ...track1, source: 'qishui' }] })
    if (action === 'favorites') return ok({ source: 'qishui', kind: 'songs', songs: [{ ...track1, songName: '我的喜欢曲', source: 'qishui' }] })
    if (action === 'recent') return ok({ source: 'qishui', kind: 'songs', songs: [{ ...track1, songName: '最近播放曲', source: 'qishui' }] })
    return { result: 400 }
  }
  if (u.pathname === '/qishui/car/login/qrcode') {
    const png1x1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    return ok({ token: 'car_session_abc123', qrcode: `data:image/png;base64,${png1x1}`, expireAt: Math.floor(Date.now() / 1000) + 300 })
  }
  if (u.pathname === '/qishui/car/login/status') {
    if (params.token !== 'car_session_abc123') return ok({ status: 'expired', loggedIn: false, failed: true })
    const n = (req._count = 1)
    // 第一次 new，之后直接成功（避免测试里睡多轮）
    globalThis.__qsPollCount = (globalThis.__qsPollCount || 0) + 1
    if (globalThis.__qsPollCount === 1) return ok({ status: 'new', loggedIn: false, retryAfterMs: 2000 })
    return ok({ status: 'success', loggedIn: true, scopeText: '你自己这份（只对你生效）', account: { loggedIn: true, nick: '小测试', isVip: true } })
  }
  res.statusCode = 400
  res.end(JSON.stringify({ result: 400, errMsg: 'unexpected path ' + u.pathname }))
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
cfg.apiBase = `http://127.0.0.1:${server.address().port}`

const replies = []
const makeEvent = (msg, { isMaster = true, userId = 'caller_u' } = {}) => ({
  msg,
  user_id: userId,
  group_id: 'group_q',
  isMaster,
  reply: async (m) => { replies.push(m); return true },
})

try {
  // 1) 链接识别
  const shortRef = detectExternalRef('7.94 复制打开汽水音乐 https://qishui.douyin.com/s/iXH1pkhK/ 快来听')
  check('汽水短链文案识别为 qishui 链接', shortRef?.platform === 'qishui' && shortRef.kind === 'link')
  const trRef = detectExternalRef('https://music.douyin.com/qishui/share/track?track_id=7649216965722589222&x=1')
  check('长链 track_id 直接识别 kind=track', trRef?.kind === 'track' && trRef.id === '7649216965722589222')
  const plRef = detectExternalRef('https://www.qishui.com/share/playlist?playlist_id=7096700219496368135')
  check('歌单链接识别 kind=playlist', plRef?.kind === 'playlist' && plRef.id === '7096700219496368135')
  check('普通抖音视频链接不误判为汽水', detectExternalRef('https://www.douyin.com/video/7123456789') === null)
  check('汽水链接被 isExternalMusicMessage 接受（自动解析）', isExternalMusicMessage('https://qishui.douyin.com/s/iXH1pkhK/'))

  // 2) 外链解析结果映射
  const trRes = await resolveExternalRef(shortRef, { userKey: 'caller_u' })
  check('汽水单曲解析返回 qs_ songmid 与完整元数据（时长秒/毫秒一致）',
    trRes.kind === 'track' && trRes.songs[0]?.songmid === track1.songmid && trRes.songs[0]?.songName === '如愿' &&
    trRes.songs[0]?.interval === 250 && trRes.songs[0]?.duration === 250000 && trRes.songs[0]?.external === true)

  const plRes = await resolveExternalRef(plRef, { userKey: 'caller_u' })
  check('汽水歌单链接解析出 2 首 qs_ 曲目', plRes.kind === 'playlist' && plRes.songs.length === 2 && plRes.title === '摇滚精选' && plRes.songs.every((s) => s.songmid.startsWith('qs_')))

  // 3) apps/resolve.js 对「kind 为 playlist（ref 初值为 link）」正确处理为歌单会话
  const rInst = new qqmusicResolve()
  const ePl = makeEvent('分享文案 https://qishui.douyin.com/s/playlistShare/')
  const handled = await rInst.handle(ePl, ePl.msg, cfg)
  const sPl = (await pickSession('group_q', 'caller_u')).session
  check('歌单短链进入列表会话（type=playlist，qs_ 曲目），提示 #qqm听序号',
    handled === true && sPl?.type === 'playlist' && sPl.data[0]?.songmid?.startsWith('qs_') && replies.some((r) => String(r).includes('#qqm听序号')))
  replies.length = 0

  // 4) platformFeatures 汽水浏览
  let presented = null
  // 模拟真实 presentList：除了展示，还会 setSession 保存当前曲目列表供「喜欢 序号」「#qqm听N」引用
  const present = async (args) => {
    presented = args.list
    await setSession('group_q', { keyword: args.keyword || args.title, data: args.list, user_id: 'caller_u' })
    return true
  }
  await platformFeatures(makeEvent('#qqm汽水帮助'), cfg, present)
  check('汽水帮助输出车机登录与个人曲库说明', String(replies.at(-1)).includes('汽水车机登录') && String(replies.at(-1)).includes('分享'))
  await platformFeatures(makeEvent('#qqm汽水歌单 摇滚'), cfg, present)
  check('搜汽水歌单走 /music-platform 且返回列表', String(replies.at(-1)).includes('摇滚精选'))
  await platformFeatures(makeEvent('#qqm汽水歌单详情 7096700219496368135'), cfg, present)
  check('汽水歌单详情曲目带 qs_ 前缀与 qishui 来源', presented?.[0]?.songmid?.startsWith('qs_') && presented[0].source === 'qishui')
  replies.length = 0
  const beforeBad = calls.length
  await platformFeatures(makeEvent('#qqm汽水MV 测试'), cfg, present)
  check('不支持的汽水 MV 给出提示且不打 API', String(replies.at(-1)).includes('暂不支持') && calls.length === beforeBad)

  // 5) 个人曲库（我的喜欢 / 最近播放）：验证不被「一律走主人账号」顶掉
  await platformFeatures(makeEvent('#qqm汽水喜欢'), cfg, present)
  check('不带参数的「汽水喜欢」= 查看我的喜欢', presented?.[0]?.songName === '我的喜欢曲')
  await platformFeatures(makeEvent('#qqm汽水最近播放'), cfg, present)
  check('最近播放走 action=recent 且按本人 userKey 读取（不被 publicAccount 覆盖）',
    presented?.[0]?.songName === '最近播放曲' && calls.at(-1).params.userKey === 'caller_u')

  // 6) 喜欢 / 取消喜欢写操作
  await platformFeatures(makeEvent('#qqm汽水喜欢 1'), cfg, present) // 序号 1 来自上一步列表（qs_...）
  let likeCall = calls.filter((c) => c.path === '/qishui/like').at(-1)
  check('喜欢序号 1 解析为对应 qs_ 曲目并调 POST /qishui/like liked=true',
    likeCall?.method === 'POST' && likeCall.params.id === track1.id && (likeCall.params.liked === true || likeCall.params.liked === 'true'))
  await platformFeatures(makeEvent('#qqm汽水取消喜欢 https://qishui.douyin.com/s/iXH1pkhK/'), cfg, present)
  likeCall = calls.filter((c) => c.path === '/qishui/like').at(-1)
  check('取消喜欢支持传分享链接（先解析再取消 liked=false）', (likeCall.params.liked === false || likeCall.params.liked === 'false'))
  const beforeNonMaster = calls.filter((c) => c.path === '/qishui/like').length
  replies.length = 0
  await platformFeatures(makeEvent('#qqm汽水喜欢 1', { isMaster: false }), cfg, present)
  check('非主人喜欢/取消喜欢被拒且不发写请求', String(replies.at(-1)).includes('仅限主人') && calls.filter((c) => c.path === '/qishui/like').length === beforeNonMaster)

  // 7) 扫码规则与车机扫码完整轮询
  const loginInst = new qqmusicLogin()
  const carRule = loginInst.rule.find((r) => r.fnc === 'qishuiCarQrLogin')
  check('登录类挂载了 qishuiCarQrLogin 规则且限主人', Boolean(carRule) && carRule.permission === 'master' && carRule.reg.test('#qqm汽水车机登录') && carRule.reg.test('#qqm汽水音乐车机扫码登陆'))
  const normalQrRule = loginInst.rule.find((r) => r.fnc === 'platformQrLogin')
  check('原有 #qqm汽水登录 不会与车机扫码重复命中', normalQrRule.reg.test('#qqm汽水登录') && !normalQrRule.reg.test('#qqm汽水车机登录'))

  globalThis.__qsPollCount = 0
  replies.length = 0
  const eCar = makeEvent('#qqm汽水车机登录', { isMaster: true, userId: 'owner_qq' })
  await loginInst.qishuiCarQrLogin(eCar)
  const carQREnd = replies.at(-1)
  check('车机扫码完整流程成功回执含昵称/会员状态与无损取流说明',
    String(carQREnd).includes('汽水车机授权成功') && String(carQREnd).includes('小测试') && String(carQREnd).includes('无损'))
  check('车机扫码取码与轮询都打的是 /qishui/car/login/* 接口',
    calls.some((c) => c.path === '/qishui/car/login/qrcode') && calls.some((c) => c.path === '/qishui/car/login/status' && c.params.token === 'car_session_abc123'))

  console.log(`\nPASS: ${pass} 项汽水插件扩展检查全部通过`)
} finally {
  server.close()
  server.closeAllConnections?.()
  try { fs.rmSync(cfg.tempDir, { recursive: true, force: true }) } catch {}
  try { fs.rmSync(baseStubRoot, { recursive: true, force: true }) } catch {}
}
// node-karin 的兼容层会保留与业务无关的长生命周期句柄，沿用本仓库其它测试的做法显式退出。
process.exit(0)
