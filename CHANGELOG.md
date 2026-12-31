# 更新日志

这里只记录本框架分支的近期改动，不复制其他框架的历史。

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
- 新增 `planBalancedChunks`（Python 为 `_plan_balanced_chunks`）：默认按 worker 数把帧均分成恰好每 worker 1 段（长度差 ≤1），消除尾段空转；120 帧探针只在段数多于一轮时启用，不再白亏一次启动。同机实测 4 核 NVENC 46s→28.6s（-38%）、8 核 33s→24.5s（-25%）、4 核 libx264 65s→52s（-20%）、8 核 libx264 65s→38s（-41%），CRF0 逐帧 PSNR ≥86.7dB 内容等价。

## v2.2.30

- 修复 Karin / pnpm 隔离宿主下 puppeteer-core 无内置 Chromium 导致 `An executablePath or channel must be specified for puppeteer-core`：`resolveExecutablePath` 扫描 puppeteer/playwright 缓存目录、支持 `QQM_CHROME_PATH` / `CHROME_PATH` / `QQM_CHROME_CACHE_ROOT`，并优先取完整版 puppeteer 自带路径；配套回归测试。
- 视频卡片渲染性能优化：预烘焙合成素材改为 phase2 结束时一次性批量回传落盘（消除 headless 逐张 `exposeFunction` 回传约 1.7s/张的节流），缓存 `setDeviceMetricsOverride` 视口避免重复全页重排，workerPool 改为回退逐帧管线时懒预热；新增 `QQM_VIDEO_DEBUG` 阶段/素材耗时诊断。同参数端到端实测 185.6s → 128.8s（-30.6%），输出视频字节完全一致。

## v2.2.29

- 修复 Karin / pnpm 隔离宿主下 puppeteer 25.x 纯 ESM 解析失败导致歌词视频卡一直不出：`puppeteerRoots()` 扫描宿主与 `.pnpm` 包目录，`loadPuppeteerAsync()` 按 ESM 入口加载，移除裸 `import('puppeteer')` 兜底；找不到时明确提示跳过视频卡。配套 `scripts/test-puppeteer-load.mjs` 回归测试。
- 外部音源把 CDN 直链误当歌名/歌手/专辑时过滤，列表卡不再打印 `https://...` 乱码；配套回归测试。
- 歌词播放器卡在释放临时音频前等待声学分析读完，避免 `qqmv_*.flac` 被提前删除导致高潮检测报 `No such file or directory`。
- Karin WebUI 分组补齐短副标题，手风琴标题/副标题适配手机窄屏折行；配套回归测试。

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
- 同步 TS 源码并重建 dist，新增重影与档位回归测试。

## v2.2.23

- 卡片输出方式只影响歌词播放器卡：点歌列表 / 解析 / 详情等卡片在实况照片 / 视频档下也一律静态图片。
- 完整音频验收：取链结果带 `durationSeconds`，发送前按原曲时长核对并拒绝明显偏短的试听片段；本地曲目被 API 判为片段（409）时自动用同 songmid 改走在线音源。
- 渲染与 FFmpeg 改走 Karin 官方来源：静态卡片优先用 node-karin 的 render 管理器（插件市场安装的 `@karinjs/plugin-puppeteer` 等渲染器），没有渲染器时回落直连 Puppeteer；FFmpeg / FFprobe 优先用 `@karinjs/plugin-ffmpeg` 导出的路径，其次 `.env` 的 `FFMPEG_PATH` / `FFPROBE_PATH`，最后找 PATH。实况照片与歌词视频仍用直连 Puppeteer。
- 框架适配：按 node-karin 的 AdapterStandard / AdapterProtocol 识别 milky / satori / conwechat；修复 API 拒绝下载时 `apiRejectReason` 未声明的 ReferenceError。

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
- 歌词画面新增情绪标签（五柱图标 + 百分比）、情绪色进度条与全曲副歌高亮带、外语歌中文翻译；黑胶、CD、磁带三种播放器样式均保留开场开合与播放动画。
- 新增「浏览器预烘焙精灵图 + FFmpeg 合成」歌词视频快速引擎并设为默认：失败自动回退原浏览器逐帧管线；高配机器按核数与内存自动并行多段，本机 22 核整首 215 秒约 32 秒出片，2 核机型约 2 分钟，输出规格与画质不变。
- 补充多音源浏览与三音源 MV 的接入说明文档（docs/platform-features.md）。
## v2.2.4

- 歌词卡片随封面呈现流体背景，短歌词双列、长歌词三列，居中排列；过滤误入正文的日文注音标签，减少不必要的分页。
- 切换主音源后，相关指令和提示跟随切换。新增网易云、酷狗的浏览功能及 B 站点歌、MV 支持，新增平台接口需配合新版 API。
- 修正本地曲库显示和网易云音频下载请求，下载失败时按实际音源提示，不再统一引导 QQ 音乐登录。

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
- 恢复 Karin 原生插件配置表单，独立曲库管理页保留。

