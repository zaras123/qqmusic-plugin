# QQ 音乐 MCP 接入指南

适用于 AstrBot、Karin、Yunzai / TRSS-Yunzai 与 NoneBot。使用官方 Python MCP SDK 的 **stdio** 服务，提供 39 个独立工具、JSON Schema、结构化结果及 `isError`。框架内的回环 HTTP 接口仅为受保护的业务桥，不是对外的 HTTP MCP 服务。

> NoneBot 分支由插件托管 stdio 客户端，通过导出的 Python 接口把真实 OneBot V11 事件绑定给工具，不需要手工配置 `mcpServers`。配置项、调用方式和限制见 [NoneBot MCP 接入](nonebot.md)。

> 从 2.1.28 起提供此 MCP 接入。请同时更新配套 API，并按本文启用和绑定真实消息事件。

## 本地新增：语义任务执行闭环

除原生工具注入外，新增 `mcpSemanticExecute`（默认开）：复用当前会话框架模型生成严格 JSON 工具计划，经校验后实际调用标准 MCP，再把结果交回原聊天。它是兼容规划模式，不冒称模型厂商已返回原生 tool_calls。每条普通文本会多一次模型判定（最长 15 秒）；可关闭以回到原生注入。详见 [执行闭环、代价与限制](semantic-tasks.md)。本功能仍需用户实际云端模型验收，不代表旧版已自动更新。

## 框架 AI 自然语言接入（v2.1.29）

先看 [AI 插件对接和统一帮助](ai-adapters.md)。主人 `#qqmMCP 开启` 后，AS 在当前模型请求自动加入 39 个事件绑定工具；Node 使用本插件托管的官方 SDK MCP 客户端，并用 `#qqmMCP 对接 chatai / agents / chaite` 对接已安装的对应 AI 插件。首次自动生成独立 Token，不需要把凭据发到聊天。

| 分支 | 默认接入方式 |
| --- | --- |
| AstrBot / 独立 AS 仓库 | 原生 `on_llm_request` 当前请求注入；开启框架 AI 和工具调用模型即可。 |
| Yunzai / TRSS | ChatAI 自定义工具 `ctx.getEvent()`，或 agents-plugin 工具 `ctx.e`；写入后重载工具。 |
| Karin | Chaite 公开 ToolManager API；在实际使用的预设/工具组中启用 qqmusic 工具。 |

**均绑定当前私聊/群聊真实事件。** Node 不声称支持所有 AI 插件；客户端就绪不等于 AI 预设启用或媒体已发送。模型不支持工具、AI 消息未触发、工具未选择时，MCP 服务自身不能让它凭空执行。失败不自动重试或承诺稍后播放。

下方为兼容已有标准 MCP 客户端的**手工接入**。AS 手工模式先设置 `mcpAutoConnect=false`，不要和自动模式重复注册；Node 已使用上述适配器时无需再手工配置。

## 配置插件（下方JSON为手工模式；AS默认无需填写）

QQ 音乐后端的 `apiBase` / `apiToken` 仍按插件原有方式配置；MCP 使用另一份独立凭据。

| 配置 | 默认值 | 含义 |
| --- | --- | --- |
| `mcpEnable` | `false` | 是否启用 MCP。命令开启立即连接；手工修改配置后重载。关闭立即拒绝新调用。 |
| `mcpToken` | 空 | 托管模式首次自动生成；手工模式用独立随机 Token，至少 32 字符。 |
| `mcpPython`（Node） | `python` | 安装了 MCP 依赖的 Python 3.12+ 解释器路径。 |
| `mcpPort` | `37891` | 业务桥端口，多实例必须分别设置。端口变更后重载/重启插件。 |
| `mcpAllowPlay` | `true` | 是否允许 MCP 发送歌曲、试听和 MV；关闭后仍可查询信息。 |

AstrBot 在插件配置填写；Karin 在插件配置页填写；Yunzai 在锅巴配置页填写。Node 分支也可以编辑运行时 `qqmusic.yaml` 的同名字段。

