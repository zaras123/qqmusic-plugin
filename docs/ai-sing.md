# AI 翻唱 / 歌词演绎

默认关闭，升级不改变普通点歌。AstrBot 管理员在插件配置中搜索「AI 翻唱」，NoneBot 则是在 `.env` 的 `QQMUSIC` 配置项中填写下表的同名键（如 `{"aiSingEnabled":true,"aiSingProvider":"gateway","aiSingModel":"sing-song","aiSingBase":"https://.../v1","aiSingKey":"..."}`）；选下列一种服务并填好对应项，再打开 aiSingEnabled。初次测试保留 aiSingAdminOnly=true。需要 PATH 中有 ffmpeg，建议同时安装 ffprobe；开启语音或文件发送，适配器须支持相应媒体（NoneBot 分支为 OneBot V11 的语音/文件）。先确认普通点歌可用。

- 直接发「#qqm翻唱 歌名 歌手」，取第一个搜索结果，不需要 MCP。普通「#qqm播放」仍发送原曲。
- 自然语言「请你翻唱《歌名》」需要启用 MCP 并使用可调用工具的任务入口（NoneBot 为 `#qqmAI`、`run_music_task` 或宿主注册的规划器），同时满足 `mcpAllowPlay` 与权限开关。qqmusic_sing 接受 keyword，或本人当前会话的 search_id + index。模型、音色、路径、接收者不能通过聊天指定。
- queued 只是受理，后台生成后发回原会话。一次制作一个任务，忙时拒绝，不排长队；用户冷却默认 60 秒。生成总超时 15 分钟，插件卸载会取消。失败不回退原唱，不自动重试计费接口。成品沿用插件语音、文件和延迟清理设置，长音频建议开启文件发送。
- aiSingSeconds 默认 60，最长 600 秒；RVC 和网关可设 aiSingStart（秒），例如 45 跳过前奏。歌词模式从首行开始，限制前 600 字并裁剪成品，计费可能按提交文本计算。

## 本地 RVC：保留选中音频的旋律与伴奏

1. 在机器人插件目录以外建立独立 Python 环境，按 [RVC 20240604](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI/tree/20240604) 配好依赖、.env、HuBERT 和 RMVPE。接口是 tools/infer_cli.py，不是新版 WebUI 的启动命令。将获得授权且来源可信的 .pth 放入 assets/weights。不要加载用户上传的权重。
2. 同一环境安装兼容的 Demucs 4，先在 RVC 根目录用该环境的 Python 跑通「python -m demucs.separate -n htdemucs --two-stems vocals -o stems clip.wav」，完成分离模型下载。再试「python tools/infer_cli.py --input_path stems/htdemucs/clip/vocals.wav --opt_path converted.wav --model_name singer.pth --f0method rmvpe --index_rate 0」。先验证本地推理可用，插件不会自动安装或训练模型。
3. 填 aiSingProvider=rvc，aiSingPython=/opt/rvc/.venv/bin/python，aiSingRvcRoot=/opt/rvc，aiSingModel=singer.pth。可选 aiSingIndex 为 .index 绝对路径，aiSingPitch 为 ±12 半音（默认 0）。路径必须在机器人所在系统或容器内可见。无需第三方 Key。
4. 流程为音源下载 → 截取 → Demucs 分离 → RVC 人声转换 → FFmpeg 与伴奏混合。原曲沿用下载上限 150 MiB。建议先用 15 秒。低内存、无 GPU 主机优先选远程网关。

## 第三方服务

aiSingBase 填含 /v1 的根地址，不填接口后缀或请求参数；只允许 HTTPS 或回环 HTTP。aiSingKey 填该服务密钥，不用 QQ 音乐凭据。禁止重定向，单次响应上限 32 MiB（含 JSON 和 Base64）。仅使用有权处理和分享的歌曲、歌词和音色；第三方会收到下述数据且可能收费。

| aiSingProvider | 配置与实际效果 |
| --- | --- |
| gateway | 参考 [DeepSeek Sing](https://github.com/leicanxi/astrbot_plugin_deepseek_sing) 的同步 /chat/completions，aiSingModel=sing-song，aiSingVoice 填网关音色 ID。发送歌名、歌手与片段参数，网关自行找歌，不保证与所选录音版本一致。返回 message.content 为含 source.url 的 audio JSON。音频只允许同源或 aiSingMediaOrigin 指定的一个可信源，下载不携带密钥。 |
| mimo | 参考 [MiMo TTS](https://github.com/SteveBaka/astrbot_plugin_mimo_tts)，aiSingBase=https://api.xiaomimimo.com/v1，aiSingModel=mimo-v2.5-tts，aiSingVoice=mimo_default。向 /chat/completions 发送 aiSingStyle 和带 (唱歌) 标签的歌词，解码 message.audio.data。模型自由演唱，不保证原曲旋律。 |
| speech | OpenAI 兼容 /audio/speech，按服务填 aiSingModel、aiSingVoice，发送歌词，要求返回二进制 MP3。普通 TTS 只朗读，不会还原原曲。 |

歌词模式需要 QQ 音乐曲目和可用歌词。遇到 HTTP 401 检查服务密钥；媒体来源未授权时先核对网关返回的域名再配置，勿填写带签名的下载链接。切换模型或关闭插件前请等待当前制作完成。
