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

## API 与用户群

**插件开源，配套的 `qqmusic-api-enhanced` 后端 API 不开源。** 使用前请加入 [QQ 用户群](https://qm.qq.com/q/GKxEVvF8Ua)，申请 **API 地址和 Token**。群内提供使用反馈与更新通知。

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

多平台功能需在设置中开启「？？？」；随后可按需启用各音源平台。**本地曲库**默认开启。点歌菜单同时展示本地、QQ 官方和已启用的第三方结果，按所选条目的渠道播放，不自动换成本地；`#qqm播放` 直接走所选平台的在线渠道。QQ / Spotify / Apple 分享解析仍优先本地；关闭本地曲库后不再查库。B站链接、BV / av 号及卡片交由其它插件处理，主动 B站点歌和采集不受影响。音质与可用功能以实际音源、账号权限及 API 支持为准。

### 本地曲库 WebUI 点歌

锅巴左侧会出现独立的 **QQ音乐管理** 入口（与 Mys-plugin 的「米游社管理」同一形态）：页面与 AstrBot / Karin 分支使用同一套 HTML/CSS/主逻辑，统一为「曲库检索 / 发送任务 / 说明」，支持批量勾选、适配器群选择和发送进度。页面只提交曲库 ID，带 token 的音频地址由插件服务端重新获取，不会回传浏览器。

右上角「插件设置」只配置 API 地址和 Token。未配置 Token 时搜索和发送会在服务端直接拒绝，不会请求 API 本地曲库；其余插件配置仍在锅巴原生配置页。实现方式是在运行时给锅巴菜单追加 `meta.frameSrc` 页面，并复用同一套 `library-web` 搜索/发送逻辑；标准锅巴、自定义挂载前缀都可使用，升级锅巴后重启机器人并刷新页面即可看到入口。页面地址带随机访问令牌；不带令牌直接访问会返回 403。
群列表按「适配器 · 账号」分组，支持 ICQQ / OneBotv11（NapCat、Lagrange、LLOneBot）/ QQBot / Milky / Satori 等已加载适配器；手动目标可写 `适配器:账号|群号`，例如 `onebot:10001|123456789`。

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
