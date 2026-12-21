<p align="center">
  <img src="https://raw.githubusercontent.com/zaras123/qqmusic-plugin/main/resources/img/logo.png" width="120" alt="QQ 音乐插件 Logo">
</p>

<h1 align="center">qqmusic-plugin</h1>

<p align="center"><strong>Yunzai / TRSS-Yunzai · 点歌 / 解析 / 本地曲库</strong></p>

<p align="center">
  <img src="https://img.shields.io/badge/License-MIT-yellow" alt="MIT">
  <img src="https://img.shields.io/github/stars/zaras123/qqmusic-plugin?style=flat&logo=github" alt="GitHub Stars">
</p>

<p align="center">
  <a href="https://github.com/zaras123/qqmusic-plugin">
    <img src="https://count.getloli.com/get/@zaras123.qqmusic-plugin?theme=rule34" alt="访问次数">
  </a>
</p>

> [!TIP]
> **🎁 惊喜彩蛋｜记得打开「？？？」！**
>
> 前往 **锅巴 → QQ 音乐插件 → ？？？**，打开开关并保存。惊喜留给你自己发现。

**卡片设置** · 在「卡片与外观」里选择「卡片播放设备」：黑胶唱片、CD 光盘、磁带，三选一。「实况照片」默认关闭，打开后需 Chromium 和支持 libx264 的 FFmpeg。生成失败会回退静态照片，聊天平台压缩后可能不保留动效。

## v2.2.3

- 将各平台音质设置移到全局音源旁，网易云可独立选择自动、标准、极高、无损或 Hi-Res，实际档位取决于账号和曲目。
- 恢复切换全局音源后的跨平台补歌，显式指定平台时仍只搜该平台。
- 选歌后优先投递语音和文件，再发送附加歌词卡；优化网易云音频下载和失败提示。
- 兼容未写入时长的流式 FLAC，保留完整解码校验，避免 QQBot 重复转码。
- 修复实况照片播放时左上角设备偶发闪烁的问题。

## v2.2.2

- 点歌列表、详情和完整歌词播放器支持黑胶唱片、CD 光盘、磁带三种样式，缺少歌曲封面时使用插件图标。
- 新增默认关闭的实况照片开关，优化长卡与动效渲染；生成失败回退静态照片，聊天平台可能不保留动效。
- 优化 QQBot 点歌按钮及消息回退。
- 支持按配置省略 qqm 命令前缀，原命令仍然可用。
- 重新整理锅巴配置分组，卡片设置集中到「卡片与外观」。

## v2.2.1

- 全局音源可切换到 B 站，支持中文简称和拼音缩写，如 #qqm源 哔哩、#qqm源 wyy、#qqm源 kg。
- 网易云、酷狗等平台独立保存音质偏好；状态卡显示登录后可选档位，不再把默认 128K 当作实际音质。实际取流以曲目与账号权益为准。
- 汽水扫码遇到限流会等待重试，确认凭据生效后才报告成功。
- 私聊 #qqm苹果登录 查看绑定指引，#qqm苹果状态 区分服务离线、未登录和订阅状态。请同步安装配套 API 热更新，并重启服务。

## v2.2.0

- 新增可选的 AI 翻唱命令 `#qqm翻唱 歌名` 和 MCP 工具 `qqmusic_sing`，默认关闭，不改变普通点歌。
- 支持本地 RVC、翻唱网关、MiMo 歌词演唱和兼容 OpenAI 的 TTS 朗读。后台受理不代表已发送，失败不回退原唱。详见[配置指南](docs/ai-sing.md)。
- 适配锅巴 Next 原生独立页面，修复侧栏入口 404。新版入口为「扩展页面 → QQ音乐管理」，保留经典锅巴入口。

## v2.1.35

MCP 点歌按实际音频回执返回 audioSent、downloaded、stage 和 code。试听与视频分开判断，适配器明确拒绝或仅收到卡片时不再判为成功。

## v2.1.31 更新

修复旧 MCP 子进程误清新连接、重复工具名假就绪和管道异常无回执；补齐失败阶段诊断，客户端显式设置单次等待并校验成功/失败结果。保留真实事件鉴权与失败不重放，主题/API/AI 预设不变。

更新后重载插件；仍需按已安装的 AI 插件使用对应专用适配，不能把连接就绪当作模型已执行。[AI 接入说明](docs/mcp/ai-adapters.md)。

## 开发验证

