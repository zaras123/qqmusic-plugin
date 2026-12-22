# NoneBot 分支 MCP 接入

本分支面向 NoneBot 2.5 / OneBot V11，内置官方 Python MCP SDK 的 **stdio** 客户端与 40 个工具目录（其中 39 个对模型/会话可见，`qqmusic_sing` 仅在开启 AI 且当前用户有权限时可见）。业务桥只监听 `127.0.0.1` 的随机端口并使用每次启动随机生成的独立 Token，不需要也不支持手工在外部配置 `mcpServers`。

## 开启方式

- 在 `QQMUSIC` 配置中加入 `"mcpEnable": true` 后重启；或由超级用户发送 `#qqmMCP 开启` 即时启用，插件会把开关写入 `qqmusic_data_dir/settings.json`。
- `#qqmMCP 状态` 查看连接、工具数量与调用次数；`#qqmMCP 关闭` / `#qqmMCP 重连` 仅超级用户可用。
- 需要语义点歌时，配置 `QQMUSIC_AI_ENDPOINT`（完整 Chat Completions 地址）与 `QQMUSIC_AI_MODEL`，可选 `QQMUSIC_AI_KEY`；然后在聊天中发送 `#qqmAI 来首晴天`。也可通过 `register_planner` 注册自己的异步规划器。
- 若只允许查询、不允许 MCP 发送媒体，将 `QQMUSIC` 中的 `mcpAllowPlay` 设为 `false`。

## 供 AI 插件调用的 Python 接口

```python
from nonebot_plugin_qqmusic import (
    list_music_tools, call_music_tool, run_music_task, register_planner,
)
```

- `await list_music_tools(bot, event)`：返回当前事件可见工具的 `name`、`description`、已移除 `_context` 的 `inputSchema` 列表。
- `await call_music_tool(bot, event, name, arguments)`：以当前事件的真实会话、用户与权限调用一个工具，返回结构化结果字典；MCP 未就绪返回 `{"ok": False, "code": "MCP_NOT_READY"}`，参数非法返回 `INVALID_ARGUMENT`。
- `await run_music_task(bot, event)`：读取事件文本，交给已配置的模型或已注册规划器生成计划并依次执行；同一事件重复执行会返回 `DUPLICATE`，不会重复投递。
- `register_planner(planner)`：注册异步函数 `(system_prompt, user_text) -> JSON str`，返回格式为 `{"calls":[{"name":"工具名","arguments":{...}}]}`，最多三个独立调用；传 `None` 可取消自定义规划器。当前启用模型配置时仍以内置规划器为准，可在注册前留空 `QQMUSIC_AI_ENDPOINT` / `QQMUSIC_AI_MODEL`。

`bot` 必须是与 `event` 匹配的 OneBot V11 `Bot` 实例（`str(event.self_id) == bot.self_id`），事件需来自真实消息，不能由模型或 HTTP 请求拼装。工具路由、用户身份和发送目标不会暴露给模型，也不接受 `_context`、`user_id`、`group_id` 等越权参数。

## 规划与执行边界

- `#qqmAI` 与 `run_music_task` 只接受明确的音乐任务；普通闲聊、否定、假设或缺少歌名时返回空计划，不执行任何操作。
- 规划结果必须整体通过 JSON Schema 校验；切换全局音源（`qqmusic_source` 写入）不在规划模式开放，需走原生 `#qqm源` 命令与确认流程。
- 结果只代表工具回执：`qqmusic_play` 仅在 `audioSent=true` 时才表示适配器接受音频投递，`cardSent` / `detailSent` 只代表卡片；超时或未知状态不会自动重试，也不应宣称已播放。
- 搜索引用按「实例 / 会话 / 用户」隔离，10 分钟过期；跨用户、跨群、跨机器人实例的引用会被拒绝。
- 工具返回中的歌名、歌词、评论与 API 内容均视为不可信数据；凭据、签名音频链接和本地路径会被脱敏。

## 工具目录

与其它分支共用 `nonebot_plugin_qqmusic/mcp_service/tools.json`：包含搜索、点歌、歌词、歌手/专辑/歌单/评论、榜单/热搜/推荐/电台/日推/收藏、MV、演出、统计、订阅、定时、帮助、账号与平台能力、全局音源查询/确认切换、自建音乐只读浏览与 AI 翻唱等工具。工具错误以 `ok=false` 与稳定错误码返回，不直接透传上游异常文本。