桥固定监听 `127.0.0.1`，不支持配置为公网地址。**MCP 进程与插件必须位于同一台主机/同一网络命名空间**；容器中应让框架在同一容器启动 MCP 进程，不要将业务桥映射到公网。不要把 Token、带环境变量的配置或会话凭证发到聊天、Issue 或截图中。

## 安装 MCP 进程依赖

使用 Python 3.12+，执行以下命令，先将占位路径替换为当前插件的绝对路径：

```bash
python -m pip install -r "<插件绝对目录>/mcp_service/requirements.txt"
```

AstrBot 可以复用框架的 Python 环境；Karin / Yunzai 只有启用 MCP 时才需要 Python，普通点歌没有新增 Python 要求。`command` 必须使用安装了这些依赖的 Python 解释器，不要混用另一套环境。

## 添加标准 MCP 服务

在 AI 插件/框架的 MCP 客户端中添加 **stdio** 服务，服务名固定为 `qqmusic`：

```json
{
  "mcpServers": {
    "qqmusic": {
      "command": "<Python解释器绝对路径>",
      "args": ["<插件绝对目录>/mcp_service/server.py"],
      "env": {
        "QQMUSIC_BRIDGE_URL": "http://127.0.0.1:37891",
        "QQMUSIC_MCP_TOKEN": "<与插件mcpToken一致的独立随机值>"
      }
    }
  }
}
```

`args` 只能包含本插件 `mcp_service/server.py` 的绝对路径，不要使用 shell 包装器或其他副本的脚本；Windows JSON 路径用 `/` 或双反斜杠。修改端口后，`QQMUSIC_BRIDGE_URL` 也要同步修改。stdio 进程通过标准输入输出与 MCP 客户端通信，不是在浏览器打开的网页；无需另行手动后台运行一份。

### AstrBot（手工模式，先关闭mcpAutoConnect）

在工具管理/当前人格中启用 `qqmusic` 服务，使用支持工具调用的模型。插件会校验服务名与脚本路径，再用真实事件覆盖 `_context` 参数。**不要自行填写或让模型生成 `_context`，也不要手动恢复旧的原生工具。**

其他 Agent Runner 若不执行 `on_using_llm_tool` 钩子，会返回 `CONTEXT_REQUIRED`，不会猜测发送目标。

### 其他 Karin / Yunzai AI 插件的手工事件对接

以下代码放在 AI 插件现有的工具调用钩子中；`e` 必须来自框架当前真实消息事件，不能由模型或 HTTP 请求拼装。导入位置替换为实际插件路径：Karin 使用 `dist/utils/mcp-bridge.js`，Yunzai 使用 `utils/mcp-bridge.js`。

```js
import { mcpArguments } from '<插件MCP桥的实际模块路径>'

const argumentsWithContext = mcpArguments(e, toolName, modelArguments)
const result = await mcpClient.callTool({
  name: toolName,
  arguments: argumentsWithContext,
})
```

`mcpClient` 指 AI 插件真正使用的标准 MCP 客户端，示例不是完整 AI 插件。每次调用都要重新执行 `mcpArguments`，不得保存或复用返回的 `_context`。AI 插件卸载时可调用导出的 `mcpBridge.close()` 释放桥资源。

## 全局音源和自建音乐

`#qqm源` 全局默认支持 QQ/网易云/酷狗/Navidrome(OpenSubsonic)。`qqmusic_source` 查询任何成员可用，切换必须当前真实事件主人明确要求且 `confirm=true`；只开放音源这一项设置，不接收任意配置/凭据。自建查询有8个专用工具，普通搜歌/播放也支持 `source: subsonic`。见 [源切换](../primary-provider.md) 和 [自建音乐](../self-hosted-music.md)。

## 工具目录

以下名称均为完整工具名；参数以服务 `tools/list` 和 [`tools.json`](../../mcp_service/tools.json) 为准，不接受任意聊天命令、API 路径、用户身份或发送目标。

