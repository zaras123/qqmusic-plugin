# QQ 音乐 · AstrBot

AstrBot 原生 Python 插件，提供多音源点歌、歌词、MV、分享解析、演出票务和本地图卡。插件对接已部署的 `qqmusic-api-enhanced`，**不需要 Node.js、Karin 或远程渲染服务**；卡片默认用本机 Chromium 渲染与 Yunzai/Karin 相同的 HTML 主题，缺少浏览器时自动回退 Pillow。

纯 Python 重构已完成，功能未与 Karin 版完全对齐。未迁移项见[迁移差异](#迁移差异)。

## v2.1.33 更新

多平台音质档位补全与命名口径统一（2026-12-11）。B站 按大会员真人登录实测补齐 64/132/192/杜比全景声/FLAC 六档（此前仅 192 与 FLAC 两档，杜比=30250 走 `dash.dolby.audio`，FLAC 30251 按视频下发）；外平台音质名一律按各家自己的口径显示（网易云「无损」、B站「杜比全景声（要大会员）」），失败回显同样按平台名，不再出现英文档位值；汽水/咪咕/酷我的档位选项修正为 API 实际登记值。配套 API 提供 `/song/quality` 档位清单。134 项真 SDK 回归通过。

## v2.1.32 更新

登录与状态域拆分为独立模块（login_flow），入口只保留注册和命令入口；API 客户端改为实例持有（会话与配置访问器收敛到一个 ApiClient，生命周期由插件 open/close 驱动）；渲染模板与脚本按文件指纹缓存并在线程中读取。存储/配置原子写、调度并发护栏与统一回归入口保持与 main/karin 同步。126 项本地回归通过；真实账号扫码与音频实发仍未逐平台验收（见 docs/adapter-acceptance.md 清单）。

## v2.1.31 更新

修复 MCP 模型展示名与服务端原名的调用兼容，补齐调用前失败阶段和实际发送计数；兼容文本回执，协议错误不再误报成功。保留当前会话鉴权及失败不重放，不修改主题或模型配置。

本地测试通过不等于用户线上根因已确认。更新后重载，若仍无法自然语言点歌，请提供 AstrBot 版本及 `#qqmMCP 状态` 的阶段/结果码，不发送凭据。[执行模式与额外判定开销](docs/mcp/semantic-tasks.md)。

## API 与用户群

**插件开源，配套的 `qqmusic-api-enhanced` 后端 API 不开源。** 使用前请加入 [QQ 用户群](https://qm.qq.com/q/GKxEVvF8Ua)，申请 **API 地址和 Token**。群内提供使用反馈与更新通知。

申请后，在 **AstrBot 插件配置**中填写 `apiBase` 与 `apiToken`；也可以在「本地曲库点歌」页面右上角的「插件设置」中填写 API 地址和 Token。Token 是 API 访问凭据，不是 QQ 音乐账号登录凭据，请勿发到群聊、Issue 或公开截图中。

## 版本记录

见 [更新日志](CHANGELOG.md)。AstrBot 插件管理中可查看完整记录，管理员也可发送 **#qqm更新日志** 查看当前安装版本的更新内容。

## 安装

1. 用 **AstrBot 4.29.4** 和 **Python 3.12+**。将 ZIP 内的 `astrbot_plugin_qqmusic` 目录解压到 AstrBot 的 `data/plugins/`。使用本多框架仓库时选择 `astrbot` 分支，不要将云崽 `main` 或 `karin` 分支装入 AstrBot。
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

## 全局主提供商（2.1.28）

主人发送 `#qqm源 QQ音乐 / 网易云 / 酷狗 / Navidrome`（任选其一），所有群聊、私聊与 MCP 的默认搜歌、直接播放和关键词歌词检索跟随该平台。QQ/网易云/酷狗榜单同源；自建库使用专辑、随机或收藏，不伪造公共榜单。无参数查看状态；网易云需先启用多平台音源。

配置项为 `primaryProvider`；明确设置后覆盖旧的群/个人音源偏好，显式平台命令仍优先，旧的选曲引用保留原渠道。需要恢复旧偏好时使用 `#qqm源 兼容`。**需同步更新配套 API 的排行榜来源支持**，不可用时不会偷偷改回 QQ。

完整规则与后端更新方法见 [主提供商指南](docs/primary-provider.md)。

## 自建音乐服务器（Navidrome / OpenSubsonic）

启用 `subsonic` 后，支持自建库搜索、原文件播放、歌词、歌手/专辑/歌单浏览、随机与收藏查询，并有独立 MCP 工具。使用 `#qqm源 Navidrome` 切换全局默认，`#qqm自建 状态` 检查连接。服务器地址和凭据只在配套 API 环境配置，不通过聊天/MCP输入。见 [自建音乐指南](docs/self-hosted-music.md)。

## MCP 自然语言调用

- 使用官方 SDK 的标准 MCP stdio 服务，提供 **39 个独立工具**；支持当前私聊与群聊，不能指定其他群或用户。
- 默认关闭，需要独立 `mcpToken`（至少 32 字符）及本机 Python 3.12+；不影响普通点歌指令。
- 上下文仅使用一次、120 秒有效；搜索引用十分钟有效并隔离用户/会话。卡片成功不算音频投递成功。

旧的四个 AstrBot 原生 AI 工具注册已移除。添加名为 `qqmusic` 的 MCP 服务后，插件通过框架 `on_using_llm_tool` 钩子自动绑定当前真实事件；不另外配置一套模型 API。Karin / Yunzai 分支需由使用中的 AI 插件接入事件钩子。

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `mcpEnable` | `false` | 启用回环业务桥，配置后重载插件。 |
| `mcpToken` | 空 | 独立随机 Token，至少 32 字符，不能复用 `apiToken`。 |
| `mcpPort` | `37891` | 本机桥端口，多实例分别设置。 |
| `mcpAllowPlay` | `true` | 允许 MCP 发送歌曲、试听和 MV，仍受原有配置限制。 |

安装依赖、MCP JSON 配置、完整工具目录、旧 `aiEnable` / `aiAllowPlay` 迁移和排错见 [MCP 接入指南](docs/mcp/README.md)。本地夹具测试不代表真实 QQ 或模型厂商已经验收；2.1.28 起提供此功能。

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
| 平台时长与任务 | 管理员 `#qqm刷歌帮助`、`#qqm平台任务 帮助`；本人账号听歌时长与每日任务 |
| 设置/更新 | `#qqm设置`、`#qqm界面 深色`；管理员可用 `#qqm更新日志` 查看当前版本，更新和重载在 AstrBot 插件管理执行 |

点歌按 AstrBot 实例、会话、用户隔离，个人最近列表优先，无个人列表时退回本会话最新列表。点击播放或收到文件不代表用户实际听完；插件本地统计只记录成功走过音频投递路径的曲目时长。票务按用户会话单独存储，历史演出仅覆盖 API 已归档记录。

## 网易云 / 酷狗时长与每日任务

使用原生 Python 客户端，无 Node.js 依赖。仅 AstrBot **管理员**可操作，API 必须同步更新。先在个人槽登录相应平台，或使用服务端明确确认的独立绑定 Token；即使设置了公共播放账号，时长与任务也不借用它。这些账号写操作不开放给 AI 工具。

```text
#qqm刷歌 网易云 10 晴天 确认
#qqm刷歌 酷狗 10 确认
#qqm刷歌状态 网易云
#qqm刷歌统计 网易云
#qqm刷歌刷新 网易云
#qqm刷歌停止 网易云 确认
#qqm刷歌每天 网易云 周杰伦 确认
#qqm刷歌计划列表
#qqm平台任务 网易云
#qqm平台任务 网易云 自动 确认
#qqm平台任务 酷狗 每天 08:00 确认
#qqm平台任务 酷狗 关闭 确认
#qqm平台任务 酷狗 设置
#qqm平台任务 状态 酷狗
#qqm平台任务 停止 酷狗 确认
#qqm平台任务 记录
```

- 网易云可用歌名或数字歌曲编号；时长计划支持单曲、专辑或歌手。酷狗时长无需歌曲编号，既有 QQ 音乐任务同样可用。
- **后台不播放音频，平台已接收不代表已计入。** 网易云统计缺失或单位不明确时显示“无法核对”，单次任务不冒充成功，每日补齐计划会停止。
- 网易云自动任务包括双端签到、云贝签到、黑胶乐签和已达标会员成长值领取；酷狗包括概念版听歌签到和已达标日会员领取。广告、评论、分享、邀请和付费动作需在平台实际完成。
- 每日平台任务默认关闭，必须明确开启；由 API 按北京时间执行，插件不创建额外后台定时器。关闭开关不会撤回在途请求；可单独停止任务。超时、重启或重复消息不重放已成功或待核对动作。
- 不能取消平台资格、每日额度或登录有效期，也不能用增加 Token 数量代替这些条件。**真实账号时长计入和奖励发放未验收**，本机测试不作为到账证明。

完整示例：`#qqm刷歌帮助`、`#qqm平台任务 帮助`。更新后在 AstrBot 插件管理中重载即可；每日任务设置与执行记录保存在 API，插件重载不会复制一套任务。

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
| 平台听歌时长与每日任务 | **已接入原生 Python 入口**。QQ、网易云、酷狗时长与计划；网易云、酷狗自动任务仅管理员使用，执行和持久化由配套 API 负责。 |
| 损坏曲库文件修复 | 本地音频下载或格式校验失败时，符合条件的 QQ 曲目会尝试改用官方音源；**不会自动覆盖**后端曲库文件。 |
| 主题与 WebUI | 卡片复用 Yunzai/Karin 的 `resources/themes`（classic / apple / nebula / multi，含浅色/深色与时段底色）；本地曲库管理页三平台统一，AstrBot 侧通过原生 WebUI bridge 接入，其余插件配置仍使用 AstrBot 原生 Schema。 |

- 从 Karin 或旧 Python 移植升级：账号槽按 AstrBot 适配器实例和用户隔离，原账号槽不会被误当成当前登录；需要本人重新登录或显式配置公共播放账号。
- Python 基线来自 [wbndm 的 AstrBot 移植](https://github.com/wbndmqaq/astrbot_plugin_qqmusic)，保留其 [MIT 声明](astrbot_assets/LICENSE-WBNDM)。

## 开发回归

在安装 AstrBot 4.29.4 和插件依赖的 Python 3.12+ 环境中运行：

```bash
python -m unittest discover -s tests -p 'test_*.py'
python -m unittest discover -s tests -p test_render_cache.py -v
```

第二条只运行资源缓存专项测试，不启动浏览器或访问网络。HTML 模板与渲染脚本按文件指纹缓存，文件修改后立即失效；读取在线程中执行，插件关闭时释放缓存。浏览器并发上限和 Pillow 回退行为不变。

## 验证与发布

已在 Python 3.12.13、AstrBot 4.29.4 上通过本地回归。安装包解压后验证了真实框架加载、重载、帮助图片和后台更新日志。适配器测试使用模拟事件验证消息组件和降级，**未逐平台验收真实账号扫码和语音、视频、文件实发**。

发版时，在 [CHANGELOG.md](CHANGELOG.md) 增加 `## vX.Y.Z` 版本标题和简要变更，并同步 [metadata.yaml](metadata.yaml) 的版本号与功能描述。运行 `python scripts/package_astrbot.py` 校验后生成安装包。

## 框架AI自动调用修复（v2.1.29）

安装本次修复版后，主人发送 `#qqmMCP 开启`，再用 `#qqmMCP 状态` 确认已连接、工具数39；之后直接发“点歌 北京欢迎你”。无需另填MCP JSON、Token或用户/群号。状态还会显示最近模型请求已注入的工具数量与调用尝试次数；连接就绪不等于模型已经选择执行工具。模型须支持工具调用，AS AI回答须已启用。详见 [MCP 接入指南](docs/mcp/README.md)。

## 统一帮助与 AI 插件接入（v2.1.29）

`#qqm帮助` 查看总目录；`#qqm帮助 全部 2` 翻阅完整手册；`#qqmAI帮助`、`#qqm自建帮助` 等展开分类。四个主题共享帮助卡布局，主人命令按权限过滤。

AS 自动绑定当前模型请求；云崽支持对接已安装的 ChatAI / agents-plugin，Karin 支持 Chaite，均绑定当前私聊或群聊。开通命令、工具组设置、依赖和限制见 [接入说明](docs/mcp/ai-adapters.md)。
