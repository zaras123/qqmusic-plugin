# 更新日志

各分支共用版本号，本文件记录 AstrBot 与 NoneBot 分支的版本变化；Karin 与 Yunzai 的历史不计入。

## v2.2.37

- 新增 Spotify 音源（账号协议 sidecar）：`#qqmSpotify登录`（浏览器 OAuth 授权，发链接+二维码；支持 Google/Facebook 账号、长期免登）、`#qqmSpotify回调 <链接>`（手机扫码后交回地址栏完整链接）、`#qqmSpotify清ck`、`#qqmSpotify状态`、`#qqmSpotify点歌`、`#qqmSpotify音质`；`primaryProvider`/`enabledSources` 支持 `spotify`（`sp` 别名）。Premium 按曲目能拿多高取多高（24-bit FLAC 优先 → 16-bit FLAC → 320K OGG → 160K），免费最高 160K OGG。需要 API 侧配置 `SPOTIFY_DL_URL`（`tools/spotify-dl`）。

## v2.2.36

- 点歌媒体临时文件在发送成功后立即清理，不再默认等 60 秒；失败文件仍按 `keepFileSec` 延迟删除。
- 歌词视频 MP4 在发送成功后立即释放；每 5 分钟兜底清理一次超过 10 分钟的临时残留。

## v2.2.35

- 清晰度优先：视频输出默认恢复全分辨率 1.0（不再默认 0.7 / 0.75 缩小手机输出），自适应探针最多只降到 0.9 → 0.85 下限（绝不降到 0.85 以下导致歌词文字模糊），预算放宽到 140s；必要缩放改用 bicubic 保文字边缘。
- `fast` / `eco` 档 CRF 由 22 收紧到 20，配合 ultrafast 编码让文字边缘更干净；保留手机 `ft=1 / x264=1`、MediaCodec 自动探测、静态背景与音频分析重叠等无损提速。

## v2.2.34

- 高潮带不再丢失：`QQM_VIDEO_ANALYSIS_WAIT_MS`（默认 12000ms）替代固定 2.5s 超时，手机音频下载完成后仍可拿到全曲 `detectChorus` 结果；全曲无峰或无音频时用歌词进度兜底高亮带，并打印 `[qqmusic] 高潮带: source=... ranges=...`。
- 情绪标签与进度条/高潮高亮带同色：音频分析修正最终情绪时，同步刷新 `.mood-chip` 的 `--mood` 与进度条 CSS 变量，避免标签与高潮带颜色不一致。
- 手机无损再提速：Android 默认 `ft=1` + `x264Threads=1`（串行 overlay 链 CPU 总耗时 −24%）、自动探测 MediaCodec 硬编（2 并发 / 3600k 高码率，失败回退 libx264）；将音频分析重叠进预烘焙（依赖 mood/chorus 的 5 个图层后置，原地刷新），省去 3~10s 纯等待。

## v2.2.33

- 全自动适配策略（无需用户配置环境变量）：新增多重信号 Android 识别（电池 sysfs / 内核版本 / CPU 型号 / 存储 / TERMUX_VERSION / build.prop），解决 Termux/TMOE chroot 未挂 `/system/build.prop` 时把手机误判成 PC 跑 quality 20fps/veryfast/无缩放的问题；渲染参数日志输出 `android=<命中信号>`。
- CPU 自动亲和修复：`cpu_capacity` 读不到时放弃 taskset（避免按编号误绑小核、漏掉大核），交给内核调度；弱手机自动预合成静态背景（仍由封面模糊图驱动，滤镜 CPU 约 −8%）。
- 自适应分辨率探针：预烘焙后用 10/40 帧两次 ffmpeg 耗时做差扣掉启动开销，按实测吞吐推算整首耗时，超过 85s 预算自动降 scale（0.7→0.6→0.5），机器富余自动升回 1；只调 scale 不需重烘焙，额外耗时约 2~5s，显式 `QQM_VIDEO_SCALE` 可关闭探针。

## v2.2.32

- 手机端视频提速约 3 倍（Redmi K20 等 2 大核机型目标 2 分钟内）：`fast` / `eco` 改用 libx264 `ultrafast`（编码耗时约降到 superfast 的 1/5，PSNR 50dB，体积 +12%），Android 大核簇 ≤2 核或读不到拓扑时自动 `eco`（12fps）。
- 新增 `QQM_VIDEO_SCALE`（0.5–1）：Android 自动 0.7（2 大核/未知拓扑）/ 0.75（≥4 大核），整张 ffmpeg 滤镜图（背景、精灵、坐标与输出）同步缩放使滤镜与编码工作量按 S² 下降，PC 默认 1 不变；单段 645 帧 CPU 实测 superfast/scale1 10.2s → ultrafast/scale0.75 4.1s。
- 新增 `QQM_VIDEO_BG_DRIFT=0`（可选）：预烘焙阶段将模糊封面与静态底图合成为单张不透明图，省去逐帧全屏 crop + RGBA 叠加（滤镜 CPU 再省约 8%，背景不再漂移）；`static_base` 预转 `yuva420p` 使滤镜耗时 −18% 且逐帧像素一致。

## v2.2.31

- 视频卡片渲染并发/切块优化（2 核/4 核/8 核小机到 22 线程 AMD 全覆盖）：Windows/macOS 线程预算改为每 worker 计 1 个主执行流（旧公式在 4 核机只给 1 个 worker），硬编按 `min(12, 可用核)`、软编 `≤4 核取可用核 / 更大取 ceil(可用核/2)` 分配 worker，内存上限仍由 `memWorkers` 兜底。
- 新增 `_plan_balanced_chunks`：默认按 worker 数把帧均分成恰好每 worker 1 段（长度差 ≤1），消除尾段空转；120 帧探针只在段数多于一轮时启用，不再白亏一次启动。同机实测 4 核 NVENC 46s→28.6s（-38%）、8 核 33s→24.5s（-25%）、4 核 libx264 65s→52s（-20%）、8 核 libx264 65s→38s（-41%），CRF0 逐帧 PSNR ≥86.7dB 内容等价。
- 修复详情卡 `获取播放链接失败：'str' object has no attribute 'get'`：`/song/url` 的 `data` 为纯字符串 URL 时 `_map_song_url_body` 对 `data` 直接调用 `.get()`，改为使用已做字典守卫的 `d` 读取 `relayUrl`；配套回归测试。

