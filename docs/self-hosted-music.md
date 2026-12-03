# Navidrome / OpenSubsonic 自建音乐（2.1.28）

三端插件通过配套 API 连接一个管理员配置的 Subsonic/OpenSubsonic 服务器。Navidrome 使用同一协议适配；并未逐一验证用户的实际服务器版本。

## 后端配置

在 **API 服务** 的私密环境配置中填写，不要发到聊天/MCP，也不要提交真实值：

```dotenv
SUBSONIC_URL=http://127.0.0.1:4533
SUBSONIC_USERNAME=
SUBSONIC_PASSWORD=
SUBSONIC_API_KEY=
SUBSONIC_SHARED=0
```

用户名+密码或 API Key 选择一种；API Key 方式仅适用于服务器支持该 OpenSubsonic 扩展时，客户端不会混发用户名/token。密码模式使用每请求随机盐和 `md5(password+salt)`，不发明文密码参数。协议依据：[Subsonic 认证](https://subsonic.org/pages/api.jsp)、[OpenSubsonic API Key](https://opensubsonic.github.io/docs/extensions/apikeyauth/)。

`SUBSONIC_URL` 填服务器根地址，可带部署子路径；也兼容末尾 `/rest`。不允许URL内嵌用户名/密码、查询串或片段。允许管理员固定配置本机/LAN服务器，不接受模型指定目的地址；不跟随重定向，保持TLS证书校验。在公网或不可信网络使用HTTPS，不建议传输凭据的HTTP连接。

默认 `SUBSONIC_SHARED=0` 只允许 API 主密钥访问。需要让其他已鉴权 API 凭据使用时，管理员明确设置 `SUBSONIC_SHARED=1`。这是**一个服务级音乐库账号**，不是按聊天用户分别登录的私库；共享前确认可向这些用户展示库和收藏。更新环境后重启API；不要关闭TLS验证代替修复证书。

插件仍使用原有 `apiBase` / `apiToken`，不直接持有自建服务器密码。开启多平台并启用 `subsonic` 后，主人可用 `#qqm源 Navidrome` 作为全局默认，或单次 `#qqmNavidrome点歌 关键词`。

## 普通命令

```text
#qqm自建 状态
#qqm自建 歌手 关键词
#qqm自建 专辑 关键词
#qqm自建 专辑详情 ssa_接口返回的ID
#qqm自建 歌单
#qqm自建 歌单 关键词
#qqm自建 歌单详情 ssp_接口返回的ID
#qqm自建 随机
#qqm自建 收藏
```

专辑/歌单详情、随机和收藏生成歌曲列表，之后按原有 `#qqm听1` 选曲。普通命令不依赖 `mcpEnable`。MCP 的 `qqmusic_search` / `qqmusic_play` 可显式传 `source: subsonic`，或跟随全局音源。

## 独立 MCP 工具

- `qqmusic_subsonic_status`：状态，不回服务器地址/凭据。
- `qqmusic_subsonic_artists`：歌手检索/列表。
- `qqmusic_subsonic_albums`：专辑检索，或按歌手 ID；也支持 newest/frequent/recent/random 等专辑列表。
- `qqmusic_subsonic_album`：专辑详情及当前会话歌曲引用。
- `qqmusic_subsonic_playlists` / `qqmusic_subsonic_playlist`：只读歌单目录和详情。
- `qqmusic_subsonic_random` / `qqmusic_subsonic_favorites`：只读歌曲选择与收藏，不自动播放，不执行star/unstar。

歌曲列表提供十分钟、当前用户/会话隔离的 `search_id`，使用现有 `qqmusic_play` 播放。目录 ID 不包含服务器凭据，绑定服务器/账号及 API 进程作用域；配置身份变化或 API 重启后请重新浏览。

## 安全与限制

音频通过原 API 鉴权代理，服务器认证参数不返回给插件或模型。不自动把私库音频存进公共自动曲库；不把私库放进 QQ 的自动跨平台补歌。媒体投递仍遵守 `mcpAllowPlay` 和原有音频开关。

不开放服务器扫描、账号/密码修改、歌单增删、收藏写入、jukebox控制或任意REST方法。公共音乐平台排行榜不是统一Subsonic能力，会明确提示使用专辑、随机或收藏。部分服务器缺少可选歌词方法时，以实际支持为准，不将不支持伪报成功。

实现依据：[search3](https://opensubsonic.github.io/docs/endpoints/search3/) 和 [stream](https://opensubsonic.github.io/docs/endpoints/stream/)。本次本地 HTTP 夹具覆盖了鉴权、浏览、歌词、音频代理/Range、重定向拒绝、来源隔离和身份变化；未连接用户的真实自建实例。
