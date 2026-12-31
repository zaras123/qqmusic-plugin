# QQ 音乐 · AstrBot

AstrBot 原生 Python 插件，提供多音源点歌、歌词、MV、分享解析、演出票务和本地图卡。插件对接已部署的 `qqmusic-api-enhanced`，**不需要 Node.js、Karin 或远程渲染服务**；卡片默认用本机 Chromium 渲染与 Yunzai/Karin 相同的 HTML 主题，缺少浏览器时自动回退 Pillow。

纯 Python 重构已完成，功能未与 Karin 版完全对齐。未迁移项见[迁移差异](#迁移差异)。

> [!TIP]
> **🎁 惊喜彩蛋｜记得打开「？？？」！**
>
> 前往 **AstrBot WebUI → QQ 音乐插件配置 → ？？？**，打开开关并保存。惊喜留给你自己发现。

## 版本记录

见 [更新日志](CHANGELOG.md)。AstrBot 插件管理中可查看完整记录，管理员也可发送 **#qqm更新日志** 查看当前安装版本的更新内容。

## 视频渲染环境变量

歌词视频快速引擎支持以下可选环境变量（不设置则使用默认值）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `QQM_VIDEO_FPS` | `20` | 输出帧率（10–30）。设为 `15` 可减少 25% 帧数与渲染耗时，但画面帧率降低；手机档位见 `QQM_VIDEO_PROFILE`。 |
| `QQM_VIDEO_PROFILE` | `auto` | 视频渲染档位：`auto` / `quality`（20fps / veryfast / crf20）/ `balanced`（16fps / superfast / crf20）/ `fast`（15fps / ultrafast / crf20）/ `eco`（12fps / ultrafast / crf20）；`fast`/`eco` 用 ultrafast（编码耗时约为 superfast 的 1/5，PSNR 50dB，体积 +12%）。`auto` 在 ≤2 核或 ≤2GB 可用内存时自动 `eco`；Android 手机 4 大核及以上默认 `fast`，2 大核（SD7xx 等）或读不到拓扑时默认 `eco`；普通 PC 为 `quality`；单项可用 `QQM_VIDEO_FPS/PRESET/CRF` 覆盖。 |
| `QQM_VIDEO_CHUNK_FRAMES` | 自动 | 显式指定分段编码每段帧数（60–3000）；**不设时按 worker 数均分**（每 worker 恰好 1 段、整轮并行），调小可缩短 CPU 被抢占时的重试损失，但会增加分段启动开销。 |
| `QQM_VIDEO_WORKERS` | 自动 | FFmpeg 并行分段数；显式设置时不再被可用内存自动上限压回（仍受帧数分段上限约束，内存不足时谨慎调大）。默认：硬编取 `可用核`（≤12，NVENC 每进程约 1 核），软编 `≤4 核取可用核、更大取可用核/2`（8 核=4、22 核=11）；Windows/macOS 线程预算按每 worker 1 个主执行流估算。 |
| `QQM_VIDEO_FILTER_THREADS` | 自动（手机 `1` / PC 1–4） | 每个 FFmpeg 的滤镜线程数；手机串行 overlay 链多线程只增锁开销，默认 1（实测 CPU 总耗时 −24%）。 |
| `QQM_VIDEO_X264_THREADS` | 手机 `1` / PC `2` | 每个 FFmpeg 的 libx264 编码线程数（1–16）；手机配合 2 worker × 1 线程占满大核、编码线程让给小核。 |
| `QQM_VIDEO_PRESET` | `veryfast` | libx264 preset（`ultrafast` … `placebo`），越慢通常压缩率越高。 |
| `QQM_VIDEO_CRF` | `20` | libx264 CRF（0–51），数值越小画质越高、体积/耗时越大。 |
| `QQM_VIDEO_MEM_RESERVE_MB` | `450` | 自动计算 worker 时给宿主预留的内存 MB。 |
| `QQM_VIDEO_WORKER_MEM_MB` | `800` | 自动计算 worker 时按每个 worker 估算的内存 MB。 |
| `QQM_VIDEO_CPU_RESERVE` | `1` | 给系统与临时响应预留的 CPU 核数（≤2 核时自动为 0）；渲染按「可用核 = 总核 - 预留」全核拉满。 |
| `QQM_VIDEO_CPUS` | Linux 自动 | 全核拉满 + 预留响应核：Linux 下用 taskset 按容量优先选前「可用核」个 CPU（手机优先大核再中/小核，PC 全核参与），留 1 核给临时响应；`4-7` 显式指定（要求真异构），`0`/`off` 关闭亲和；Termux toybox 自动回退十六进制 mask；Windows/macOS 靠线程预算留核。 |
| `QQM_VIDEO_NICE` | `0` | FFmpeg 调度 nice 值，默认不降优先级（电脑与手机全核全速）；需要给前台留更多响应时设 `10`，可填 0–19。 |
| `QQM_VIDEO_SCALE` | `1`（清晰度优先） | 输出分辨率缩放（0.5–1）：默认**全分辨率 1.0** 保证歌词文字清晰；手机与低配机在预烘焙后跑 10/40 帧斜率探针，仅在实测明显超预算时才按 0.9 → 0.85 下限微调（缩放用 bicubic 保文字边缘，绝不降到 0.85 以下）；显式设置数值则关闭自适应探针。 |
| `QQM_VIDEO_ANALYSIS_WAIT_MS` | `12000` | 预烘焙前等待后台音频下载与全曲高潮检测（`detectChorus`）的上限毫秒数（500–60000）；手机下载慢时不再因固定 2.5s 超时丢失进度条高潮高亮带，就绪即继续；检测无结果时自动用歌词进度兜底高亮带。 |
| `QQM_VIDEO_ANALYSIS_WAIT_MS` | `12000` | 预烘焙前等待后台音频下载与全曲高潮检测（`detectChorus`）的上限毫秒数（500–60000）；手机下载慢时不再因固定 2.5s 超时丢失进度条高潮高亮带，就绪即继续；检测无结果时自动用歌词进度兜底高亮带。 |
| `QQM_VIDEO_BG_DRIFT` | 自动 | 背景是否随播放漂移：弱手机（≤2 大核或读不到 `cpu_capacity`）自动把静底与模糊封面背景预合成一张不透明图，省掉逐帧全屏 crop + 叠加（滤镜 CPU 约 −8%，背景仍由封面模糊图驱动）；PC 与大核手机保留漂移；`0`/`1` 可显式覆盖。 |
| `QQM_VIDEO_ENCODER` | `auto` | `auto` / `libx264` / 硬件编码器（`h264_nvenc`、`h264_qsv`、`h264_amf`、`h264_videotoolbox`、`h264_vaapi`、`h264_mediacodec`），探测失败回退 libx264；Windows 下 `auto` 会主动探测 NVENC/QSV/AMF 并高并行硬编（实测 215s 整曲快约 15~25%），Linux 仅在 ≤4 核时自动硬编，Android 自动探测 MediaCodec（可用则把编码卸载到手机硬编，3600k 高码率保画质，探测失败回退 libx264）。 |
| `QQM_FAST_LEGACY` | `0` | 设为 `1` 回退旧 `st_*.png` + `geq` 快速渲染管线。 |
| `QQM_FAST_EXACT_STATE` | `0` | 设为 `1` 恢复逐 run 精确已唱/未唱透明度（画质更高、预烘焙更慢）。 |
| `QQM_FAST_ART_STEP` | `1` | 黑胶封面精灵表角度步进（度），默认 `1`（360 格）。 |
| `QQM_QRC_CACHE_TTL_MS` | `604800000` | QRC 逐字歌词落盘缓存有效期（毫秒），放系统临时目录；设为 `0` 关闭落盘。 |
| `QQM_ACOUSTIC_WORD_CONF` | `0.5` | 纯起音逐字的可信度上限（低于前端 0.55 门槛时回退整行高亮）。 |
| `QQM_CHROME_DISABLE_GPU` | 自动 | `1`/`0` 强制关闭/开启 Chromium GPU 合成（可用内存低于 3GB 时默认关闭）。 |

## 安装

1. 用 **AstrBot 4.29.4** 和 **Python 3.12+**。将 ZIP 内的 `astrbot_plugin_qqmusic` 目录解压到 AstrBot 的 `data/plugins/`。从 Git 安装时直接使用本仓库默认分支；本仓库只放 AstrBot 插件。
2. 用 **AstrBot 正在使用的 Python 环境**安装插件的 `requirements.txt`，然后在插件管理页加载或重载。卡片主题需要 Playwright：装完依赖后再执行 `python -m playwright install chromium`（已有系统 Chrome/Edge 时可跳过下载）。没有浏览器时不会报错，只是回退到 Pillow 简化卡片。
3. 在插件配置填写 `apiBase`（不重定向的最终地址）与 `apiToken`（后端启用鉴权时填写，不要发到群里）。管理员先发 `#qqm测试`，再用 `#qqm点歌 晴天`、`#qqm听1` 验证搜索和投递。
4. 试听与部分音频转换需宿主机安装 FFmpeg 并加入 PATH；普通卡片渲染不需要 FFmpeg。

### 常用配置

| 目标 | 要改什么 |
| --- | --- |
| 开启第三方音源 | 打开 `unlockV2`，并在 `enabledSources` 中加入所需来源，例如 `netease`、`spotify`；具体可用性取决于 API 和账号。 |
| 控制图片卡 | `renderListCard` 控制出图，`imageFormat` 选 PNG/JPEG，`uiTheme`（classic / apple / nebula / multi）和 `uiDark` 切换主题与明暗。`renderEngine=html` 使用与 Yunzai/Karin 同源的模板，`pillow` 强制本地简化绘图。绘制或图片投递失败时可降级为文本。 |
| 封面和生僻字 | HTML 主题与 Yunzai/Karin 共用 Noto Sans SC 子集和四套模板；回退 Pillow 时使用内置 `QQM-CJK-Regular.otf`。`renderCover` 只影响 Pillow 回退路径。 |
| 控制媒体投递 | `sendVocal`、`uploadFile` 分别控制语音和文件；`sendNativeCard` 只在 OneBot V11 有对应路径。 |

音源偏好、统计、订阅和定时任务存入 AstrBot 的插件 KV；媒体临时文件默认保存在插件数据目录，不写回插件源码目录。

## 本地曲库 WebUI

在 AstrBot 插件详情页打开「本地曲库点歌」视图：搜索 API 本地曲库，勾选歌曲和已连接平台的群聊，即可直接投递原文件。页面与 Yunzai / Karin 分支使用同一套 HTML/CSS/主逻辑，统一为「曲库检索 / 发送任务 / 说明」，右上角「插件设置」只配置 API 地址和 Token。未配置 Token 时搜索和发送会在服务端直接拒绝，不会请求 API 本地曲库。

## 命令

| 功能 | 示例 |
| --- | --- |
| 点歌、播放、选曲 | #qqm点歌 晴天、#qqm听1、#qqm播放 晴天 |
| 歌词、试听、歌词海报 | #qqm歌词1、#qqm试听1、#qqm海报1 |
| 热搜、发现 | #qqm热搜、#qqm排行、#qqm新歌、#qqm推荐、#qqm电台、#qqm日推、#qqm收藏 |
| 歌手/专辑/歌单/评论 | #qqm歌手 周杰伦、#qqm专辑 范特西、#qqm歌单 关键词、#qqm评论 晴天 |
| MV | #qqmMV 搜索 周杰伦、#qqmMV 播放1、#qqmMV 下载1 |
| 多音源 | 配置启用后，#qqm平台、#qqm平台状态、#qqm源 网易、#qqm酷狗播放 晴天、#qqmSpotify点歌 晴天 |
| 分享解析 | QQ 音乐链接和分享卡；Spotify / Apple Music 分享由 API 匹配可播放歌曲（启用 Spotify 音源且 API 配好 sidecar 时，Spotify 链接直接走 Spotify 自己的音源） |
| QQ 音乐登录 | 管理员私聊 `#qqm登录` 获取 QQ 码；`#qqm登录微信`、`#qqm登录qq`、`#qqm登录app` 走 QQ 音乐 App 通道；`#qqm状态` 查看状态 |
| 平台凭据 | #qqm登录帮助；第三方扫码或凭据仅私聊；不要在群里发送凭据 |
| 账号操作 | #qqm账号操作；写操作需要管理员私聊，并以「确认」结尾 |
| 演出/票务 | #qqm演唱会、#qqm演出 城市=北京、#qqm演出详情1、#qqm演出下一页 |
| 订阅/定时 | 群管理员 #qqm订阅 歌手、#qqm定时 20:00 晴天；#qqm订阅列表、#qqm定时列表 |
| 统计/勋章 | #qqm听歌、#qqm听歌榜 本周、#qqm听歌状态、#qqm勋章 |
| 设置/更新 | `#qqm设置`、`#qqm界面 深色`；管理员可用 `#qqm更新日志` 查看当前版本，更新和重载在 AstrBot 插件管理执行 |

点歌按 AstrBot 实例、会话、用户隔离，个人最近列表优先，无个人列表时退回本会话最新列表。点击播放或收到文件不代表用户实际听完；插件本地统计只记录成功走过音频投递路径的曲目时长。票务按用户会话单独存储，历史演出仅覆盖 API 已归档记录。

## 适配器

覆盖 AstrBot 4.29.4 的 18 个内置适配器及第三方 iCQQ。旧版插件列出的 8 个适配器（OneBot V11、QQ 官方、Telegram、钉钉、飞书、KOOK、Discord、个人微信）均在覆盖范围内。

下表描述本插件根据 [AstrBot 4.29.4 平台适配器源码](https://github.com/AstrBotDevs/AstrBot/tree/v4.29.4/astrbot/core/platform/sources) 选择的投递路径，不代表对应媒体已经在真实账号上发出。账号权限、文件大小、公网文件服务及被动回复配额仍由平台限制。

| 适配器 | 文本与图片外的媒体路线 |
| --- | --- |
| OneBot V11 (aiocqhttp) | 语音、视频、文件；仅在该适配器走原生 QQ 音乐卡 |
| QQ 官方 / QQ 官方 Webhook | 语音、视频、文件，合并回复并优先首个成功媒体 |
| Telegram、Discord、飞书、钉钉、KOOK、Mattermost、Misskey、Satori、WebChat | 按适配器发送语音、视频、文件 |
| 企业微信 / 企业微信智能机器人 | 框架有语音、视频、文件组件；主动推送能力由实例提供 |
| 个人微信 | 视频、文件；跳过语音 |
| 微信公众号 | 语音；文件/视频回退来源页面 |
| LINE | 语音和视频需要可公开访问的 AstrBot 文件服务；公网文件服务未配置时不能保证媒体投递 |
| Slack | 语音、文件；不直发 Video，MV 可转文件 |
| 第三方 iCQQ | 标准语音、视频、文件；具体由安装的适配器处理 |
| 其他第三方适配器 | 标准文本和图片；不假定支持媒体，回退来源链接 |

不把内网 API、鉴权 Token 或带签名参数的音频 URL 作为文本发到群。原生卡/媒体能否播放、扫码能否成功、定时消息能否主动发送，以实际平台、账号和 API 版本为准。

## 迁移差异

| Karin 功能 | AstrBot 当前行为 |
| --- | --- |
| QQ 群「一起听」 | **未迁移**。AstrBot 公共适配器不提供房间控制接口。 |
| 平台听歌时长上报任务 | **未迁移**。仅保留本地投递统计、官方时长与勋章只读查询。 |
| 损坏曲库文件修复 | 本地音频下载或格式校验失败时，符合条件的 QQ 曲目会尝试改用官方音源；**不会自动覆盖**后端曲库文件。 |
| 主题与 WebUI | 卡片复用 Yunzai/Karin 的 `resources/themes`（classic / apple / nebula / multi，含浅色/深色与时段底色）；本地曲库管理页三平台统一，AstrBot 侧通过原生 WebUI bridge 接入，其余插件配置仍使用 AstrBot 原生 Schema。 |

- 从 Karin 或旧 Python 移植升级：账号槽按 AstrBot 适配器实例和用户隔离，原账号槽不会被误当成当前登录；需要本人重新登录或显式配置公共播放账号。
- Python 基线来自 [wbndm 的 AstrBot 移植](https://github.com/wbndmqaq/astrbot_plugin_qqmusic)，保留其 [MIT 声明](astrbot_assets/LICENSE-WBNDM)。

## 验证与发布

已在 Python 3.12.13、AstrBot 4.29.4 上通过本地回归。安装包解压后验证了真实框架加载、重载、帮助图片和后台更新日志。适配器测试使用模拟事件验证消息组件和降级，**未逐平台验收真实账号扫码和语音、视频、文件实发**。

发版时，在 [CHANGELOG.md](CHANGELOG.md) 增加 `## vX.Y.Z` 版本标题和简要变更，并同步 [metadata.yaml](metadata.yaml) 的版本号与功能描述。运行 `python scripts/package_astrbot.py` 校验后生成安装包。

## 多音源功能接入

网易云、酷狗浏览与三音源 MV 的指令和边界见 [功能说明](docs/platform-features.md)。需同步更新配套 API。

### Spotify（账号协议音源）

- 前置：API 侧启动 `tools/spotify-dl` sidecar 并配置 `SPOTIFY_DL_URL`（见 API 仓库 `tools/spotify-dl/README.md`）；本插件在 `enabledSources` 勾选 Spotify（或把 `primaryProvider` 设为 `spotify`）。
- 绑定账号（两种任选，均长期免登：保存可复用凭据 + token 过期自动续期）：
  - 浏览器授权（推荐，支持 Google/Facebook 注册、没有密码的账号）：私聊发 `#qqmSpotify登录`（或 `#qqmSpotify扫码`）→ 机器人发授权链接与二维码；在跑 API/sidecar 的电脑浏览器打开链接自动完成；手机扫码后若页面打不开，把地址栏完整链接（含 `?code=`）发 `#qqmSpotify回调 <完整链接>` 完成。
  - 密码登录：`#qqmSpotify登录 账号 密码`（凭据只转发给本机 sidecar，不进插件存储；发送后建议撤回消息）。
  - `#qqmSpotify清ck` 撤销自己的绑定（含授权凭据）；`#qqmSpotify状态` 查看登录/Premium/档位/登录方式。
  - Premium 按账号/曲目能拿多高取多高：**24-bit FLAC 优先 → 16-bit FLAC → 320K OGG → 160K**（默认 `auto` 即最高档，响应如实报实际档位）；免费账号最高 160K OGG；`#qqmSpotify音质` 可选 auto/hires/flac/320/160/96。
- 点歌与播放：`#qqmSpotify点歌 关键词`、`#qqm源 spotify` 设为全局主音源；Spotify 分享链接在启用后直接走 Spotify 自己的音源（未启用时仍按跨平台匹配到其它音源）。