## v2.2.30

- 视频卡片预烘焙素材改为 phase2 结束时一次性批量回传落盘，消除 headless 逐张 `expose_function` 回传约 1.7s/张的节流，整曲渲染显著提速且画质不变。

## v2.2.29

- 列表卡片显示层过滤误当成歌名/歌手/专辑的 CDN 直链，外部音源缺元数据时不再打印 `https://...` 乱码；配套回归测试。

## v2.2.28

- 双列歌词小字译文级联错位修复：`attachTranslations` 改为保持时间顺序的单调 DP 对齐，重复前缀行（如 `If I can` / `If I can give them all the execution`）或某行缺译文时不再抢走下一行译文，消除从该行往下全部错位。
- 静态歌词卡补齐 `.tr` 小字译文样式（此前仅视频模式注入），统一译文行距与折行间距；配套回归测试。

## v2.2.27

- 外部音源视频卡片歌词修复：剔除 `[QQ：]` / `[qq:]` 等 LRC 元信息与平台水印，真正应用 `[offset:±ms]` 校准时间轴；修复 YRC/TTML 字级判定，外部逐字歌词不再退化成整行高亮。
- 小字翻译恢复：取歌词时带上歌名/歌手/时长并读取后端 `trans` / `yrc` 轨，非 QQ 音源也能按时间对齐显示译文；非 QQ mid 不再白等 QQ QRC 接口，取词超时放宽到 4s。
- Windows 自动高并行硬件编码：NVENC/QSV/AMF 自动探测且并发上限提高，显式 `QQM_VIDEO_WORKERS` 不再被线程预算压回，实测 215s 整曲比 libx264 快约 15~25%。
- 配套 API 热更新：外部音源歌词首行「歌名 - 歌手」与请求不符时自动走酷狗/LRCLib 兜底，解决同名翻唱错配导致的歌词跟不上歌。

## v2.2.26

- 手机默认档位放开：Android 真异构 `auto` 默认 `fast`（15fps/superfast/crf22），≤2 核或 ≤2GB 走 `eco`（12fps/superfast/crf22），配合大核亲和与并发提速，解决高内存手机沿用 PC `quality` 档导致提速仅约 40% 的问题。
- 全核拉满 + 预留响应核：新增 `QQM_VIDEO_CPU_RESERVE`（默认 1 核，≤2 核为 0）；Linux 电脑与手机统一按 `cpu_capacity` 优先选前「可用核」个 CPU 绑定，留 1 核给系统与临时响应；Windows/macOS 按总线程数不超过可用核留余量。
- 并发与线程按可用核分配（`workers` 上限 12、`ft` 按 `usable/workers`），默认不降 nice（电脑与手机全速同优先级，可用 `QQM_VIDEO_NICE=10` 降优先级）；日志新增 `reserve= / usable=`，配套回归测试与 README 同步。

## v2.2.25

- 手机 CPU 调度兼容：Android 真异构（cpu_capacity 证实 max≥min×1.5）自动按容量选大核簇绑定 FFmpeg，避免 EAS/WALT（sched_boost=0）把渲染线程长期留在小核导致耗时翻数倍；不写死 CPU 编号，util-linux taskset 用 `-c`，Termux toybox 自动回退十六进制 mask。
- 新增 `QQM_VIDEO_CPUS=auto|4-7|0` 与 `QQM_VIDEO_NICE` 旋钮；Android 异构默认不降 nice，普通 x86 Linux / Windows / macOS 原样启动。
- 手机并发与线程自适应：Android 异构且可用内存 ≥1500MB 时按 650MB/worker 自动开启 2 并发，滤镜线程按大核数/worker 计算，Android loadavg 阈值放宽避免误降单并发；配套大核选择回归测试与 README 说明。

## v2.2.24

- 修复歌词视频活动行重影：fast v2 固定透明度档改为静底与活动行统一字形几何并按静底 alpha 反解逐字亮度，不再出现双影/毛边。
- 歌词视频专项性能优化：预烘焙 LUT 改为按活动行跨度写入、进度条填充用 1 行/帧亮度表替代逐帧 geq、静底 sheet 减少 1/3 字形克隆；低配 1 worker 整曲实测约 -8%、预烘焙约 -28%。
- 视频档位 `QQM_VIDEO_PROFILE=balanced|fast` 真正生效（16fps/superfast/crf20 与 15fps/superfast/crf22），`quality`/`eco` 不变；单参仍可被 `QQM_VIDEO_FPS/PRESET/CRF` 覆盖。
- Python 侧滤镜与档位同步，pytest 全绿。

## v2.2.23

- 完整音频验收：取链结果带 `durationSeconds`，发送前按原曲时长核对并拒绝明显偏短的试听片段（如网易云 30s）；本地曲目被 API 判为片段（409）时自动用同 songmid 改走在线音源。
- 修复测试夹具与断言（fake plugin 补 `_log_info`、播放器卡并行 `send_gate` 断言），本地 pytest 全绿。

## v2.2.22