## v2.2.1

- 全局音源可切换到 B 站，支持中文简称和拼音缩写，如 #qqm源 哔哩、#qqm源 wyy、#qqm源 kg。
- 网易云、酷狗等平台独立保存音质偏好；状态卡显示登录后可选档位，不再把默认 128K 当作实际音质。实际取流以曲目与账号权益为准。
- 汽水扫码遇到限流会等待重试，确认凭据生效后才报告成功。
- 私聊 #qqm苹果登录 查看绑定指引，#qqm苹果状态 区分服务离线、未登录和订阅状态。请同步安装配套 API 热更新，并重启服务。
- 兼容 art-template 默认导出，修复状态卡无法渲染的问题。

## v2.2.0

- 新增可选的 AI 翻唱命令 `#qqm翻唱 歌名` 和 MCP 工具 `qqmusic_sing`，默认关闭，不改变普通点歌。
- 支持本地 RVC、翻唱网关、MiMo 歌词演唱和兼容 OpenAI 的 TTS 朗读。后台受理不代表已发送，失败不回退原唱。详见[配置指南](docs/ai-sing.md)。
- Karin 设置页新增翻唱配置；本地 Python 和模型目录仅通过运行配置文件设置。

## v2.1.35

MCP 点歌按实际音频回执返回 audioSent、downloaded、stage 和 code。试听与视频分开判断，适配器明确拒绝或仅收到卡片时不再判为成功。

## v2.1.34

MCP 点歌回执、订阅一致性与回执泛型（2026-12-11，与 main 分支同源并重新构建 `dist`）。

- MCP 点歌结果按媒体是否真正发出返回结构化回执：媒体类 action 区分 `audioSent`/`videoSent`，卡片、图片和文案不算投递成功；成功返回 `ok:true`/`status:"sent"`/`code:"SENT"`，失败返回 `MEDIA_NOT_SENT` 并保留插件响应文本，提示模型不要自动重复发送。只读 action 也返回布尔 `ok`。
- 投递侧新增 `qqmusicMcpReceipt` 回执：`deliverSong` 在成功、下载失败、发送失败、无链接等出口上报 `ok`/`downloaded`/`audioSent`，工具层据此判定，不再用「有没有回复」推断音频已发出；`publishMcpDelivery` 使用泛型保留原返回字段并附加 `audioSent`。
- MCP 客户端保留结构化错误：工具返回 `isError` 但带明确 `ok:false` 和错误码时返回原始结果，不再被统一的 `MCP_TOOL_ERROR` 覆盖；`ok:true` 与 `isError` 矛盾仍判失败。
- 订阅：扫描失败不再把旧快照合并进 `known`；只记录实际公告的前三首；推送前重新读取订阅，退订/删除任务后不再发送；推送渲染失败回退纯文本前再次确认订阅仍存在。
- 回归：新增 `scripts/test-mcp-contract.mjs`（3 项，媒体/只读回执）；`test-storage-reliability` 增加 2 项（失败扫描不吞新歌、只记录公告前三首）；`npm test`（typecheck + build + 28 项专项）通过，`dist/utils/{mcp-tools,scheduler,send,ticket}` 已同步重建。

## v2.1.33

多平台音质档位与命名口径（2026-12-11）。

- B站 档位补全（大会员账号真人登录实测，与 main 分支同口径）：`utils/platforms.ts` 登记 auto/64/132/192/dolby/flac 六档（30280=192K AAC-LC、30232=132K、30216=64K HE-AAC、大会员按视频下发 30251=FLAC 1367~2973kbps、dash.dolby.audio 30250=杜比全景声 1025kbps），此前仅 192/flac 两档；Karin WebUI 档位选择器随之更新。
- 音质名按平台自己的口径：`utils/quality.ts` 新增 `platformQualityLabel`，`utils/api.ts` 外部分支改用它（API qualityLabel → qualityOptions 按 value 匹配 → QQ 表兜底 → 原样），不再把 lossless 显示成英文或套 QQ 叫法。
- 回归：新增 `scripts/test-quality-labels.mjs`（5 项，跑在构建产物上，先 `npm run build`）；`npm run typecheck` 通过；test.mjs 中档位断言同步更新。

## v2.1.32

存储一致性、调度并发与类型防线（2026-12-10）。

