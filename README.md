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

> [!CAUTION]
> **AI 辅助开发声明**
>
> **本插件部分代码由 AI 辅助完成。** 可能存在尚未发现的逻辑缺陷、兼容性或安全问题，请在理解并审查代码后部署，不要将未经验证的代码直接用于生产或商业项目。发现问题欢迎通过 Issue 反馈或提交修复。
>
> 本项目仅供技术学习与交流，请遵守相关法律法规和平台用户协议，勿用于侵犯他人权益的用途。

## API 与用户群

**插件开源，配套的 `qqmusic-api-enhanced` 后端 API 不开源。** 使用前请加入 [QQ 用户群](https://qm.qq.com/q/GKxEVvF8Ua)，申请 **API 地址和 Token**。群内提供使用反馈与更新通知。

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

### 卡片输出（静态图片 / 实况照片 / MP4 视频）

在锅巴「② 卡片与外观 → 卡片输出方式」或由主人发送 `#qqm界面 静态` / `#qqm界面 实况` / `#qqm界面 视频` 切换；`#qqm界面` 可查看当前值，`#qqm设置` 的设置卡也会显示。

- **静态图片**（默认）：所有卡片都输出静态图片。
- **实况照片**：仅歌词播放器卡输出 JPG 内嵌约 3 秒媒体动效（Motion Photo），需要 Chromium 与支持 libx264 的 FFmpeg，失败回退静态图片；部分聊天平台压缩后可能不保留动效。
- **MP4 视频**（仅影响歌词播放器卡，其他卡片始终为静态图片）：歌词播放器卡输出带声音的完整歌词视频（H.264 / AAC，整首上限 600 秒）：整首原曲混流，进度条、播放时间与逐字高亮和歌曲 1:1 同步；逐字时间戳优先取 QRC 官方字级时间，其次增强 LRC 的显式 `<mm:ss.xx>`，否则从音频起音对齐每个字（低置信度退化为整行高亮）；情绪识别（歌词词义 + 声学线索，参考 NeriPlayer）驱动强调色、情绪标签（五柱图标 + 百分比）、情绪色进度条与全曲副歌高亮带；外语歌在歌词行下显示中文翻译；开场保留唱片/磁带开合动画，播放中按钮为暂停态。默认使用「浏览器预烘焙精灵图 + FFmpeg 合成」快速引擎（失败自动回退浏览器逐帧管线）。其他卡片（点歌列表、解析卡、状态卡等）始终保持静态图片。需要 Chromium 与支持 libx264 的 FFmpeg；拿不到音频时自动按无声视频生成，生成失败回退静态图片。旧配置中的实况开关 `true` 会自动按实况照片处理。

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
| `QQM_VIDEO_BG_DRIFT` | 自动 | 背景是否随播放漂移：弱手机（≤2 大核或读不到 `cpu_capacity`）自动把静底与模糊封面背景预合成一张不透明图，省掉逐帧全屏 crop + 叠加（滤镜 CPU 约 −8%，背景仍由封面模糊图驱动）；PC 与大核手机保留漂移；`0`/`1` 可显式覆盖。 |
| `QQM_VIDEO_ENCODER` | `auto` | `auto` / `libx264` / 硬件编码器（`h264_nvenc`、`h264_qsv`、`h264_amf`、`h264_videotoolbox`、`h264_vaapi`、`h264_mediacodec`），探测失败回退 libx264；Windows 下 `auto` 会主动探测 NVENC/QSV/AMF 并高并行硬编（实测 215s 整曲快约 15~25%），Linux 仅在 ≤4 核时自动硬编，Android 自动探测 MediaCodec（可用则把编码卸载到手机硬编，3600k 高码率保画质，探测失败回退 libx264）。 |
| `QQM_FAST_LEGACY` | `0` | 设为 `1` 回退旧 `st_*.png` + `geq` 快速渲染管线。 |
| `QQM_FAST_EXACT_STATE` | `0` | 设为 `1` 恢复逐 run 精确已唱/未唱透明度（画质更高、预烘焙更慢）。 |
| `QQM_FAST_ART_STEP` | `1` | 黑胶封面精灵表角度步进（度），默认 `1`（360 格）。 |
| `QQM_QRC_CACHE_TTL_MS` | `604800000` | QRC 逐字歌词落盘缓存有效期（毫秒），放系统临时目录；设为 `0` 关闭落盘。 |
| `QQM_ACOUSTIC_WORD_CONF` | `0.5` | 纯起音逐字的可信度上限（低于前端 0.55 门槛时回退整行高亮）。 |
| `QQM_CHROME_DISABLE_GPU` | 自动 | `1`/`0` 强制关闭/开启 Chromium GPU 合成（可用内存低于 3GB 时默认关闭）。 |

## 帮助卡片

支持点歌、歌词、MV、音乐链接解析、演出票务、订阅、定时和听歌统计等。发送 `#qqm帮助` 查看入口，`#qqm帮助 全部` 查看完整清单；也可以直接发送 `#qqm点歌帮助`、`#qqm平台帮助` 等分类命令。

`#qqm听歌` 查看本地点播统计，`#qqm听歌榜` 查看群排行：时长按成功发歌记录与歌曲时长估算，不代表实际收听或平台入账。`#qqm听歌状态`（或 `#qqm官方时长`）分开展示本地统计与本人 QQ 音乐平台进度；平台查询需要本人登录，只读且不回退到主人账号，失败或缺少字段时不会用本地数字填补。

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

## License

MIT

## 多音源功能接入

网易云、酷狗浏览与三音源 MV 的指令和边界见 [功能说明](docs/platform-features.md)。需同步更新配套 API。