- 汽水音乐扩展（累计包含 2.2.21 的全部内容）：新增车机授权扫码 `#qqm汽水车机登录`（抖音 OAuth，票证自动续期）；支持 `#qqm汽水歌单 关键词` / `#qqm汽水歌单详情 ID`、`#qqm汽水歌手详情 歌手ID`、`#qqm汽水我的歌单`、`#qqm汽水我的喜欢` / `#qqm汽水收藏`、`#qqm汽水最近播放`、`#qqm汽水电台` 浏览；新增 `#qqm汽水喜欢` / `#qqm汽水取消喜欢`（仅主人，支持当前列表序号、`qs_` ID、纯数字 ID 或分享链接）；汽水分享短链、长链与分享文案自动解析单曲/歌单。个人曲库与喜欢写操作按请求者槽位读取，不会被「一律走主人账号」顶成主人公共账号曲库。
- 汽水 PC 扫码（`#qqm汽水登录`）配合 API 新版 Playwright 无头浏览器 + 官方 bdms 签名恢复可用；扫码提示更新为「汽水音乐 App → 首页搜索 → 右上角扫一扫（若提示不认识换抖音 App）」，2046 二次安全验证回执明确给出 `#qqm汽水车机登录` 与 `#qqm汽水ck` 两条替代路径。
- 同步到 Yunzai / Karin / AstrBot / NoneBot 全部分支，并补充 `docs/platform-features.md` 与汽水回归测试；修复离线扫码测试未 mock 共享登录探测的问题。

## v2.2.20

- 点歌补曲不再「主音源满 10 条就完全不加补曲」：主音源满页时也附加少量补全音源候选（标 supplement），主源版权受限或风控时列表里仍有可换播的歌曲。
- 选中歌曲取链失败时透出 API 返回的真实原因（errMsg），并自动按「歌名 + 歌手」在本地曲库与补全音源找同名可播曲补播；补播提示同时写明失败原因与切换来源，复用已失败结果避免重复请求主源。
- 配套 API 热更：酷狗自动调 /register/dev 领真实 dfid 并持久化、song_url_new 兜底与真实原因透传（qqmusic-api-hotfix-20261227-kugou-dfid.zip）。

## v2.2.19

- 卡片输出方式只影响歌词播放器卡：点歌列表、解析卡、状态卡等其他卡片始终保持静态图片（实况照片 / MP4 视频档下也不再生成动效或视频）；Yunzai / Karin / NoneBot / AstrBot 逻辑与配置说明文案同步更新。

## v2.2.18

- 平台查询失败提示不再吞掉真实原因：主音源切到酷狗等外部音源后查询失败时，提示附带真实错误（连接失败、鉴权 401、HTTP 状态、酷狗错误码等），仍保留「不会改用 QQ 接口」。
- 配套 API 配合修复：`/music-platform` 保留未匹配前缀的原始错误信息；酷狗接口失败信息附带错误码；酷狗日推在 `recommend_songs` 失败或返回空时自动回退 `everyday_recommend`。

## v2.2.17

- 点歌列表/解析卡不再生成视频：视频档下保持静态图片（实况档仍为实况照片），只保留歌词播放器卡（整首歌词视频）与单曲详情卡（约 3 秒媒体动效）；点歌列表阶段省去无用的视频渲染（日志实测 11.4s → 约 2s）。
- 修复无音频媒体动效视频编码失败：`recordMotionVideo` 的 `[vout]` 未映射导致 ffmpeg 报 `Filter 'crop:default' has output 0 (vout) unconnected` 并回退静态图（单曲详情卡拿不到音频时同样受益）。
- 歌词播放器卡渲染与音频投递并行：详情卡发完即开始渲染歌词视频，发送仍排在语音/文件之后（消息顺序不变），点歌全链路省去音频投递的串行等待（日志口径 80.6s → 约 72.7s）。

## v2.2.16

- 修复酷狗等外部平台的凭据作用域：外源搜索/取链保持请求者自己的 userKey（不再被「一律走主人账号」改写到主人 QQ 槽位），未配置个人凭据时由 API 共享回落兜底；修复「别人已登录酷狗但点歌仍搜不到」的问题。
- 管理员/主人扫码登录、`#qqm<平台>ck` 粘贴与 `#qqm<平台>清ck` 在配套 API 支持时写入/清除全站共享凭据（通过 `/health` 的 `sharedLoginScope` 能力探测，兼容旧 API）；回执明确显示「共享（全站可用）」或「你自己那份」，移除原先「开一律走主人账号即可全站用」的误导提示。
- 酷狗搜索无凭据时的提示补充：主人私聊 `#qqm酷狗登录` 扫码后全站可用，成员也可私聊 `#qqm酷狗ck` 配置自己那份。
- Karin：点歌后支持 QQBot 音质按钮，也可用 `#qqm听N <档位>`（如母带 / 全景声 / Hi-Res / 无损 / 320）按指定档位重播 QQ 曲目（需配套 API 支持 `/song/quality`）。
- 配套 API 兼容：`/health` 新增 `sharedLoginScope`；酷狗/网易云/B站/酷我/汽水/YouTube 的 `/cookies` 与 `/cookies/clear` 支持主人不传 userKey 时写/清全站共享凭据并返回 `scope/scopeText`。

## v2.2.15

- 新增「全源日推」`#qqm全源日推` / `#qqm日推全部`：并行拉取 QQ音乐 / 网易云 / 酷狗 每日推荐，按 songmid 去重并标注来源，单源失败不影响其他源；修复主音源非 QQ 时 `#qqm日推` 固定走 QQ 的问题。
- 日推/全源日推统一使用与点歌、排行一致的列表卡片（来源标签、选歌按钮与文本兜底）；修复部分框架分支全源日推误调不存在的卡片函数导致始终回退纯文本的问题，外源日推曲按平台正确标注来源。
- 修复详情卡媒体动效视频音频流映射写死 `1:a:0` 导致带音频详情卡生成失败的问题（实际音频是第 3 路输入，应映射 `2:a:0`）。
- 视频卡片全链路耗时日志：点歌列表、选歌、音频准备、浏览器/预烘焙/编码/上传各阶段输出耗时，便于定位「CPU 只短暂满载但总耗时 2–3 分钟」；Node 分支详情卡 QRC 与音频下载改为并行。
- 修复多 CDN 候选下载总耗时无上限：`downloadAudio` 增加总 deadline（默认 `downloadTimeout`），避免坏节点/慢网下按「候选数 × 超时」拖到数分钟。

