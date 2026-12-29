<p align="center">
  <a href="https://nonebot.dev">
    <img src="https://nonebot.dev/logo.png" width="120" alt="NoneBot">
  </a>
</p>

<h1 align="center">nonebot-plugin-qqmusic</h1>

<p align="center">✨ 多音源点歌 · 歌词 · MV · 本机曲库 ✨</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/zaras123/qqmusic-plugin.svg" alt="license"></a>
  <a href="https://pypi.org/project/nonebot-plugin-qqmusic/"><img src="https://img.shields.io/pypi/v/nonebot-plugin-qqmusic.svg" alt="pypi"></a>
  <img src="https://img.shields.io/badge/python-3.10+-blue.svg" alt="python">
  <img src="https://img.shields.io/badge/nonebot-2.5.0-blue.svg" alt="nonebot">
</p>

> [!TIP]
> **🎁 惊喜彩蛋｜记得打开「？？？」！**
>
> 前往 NoneBot 的 `.env` / `.env.prod`，在 `QQMUSIC` 配置项里加入 `"unlockV2": true`，保存后重启机器人。惊喜留给你自己发现。

> [!CAUTION]
> **AI 辅助开发声明**
>
> **本插件部分代码由 AI 辅助完成。** 可能存在尚未发现的逻辑缺陷、兼容性或安全问题，请在理解并审查代码后部署，不要将未经验证的代码直接用于生产或商业项目。发现问题欢迎通过 Issue 反馈或提交修复。
>
> 本项目仅供技术学习与交流，请遵守相关法律法规和平台用户协议，勿用于侵犯他人权益的用途。

## 使用方式

通用：

- 发送 `#qqm帮助` 查看帮助入口，`#qqm帮助 全部` 查看完整命令清单
- 发送 `#qqm点歌 晴天` 搜索，再发送 `#qqm听1` 播放；`#qqm播放 晴天` 可直接播放第一首
- 发送 `#qqm歌词1`、`#qqm试听1`、`#qqm海报1`、`#qqmMV` 查看歌词、试听副歌、生成海报或播放 MV
- 发送音乐分享卡片或 QQ 音乐链接自动解析播放

OneBot V11：

- 通过 NapCat / Lagrange / LLOneBot 等实现接入 NoneBot，支持语音、文件、视频发送与原生 QQ 音乐卡
- 完整命令、AI 翻唱、MCP 工具与本机曲库 WebUI 见下文

## API 与用户群

