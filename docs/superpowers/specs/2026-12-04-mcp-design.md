# QQ 音乐 MCP：私聊与群聊

用户目标：删除 AstrBot 原生四工具注册，改用规范 MCP；支持私聊和群聊，并接入 Karin / Yunzai。

## 方案
- 采用官方 Python MCP SDK 的独立 stdio 进程，三个分支共用 server.py 与工具目录。框架内仅启动回环 HTTP 业务桥。
- 不采用让模型填写 bot/group/user 的通用控制接口：不能据此认证当前会话。
- 不直接公开 HTTP MCP 端口：当前不需要公网多租户 OAuth，stdio 由宿主管理更简单。

## 边界
MCP 服务独立依赖 requirements；普通插件不新增 Python 运行要求（AS 本身已经使用 Python）。桥默认关闭，开启必须配置独立的至少 32 字符 Token，仅绑定 127.0.0.1。
每次工具调用由宿主用真实事件签发一次性、120 秒有效、绑定工具的随机上下文。模型不能自选发送目标。AS 使用 on_using_llm_tool 注入上下文；其他框架导出供 AI 插件调用的事件绑定桥，不伪称 Karin/Yunzai 自带 MCP 客户端。

工具按功能分别暴露，不再提供任意 action/命令/API 路径工具。保留原实现的账号、音源和媒体开关；搜索引用按平台实例、私聊/群聊、用户隔离，10 分钟过期。返回脱敏结果、明确 MCP isError，超时不得声称投递成功或自动重试。卡片投递不等于音频投递。

## 验收
官方客户端 initialize/list_tools/call_tool；私聊/群聊搜索与播放；跨用户/跨群/跨 bot、过期、重放、未知参数和未认证拒绝；AS 旧注册消失、重载和打包；Node 两分支测试及 Karin 构建。离线投递不代表真实 QQ 或模型厂商已验证。