## v2.2.14

- 低配/手机端视频渲染加固：新增 `QQM_VIDEO_PROFILE=auto|quality|balanced|fast|eco`（`auto` 在 ≤2 核或 ≤2GB 可用内存时自动 `eco`：12fps / `superfast` / crf22），整首编码改为约 4 段 + 动态 worker 池 + 单段独立超时与降档重试，CPU 被抢占时只重试失败小段；215s 整曲单进程模拟 2C 实测 45.63s→33.35s（−27%），高配 11 并发基本无回退。
- 有效 CPU 核数修正与吞吐自适应：读取 Windows 进程亲和性掩码并修正亲和性限流条件，渲染日志输出 `affinity=`；多进程前先跑 120 帧单进程吞吐探针，并行收益不足 1.3× 时自动降为单并发（覆盖亲和性/Job 配额/杀软等不可见限制）；快速管线回退逐帧管线时默认打印告警；Linux/Termux 下 ffmpeg 以 `nice -n 10` 降优先级，Android 可选探测 `h264_mediacodec` 硬编。
- 新增 `QQM_VIDEO_CHUNK_FRAMES` 调节分段长度，`QQM_VIDEO_ENCODER` 支持 `h264_mediacodec`。

## v2.2.13

- 歌词视频默认 fast v2 管线：静态底图 `static_base.png` + 非活动行固定中值透明度 + 预烘焙「时间×列」亮度表 `mask_lut.png`（替代巨型 `geq` 嵌套 if 与 `blend=multiply`）+ 黑胶封面 1° 步进；预烘焙素材体积减半（42.84→21.35MB），预烘焙约快 20%，整曲渲染 22 核 28.1→26.4s、8 核 39.2→35.6s，峰值内存下降 6.6%~17%，画质 PSNR 33.5dB / SSIM 0.990。
- 逐字同步加固：QRC 落盘缓存（系统临时目录、7 天 TTL、失败重试与过期缓存兜底），并支持 TTML / YRC / 增强 LRC 等自带字级时间歌词源；纯起音启发式对齐默认按置信度回退整行高亮，避免逐字跳动。`QQM_QRC_CACHE_TTL_MS=0` 可关闭落盘，`QQM_ACOUSTIC_WORD_CONF` 可调整声学逐字门槛。
- 保留 `QQM_FAST_LEGACY=1` / `QQM_FAST_EXACT_STATE=1` / `QQM_FAST_ART_STEP` 回退与调优开关。

## v2.2.12

- 按手机端实测反馈完善视频渲染调度：`QQM_VIDEO_WORKERS` 显式设置时不再被可用内存估算压回，并输出内存并发提示；新增 `QQM_VIDEO_MEM_RESERVE_MB`（默认 450）与 `QQM_VIDEO_WORKER_MEM_MB`（默认 800）可调。
- 新增 `QQM_VIDEO_X264_THREADS`（默认 2）、`QQM_VIDEO_PRESET`（默认 `veryfast`）、`QQM_VIDEO_CRF`（默认 20）环境变量，并在 README 补充 `QQM_VIDEO_FPS` 等视频渲染环境变量说明；每次歌词视频渲染输出一行 `视频渲染参数` 日志（cores/workers/ft/x264Threads/memMb/encoder/preset/crf/cpus）。
- Linux 真实大小核机器新增可选 `QQM_VIDEO_CPUS`（例如 `4-7`）通过 util-linux `taskset` 绑定 FFmpeg CPU：仅当 `cpu_capacity` 确认 max≥min×1.5 且 util-linux `taskset` 可用时生效，否则原样启动；不再默认按大小核假设自动增加滤镜线程。

## v2.2.11

- 适配手机大小核 CPU 调度：Linux/Android 上读取允许 CPU 列表与 `cpu_capacity`/`cpufreq` 拓扑（Termux 或 sysfs 不可读时按 Android 内核识别，可用 `QQM_CPU_HETEROGENEOUS=1/0` 强制覆盖），避免 Node 低估手机可用核数；大小核机型即使 worker 较少，也把每个 worker 的滤镜线程补到 `ceil(核数/worker)`（最多 4 个），让总线程数超过大核并发数，促使调度器把任务同时铺到大核和小核；普通 x86 机器保持原线程策略。

## v2.2.10

- 修复低内存多核机器视频渲染 CPU 利用率过低的问题：当内存限制使并行 worker 降为 1 而 CPU 核数仍较多时，自动把单个 FFmpeg 的滤镜线程数提升到最多 4 个（2 核机型保持 1 线程）；4 核 2GB 限制实测 Main CD 65.4s、NoneBot CD 75.4s（此前单 worker 单线程约 80–90s），峰值内存 1.45–1.60GB。
- 预烘焙分批改为只按可用内存是否低于 6GB 判断（可用 `QQM_PREBAKE_HIGH_MEMORY=1/0` 强制覆盖），不再额外要求核心数，内存充足的多核机器恢复一次性整表构建以减少预烘焙耗时；低内存机器仍分批预烘焙并关闭 Chromium GPU 合成。

## v2.2.9

- 歌词视频低配内存优化：大精灵表（CD 唱片/磁带等）按行分批预烘焙并在 Canvas 按整数坐标精确拼回整表，避免数百个克隆节点同时驻留 DOM；可用内存低于 3GB 时自动关闭 Chromium GPU 合成（可用 `QQM_CHROME_DISABLE_GPU=1/0` 强制），同进程视频渲染任务改为串行排队。
- 2 核 2GB 限制下实测：四端 CD 均可正常出片，峰值内存由约 3.2–3.5GB 降至约 1.4–1.6GB，黑胶/磁带约 1.3–1.4GB；高内存机器继续使用原一次性整表 GPU 路径，画质与速度不降（22 核 CD：Main 25.8s、NoneBot 26.5s），低内存模式输出规格不变。

## v2.2.8