- `npm test`：按顺序运行基础测试及全部 `scripts/test-*.mjs` 专项测试，任一失败即停止；不要同时在同一工作树启动多套测试，旧测试会临时修改并恢复配置。
- `npm run test:reliability`：仅运行隔离临时目录中的存储并发、损坏文件、原子保存与配置回退测试，不访问真实 API。
- 完整测试需要 Node.js、FFmpeg，以及已安装 `mcp_service/requirements.txt` 的 Python 3.12+；可用 `QQMUSIC_TEST_PYTHON` 指定该解释器。脱离云崽目录测试时，用 `QQMUSIC_YUNZAI_PATH` 指向测试宿主。
- 订阅更新保证同进程内的读改写一致性，不支持多个机器人进程共用同一个存储文件。文件损坏时保留原文件并报错，不再按空列表覆盖；配置解析失败优先使用当前进程最近有效配置，冷启动才回退默认值。

## API 与用户群

**插件开源，配套的 `qqmusic-api-enhanced` 后端 API 不开源。** 使用前请加入 [QQ 用户群](https://qm.qq.com/q/GKxEVvF8Ua)，申请 **API 地址和 Token**。群内提供使用反馈与更新通知。

### v2.1.28 更新（历史）

- 标准 MCP 服务（39 个工具），支持当前群聊与私聊，保留真实事件鉴权和会话隔离。
- 主人通过 `#qqm源` 切换全局 QQ音乐 / 网易云 / 酷狗 / B站 / 汽水 / 酷我 / 咪咕 / YouTube / Apple / Navidrome(OpenSubsonic)。
- 自建库只读浏览、歌词和鉴权音频代理；请同步更新配套 API。
- 详见 [更新日志](CHANGELOG.md)、[MCP 指南](docs/mcp/README.md) 和 [自建配置](docs/self-hosted-music.md)。

## v2.1.27 更新

- 三端统一为 2.1.27；新增网易云、酷狗个人账号时长、每日计划与平台任务命令。
- 平台任务仅执行已接入的签到和已达标奖励领取；每日自动任务默认关闭，超时或重启不重放待核对动作。
- **需同步更新配套 API。** 平台已接收不等于时长计入或奖励到账，真实账号最终计入尚未验收。

## 安装

准备好对应的机器人框架、Node.js、pnpm 和 FFmpeg（`ffmpeg`、`ffprobe`）。按框架选择一种安装方式；下列命令均从对应框架的根目录执行。

### Yunzai / TRSS-Yunzai · main 分支

```bash
git clone --branch main https://github.com/zaras123/qqmusic-plugin.git plugins/qqmusic-plugin
cd plugins/qqmusic-plugin
pnpm install
```

完成后重启 Yunzai / TRSS-Yunzai。

### Karin · karin 分支

推荐使用 npm 包：

```bash
pnpm add karin-plugin-qqmusic
```

需要修改源码时，也可以使用 Git 安装：

```bash
git clone --branch karin https://github.com/zaras123/qqmusic-plugin.git plugins/karin-plugin-qqmusic
cd plugins/karin-plugin-qqmusic
pnpm install
pnpm build
```

完成后重启 Karin。npm 与 Git 安装选一种即可，避免重复加载。

[Yunzai / TRSS-Yunzai 分支](https://github.com/zaras123/qqmusic-plugin/tree/main) · [Karin 分支](https://github.com/zaras123/qqmusic-plugin/tree/karin)

## 配置与开始使用

1. 在 **锅巴（Yunzai）或 Karin WebUI** 填写申请到的 API 地址和 Token。
2. QQ 音乐账号由主人发送 `#qqm登录` 扫码登录；其他平台的凭据方式见 `#qqm登录帮助`，凭据只在私聊或配置界面填写。
3. 发送 `#qqm点歌 晴天`，再用 `#qqm听1` 播放；`#qqm播放 晴天` 可直接播放第一首。

| 框架 | 用户配置文件（相对框架根目录） |
| --- | --- |
| Yunzai / TRSS-Yunzai | `plugins/qqmusic-plugin/config/config/qqmusic.yaml` |
| Karin | `@karinjs/karin-plugin-qqmusic/config/qqmusic.yaml` |

**本地曲库**默认开启。点歌菜单同时展示本地、QQ 官方和已启用的第三方结果，按所选条目的渠道播放，不自动换成本地；`#qqm播放` 直接走所选平台的在线渠道。QQ / Spotify / Apple 分享解析仍优先本地；关闭本地曲库后不再查库。B站链接、BV / av 号及卡片交由其它插件处理，主动 B站点歌和采集不受影响。音质与可用功能以实际音源、账号权限及 API 支持为准。

### 本地曲库 WebUI 点歌

锅巴左侧会出现独立的 **QQ音乐管理** 入口（与 Mys-plugin 的「米游社管理」同一形态）：页面与 AstrBot / Karin 分支使用同一套 HTML/CSS/主逻辑，统一为「曲库检索 / 发送任务 / 说明」，支持批量勾选、适配器群选择和发送进度。页面只提交曲库 ID，带 token 的音频地址由插件服务端重新获取，不会回传浏览器。

右上角「插件设置」只配置 API 地址和 Token。未配置 Token 时搜索和发送会在服务端直接拒绝，不会请求 API 本地曲库；其余插件配置仍在锅巴原生配置页。实现方式是在运行时给锅巴菜单追加 `meta.frameSrc` 页面，并复用同一套 `library-web` 搜索/发送逻辑；标准锅巴、自定义挂载前缀都可使用，升级锅巴后重启机器人并刷新页面即可看到入口。页面地址带随机访问令牌；不带令牌直接访问会返回 403。
群列表按「适配器 · 账号」分组，支持 ICQQ / OneBotv11（NapCat、Lagrange、LLOneBot）/ QQBot / Milky / Satori 等已加载适配器；手动目标可写 `适配器:账号|群号`，例如 `onebot:10001|123456789`。


## 全局主提供商（2.1.28）

主人发送 `#qqm源 QQ音乐 / 网易云 / 酷狗 / B站 / 汽水 / 酷我 / 咪咕 / YouTube / Apple / Navidrome`（任选其一），所有群聊、私聊与 MCP 的默认搜歌、直接播放和关键词歌词检索跟随该平台。QQ/网易云/酷狗榜单同源；自建库使用专辑、随机或收藏，不伪造公共榜单。无参数查看状态；外源需先启用多平台音源。

简称：`#qqm源 b`（也可用 B站、bili）、`wyy/wy/ne` 网易云、`kg` 酷狗、`qs` 汽水、`kw` 酷我、`mg` 咪咕、`yt` YouTube、`am` Apple、`ss` 自建。支持 `#qqm切换音源 kg`。
主人用 `#qqm音质` 查看当前全局源的偏好和选项，追加档位设置（兼容模式仍改 QQ）。可单独设 `#qqm网易音质 无损`、`#qqmkg音质 320`、`#qqmb音质 192`、`#qqmQQ音质 flac`。自动档按账号和曲目取流，平台状态列候选档，实际档位以播放结果为准。

配置项为 `primaryProvider`；明确设置后覆盖旧的群/个人音源偏好，显式平台命令仍优先，旧的选曲引用保留原渠道。需要恢复旧偏好时使用 `#qqm源 兼容`。**需同步更新配套 API 的排行榜来源支持**，不可用时不会偷偷改回 QQ。

完整规则与后端更新方法见 [主提供商指南](docs/primary-provider.md)。

## 自建音乐服务器（Navidrome / OpenSubsonic）

启用 `subsonic` 后，支持自建库搜索、原文件播放、歌词、歌手/专辑/歌单浏览、随机与收藏查询，并有独立 MCP 工具。使用 `#qqm源 Navidrome` 切换全局默认，`#qqm自建 状态` 检查连接。服务器地址和凭据只在配套 API 环境配置，不通过聊天/MCP输入。见 [自建音乐指南](docs/self-hosted-music.md)。

## MCP 工具服务

- 使用官方 SDK 的标准 MCP stdio 服务，提供 **39 个独立工具**；支持当前私聊与群聊，不能指定其他群或用户。
- 默认关闭，需要独立 `mcpToken`（至少 32 字符）及本机 Python 3.12+；不影响普通点歌指令。
- 上下文仅使用一次、120 秒有效；搜索引用十分钟有效并隔离用户/会话。卡片成功不算音频投递成功。

在锅巴配置页设置 `mcpEnable`、`mcpToken`、`mcpPort`、`mcpAllowPlay`，重载/重启插件后，由现有 AI 插件的 MCP 客户端连接。桥只监听 `127.0.0.1`，不对公网开放。

**不是仅填 MCP 地址就能使用。** AI 插件必须在真实消息事件钩子内调用 `utils/mcp-bridge.js` 导出的 `mcpArguments(e, toolName, modelArguments)`，再发起标准 MCP 调用；本插件不自动安装、接管其他 AI 插件，也不让模型自己填写群号或用户身份。

完整安装、JSON 配置、39 个工具、私聊/群聊权限及排错见 [MCP 接入指南](docs/mcp/README.md)。2.1.28 起提供此功能；近期记录见 [更新日志](CHANGELOG.md)。


## 帮助卡片

支持点歌、歌词、MV、音乐链接解析、演出票务、订阅、定时和听歌统计等。发送 `#qqm帮助` 查看入口，`#qqm帮助 全部` 查看完整清单；也可以直接发送 `#qqm点歌帮助`、`#qqm平台帮助` 等分类命令。

`#qqm听歌` 查看本地点播统计，`#qqm听歌榜` 查看群排行：时长按成功发歌记录与歌曲时长估算，不代表实际收听或平台入账。`#qqm听歌状态`（或 `#qqm官方时长`）分开展示本地统计与本人 QQ 音乐平台进度；平台查询需要本人登录，只读且不回退到主人账号，失败或缺少字段时不会用本地数字填补。

### 网易云 / 酷狗时长与每日任务（主人）

需同时更新配套 API。先登录当前用户槽的网易云、酷狗账号，或使用 API 明确确认的独立绑定 Token；不会借用公共播放账号。`#qqm刷歌帮助` 和 `#qqm平台任务 帮助` 查看完整命令。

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

- 网易云时长支持歌名或数字歌曲编号，计划支持单曲、专辑和歌手。酷狗时长无需指定歌曲；后台不播放音频。
- **已接收不等于已计入**。网易云没有单位明确的统计时显示“无法核对”，单次任务不会宣称完成；每日补齐计划会停止，不无限循环提交。
- 自动任务范围：网易云双端签到、云贝签到、黑胶乐签、已达标会员成长值；酷狗概念版听歌签到、已达标日会员。广告、评论、分享、邀请和付费动作仍需在平台实际完成。
- 每日平台任务默认关闭，明确开启后由 API 按北京时间触发；关闭开关与停止在途任务是两个独立操作。重复消息、同账号多槽、超时或重启不会重放已成功或待核对动作。
- 平台资格、每日额度、登录有效期仍由平台决定，增加 Token 数量不能取消这些条件。当前通过离线与本机接口测试，**未验收真实账号时长计入或奖励发放**。

开发回归：`npm run test:listening`。

下面是当前版本的默认帮助卡片示例（含主人入口）；实际内容会随身份和配置变化。

<p align="center">
  <a href="https://raw.githubusercontent.com/zaras123/qqmusic-plugin/main/resources/img/help.png">
    <img src="https://raw.githubusercontent.com/zaras123/qqmusic-plugin/main/resources/img/help.png" width="720" alt="QQ 音乐插件帮助卡片，点击查看原图">
  </a>
</p>

## 仓库活跃度

<p align="center">
  <a href="https://github.com/zaras123/qqmusic-plugin/pulse">
    <img src="https://repobeats.axiom.co/api/embed/8ffa0d49f1cc9f86300f9903b9a98c31cd6d694c.svg" width="720" alt="Repobeats 仓库活跃度与贡献者统计" title="Repobeats analytics image">
  </a>
</p>

## AI 辅助开发声明

**本插件部分代码由 AI 辅助完成。** 可能存在尚未发现的逻辑缺陷、兼容性或安全问题，请在理解并审查代码后部署，不要将未经验证的代码直接用于生产或商业项目。发现问题欢迎通过 Issue 反馈或提交修复。

本项目仅供技术学习与交流，请遵守相关法律法规和平台用户协议，勿用于侵犯他人权益的用途。

## License

MIT

## 统一帮助与 AI 插件接入（v2.1.29）

`#qqm帮助` 查看总目录；`#qqm帮助 全部 2` 翻阅完整手册；`#qqmAI帮助`、`#qqm自建帮助` 等展开分类。四个主题共享帮助卡布局，主人命令按权限过滤。

AS 自动绑定当前模型请求；云崽支持对接已安装的 ChatAI / agents-plugin，Karin 支持 Chaite，均绑定当前私聊或群聊。开通命令、工具组设置、依赖和限制见 [接入说明](docs/mcp/ai-adapters.md)。

## AI 翻唱

默认关闭。使用 #qqm翻唱 歌名 歌手 或 MCP qqmusic_sing，见 [本地 RVC、网关与 TTS 配置](docs/ai-sing.md)。

### 锅巴 Next 独立页面

更新后重启云崽并刷新面板，进入「扩展页面 → QQ音乐管理」。旧版锅巴仍用原侧栏入口。不要沿用旧收藏的 /qqmusic-console。Next 重新扫描页面后可刷新菜单。
修改 guoba/console 内的资源后运行 node scripts/build-guoba-next.mjs 重新生成独立页；不要手改 guoba/qqmusic.html。