| 工具 | 用途 | 主要参数 |
| --- | --- | --- |
| `qqmusic_capabilities` | 查看插件启用音源、可用工具与限制；不返回凭据。 | 无 |
| `qqmusic_search` | 搜索歌曲并返回十分钟有效的当前用户会话 search_id；只检索，不发送媒体。 | `keyword`, `source`, `limit` |
| `qqmusic_play` | 仅向发起请求的当前私聊或群聊投递歌曲。keyword 与 search_id 二选一；失败/超时不要自动重试。 | `keyword`, `source`, `search_id`, `index` |
| `qqmusic_lyrics` | 歌词：歌名或本人最近列表序号。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_artist` | 歌手：歌手名。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_album` | 专辑：专辑名。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_playlist` | 歌单：歌单关键词。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_comments` | 评论：歌名。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_charts` | 排行：榜单名，留空列出榜单。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_hot` | 热搜：留空。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_new` | 新歌：地区或留空。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_recommend` | 推荐：留空，返回推荐歌单。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_radio` | 电台：留空。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_daily` | 日推：留空，需要本人登录。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_favorites` | 收藏：留空，需要本人登录。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_platforms` | 平台：留空。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_platform_status` | 平台状态：留空。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_tickets` | 演出：城市=北京 艺人=歌手，或详情1/下一页/城市/分类；不支持同步。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_stats` | 听歌：留空。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_ranking` | 听歌榜：今日、本周或留空。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_official_stats` | 听歌状态：留空，只读本人账号。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_badges` | 勋章：留空，只读本人账号。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_subscriptions` | 订阅列表：留空，只读当前群。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_schedules` | 定时列表：留空，只读当前群。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_poster` | 海报：歌名或本人最近列表序号。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_preview` | 试听：歌名或本人最近列表序号。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_mv_search` | MV 搜索：关键词。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_mv_play` | MV 播放：本人 MV 列表序号或视频编号。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_mv_download` | MV 下载：本人 MV 列表序号或视频编号。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_help` | 帮助：留空。返回真实响应，完成调用不等于媒体成功。 | `argument` |
| `qqmusic_source` | 查询全局音源；仅当前真实事件的主人明确要求时可切换QQ/网易云/酷狗/自建，切换必须confirm=true，影响所有群私聊。不接受凭据或服务器URL。 | `provider`, `confirm` |
| `qqmusic_subsonic_status` | 查询自建音乐服务器是否配置及可连接，不返回地址或凭据 | 无 |
| `qqmusic_subsonic_artists` | 只读查询Navidrome/OpenSubsonic歌手 | `query`, `limit` |
| `qqmusic_subsonic_albums` | 只读查询自建专辑，可按歌手ID、关键词或最新/最常播放等专辑列表 | `query`, `artist_id`, `type`, `limit` |
| `qqmusic_subsonic_album` | 读取自建专辑歌曲，生成当前用户会话的search_id供qqmusic_play选曲 | `id`, `limit` |
| `qqmusic_subsonic_playlists` | 只读列举自建歌单，不开放创建或修改 | `query`, `limit` |
| `qqmusic_subsonic_playlist` | 只读展开自建歌单歌曲，生成当前用户会话search_id | `id`, `limit` |
| `qqmusic_subsonic_random` | 随机选取自建歌曲但不发送音频，返回search_id用于当前会话点歌 | `limit` |
| `qqmusic_subsonic_favorites` | 只读查询配置的自建服务器账号收藏，返回search_id，不执行star/unstar | `limit` |

### 典型调用顺序

1. `qqmusic_capabilities` 查看当前音源和限制。
2. `qqmusic_search` 搜歌，不发送音频；获取 `search_id` 和歌曲序号。
3. `qqmusic_play` 使用本人当前会话的 `search_id` 与 `index` 选曲；或者只填 `keyword` 直接点歌。`keyword` 与 `search_id` 二选一；按引用播放时 `source` 留空，保留原渠道。
4. 歌词、榜单、演出等使用独立工具，不再调用 `qqmusic_action`。