- 修复主音源切到网易云/酷狗等外部音源后无法点歌、点歌卡片丢失本地曲库结果的问题；多音源点歌、跨源补全和卡片来源展示按 QQ 音乐同等体验对齐，`？？？` 仅保留为界面/主题彩蛋开关。
- 视频卡片渲染适配 FFmpeg 9.x/n9.1（以 `-/filter_complex` 替代已移除的 `-filter_complex_script`），自动兼容旧版 FFmpeg。
- 新增硬件 H.264 编码按平台自动适配：Windows 依次尝试 NVENC/QSV/AMF，macOS 使用 VideoToolbox，Linux 依次尝试 NVENC/QSV/VAAPI；探测失败自动回退 libx264，可用 `QQM_VIDEO_ENCODER` 强制指定，Linux VAAPI 可用 `QQM_VAAPI_DEVICE` 指定设备。

## v2.2.7

- 歌词视频卡片升级为整首完整歌词视频（上限 600 秒）：整首原曲混流，进度条、播放时间与逐字高亮和歌曲 1:1 同步；逐字时间优先取 QRC 官方字级时间，其次取增强 LRC 的显式时间戳，否则按音频起音对齐每个字（低置信度退化为整行高亮）。
- 歌词画面新增情绪标签（五柱图标 + 百分比）、情绪色进度条与全曲副歌高亮带、外语歌中文翻译；黑胶、CD、磁带三种播放器样式。
- 新增「浏览器预烘焙精灵图 + FFmpeg 合成」歌词视频快速引擎并设为默认（失败自动回退浏览器逐帧管线）：高配机器自动并行多段，本机 22 核整首 215 秒约 32 秒出片，2 核机型约 2 分钟，输出规格与画质不变。
## v2.2.5

- NoneBot 卡片新增 `cardOutputMode: "video"` / `"mp4"`：列表、详情与歌词播放器卡可复用 HTML 主题模板，经 Chromium 捕获 60 帧并由 FFmpeg 编码为约 3 秒的无声 MP4（H.264 / yuv420p）；发送时优先 OneBot 视频段，失败回退文件或静态图。
- 原 `cardOutputMode: "motion"` 实况照片保持不变；动效仍要求 `renderEngine: "html"`、Playwright Chromium 与支持 libx264 的 FFmpeg，Pillow 回退路径仅输出静态图。

## v2.2.4

- NoneBot 分支完成全量功能迁移：多音源点歌与跨平台补歌、平台账号与任务、订阅定时、主音源切换、自建 Navidrome/OpenSubsonic、AI 翻唱、MCP 工具接入、本机曲库 WebUI 与 OneBot V11 语音/文件投递均已就绪。
- 歌词卡片随封面呈现流体背景，短歌词双列、长歌词三列，居中排列；过滤误入正文的日文注音标签，减少不必要的分页。
- 切换主音源后，相关指令和提示跟随切换。新增网易云、酷狗的浏览功能及 B 站点歌、MV 支持，新增平台接口需配合新版 API。
- 修正本地曲库显示和网易云音频下载请求，下载失败时按实际音源提示，不再统一引导 QQ 音乐登录。

## v2.2.3

- 将各平台音质设置移到全局音源旁，网易云可独立选择自动、标准、极高、无损或 Hi-Res，实际档位取决于账号和曲目。
- 恢复切换全局音源后的跨平台补歌，显式指定平台时仍只搜该平台。
- 选歌后优先投递语音和文件，再发送附加歌词卡；优化网易云音频下载和失败提示。
- 修复实况照片播放时左上角设备偶发闪烁的问题。

## v2.2.2

- 点歌列表、详情和完整歌词播放器支持黑胶唱片、CD 光盘、磁带三种样式，缺少歌曲封面时使用插件图标。
- 新增默认关闭的实况照片开关，优化长卡与动效渲染；生成失败回退静态照片，聊天平台可能不保留动效。
- 优化 QQBot 点歌按钮及消息回退。
- 在 AstrBot 插件配置中选择播放设备及实况照片开关。

## v2.2.1

- 全局音源可切换到 B 站，支持中文简称和拼音缩写，如 #qqm源 哔哩、#qqm源 wyy、#qqm源 kg。
- 网易云、酷狗等平台独立保存音质偏好；状态卡显示登录后可选档位，不再把默认 128K 当作实际音质。实际取流以曲目与账号权益为准。
- 汽水扫码遇到限流会等待重试，确认凭据生效后才报告成功。
- 私聊 #qqm苹果登录 查看绑定指引，#qqm苹果状态 区分服务离线、未登录和订阅状态。请同步安装配套 API 热更新，并重启服务。

## v2.2.0

- 新增可选的 AI 翻唱命令 `#qqm翻唱 歌名` 和 MCP 工具 `qqmusic_sing`，默认关闭，不改变普通点歌。
- 支持本地 RVC、翻唱网关、MiMo 歌词演唱和兼容 OpenAI 的 TTS 朗读。后台受理不代表已发送，失败不回退原唱。详见[配置指南](docs/ai-sing.md)。

## v2.1.35

兼容 AstrBot 4.30.4 的 MCP 工具命名和手动接入会话绑定。新增可选判断模型预筛（默认关闭）。aiocqhttp 长语音被拒后分段投递，文件支持跨目录内联上传和压缩重试，超时不重复发送。

## v2.1.34

MCP 点歌回执、订阅一致性与实例隔离（2026-12-11）。

