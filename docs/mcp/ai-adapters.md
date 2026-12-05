# AI 插件接入与统一帮助（v2.1.29）

## 从索引核实的接入对象

2026-12-05 检查了以下官方/社区索引及对应源码。没有凭插件名称假设存在通用 AI 接口，也没有安装第三方 AI 插件到用户运行实例。

| 框架 | 索引 | 本次适配的 AI 插件 | 真实事件入口 |
| --- | --- | --- | --- |
| Yunzai / TRSS | [Yunzai 插件索引](https://github.com/yhArcadia/Yunzai-Bot-plugins-index/blob/main/Function-Plugin.md) | [ChatAI](https://github.com/XxxXTeam/chatai-plugin) | 自定义工具 `run(args, ctx)`，`ctx.getEvent()` |
| Yunzai / TRSS | 同上 | [agents-plugin](https://github.com/yunhai89/trss-agent-plugin) | 工具 `execute(args, ctx)`，`ctx.e` |
| Karin | [Karin 插件索引](https://github.com/KarinJS/plugins-list/blob/main/plugins.json) | [karin-plugin-chaite](https://github.com/ikechan8370/karin-plugin-chaite) | Chaite `ToolManager` + 工具 `run(args, context)`，`context.getEvent()` |
| AstrBot | 框架内置 AI | AstrBot 4.29.4 | 原生 `on_llm_request`，只注入当前请求的事件绑定工具 |

Chaite 按官方 npm `chaite@1.15.2` 公开 API 核查；旧 `karin-plugin-chatgpt` README 已推荐新 Chaite，因此未把旧插件当作接入目标。后续第三方接口变化仍需更新适配。

## 开通流程

1. 保持原有 API、音乐账号和 AI 插件配置有效。当前模型必须支持 function/tool calling；AI 本身须能接收该群或私聊消息。
2. Node 分支安装 Python 3.12+，用同一个解释器执行 `python -m pip install -r <插件目录>/mcp_service/requirements.txt`。如默认 `python` 不正确，在本插件配置中设置 `mcpPython` 为解释器绝对路径（不要填 shell 命令）。AS 可复用框架 Python 环境。
3. 主人发送 `#qqmMCP 开启`。首次自动生成独立随机 Token，不回显，不复用 API Token。`#qqmMCP 状态` 检查客户端就绪及 39 项目录。
4. **AS** 无需手工注册 MCP JSON；Node 按实际安装的 AI 插件选择一条：
   - ChatAI：`#qqmMCP 对接 chatai`
   - agents-plugin：`#qqmMCP 对接 agents`
   - Karin Chaite：`#qqmMCP 对接 chaite`
5. ChatAI/agents 按各插件说明重载自定义工具（必要时重启框架）。Chaite 在当前预设/工具组中选中 `qqmusic_*`。本插件不擅自改写人格、模型、API Key、群白名单或 AI 权限。
6. 在当前私聊/群聊用自然语言测试：“点歌 北京欢迎你”“看看酷狗排行榜”“查看当前主音源”。成功以工具返回的实际发送结果为准，不以 AI 的口头承诺为准。

仅 **安装了对应 AI 插件** 才能对接。Node 没有统一框架 AI；不是给任意 AI 插件都自动注册。只需要本插件托管的官方 SDK MCP 客户端，不要再手工重复添加同名 MCP 服务。

## 权限、执行与诊断

- `#qqmMCP 开启 / 关闭 / 重连 / 对接 ...` 仅主人可操作；状态查询成员可用。关闭立即拒绝新调用；已发出的媒体不能撤销。
- `MCP 开`、`客户端就绪`、`工具写入`、`AI 预设已启用`、`模型选用了工具`、`媒体发送成功`是不同阶段。状态中的“已写接入”仅本进程记录，重启后可能显示未对接，不代表文件被删除。
- 自定义工具只将模型参数和原生事件交给托管客户端。私聊/群聊、用户、机器人实例来自原生事件，模型不能指定发送目标；缺失事件会拒绝。工具 schema 隐藏 `_context`。
- 所有音乐操作继续通过官方 MCP SDK stdio 调用现有服务，再经固定 `127.0.0.1` 受保护业务桥执行，不是正则猜测自然语言或模拟点击聊天指令。
- 超时/断开不自动重放，不承诺稍后播放；不要因口头回答而重复点歌。检查模型工具开关、AI 插件工具加载日志、`#qqmMCP 状态` 和后端连接。
- 全局 `#qqm源 QQ音乐 / 网易云 / 酷狗 / Navidrome`、自建音乐 8 项工具仍可使用。修改全局源必须真实主人明确请求并确认；普通成员只能查询。群聊和私聊共用全局默认，不保存各会话覆盖。
- 本次本地测试覆盖官方 SDK 真实子进程和私聊/群聊事件契约；未连接用户线上 AI 实例或云端模型，也未在真实 QQ 账号上验收媒体播放。

## 接入文件和恢复

- ChatAI 默认写其 `data/tools/qqmusic_*.js`；agents 写其 `tools/qqmusic-mcp.js`。仅识别安装目录和包名匹配的插件，不覆盖非本插件生成的同名文件或符号链接。
- 更新自己生成的接入文件前备份到目标工具目录 `.qqmusic-backups/<时间>-<随机值>/`。停用后可移除生成的 qqmusic 工具文件，或从备份恢复，再重载该 AI 插件；不要删除其他工具。
- Chaite 通过公开 `ToolManager.addInstance(ToolDTO)` 注册，保留已有权限/状态，已有非本插件同名工具则拒绝覆盖。更新前自己的工具记录保存在本插件运行时数据目录 `ai-adapter-backups/*.json`（Karin 为 @karinjs 配置区）；恢复请在 Chaite 工具管理中对照备份恢复代码、状态和权限。
- `#qqmMCP 关闭` 后适配器可以保留，但调用返回禁用。移动插件目录后需重新“对接”，因为生成代码引用本机模块绝对路径；不能把这些本机文件分发到别人的机器。

## 统一帮助

四个主题 classic/apple/nebula/multi 只保留各自配色，帮助卡的标题、分组、命令区域、字号层级和分页结构一致；浅色/深色使用同一布局。图片渲染失败时文字回退复用同一数据。

- `#qqm帮助`：总帮助、常用操作及分类入口。
- `#qqm帮助 全部`、`#qqm帮助 全部 2`：完整手册，每页最多 12 项，超出页码自动限定到有效范围。
- 分类：`#qqm点歌帮助`、`#qqmMV帮助`、`#qqm发现帮助`、`#qqm平台帮助`、`#qqm登录帮助`、`#qqm解析帮助`、`#qqm订阅帮助`、`#qqm演出帮助`、`#qqm统计帮助`、`#qqm一起听帮助`（Node）、`#qqm自建帮助`、`#qqmAI帮助`（别名 MCP）、`#qqm曲库帮助`、`#qqm刷歌帮助`、`#qqm账号帮助`、`#qqm管理帮助`。
- 子帮助也支持页码，如 `#qqm曲库帮助 2`。主人命令不向普通成员展示，AS 不展示未实现的一起听控制。
- 共用 `help_catalog.json` 含 121 条静态项目，运行时按权限/框架筛选，并附加已启用平台；不是每个身份固定看到 121 项。主题不再截断前 8 项或用省略号隐藏命令。