- 存储原子化（tmp+rename+fsync）：损坏 JSON/非法结构保留原文件并拒绝写入，不再静默回空；新增 `updateStore` 同步读-改-写，订阅扫描逐条按最新状态提交，等待网络期间的并发增删不再被旧快照覆盖。
- 配置可靠性：区分文件缺失与解析失败，解析失败回退最近有效配置并保留原文件；保存走原子替换，损坏修复后立即生效。
- 定时调度器：同群严格串行、跨群 3 路有限并发；单任务超时护栏（`scheduleJobTimeoutMs`，默认 120s，只放弃等待不取消底层发送）；新增 `stopScheduler()` 停止接口（清定时器并等待在飞 tick，可重启）。
- 插件基类：仅显式测试模式（`QQM_ALLOW_STUB_BASE=1` 或 `NODE_ENV=test`）允许离线 stub，正式环境加载失败给出含原因/部署检查项/Node 版本的诊断；预加载失败记录日志不再静默。
- 新增独立严格类型检查（`tsconfig.typecheck.json`，覆盖 atomic-file/subscription-state/runtime-init），`test` 串联 typecheck+build+全套件；并发初始化（runtime-init）成功才保留、失败可重试。
- 回归：存储 6 项、配置 4 项、runtime-init 3 项、插件基类模式 2 项、调度运行时 3 项全部落地并本地通过；主题与协议不变。

## v2.1.31

MCP 连接生命周期与回执修复（2026-12-08）。

- 旧 MCP 子进程退出/启动失败不得清除新连接和新请求；按连接实例隔离回调。
- 工具目录要求完整唯一名称集合，重复工具名不再误报就绪。
- 同步/异步管道写失败统一清理等待项并返回明确错误，不输出原始异常，不自动重放。
- 状态增加调用前及发送/返回阶段；Python 客户端兼容旧式文本 JSON 回执，拒绝无效/矛盾成功，显式设置 125 秒单次 MCP 等待。
- 保留当前真实事件鉴权、私聊群聊隔离和 AI 插件专用适配，不擅自改写预设或人格。
- 本地 71 项相关回归、2 项 Python 客户端回归及原有自测通过；Karin 已重新构建，未使用用户真实 AI/音乐账户验收。主题与 API 不变。

## v2.1.30

帮助与主题纠正及面板 MCP 开关说明（2026-12-07）。

- 精简总帮助，保留分类子帮助和完整分页；恢复四套主题各自原有帮助卡设计，不再强制替换主题布局。
- 原生配置面板明确标注 MCP 总开关（AI 工具调用）；关闭停止新调用，不影响普通点歌，按现有连接生命周期重载应用。
- 保留已有 Chaite / ChatAI / agents-plugin 专用工具适配，不改写用户的模型、人格或预设；AS 的额外模型任务计划模式不冒称已经移植到 Node AI 插件。
- 配套 API 热更新另行打包：北京时间日志、无效二维码背景拒绝；扫码登录仍未通过真实账号稳定性验收。

## v2.1.29

框架 AI 实际接入与统一帮助（2026-12-05）。

- 新增官方 Python MCP SDK 托管客户端，支持真实私聊/群聊事件，不猜测自然语言命令或允许模型指定发送目标。
- Karin 对接 Chaite 公开 ToolManager API；主人可用 `#qqmMCP 对接 chaite` 注册专用工具，在当前预设/工具组中启用后调用，不擅自改写模型或人格配置。
- 增加 `#qqmMCP 开启/关闭/状态/重连` 与 `mcpPython` 配置；默认关闭，启用需要安装 Python 3.12+ 和 MCP 依赖，首次自动生成独立 Token。
- 总帮助、分类帮助、完整手册统一使用共享目录；`#qqm帮助 全部 2` 与分类页码每页最多 12 项，主人功能按权限过滤。
- 四个主题及浅色/深色帮助卡统一布局，仅保留主题配色；长命令换行，不再截断前 8 项，图片与文字回退同源。
- 更新 AI 插件索引核实、接入流程、工具选择和诊断文档。MCP 就绪不等于模型已选择工具或媒体已成功发送。
- 保留 `#qqm源` 全局默认、酷狗与 Navidrome/OpenSubsonic 能力。本次无需新增 API 热更新；既有多源功能仍需配套 API。
- 本地 SDK/事件契约、功能回归和主题渲染验证通过；未宣称已验收用户线上模型、机器人账号和音乐平台实发。

## v2.1.28

MCP 与全局音源（2026-12-04）。

三端统一发布 2.1.28；自建音乐和跨平台排行榜需同步更新配套 API。

- 提供官方 SDK stdio MCP 服务及 39 个独立功能工具，支持当前私聊与群聊。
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

- 新增网易云、酷狗个人账号时长、每日计划与平台任务命令，与配套 API 协同运行。
- 平台任务只执行已接入的签到与已达标奖励领取；自动任务默认关闭。
- 平台接收不等于时长计入或奖励到账；真实账号最终计入尚未验收。