- MCP 点歌（`qqmusic_play` 及媒体类 action）返回结构化回执：`ok`、`status`、`audioSent`/`videoSent`、`code`、`stage`、`detailSent`、`cardSent`、`downloaded`。详情卡、列表卡和提示文案不再算音频投递成功；未发出媒体时按 download/validate/transcode/send_voice/send_file/preflight/resolve 阶段返回失败码，模型不得把「卡片已发」当成点歌成功，也不自动重放。
- 发送前预检当前会话是否存在可用语音/文件通道；详情卡渲染增加 8 秒上限且失败只记日志、不阻断音频；OneBot `upload_group_file`/`upload_private_file` 识别 `retcode`/`status` 非成功回执，失败后再走消息文件段。
- MCP 结果校验：`qqmusic_play` 只有 `audioSent=true` 才视为成功；`isError` 或缺少音频回执时返回 `UNCONFIRMED_NO_RETRY`，不把通用 `ok` 当播放成功；系统提示明确卡片与音频的区别。
- 订阅：扫描失败不再把旧快照合并进 `known`；只把实际公告的前三首记为已知；推送前重新读取订阅状态，退订/删除任务后不再发送；通知未确认成功时保留未通知歌曲，下轮重试。
- `ApiClient` 每实例持有，协议函数通过 task-local 绑定当前实例；登录、功能、曲库、Subsonic、投递下载均走插件实例，重载/并发不再串配置或关闭其他实例会话。`download_audio` 用 `readexactly` 读取完整嗅探头，短读时用部分数据判断。
- 四套主题新增 `qqmusic-summary.html` 摘要模板，内容卡与主题配色一致。
- 测试：新增 `tests/test_functional_integrity.py`（9 项）、`tests/test_mcp_play_flow.py`、`tests/test_ui_audio_reliability.py`；真实 AstrBot 4.29.4 下 152 项全量回归 + 9 项完整性检查通过，四主题实渲染通过。真实账号扫码与音频实发仍未逐平台验收。

## v2.1.33

多平台音质档位与命名口径（2026-12-11）。

- B站 档位补全：按大会员账号真人登录实测登记 auto/64/132/192/dolby/flac 六档（30280=192K AAC-LC、30232=132K、30216=64K HE-AAC、大会员按视频下发 30251=FLAC 1367~2973kbps、dash.dolby.audio 30250=杜比全景声 1025kbps），此前只有 192/flac 两档；点名档位走偏好表，缺轨按表回落。
- 音质名按**平台自己的口径**：`quality.py` 新增 `platform_quality_label` 与 `requested_quality_label`——外平台显示原生档位名（网易云「无损」、B站「杜比全景声（要大会员）」），不再拿 QQ 表套所有平台，也不再回显英文档位值；失败/降级回显同样从 API 回包的 qualityOptions 取平台名（不抄第二份档位表）。
- `_conf_schema.json` 各平台档位选项按自家口径修正：汽水 highest/lossless/hires、咪咕 PQ/HQ/SQ、酷我 128/320/flac（此前是点了也落不下去的旧值）；QQ 侧同步官方改名「臻品母带4.0」。
- 配套 API（qqmusic-api-enhanced）同步：`/song/url` 回 qualityLabel 与全档位 qualityOptions，外平台失败回包也带档位清单；新增 `GET /song/quality` 档位菜单目录（零 vkey 请求）。
- 测试：新增 `tests/test_quality_labels.py`（8 项）；临时目录支持 `QQM_TEST_TMP` 覆盖，受限环境可跑全量；真实 AstrBot 4.29.4 下 134 项回归全部通过（含发布不变量）。

## v2.1.32

登录/状态域拆分、API 客户端实例化与渲染资源缓存（2026-12-10）。

- `login_flow.py` 新增 LoginDomain：登录任务注册/防覆盖、二维码与 Web 二维码轮询（含伪扫码过滤、失效熔断）、登录成功处理、状态卡数据与脱敏工具；main.py 从 3332 行降到 2714 行，@filter 命令入口全部原地保留（AstrBot 按定义模块绑定 handler，不破坏注册）。
- `api.py` 新增 ApiClient：HTTP 会话与配置访问器收敛到单实例，`open_client`/`close_client`/`set_config_getter` 保持兼容包装，生命周期归插件；新增实例语义回归测试。
- `render.py` 新增 _TextCache：HTML 模板与 art-template 脚本按 mtime/size/ino 指纹缓存、LRU 上限、线程安全，读取移入线程，关闭时清理；并发上限与 Pillow 降级机制不变。
- 新增 `docs/adapter-acceptance.md` 真实适配器验收清单与 `scripts/check_shared_resources.py` 跨分支共享资源 SHA-256 校验（首跑：60 一致 / 9 漂移，漂移集中在 karin WebUI 主题）。
- 本地 126 项回归全部通过；真实账号扫码与音频、视频、文件实发仍未逐平台验收。

## v2.1.31

MCP 调用与失败诊断修复（2026-12-08）。

- 始终以 MCP 服务端原始工具名绑定当前会话和发送调用，避免 SDK/模型侧工具名被前缀化或改名时在调用前失败。
- 状态区分配置、连接、参数、会话绑定和传输阶段；明确 MCP 发送尝试计数，避免把 AI 选中任务误当成已调用工具，不输出原始异常或凭据。
- 兼容仅文本 JSON 的 MCP 回执；协议失败不能被内容中的成功标志覆盖，无效成功值拒绝，真实失败码保留。
- 保留事件鉴权、当前私聊/群聊隔离、重复请求去重和不确定结果不重放。
- 本地 117 项回归及真实 SDK 安装包加载验证通过；尚未确认用户现场 AS 版本/错误日志，不保证已定位其线上唯一根因。主题、API 与现有模型配置不变。

## v2.1.30

帮助与主题纠正、自然语言 MCP 执行兼容流程及 WebUI 开关（2026-12-07）。

- 精简总帮助，保留常用分类别名与完整分页；恢复四套主题各自原有的帮助卡设计，不再强制替换主题布局。
- MCP 增加当前框架模型生成 JSON 任务计划的兼容执行路径，经校验后调用标准 MCP，将执行结果回到原私聊/群聊；保留原生工具路径，防重复投递，模型不能指定发送目标或凭据。
- 默认开启 mcpSemanticExecute，但仍需主人开启 MCP；每条非命令文本会额外消耗一次模型判定，最长 15 秒，可单独关闭。此模式不等同于模型原生 tool_calls。
- 本地曲库 WebUI 的设置页新增 MCP 总开关，保存即应用客户端/业务桥启停；显示真实连接状态，失败不伪报成功，不回显 MCP Token。
- 两份 AS 的本地测试、浏览器交互和真实 SDK 安装包加载验证通过；未使用线上模型与 QQ 账号完成真实任务验收，MCP 就绪不代表任务已执行。
- 配套 API 热更新另行打包：北京时间日志、无效二维码背景拒绝；扫码登录仍未通过稳定性验收。

