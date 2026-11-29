# QQ 音乐 · AstrBot

AstrBot 原生 Python 插件，提供多音源点歌、歌词、MV、分享解析、演出票务和本地图卡。插件对接已部署的 `qqmusic-api-enhanced`，**不需要 Node.js、Karin 或远程渲染服务**；卡片默认用本机 Chromium 渲染与 Yunzai/Karin 相同的 HTML 主题，缺少浏览器时自动回退 Pillow。

纯 Python 重构已完成，功能未与 Karin 版完全对齐。未迁移项见[迁移差异](#迁移差异)。

## API 与用户群

**插件开源，配套的 `qqmusic-api-enhanced` 后端 API 不开源。** 使用前请加入 [QQ 用户群](https://qm.qq.com/q/GKxEVvF8Ua)，申请 **API 地址和 Token**。群内提供使用反馈与更新通知。

申请后，在 **AstrBot 插件配置**中填写 `apiBase` 与 `apiToken`；也可以在「本地曲库点歌」页面右上角的「插件设置」中填写 API 地址和 Token。Token 是 API 访问凭据，不是 QQ 音乐账号登录凭据，请勿发到群聊、Issue 或公开截图中。

## 版本记录

见 [更新日志](CHANGELOG.md)。AstrBot 插件管理中可查看完整记录，管理员也可发送 **#qqm更新日志** 查看当前安装版本的更新内容。

## 安装

1. 用 **AstrBot 4.29.4** 和 **Python 3.12+**。将 ZIP 内的 `astrbot_plugin_qqmusic` 目录解压到 AstrBot 的 `data/plugins/`。从 Git 安装时直接使用本仓库默认分支；本仓库只放 AstrBot 插件。
2. 用 **AstrBot 正在使用的 Python 环境**安装插件的 `requirements.txt`，然后在插件管理页加载或重载。卡片主题需要 Playwright：装完依赖后再执行 `python -m playwright install chromium`（已有系统 Chrome/Edge 时可跳过下载）。没有浏览器时不会报错，只是回退到 Pillow 简化卡片。
3. 按上方「API 与用户群」说明加群申请 API 地址和 Token，在插件配置填写 `apiBase`（不重定向的最终地址）与 `apiToken`（申请到的 Token，不要发到群里）。管理员先发 `#qqm测试`，再用 `#qqm点歌 晴天`、`#qqm听1` 验证搜索和投递。
4. 试听与部分音频转换需宿主机安装 FFmpeg 并加入 PATH；普通卡片渲染不需要 FFmpeg。

### 常用配置

| 目标 | 要改什么 |
| --- | --- |
| 开启第三方音源 | 打开 `unlockV2`，并在 `enabledSources` 中加入所需来源，例如 `netease`；具体可用性取决于 API 和账号。 |
| 控制图片卡 | `renderListCard` 控制出图，`imageFormat` 选 PNG/JPEG，`uiTheme`（classic / apple / nebula / multi）和 `uiDark` 切换主题与明暗。`renderEngine=html` 使用与 Yunzai/Karin 同源的模板，`pillow` 强制本地简化绘图。绘制或图片投递失败时可降级为文本。 |
| 封面和生僻字 | HTML 主题与 Yunzai/Karin 共用 Noto Sans SC 子集和四套模板；回退 Pillow 时使用内置 `QQM-CJK-Regular.otf`。`renderCover` 只影响 Pillow 回退路径。 |
| 控制媒体投递 | `sendVocal`、`uploadFile` 分别控制语音和文件；`sendNativeCard` 只在 OneBot V11 有对应路径。 |

音源偏好、统计、订阅和定时任务存入 AstrBot 的插件 KV；媒体临时文件默认保存在插件数据目录，不写回插件源码目录。

## 本地曲库 WebUI

在 AstrBot 插件详情页打开「本地曲库点歌」视图：搜索 API 本地曲库，勾选歌曲和已连接平台的群聊，即可直接投递原文件。页面与 Yunzai / Karin 分支使用同一套 HTML/CSS/主逻辑，统一为「曲库检索 / 发送任务 / 说明」，右上角「插件设置」只配置 API 地址和 Token。未配置 Token 时搜索和发送会在服务端直接拒绝，不会请求 API 本地曲库。

## AI 自然语言调用

插件通过 AstrBot 原生 **Function Calling / 工具调用** 接入框架已配置的模型，不再单独配置一套 AI API。先在 AstrBot 为当前会话启用聊天模型，选用支持工具调用的模型与执行方式，并在工具管理/当前人格的工具范围中启用以下工具。QQ 音乐后端的 API 地址和 Token 仍按上面的说明配置。

| 工具 | 用途 |
| --- | --- |
| `qqmusic_capabilities` | 查看实际启用的音源、功能参数和操作限制，不返回凭据。 |
| `qqmusic_search` | 搜索本地曲库、QQ 音乐和已启用的其他音源，返回歌曲信息、渠道、序号与 `search_id`，不发送音频。 |
| `qqmusic_play` | 按关键词直接点歌，或根据搜索返回的 `search_id` 和序号播放；只向请求所在的当前群/私聊发送。语音、文件、音质和卡片沿用插件配置，文件仍优先原文件。 |
| `qqmusic_action` | 歌词、歌手、专辑、歌单、评论、榜单、新歌、热搜、推荐、电台、日推、收藏、演出、听歌统计、勋章、歌词海报、试听、MV，以及只读的订阅/定时列表。 |

可以对机器人说「帮我放一首周杰伦的晴天」「搜一下本地曲库的晴天，我选第二个版本」「查一下这首歌的歌词」「看看北京近期的演出」。是否触发工具由当前模型判断；没有调用时，请检查模型的工具调用能力、工具开关、人格/插件筛选，以及当前会话是否已唤醒 AI。

- 插件设置的 `aiEnable` 控制 AI 工具总开关；`aiAllowPlay` 控制 AI 的歌曲、试听与 MV 发送，关闭后仍可查询信息。二者默认开启，不改变普通指令的权限。
- 搜索引用有效期为 **10 分钟**，按平台实例、会话与用户隔离。不能使用其他用户/群的引用，也不能指定另一个群作为发送目标；搜索原渠道会保留，本地曲库仍须先配置 Token。
- 查询工具会返回实际文本给模型总结，卡片仍由插件发送；调用过程不会终止 AI 的后续回复。媒体失败或超时不会声称播放成功，也不自动重发。
- 不向模型提供 API Token、Cookie、内部音频地址或本地文件路径；**不开放**登录、账号写操作、修改配置、更新插件、修改订阅/定时任务或演出同步。这些操作仍须用原有入口和权限手动执行。
- 本地测试验证工具注册、参数解析和投递链路，不代表已逐一实测所有模型厂商或真实平台账号。

## 指令示例

| 功能 | 示例 |
| --- | --- |
| 点歌、播放、选曲 | #qqm点歌 晴天、#qqm听1、#qqm播放 晴天 |
| 歌词、试听、歌词海报 | #qqm歌词1、#qqm试听1、#qqm海报1 |
| 热搜、发现 | #qqm热搜、#qqm排行、#qqm新歌、#qqm推荐、#qqm电台、#qqm日推、#qqm收藏 |
| 歌手/专辑/歌单/评论 | #qqm歌手 周杰伦、#qqm专辑 范特西、#qqm歌单 关键词、#qqm评论 晴天 |
| MV | #qqmMV 搜索 周杰伦、#qqmMV 播放1、#qqmMV 下载1 |
| 多音源 | 配置启用后，#qqm平台、#qqm平台状态、#qqm源 网易、#qqm酷狗播放 晴天 |
| 分享解析 | QQ 音乐链接和分享卡；Spotify / Apple Music 分享由 API 匹配可播放歌曲 |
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