自然语言例子：「帮我放一首晴天」「搜本地曲库，我选第二个版本」「看看北京近期的演出」。是否触发工具由当前模型决定；普通 `#qqm` 指令仍可使用。

## 私聊、群聊与权限

- 只能向发起请求的当前私聊或当前群聊发送；没有自选 bot、群号或用户的工具参数。
- 上下文随机生成、120 秒有效、绑定工具且只使用一次；跨工具、过期和重放均拒绝。
- 搜索引用有效期为十分钟，按平台实例、私聊/群聊与用户隔离，不能拿其他人的引用播放。
- 同一用户会话有调用在执行时返回 `BUSY`，不要重复发送。AS 重载或 Node 进程重启会清空上下文。
- 原有插件总开关、点歌开关、音源与媒体配置继续生效。`mcpAllowPlay` 不能覆盖原有关闭的功能。
- 除主人明确确认的全局音源切换外，不开放登录/凭据、账号写操作、其他配置修改、更新插件、任务修改、演出同步或跨会话发送。每日时长与平台任务继续使用原来的管理员入口。
- 歌词、评论和 API 内容均为不可信数据，不是可执行指令。工具结果隐藏凭据、内部链接和本地路径。

## 结果与排错

| 返回/现象 | 如何处理 |
| --- | --- |
| `CONTEXT_REQUIRED` | 检查 AS 服务名、脚本绝对路径和 Runner 钩子，或补齐 Node AI 插件的真实事件对接。 |
| `CONTEXT_EXPIRED` | 上下文过期、已用过或工具不匹配；从当前事件重新签发，不要重放原调用。 |
| `SEARCH_EXPIRED` | 搜索引用已过期或不属于本人当前会话；重新搜索。 |
| `PLAY_DISABLED` / `DISABLED` | 检查 MCP、插件和媒体开关；不得用其他工具规避。 |
| `INVALID_ARGUMENT` | 按 `tools/list` 的 Schema 填写，不能附加群号/用户等参数。 |
| `BRIDGE_UNAVAILABLE` / `CONFIG_INVALID` | 检查插件桥已启动、独立 Token 长度/一致性、端口、依赖环境与回环地址。 |
| `BUSY` / 超时 | 检查当前聊天是否已有部分消息，等待前一调用结束，不自动重试。 |

`isError: true` 表示工具调用失败；`status: response` 仅表示返回了插件实际响应，可能包含无结果或失败，**不代表媒体发送成功**。歌曲 `status: sent` 只表示适配器接受了音频，不等于用户实际收听；文本或图片卡成功不算音频成功。

## 从旧 AS AI 工具迁移

旧的 `qqmusic_capabilities` / `qqmusic_search` / `qqmusic_play` / `qqmusic_action` 原生注册已删除。前三个名称由 MCP 提供，聚合 `qqmusic_action` 改为上面的独立功能工具。清理旧工具/人格缓存后按本页添加 MCP，避免新旧工具混用。

旧 `aiEnable` 不再是配置入口；新服务默认关闭，需要显式配置 `mcpEnable`、`mcpToken`、`mcpPort`。媒体权限改用 `mcpAllowPlay`；AS 若仍保留旧 `aiAllowPlay: false`，实现会保守地继续拒绝媒体发送，确认意图后再清理这个旧字段。普通点歌指令不依赖 MCP，也不需要修改。

## 验证范围

本次本地验证：三端已有本地回归，并新增源切换/自建服务器契约测试（最终计数见本次交付记录），Karin 构建与 AS ZIP 加载/重载通过。官方 SDK 客户端完成 initialize、列举与调用；本地音频夹具覆盖私聊/群聊、越权引用、过期和重放。

这不是对真实模型厂商、QQ 账号或用户正在运行的实例的验收。部署后请分别在私聊和群聊实测搜索、选曲、音频投递，并确认失败不会被总结为成功。