## v2.1.29

框架 AI 实际接入与统一帮助（2026-12-05）。

- 开启 MCP 后由框架原生客户端连接标准 stdio 服务，在当前 `on_llm_request` 请求注入 39 个真实事件绑定工具，无需手填 MCP JSON 或上下文凭据。
- 增加 `#qqmMCP 开启/关闭/状态/重连`，Token 首次自动生成；仅主人可更改接入。重载回收资源，失败不自动重放。
- 总帮助、分类帮助、完整手册统一使用共享目录；`#qqm帮助 全部 2` 与分类页码每页最多 12 项，主人功能按权限过滤。
- 四个主题及浅色/深色帮助卡统一布局，仅保留主题配色；长命令换行，不再截断前 8 项，图片与文字回退同源。
- 更新 AI 插件索引核实、接入流程、工具选择和诊断文档。MCP 就绪不等于模型已选择工具或媒体已成功发送。
- 保留 `#qqm源` 全局默认、酷狗与 Navidrome/OpenSubsonic 能力。本次无需新增 API 热更新；既有多源功能仍需配套 API。
- 本地 SDK/事件契约、功能回归和主题渲染验证通过；未宣称已验收用户线上模型、机器人账号和音乐平台实发。

## v2.1.28

MCP 与全局音源（2026-12-04）。

三端统一发布 2.1.28；自建音乐和跨平台排行榜需同步更新配套 API。

- 删除旧的四个原生 AI 工具注册，提供官方 SDK stdio MCP 服务及 39 个独立功能工具，支持当前私聊与群聊。
- 使用回环业务桥与独立 Token，真实事件注入一次性上下文，拒绝任意身份/发送目标与跨会话引用。
- 增加 `mcpEnable`、`mcpToken`、`mcpPort`、`mcpAllowPlay` 配置，默认不启动业务桥。
- 保留原有功能权限与凭据脱敏；音频投递与图片卡结果分开判断，超时不自动重试。
- 详细配置、工具目录和迁移方法见 [MCP 接入指南](docs/mcp/README.md)。

- 新增主人可切换的全局 `primaryProvider`，QQ音乐/网易云的搜索、点歌、排行榜及 MCP 默认查询统一；显式平台命令与旧引用保留原渠道。
- 后端排行榜增加网易云来源；校验返回来源，不静默回退QQ，修正网易云榜单字段保留及原生卡误投风险。

- 统一 `#qqm源` 全局切换，支持酷狗与自建音乐；新增 `qqmusic_source`，主人权限与 `confirm=true` 双重约束。
- 新增 Navidrome/OpenSubsonic 搜索、私有音频代理、歌词和只读库浏览，增加8个专用MCP工具；凭据仅后端配置，不自动存入公共曲库。
- 自建ID绑定服务器/账号/进程作用域，身份变化后拒绝旧引用；补酷狗榜单目录及 ku_ 哈希映射。

## v2.1.27

三端统一版本，接入网易云与酷狗真实时长及每日平台任务。

- 新增管理员专用的网易云、酷狗时长和平台任务命令；网易云支持歌曲、专辑、歌手目标，个人槽位与独立绑定 Token 全程一致，不借公共账号。
- 支持查询任务目录、手动执行签到及已达标奖励领取、执行历史、停止，以及默认关闭的北京时间每日计划；任务由配套 API 执行，不增加机器人侧定时器。
- 区分平台接收与统计计入；统计缺失显示无法核对，不伪报完成。写请求超时、重启、重复消息和账号变化不会重放已接收或待核对动作。
- AstrBot 保持原生 Python 实现，管理员入口与旧平台选择命令隔离，管理写操作不开放给 AI 工具；发行清单包含新增模块。
- 需同时更新配套 API。平台资格、每日额度与风控仍由平台决定，真实账号时长计入与奖励到账尚未验收。

## v2.1.26

新增 AI 自然语言调用，复用 AstrBot 已配置的模型。

- 新增 AstrBot 原生 AI 工具：能力查询、歌曲搜索、当前会话点歌，以及歌词、歌手/专辑/歌单、榜单、演出、统计与 MV 等功能；复用框架已配置且支持工具调用的模型。
- 新增 `aiEnable`、`aiAllowPlay` 开关；搜索引用按平台实例/会话/用户隔离、10 分钟过期，保留原渠道，不允许跨会话投递。
- 工具不暴露凭据、内部下载地址或本地路径，不开放配置、账号写操作、任务修改及演出同步；命令响应不再中断 AI 工具循环，音频投递状态与卡片投递状态分别记录。
- 补齐 README 的 AI 配置说明、调用示例和权限限制；新增 25 项回归测试，验证工具注册、参数、查询、投递状态、会话隔离及敏感信息过滤。
- 本地全量 55 项测试通过；AstrBot 4.29.4 发行包加载、工具绑定和热重载通过，未逐一验收真实模型厂商 API 或真实平台账号。

## v2.1.25

详情卡恢复本地曲库来源标识。

- multi / nebula 主题的点歌详情卡按 `local` / `channelKind` 显示「本地曲库（原文件）」，不再误显示为「QQ 音乐（你的账号）」。
- 本地详情卡保留来源、版本与音质信息；三端数据与模板同步。
## v2.1.24

修复文件发送开关无效与官方 FLAC 校验失败。