**插件开源，配套的 `qqmusic-api-enhanced` 后端 API 不开源。** 使用前请加入 [QQ 用户群](https://qm.qq.com/q/GKxEVvF8Ua)，申请 **API 地址和 Token**。群内提供使用反馈与更新通知。

拿到 API 地址与 Token 后，按「配置项」填写 `QQMUSIC_API_BASE` 与 `QQMUSIC_API_TOKEN`，不要把 Token 发到聊天或截图里。

## 配置项

配置方式：直接在 NoneBot 全局配置文件（`.env` 或 `.env.prod`）中添加以下配置项即可，完整示例见 [nonebot.env.example](nonebot.env.example)。

### qqmusic_api_base

- 类型：`str | None`
- 默认值：`None`
- 说明：`qqmusic-api-enhanced` 后端的最终地址，不要填写会重定向的地址。

### qqmusic_api_token

- 类型：`str | None`
- 默认值：`None`
- 说明：后端鉴权 Token。配置后由宿主环境统一管理，聊天内 `#qqm api` 和 WebUI 设置页都不会覆盖它；不要发到群里。也可用环境变量 `QQMUSIC_API_TOKEN`。

### qqmusic_data_dir

- 类型：`Path | None`
- 默认值：`None`（使用 `nonebot-plugin-localstore` 提供的插件数据目录）
- 说明：插件数据目录，保存设置覆盖、KV（音源偏好、统计、订阅、定时任务）、曲库任务与临时媒体文件；默认由 `nonebot-plugin-localstore` 管理，仅需在迁移或自定义路径时手动填写。

### qqmusic_web_enabled

- 类型：`bool`
- 默认值：`False`
- 说明：是否启动本机曲库 WebUI，只监听 `127.0.0.1`。

### qqmusic_web_port

- 类型：`int`
- 默认值：`37892`
- 说明：本机曲库 WebUI 端口，`0` 表示由系统分配可用端口。

### qqmusic_web_password

- 类型：`str`
- 默认值：`""`
- 说明：WebUI 独立访问密码，启用时至少 24 个字符且不能与 API Token 相同。登录用户名为 `admin`，使用 HTTP Basic 认证。

### qqmusic_ai_endpoint

- 类型：`str`
- 默认值：`""`
- 说明：可选的 Chat Completions 完整地址（例如 `https://api.example.com/v1/chat/completions`）。远程地址必须使用 HTTPS，仅允许本机 HTTP。留空时不启用内置规划器，仍可通过 `register_planner` 注册自己的规划器。

### qqmusic_ai_model

- 类型：`str`
- 默认值：`""`
- 说明：`#qqmAI` 与语义任务使用的模型名。与 `qqmusic_ai_endpoint` 同时填写才会启用内置规划器。

### qqmusic_ai_key

- 类型：`str`
- 默认值：`""`
- 说明：上述模型服务的 Bearer 密钥；只发给模型服务，不会发给音乐 API。

### qqmusic

- 类型：`dict`
- 默认值：`{}`
- 说明：插件功能配置字典，键名与 [defaults.json](nonebot_plugin_qqmusic/defaults.json) 一致，覆盖对应默认值。常用项如下：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `unlockV2` | `false` | 对应「？？？」开关，解锁多平台音源与更多界面 |
| `enabledSources` | `[]` | 开启多平台后启用的音源，如 `netease`、`kugou`、`bilibili`、`subsonic` |
| `primaryProvider` | `""` | 全局主音源，如 `qq`、`netease`、`kugou`、`subsonic`；留空兼容旧偏好 |
| `renderListCard` | `true` | 是否生成图片卡；失败自动回退文本 |
| `cardOutputMode` | `false` | 卡片输出方式：`false` 静态图片；`"video"` / `"mp4"` 渲染为 MP4 视频（旧值 `"motion"` / `true` 自动按视频处理）。管理员可发送 `#qqm界面 静态`、`#qqm界面 视频`（或 `#qqm界面 卡片 MP4`），也可在 WebUI「插件设置」中选择；`#qqm设置` 查看当前值。视频歌词卡片包含循环唱片/磁带动画（黑胶、CD 盒开合持续转盘、磁带）、1:1 实时同步的进度条与播放时间、QRC 逐字高亮、情绪标签（歌词行标题左侧五柱标签）、情绪色进度条与全曲副歌段高亮带、外语歌小字翻译，并混流整首原曲音频（整首上限 600 秒）；默认使用「浏览器预烘焙精灵 + FFmpeg 合成」快速引擎（失败自动回退浏览器逐帧渲染）；需要 `renderEngine: "html"`、Chromium 与支持 libx264/aac 的 FFmpeg，失败回退静态图；该设置只影响歌词播放器卡，其他卡片（点歌列表、解析卡、状态卡等）始终为静态图片 |
| `renderEngine` | `"html"` | `html` 使用与 Yunzai/Karin 同源的主题模板，`pillow` 使用本地简化绘图 |
| `uiTheme` / `uiDark` | `"classic"` / `"浅色"` | 卡片主题 `classic` / `apple` / `nebula` / `multi` 与明暗 |
| `sendVocal` / `uploadFile` | `true` / `true` | 语音与文件投递开关 |
| `sendNativeCard` | `false` | OneBot V11 原生 QQ 音乐卡 |
| `localLibrary` | `true` | 本地曲库搜索与点歌 |
| `defaultPickSong` | `false` | 接管不加前缀的「点歌」「#点歌」 |
| `enableResolve` | `true` | 自动解析音乐分享卡片与链接 |
| `mcpEnable` | `false` | 启用 MCP 工具与 `#qqmAI` 语义任务，超级用户也可用 `#qqmMCP 开启` |
| `mcpAllowPlay` | `true` | 允许 MCP 发送歌曲、试听与 MV；关闭后仍可查询 |
| `aiSingEnabled` | `false` | 开启 `#qqm翻唱` 与 MCP 演唱工具 |
| `aiSingAdminOnly` | `true` | AI 翻唱仅超级用户可用 |
| `aiSingProvider` | `"rvc"` | `rvc` / `gateway` / `mimo` / `speech`，详见 [AI 翻唱文档](docs/ai-sing.md) |
| `aiSingModel` / `aiSingVoice` / `aiSingBase` / `aiSingKey` | `""` | 演唱服务模型、音色、地址与密钥 |
| `aiSingRvcRoot` / `aiSingPython` / `aiSingIndex` | `""` | 本地 RVC 根目录、Python 路径与可选索引 |
| `aiSingStart` / `aiSingSeconds` / `aiSingCooldown` | `0` / `60` / `60` | 截取起点、时长与用户冷却（秒） |

> 超级用户（扫码登录、管理与写操作、MCP 开关、平台任务等）需在配置文件中如下配置:
>
> ```dotenv
> SUPERUSERS=["your qq id"]
> ```

## 视频渲染环境变量

歌词视频快速引擎支持以下可选环境变量（不设置则使用默认值）：

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `QQM_VIDEO_FPS` | `20` | 输出帧率（10–30）。设为 `15` 可减少 25% 帧数与渲染耗时，但画面帧率降低；手机档位见 `QQM_VIDEO_PROFILE`。 |
| `QQM_VIDEO_PROFILE` | `auto` | 视频渲染档位：`auto` / `quality`（20fps / veryfast / crf20）/ `balanced`（16fps / superfast / crf20）/ `fast`（15fps / ultrafast / crf22）/ `eco`（12fps / ultrafast / crf22）；`fast`/`eco` 用 ultrafast（编码耗时约为 superfast 的 1/5，PSNR 50dB，体积 +12%）。`auto` 在 ≤2 核或 ≤2GB 可用内存时自动 `eco`；Android 手机 4 大核及以上默认 `fast`，2 大核（SD7xx 等）或读不到拓扑时默认 `eco`；普通 PC 为 `quality`；单项可用 `QQM_VIDEO_FPS/PRESET/CRF` 覆盖。 |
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
| `QQM_VIDEO_SCALE` | 自动（手机 `0.7`~`0.75` / PC `1`） | 输出分辨率缩放（0.5–1）：Android 手机自动按多重信号识别（电池/内核/CPU 型号/存储，不依赖 `/system/build.prop`），默认 2 大核 0.7、≥4 大核 0.75，PC 默认 1；手机与低配机在预烘焙后会跑一次 10/40 帧斜率探针，按实测吞吐自动降档（0.7→0.6→0.5，富余时升回 1）以把整首耗时压进 2 分钟，无需手动配置；显式设置数值则关闭自适应探针。 |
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

1. 使用 **NoneBot 2.5.x**、**Python 3.10+**（建议 3.12）与 **nonebot-adapter-onebot**，按对应 OneBot V11 实现登录机器人账号。
2. 使用 [nb-cli](https://nb-cli.nonebot.dev/) 安装（推荐）：

   ```bash
   nb plugin install nonebot-plugin-qqmusic
   ```

   或使用 pip 安装：

   ```bash
   pip install nonebot-plugin-qqmusic
   ```

   也可以直接从 GitHub 安装开发版：

   ```bash
   pip install "git+https://github.com/zaras123/nonebot-plugin-qqmusic.git"
   ```

   安装后确认 NoneBot 的 `.env` 中已加载插件（`PLUGINS=["nonebot_plugin_qqmusic"]` 或由 nb-cli 自动写入），重启机器人。
3. 卡片主题需要 Playwright：执行 `python -m playwright install chromium`（已有系统 Chrome/Edge 时通常无需下载）。缺少浏览器时不会报错，会回退到 Pillow 简化卡片或文本。
4. 语音、文件与试听需要宿主机安装 FFmpeg（含 `ffprobe`）并加入 `PATH`；普通文字与图片卡渲染不需要 FFmpeg。
5. 填写 API 地址与 Token，重启后由超级用户发送 `#qqm测试`，再用 `#qqm点歌 晴天`、`#qqm听1` 验证搜索与投递。

## 常用命令

| 功能 | 示例 |
| --- | --- |
| 点歌、播放、选曲 | `#qqm点歌 晴天`、`#qqm听1`、`#qqm播放 晴天` |
| 歌词、试听、海报 | `#qqm歌词1`、`#qqm试听1`、`#qqm海报1` |
| 热搜、发现 | `#qqm热搜`、`#qqm排行`、`#qqm新歌`、`#qqm推荐`、`#qqm电台`、`#qqm日推`、`#qqm收藏` |
| 歌手 / 专辑 / 歌单 / 评论 | `#qqm歌手 周杰伦`、`#qqm专辑 叶惠美`、`#qqm歌单 华语`、`#qqm评论 晴天` |
| MV | `#qqmMV 搜索 周杰伦`、`#qqmMV 播放1`、`#qqmMV 下载1` |
| 多音源与主音源 | `#qqm源`、`#qqm源 网易云`、`#qqm平台`、`#qqm网易云点歌 晴天`、`#qqm网易云排行` |
| 自建音乐 | `#qqm自建 状态`、`#qqm自建 专辑 关键词`、`#qqm自建 随机`、`#qqmNavidrome点歌 关键词` |
| 分享解析 | QQ 音乐链接与分享卡片；Spotify / Apple Music 链接由 API 匹配可播放歌曲 |
| 登录与账号 | 超级用户私聊 `#qqm登录`、`#qqm登录微信`、`#qqm登录qq`、`#qqm状态`、`#qqm登录帮助` |
| 账号写操作 | `#qqm账号操作`；需要超级用户私聊，并以「确认」结尾 |
| 演出票务 | `#qqm演唱会`、`#qqm演出 北京`、`#qqm演出详情1`、`#qqm演出下一页` |
| 订阅与定时 | `#qqm订阅 歌手`、`#qqm订阅列表`、`#qqm定时 8:30 晴天`、`#qqm定时列表`（以群管理员/超级用户权限为准） |
| 听歌统计与勋章 | `#qqm听歌`、`#qqm听歌榜 本周`、`#qqm听歌状态`、`#qqm勋章` |
| 平台任务 | `#qqm刷歌帮助`、`#qqm平台任务 网易云`；仅超级用户，写操作需「确认」 |
| AI 翻唱 | `#qqm翻唱 歌名`；需在 `QQMUSIC` 中开启 `aiSingEnabled` 并配置服务 |
| AI 与 MCP | `#qqmMCP 状态`、`#qqmMCP 开启`（超级用户）、`#qqmAI 来首晴天`；详见 [MCP 文档](docs/mcp/nonebot.md) |
| 设置与日志 | `#qqm设置`、`#qqm界面 深色`、`#qqm界面 视频`（静态 / 视频）、`#qqm音质 flac`；`#qqm更新日志` 查看当前版本更新内容 |

点歌按 OneBot 实例、会话、用户隔离，个人最近列表优先，无个人列表时退回本会话最新列表。点击播放或收到文件不代表用户实际听完；本地统计只记录成功走过音频投递路径的曲目时长。多平台音源需要先打开「？？？」(`unlockV2`) 并在 `enabledSources` 中启用对应平台，实际可用性取决于后端与账号权益。

## 本地曲库 WebUI

设置 `QQMUSIC_WEB_ENABLED=true`、`QQMUSIC_WEB_PASSWORD`（至少 24 字符）并重启后，打开 `http://127.0.0.1:37892/`（用户名 `admin`，密码为上面设置的独立密码）。页面与 Yunzai / Karin 分支共用同一套 HTML/CSS/主逻辑，分为「曲库检索 / 发送任务 / 说明」，支持批量勾选歌曲、选择已连接 OneBot 的群聊并查看发送进度。右上角「插件设置」可配置 API 地址/Token、卡片输出方式、MCP 开关，以及 `defaults.json` 中全部常用插件选项（基础点歌、音源音质、卡片渲染与投递、订阅统计、账号公共播放、AI 翻唱与高级项；敏感密钥不回显）；未配置 Token 时搜索和发送会在服务端直接拒绝。

页面仅监听回环地址，校验 `Host`、`Origin`、`X-QQMusic` 请求头与 Basic 认证；带签名的音频地址只由服务端获取，不会回传给浏览器。

## AI 翻唱与 MCP

- **AI 翻唱**：默认关闭。在 `QQMUSIC` 中配置 `aiSingProvider` 对应服务并设置 `aiSingEnabled: true`，建议首次保留 `aiSingAdminOnly: true`。支持本地 RVC、翻唱网关、MiMo 歌词演唱与兼容 OpenAI 的 TTS，配置步骤见 [docs/ai-sing.md](docs/ai-sing.md)。
- **MCP**：`mcpEnable` 开启后，插件会在本机启动一个仅监听 `127.0.0.1` 的一次性业务桥，并通过官方 Python MCP SDK 启动 stdio 客户端，暴露 39 个独立工具。AI 插件可直接调用导出的 Python 接口：

  ```python
  from nonebot_plugin_qqmusic import (
      list_music_tools, call_music_tool, run_music_task, register_planner,
  )

  tools = await list_music_tools(bot, event)          # 当前会话可见工具
  result = await call_music_tool(bot, event, "qqmusic_search", {"keyword": "晴天"})
  results = await run_music_task(bot, event)          # 使用已配置/注册的规划器
  ```

  所有调用都必须传入来自 OneBot V11 的真实事件对象，发送目标与会话身份只取自该事件。详见 [docs/mcp/nonebot.md](docs/mcp/nonebot.md)。

## 适配器与投递

本分支仅支持 **OneBot V11**（`~onebot.v11`），适用于 NapCat、Lagrange、LLOneBot 等兼容实现。文本、图片卡、语音、文件、视频与原生音乐卡按 OneBot API 能力投递；音频下载或格式校验失败时会尝试降级音源、转码或在配置允许时发送文件。账号权限、文件大小、OneBot 实现差异仍会影响实际投递结果。

## 本地开发

```bash
python -m venv .venv
. .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -e ".[test,browser]"
python -m playwright install chromium   # 可选，卡片 HTML 渲染
pytest -q
```

测试使用本地模拟的 OneBot 事件、API、MCP 与媒体夹具，不会连接真实 QQ 账号或云端模型。发布前请确认 `CHANGELOG.md` 与 `pyproject.toml` 中的版本号一致。