- aiocqhttp 文件优先走 `upload_group_file` / `upload_private_file`，不再依赖会被 NapCat/Lagrange 静默吞掉的 File 消息段；`uploadFile` 开关真正生效。
- QQ 官方/公众号等被动回复平台：语音与文件都发送；文件优先原始无损文件，官方接口拒绝大 FLAC 时自动降级压缩 MP3。
- 识别 ID3v2 标签后的 `fLaC`，语音统一转 128K MP3，避免把 FLAC 交给语音组件触发 `invalid sync code`。
- 下载校验 `Content-Length`；`ffprobe` 验证失败时按音质逐档回退（320 / m4a / 128），仍失败才提示，不再发送坏音频。
- Yunzai/Karin 同步质量回退逻辑；三端版本统一到 2.1.24。
## v2.1.23

审核合规修复与 Yunzai 锅巴侧栏修复。

- AstrBot：按上架审核要求删除 `render.py` 的 `logging` 回退，仅保留 `from astrbot.api import logger`；新增发行测试禁止内置 `logging`。
- Yunzai：修复锅巴侧栏「QQ音乐管理」未出现的问题——改为给真实 DI `systemService` 追加菜单、路由 path 去掉 `/guoba` 前缀、iframe 相对资源改用 HttpOnly Cookie 鉴权。
- 三端版本统一到 2.1.23；AstrBot 26 项测试与 ZIP 冒烟、Yunzai 锅巴控制台测试、Karin `npm test` 均通过。
## v2.1.22

三端内容与版本同步。

- WebUI 的 `localStorage` 回退同步到 Yunzai/Karin，三端 `app.js` 现在内容一致（bridge 仍按框架区分）。
- AstrBot 发行包字体子集与 16 MiB 审核修正纳入本版本：ZIP 13,384,526 字节（12.76 MiB）。
- 版本统一到 2.1.22；AstrBot 26 项测试、发行 ZIP 冒烟、Yunzai WebUI/多适配器测试、Karin `npm test` 均通过。
## v2.1.21

修复 AstrBot/icqq 群列表读取，并对三端统一 WebUI 再做一次一致性回归。

**修复**

- 适配 icqq `get_group_list()` 返回 `{群号: Group}` 以及对象行：本地曲库页现在能显示 icqq 群，不再永远落到“手动填写群号”。
- 群列表解析同时兼容 `{data/groups/list: [...]}` 包装、对象属性缺省与成员数字段异常。

**校验**

- AstrBot 26 项单元测试通过（新增 API 设置保存、icqq 群对象解析用例）。
- Yunzai WebUI/多适配器/票务/统计/勋章/语音等脚本全部通过；Karin `npm test` 通过。
- WebUI 静态文件与 Yunzai/Karin 逐字节一致（仅 AstrBot 的 bridge 与 sandbox localStorage 回退不同）。
- 发行 ZIP 110 项，真实框架加载、帮助分发与热重载通过。

## v2.1.20

与 Yunzai / Karin 对齐到 2.1.20；本分支作为 AstrBot 插件的源码分支，修复同步到 `astrbot_plugin_qqmusic_ref`。

- 本地曲库 WebUI 统一为「曲库检索 / 发送任务 / 说明」，与 Yunzai / Karin 同一套 HTML/CSS/JS 和 logo。
- 补齐 poster / ticket / medal / listening / platform / platforms / guide 主题模板与 shared/ticket 片段。
- 修复歌词卡片 camelCase 传参导致的 `#qqm歌词` 报错。
- 恢复 OneBot 文件发送失败后的 upload_group_file / upload_private_file 降级。
- 修复 sandbox iframe 下访问 localStorage 导致页面初始化中断。
- 打包清单补入 views/library 与 resources/，发行包不再缺 WebUI 和卡片资源。
- AstrBot 发行包字体精简为 GB2312 + Big5 常用字子集，ZIP 降到 12.8MB，满足插件市场 16 MiB 限制。

## v2.1.18

首个 AstrBot 版本，沿用迁移基线版本号。

**本地曲库 WebUI**

- 新增「本地曲库点歌」视图：搜索 API 本地曲库、批量勾选歌曲、按适配器切换群列表、发送到群，并查看每个群的结果。
- 三平台统一管理页：Yunzai / AstrBot / Karin 共用同一套 HTML、CSS 和主逻辑，AstrBot 通过原生 WebUI bridge 接入，仅保留框架差异。
- 统一「API 设置」页，只配置 API 地址和 Token；未配置 Token 时搜索/发送在服务端返回 `TOKEN_REQUIRED`，不会请求 API 本地曲库。
- 群目标支持 `适配器|账号|群号`；只展示当前在线且有群列表的适配器，没有群列表接口的适配器会明确提示。
- 页面只提交曲库 ID 和群号，带 token 的音频地址由服务端按 ID 重新获取，不回传浏览器；发送任务在后台执行。

**播放与卡片**

- 支持多音源点歌、歌词、MV、分享解析、演出票务、订阅、定时点歌、点歌统计、勋章查询和账号操作。
- 卡片复用 Yunzai/Karin 的 HTML 主题（classic / apple / nebula / multi，含深色与时段底色），默认用 Chromium 渲染；缺少 Playwright/浏览器时自动回退 Pillow，不需要 Node.js。
- 发行包内置 `views/library`、`resources/vendor`、CJK 字体和图标，离线环境也能渲染同一套卡片。
- 普通登录只发送 QQ 码；微信和 App 登录指令使用 QQ 音乐 App 扫码通道。

**平台与投递**

- 采用 AstrBot 原生 Python 插件接口，按在线平台枚举群聊，并按适配器能力投递语音、视频和文件；不支持时降级。
- 适配器投递、曲库发送任务、后台重载和发行 ZIP 加载均做了本地冒烟测试；真实账号扫码与跨平台实发仍需按目标平台逐一验收。

**迁移范围**

- QQ 群「一起听」、平台时长上报未迁移。
- 损坏曲库音频可尝试回退官方同曲，不会自动覆盖原文件。
- 更新日志可在 AstrBot 插件管理查看，管理员也可用 `#qqm更新日志` 查看当前安装版本。
- 迁移差异详见 [README](README.md#迁移差异)。
