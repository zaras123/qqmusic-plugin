"""Local-library WebUI: search the API library and push selected songs to groups."""

from __future__ import annotations

import asyncio
import hmac
from pathlib import Path
from aiohttp import web
from base64 import b64encode
from nonebot import get_bots, logger
from nonebot.adapters.onebot.v11 import Bot
import os
import re
import time
from urllib.parse import urlsplit
from uuid import uuid4

from . import api as qqapi
from . import primary_provider as primary_mod
from . import quality as quality_mod
from .features import card_output_setting
from .session import ProactiveEvent
from .delivery import deliver_song

json_response = web.json_response


def error_response(message, status_code, data=None):
    return json_response({"message": message, **(data or {})}, status=status_code)


_ID_RE = re.compile(r"^lib_[A-Za-z0-9]+$")
_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,128}$")
_MAX_ITEMS = 50
_MAX_TARGETS = 100
_KEEP_JOBS = 20
_SKIP = object()


def _options(mapping):
    return [{"value": str(key), "label": str(label)} for key, label in mapping.items()]


def _field(key, kind, label, help_text="", **extra):
    item = {"key": key, "type": kind, "label": label, "help": help_text}
    item.update(extra)
    return item


def _plugin_settings_schema():
    """Schema for the complete local WebUI settings form (API/MCP/card output are separate)."""
    sources = {
        key: names[0] for key, names in primary_mod.PLATFORMS.items() if key != "qq"
    }
    primary = {"": "兼容旧偏好（个人/群音源偏好）"}
    primary.update({key: label for key, label in primary_mod.LABELS.items()})
    quality = lambda source: _options(quality_mod.quality_choices(source))
    return [
        {
            "title": "基础与点歌",
            "items": [
                _field("enable", "bool", "插件总开关", "关闭后不响应点歌、解析和定时等全部功能"),
                _field("enableSongRequest", "bool", "点歌功能", "允许搜索点歌、选曲播放和歌词/MV 等请求"),
                _field("enableResolve", "bool", "分享解析总开关", "自动解析 QQ 音乐分享卡片/链接及外部音乐链接"),
                _field("resolveCards", "bool", "解析分享卡片", "识别群内 QQ 音乐分享卡片"),
                _field("resolveLinks", "bool", "解析 QQ 音乐链接", "识别 y.qq.com 等链接"),
                _field("resolveExternal", "bool", "解析 Spotify / Apple Music", "由 API 匹配可播放歌曲"),
                _field("qrLoginEnable", "bool", "允许扫码登录命令", "关闭后 #qqm登录 等命令不可用"),
                _field("localLibrary", "bool", "启用 API 本地曲库", "需要配置 API Token"),
                _field("extraSources", "bool", "允许补充其他音源", "点歌列表补充已启用的其他音源结果"),
                _field("defaultPickSong", "bool", "接管默认点歌", "不加 #qqm 前缀的「点歌」也可触发"),
                _field("maxList", "int", "点歌列表数量", "1-20", min=1, max=20),
                _field("identifyPrefix", "text", "识别提示前缀", "分享解析/识别结果的文字前缀", max_len=32),
            ],
        },
        {
            "title": "音源与音质",
            "items": [
                _field("unlockV2", "bool", "？？？", "🎁 惊喜彩蛋，打开并保存试试。"),
                _field("qqEnabled", "bool", "启用 QQ 音乐音源", "关闭后默认搜索会跳过 QQ 音乐"),
                _field("enabledSources", "multi", "跨源补全与扩展平台音源", "勾选后用于点歌补全与扩展平台命令；主音源不受此列表限制", options=_options(sources)),
                _field("primaryProvider", "select", "全局主音源", "影响无平台前缀的搜索、播放与榜单；网易云/酷狗可直接切换使用", options=_options(primary)),
                _field("quality", "select", "QQ 音乐音质", "实际可用档位取决于账号权益与 API", options=quality("qq")),
                _field("qualityFallback", "bool", "音质自动降级", "目标档位不可用时逐级降低"),
                _field("neteaseQuality", "select", "网易云音质", "", options=quality("netease")),
                _field("kuwoQuality", "select", "酷我音质", "", options=quality("kuwo")),
                _field("bilibiliQuality", "select", "B站音质", "", options=quality("bilibili")),
                _field("kugouQuality", "select", "酷狗音质", "", options=quality("kugou")),
                _field("qishuiQuality", "select", "汽水音乐音质", "", options=quality("qishui")),
                _field("miguQuality", "select", "咪咕音乐音质", "", options=quality("migu")),
                _field("appleQuality", "select", "Apple Music 音质", "", options=quality("apple")),
                _field("spotifyQuality", "select", "Spotify 音质", "Premium 最高 FLAC 无损（24-bit 优先）；免费账号最高 160K OGG", options=quality("spotify")),
                _field("youtubeQuality", "select", "YouTube 音质", "", options=quality("youtube")),
                _field("jiosaavnQuality", "select", "JioSaavn 音质", "", options=quality("jiosaavn")),
                _field("audiusQuality", "select", "Audius 音质", "", options=quality("audius")),
            ],
        },
        {
            "title": "卡片与媒体投递",
            "items": [
                _field("uiTheme", "select", "卡片主题", "", options=_options({
                    "classic": "Classic 清新", "apple": "Apple 果冻", "nebula": "Nebula 星云", "multi": "Multi 多平台",
                })),
                _field("uiDark", "select", "深浅色", "", options=_options({
                    "浅色": "浅色", "深色": "深色", "自动": "跟随时间自动",
                })),
                _field("uiTimeColor", "bool", "时段底色", "主题底色跟随清晨/白天/黄昏/夜晚变化（部分主题生效）"),
                _field("renderListCard", "bool", "渲染列表图片卡", "关闭后以文本展示列表"),
                _field("renderPlayerCard", "bool", "渲染歌词播放器卡", "播放歌曲后追加封面歌词卡片"),
                _field("renderEngine", "select", "渲染引擎", "HTML 与其它分支同源模板；缺少浏览器时自动回退 Pillow", options=_options({
                    "html": "HTML 主题模板（推荐）", "pillow": "Pillow 本地简化绘图",
                })),
                _field("imageFormat", "select", "静态图格式", "", options=_options({"jpeg": "JPEG", "png": "PNG"})),
                _field("pickMediaStyle", "select", "播放设备样式", "", options=_options({
                    "vinyl": "黑胶唱片", "cd": "CD 光盘", "cassette": "磁带",
                })),
                _field("sendTextInfo", "bool", "投递时附带文本信息", "发送歌名 / 歌手 / 音质文字"),
                _field("sendVocal", "bool", "以语音发送音频", ""),
                _field("uploadFile", "bool", "以文件发送音频", ""),
                _field("sendNativeCard", "bool", "OneBot 原生音乐卡片", "仅部分 OneBot 实现支持"),
                _field("sendCustomCard", "bool", "自定义音乐卡片", "仅部分 OneBot 实现支持"),
                _field("previewSec", "int", "试听秒数", "5-60 秒", min=5, max=60),
                _field("renderCover", "bool", "卡片加载封面", "默认离线；开启后从公开 CDN 加载封面"),
                _field("renderFontPath", "text", "自定义字体路径", "空则使用内置 Noto Sans SC；填写机器人主机上的字体文件路径", max_len=1024),
            ],
        },
        {
            "title": "订阅、统计与演出",
            "items": [
                _field("subScanHours", "int", "歌手订阅扫描间隔", "小时；0 表示关闭自动扫描", min=0, max=168),
                _field("subMaxPerGroup", "int", "每会话订阅上限", "", min=1, max=100),
                _field("scheduleMaxPerGroup", "int", "每会话定时点歌上限", "", min=1, max=100),
                _field("statsEnable", "bool", "记录本地听歌统计", "仅记录成功走过音频投递路径的曲目"),
                _field("statsKeepDays", "int", "统计保留天数", "", min=1, max=3650),
                _field("statsMaxUsersPerGroup", "int", "每会话统计用户上限", "", min=1, max=10000),
                _field("medalEnable", "bool", "勋章只读查询", ""),
                _field("medalActID", "text", "勋章活动 ID", "可选，留空使用默认活动", max_len=100),
            ],
        },
        {
            "title": "账号与公共播放",
            "items": [
                _field("forceMasterAccount", "bool", "公共播放使用管理员账号", "关闭后按调用者账号解析音频"),
                _field("publicAccount", "text", "公共播放账号槽", "留空使用最近一次管理员登录账号槽", max_len=128),
            ],
        },
        {
            "title": "AI 翻唱与 MCP",
            "items": [
                _field("mcpAllowPlay", "bool", "允许 MCP 发送媒体", "关闭后 AI 只能查询信息",),
                _field("aiSingEnabled", "bool", "启用 AI 翻唱", "开启 #qqm翻唱 与 MCP 演唱工具；第三方服务可能计费"),
                _field("aiSingAdminOnly", "bool", "AI 翻唱仅管理员可用", ""),
                _field("aiSingProvider", "select", "演唱服务", "", options=_options({
                    "rvc": "本地 RVC", "gateway": "翻唱网关", "mimo": "MiMo 歌词演唱", "speech": "兼容语音朗读",
                })),
                _field("aiSingModel", "text", "模型 / 权重文件名", "模型 ID 或 RVC 权重文件名，如 singer.pth", max_len=200),
                _field("aiSingVoice", "text", "音色 ID", "第三方服务音色", max_len=200),
                _field("aiSingBase", "text", "服务地址", "第三方 API 根地址（含 /v1，HTTPS 或本机 HTTP）", max_len=1024),
                _field("aiSingKey", "secret", "服务密钥", "保存后不会回显；留空保留原值", max_len=500),
                _field("aiSingMediaOrigin", "text", "额外允许的媒体源", "如 https://cdn.example.org", max_len=1024),
                _field("aiSingStyle", "text", "MiMo 演唱指导", "", max_len=300),
                _field("aiSingPython", "text", "RVC Python 路径", "本地 RVC 与 Demucs 环境的 Python 绝对路径", max_len=1024),
                _field("aiSingRvcRoot", "text", "RVC 根目录", "含 tools/infer_cli.py 的项目绝对路径", max_len=1024),
                _field("aiSingIndex", "text", "RVC 索引路径", "可选 .index 绝对路径", max_len=1024),
                _field("aiSingPitch", "int", "RVC 升降调", "-12 至 12 半音", min=-12, max=12),
                _field("aiSingStart", "int", "截取起点秒数", "RVC / 网关可从指定秒数开始", min=0, max=3600),
                _field("aiSingSeconds", "int", "成品最长秒数", "5-600 秒", min=5, max=600),
                _field("aiSingCooldown", "int", "每用户冷却秒数", "至少 5 秒", min=5, max=3600),
            ],
        },
        {
            "title": "高级",
            "items": [
                _field("tempDir", "text", "临时媒体目录", "相对插件数据目录或本机路径", max_len=256),
                _field("downloadTimeout", "int", "音频下载超时", "毫秒，1000-600000", min=1000, max=600000),
                _field("keepFileSec", "int", "临时文件保留秒数", "0 表示立即清理", min=0, max=86400),
            ],
        },
    ]


def _plugin_specs(schema=None):
    schema = schema or _plugin_settings_schema()
    return {item["key"]: item for group in schema for item in group["items"]}


def _validated_plugin_value(spec, raw):
    kind = spec["type"]
    key = spec["key"]
    if kind == "bool":
        if type(raw) is not bool:
            raise ValueError(f"设置项 {key} 需要布尔值")
        return raw
    if kind == "int":
        if type(raw) is not int or not spec.get("min", raw) <= raw <= spec.get("max", raw):
            raise ValueError(f"设置项 {key} 数值超出范围")
        return raw
    if kind == "secret":
        if not isinstance(raw, str):
            raise ValueError(f"设置项 {key} 格式错误")
        raw = raw.strip()
        if not raw:
            return _SKIP
        if len(raw) > spec.get("max_len", 500) or "\x00" in raw:
            raise ValueError(f"设置项 {key} 过长或含非法字符")
        return raw
    if kind == "text":
        if not isinstance(raw, str):
            raise ValueError(f"设置项 {key} 需要文本")
        raw = raw.strip()
        if len(raw) > spec.get("max_len", 500) or "\x00" in raw:
            raise ValueError(f"设置项 {key} 过长或含非法字符")
        return raw
    if kind == "select":
        allowed = {item["value"] for item in spec["options"]}
        if not isinstance(raw, str) or raw not in allowed:
            raise ValueError(f"设置项 {key} 不是可选值")
        return raw
    if kind == "multi":
        allowed = {item["value"] for item in spec["options"]}
        if not isinstance(raw, list) or any(not isinstance(v, str) for v in raw):
            raise ValueError(f"设置项 {key} 需要列表")
        if any(v not in allowed for v in raw):
            raise ValueError(f"设置项 {key} 含未知选项")
        return list(dict.fromkeys(raw))
    raise ValueError(f"设置项 {key} 类型不支持")


def _plugin_values(cfg, schema=None):
    schema = schema or _plugin_settings_schema()
    values = {}
    for group in schema:
        for spec in group["items"]:
            key = spec["key"]
            raw = cfg.get(key)
            kind = spec["type"]
            if kind == "secret":
                values[key] = ""
                values[key + "Set"] = bool(str(raw or "").strip())
            elif kind == "bool":
                values[key] = bool(raw)
            elif kind == "int":
                try:
                    values[key] = int(raw)
                except (TypeError, ValueError):
                    values[key] = int(spec.get("min", 0))
            elif kind == "multi":
                allowed = {item["value"] for item in spec["options"]}
                rows = raw if isinstance(raw, (list, tuple)) else []
                values[key] = [str(v) for v in rows if isinstance(v, str) and v in allowed]
            else:
                values[key] = "" if raw is None else str(raw)
    return values


async def _plugin_config_handler(plugin, request):
    cfg = plugin.config
    schema = _plugin_settings_schema()
    if request.method == "POST":
        body = await request.json()
        if not isinstance(body, dict):
            raise web.HTTPBadRequest()
        specs = _plugin_specs(schema)
        updates = {}
        for key, raw in body.items():
            spec = specs.get(key)
            if spec is None:
                return error_response(f"未知设置项：{key}", status_code=400)
            try:
                value = _validated_plugin_value(spec, raw)
            except ValueError as exc:
                return error_response(str(exc), status_code=400)
            if value is not _SKIP:
                updates[key] = value
        old = dict(cfg)
        try:
            cfg.update(updates)
            cfg.save_config()
        except Exception:
            cfg.clear()
            cfg.update(old)
            raise
    return json_response(
        {
            "schema": schema,
            "values": _plugin_values(cfg, schema),
            "message": "插件设置已保存" if request.method == "POST" else "ok",
        }
    )


def _play_user_key(plugin) -> str:
    cfg = plugin._cfg()
    return str(cfg.get("publicAccount") or cfg.get("lastLoginUserKey") or "")


def _has_api_token(plugin) -> bool:
    cfg = plugin._cfg()
    token = qqapi._token_from_cfg(cfg) or os.environ.get("QQMUSIC_API_TOKEN") or ""
    return bool(str(token).strip())


def _token_required():
    return error_response(
        "TOKEN_REQUIRED: 还没有配置 API Token，请先在插件设置里填写后再使用",
        status_code=409,
        data={"code": "TOKEN_REQUIRED"},
    )


def _valid_api_base(value: str) -> bool:
    if not value:
        return True
    if re.search(r"\s", value):
        return False
    try:
        parsed = urlsplit(value)
        return (
            parsed.scheme in {"http", "https"}
            and bool(parsed.hostname)
            and not parsed.username
            and not parsed.password
            and not parsed.query
            and not parsed.fragment
        )
    except ValueError:
        return False


def _public_item(raw: dict) -> dict:
    status = str(raw.get("status") or "")
    available = raw.get("filePresent") is not False and status not in {
        "missing",
        "quarantined",
    }
    return {
        "id": str(raw.get("id") or ""),
        "songmid": str(raw.get("songmid") or ""),
        "title": str(
            raw.get("title") or raw.get("songName") or raw.get("songmid") or "未知歌曲"
        ),
        "artist": str(raw.get("artist") or raw.get("singerName") or "未知歌手"),
        "album": str(raw.get("album") or ""),
        "duration": max(0, int(raw.get("duration") or 0)),
        "quality": str(raw.get("quality") or ""),
        "source": str(raw.get("source") or ""),
        "cover": str(raw.get("cover") or ""),
        "bytes": max(0, int(raw.get("bytes") or 0)),
        "available": available,
        "status": status,
        "playCount": max(0, int(raw.get("playCount") or 0)),
        "addedAt": int(raw.get("addedAt") or 0),
    }


def _group_field(row, *names):
    for name in names:
        try:
            value = row.get(name) if isinstance(row, dict) else getattr(row, name, None)
        except Exception:
            continue
        if value not in (None, ""):
            return value
    return None


def _as_int(value) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _normalize_groups(value) -> list[dict]:
    if isinstance(value, dict):
        for key in ("data", "groups", "list"):
            inner = value.get(key)
            if isinstance(inner, (list, tuple, dict)):
                value = inner
                break
        else:
            # icqq 的 get_group_list() 返回 {群号: Group}；其他适配器也可能是 map。
            value = list(value.values())
    if isinstance(value, dict):
        value = list(value.values())
    if not isinstance(value, (list, tuple)):
        return []
    out = []
    seen = set()
    for row in value:
        if row is None or isinstance(row, (str, bytes, int, float, bool)):
            continue
        gid = _group_field(row, "group_id", "groupId", "gid", "id")
        gid = str(gid if gid is not None else "").strip()
        if not gid or gid in seen:
            continue
        seen.add(gid)
        name = _group_field(row, "group_name", "groupName", "name", "remark") or gid
        out.append(
            {
                "group_id": gid,
                "name": str(name),
                "member_count": _as_int(
                    _group_field(row, "member_count", "memberCount", "member_num")
                ),
                "active_member_count": _as_int(
                    _group_field(row, "active_member_count", "activeMemberCount")
                ),
            }
        )
    return sorted(out, key=lambda x: (x["name"].casefold(), x["group_id"]))


async def _platforms(plugin):
    async def groups(bot):
        try:
            rows = _normalize_groups(await asyncio.wait_for(bot.get_group_list(), 8))
            error = ""
        except Exception as exc:
            rows, error = [], type(exc).__name__
        return {
            "platform": bot.self_id,
            "uin": bot.self_id,
            "name": f"OneBot V11 · {bot.self_id}",
            "groups": rows,
            "error": error,
            "support_proactive": True,
        }

    return await asyncio.gather(
        *(groups(bot) for bot in get_bots().values() if isinstance(bot, Bot))
    )


def _valid_targets(platform_rows: list[dict], rows) -> list[dict]:
    allowed = {
        (row["platform"], g["group_id"]): g["name"]
        for row in platform_rows
        if row.get("support_proactive")
        for g in row["groups"]
    }
    if not isinstance(rows, list):
        return []
    out = []
    seen = set()
    for row in rows:
        if not isinstance(row, dict):
            continue
        platform = str(row.get("platform") or "").strip()
        group_id = str(row.get("group_id") or row.get("groupId") or "").strip()
        if (platform, group_id) not in allowed or not group_id.isdecimal():
            continue
        key = (platform, group_id)
        if key in seen:
            continue
        seen.add(key)
        out.append(
            {
                "platform": platform,
                "group_id": group_id,
                "name": allowed[key][:80],
                "umo": f"ob11:{platform}:group:{group_id}",
            }
        )
    return out[:_MAX_TARGETS]


def _song_and_play(item: dict, user_key: str) -> tuple[dict, dict]:
    item_id = str(item.get("id") or "")
    songmid = str(item.get("songmid") or item_id)
    source = str(item.get("source") or "library")
    song = {
        "songmid": songmid,
        "songName": str(item.get("title") or songmid),
        "singerName": str(item.get("artist") or "未知歌手"),
        "albumName": str(item.get("album") or ""),
        "interval": max(0, int(item.get("duration") or 0)),
        "cover": str(item.get("cover") or ""),
        "source": source,
        "local": True,
        "libraryId": item_id,
    }
    play = {
        **item,
        "url": str(item.get("fileUrl") or ""),
        "quality": str(item.get("quality") or "本地"),
        "qualityLabel": str(item.get("quality") or "本地曲库"),
        "local": True,
        "libraryId": item_id,
        "userKey": user_key,
        "raw": {"local": True, "libraryId": item_id},
    }
    return song, play


async def _fetch_item(plugin, item_id: str, user_key: str) -> dict:
    data = qqapi.unwrap_data(
        await qqapi.for_plugin(plugin).request(
            "/library/item", {"id": item_id}, user_key=user_key, shared=True
        )
    )
    if (
        not isinstance(data, dict)
        or data.get("id") != item_id
        or not data.get("fileUrl")
    ):
        raise RuntimeError("曲库记录不可用或文件已缺失")
    return data


def _prune_jobs(plugin):
    jobs = plugin._library_jobs
    if len(jobs) <= _KEEP_JOBS:
        return
    finished = [
        (job.get("finishedAt") or job.get("startedAt") or 0, key)
        for key, job in jobs.items()
        if job.get("status") not in {"queued", "running"}
    ]
    for _, key in sorted(finished)[: len(jobs) - _KEEP_JOBS]:
        jobs.pop(key, None)


def _public_job(job: dict) -> dict:
    return {
        "id": job["id"],
        "status": job.get("status"),
        "total": int(job.get("total") or 0),
        "done": int(job.get("done") or 0),
        "startedAt": job.get("startedAt"),
        "finishedAt": job.get("finishedAt"),
        "error": job.get("error") or "",
        "results": list(job.get("results") or [])[-200:],
    }


async def _run_job(plugin, job: dict):
    job["status"] = "running"
    job["startedAt"] = time.time()
    user_key = job["userKey"]
    try:
        for item_id in job["ids"]:
            try:
                item = await _fetch_item(plugin, item_id, user_key)
            except Exception as exc:
                for target in job["targets"]:
                    job["results"].append(
                        {
                            "itemId": item_id,
                            "title": item_id,
                            "platform": target["platform"],
                            "groupId": target["group_id"],
                            "groupName": target["name"],
                            "ok": False,
                            "reason": f"读取曲库失败：{type(exc).__name__}",
                        }
                    )
                    job["done"] += 1
                continue
            song, play = _song_and_play(item, user_key)
            for target in job["targets"]:
                result = {
                    "itemId": item_id,
                    "title": song["songName"],
                    "artist": song["singerName"],
                    "platform": target["platform"],
                    "groupId": target["group_id"],
                    "groupName": target["name"],
                    "ok": False,
                    "reason": "",
                }
                try:
                    event = ProactiveEvent(target["umo"], user_key)
                    sent = await deliver_song(
                        plugin,
                        event,
                        song,
                        play,
                        cfg=plugin._cfg(),
                        plugin_dir=str(plugin._data_dir),
                    )
                    result["ok"] = sent.get("audioSent") is True
                    result["reason"] = str(sent.get("reason") or "")
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    result["reason"] = type(exc).__name__[:200]
                job["results"].append(result)
                job["done"] += 1
        job["status"] = "done"
    except asyncio.CancelledError:
        job["status"] = "cancelled"
        raise
    except Exception as exc:
        job["status"] = "error"
        job["error"] = type(exc).__name__[:300]
        plugin._log_warn(f"曲库 WebUI 发送任务失败：{type(exc).__name__}")
    finally:
        job["finishedAt"] = time.time()


async def _groups_handler(plugin, request):
    rows = await _platforms(plugin)
    return json_response({"platforms": rows})


async def _search_handler(plugin, request):
    if plugin._cfg().get("localLibrary", True) is False:
        return error_response("本地曲库开关已关闭", status_code=400)
    if not _has_api_token(plugin):
        return _token_required()
    q = str(request.query.get("q", "") or "").strip()
    try:
        limit = max(1, min(200, int(request.query.get("limit", 30) or 30)))
    except (TypeError, ValueError):
        limit = 30
    try:
        body = await qqapi.for_plugin(plugin).request(
            "/library/list",
            {"q": q, "limit": limit, "offset": 0},
            "get",
            _play_user_key(plugin),
        )
        data = qqapi.unwrap_data(body)
        raw_items = data.get("items") if isinstance(data, dict) else []
        items = [
            _public_item(item)
            for item in (raw_items or [])
            if isinstance(item, dict) and _ID_RE.fullmatch(str(item.get("id") or ""))
        ]
        return json_response(
            {
                "q": q,
                "query": q,
                "items": items,
                "total": int(data.get("total") or len(items))
                if isinstance(data, dict)
                else len(items),
            }
        )
    except Exception as exc:
        logger.warning(f"[qqmusic] 曲库搜索失败：{type(exc).__name__}")
        return error_response("搜索本地曲库失败，请检查 API", status_code=502)


async def _send_handler(plugin, request):
    if plugin._cfg().get("localLibrary", True) is False:
        return error_response("本地曲库开关已关闭", status_code=400)
    if not _has_api_token(plugin):
        return _token_required()
    payload = await request.json()
    if not isinstance(payload, dict) or not isinstance(payload.get("ids"), list):
        return error_response("请求体必须是 JSON 对象", status_code=400)
    ids = [
        str(value)
        for value in (payload.get("ids") or [])
        if _ID_RE.fullmatch(str(value))
    ]
    ids = list(dict.fromkeys(ids))[:_MAX_ITEMS]
    if not ids:
        return error_response("请选择至少一首本地曲库歌曲", status_code=400)
    rows = await _platforms(plugin)
    targets = _valid_targets(rows, payload.get("targets"))
    if not targets:
        return error_response("请选择至少一个有效群聊", status_code=400)
    if len(ids) * len(targets) > 100:
        return error_response("单次最多投递 100 份", status_code=400)
    running = any(
        job.get("status") in {"queued", "running"}
        for job in plugin._library_jobs.values()
    )
    if running:
        return error_response("已有曲库发送任务在运行，请等它完成", status_code=409)
    job = {
        "id": f"libjob_{uuid4().hex[:12]}",
        "ids": ids,
        "targets": targets,
        "userKey": _play_user_key(plugin),
        "status": "queued",
        "total": len(ids) * len(targets),
        "done": 0,
        "results": [],
        "error": "",
        "startedAt": 0,
        "finishedAt": 0,
    }
    plugin._library_jobs[job["id"]] = job
    _prune_jobs(plugin)
    task = asyncio.create_task(_run_job(plugin, job))
    plugin._library_tasks.add(task)
    task.add_done_callback(plugin._library_tasks.discard)
    return json_response(
        {
            "jobId": job["id"],
            "total": job["total"],
            "songs": len(ids),
            "groups": len(targets),
        }
    )


async def _job_handler(plugin, request):
    job_id = str(request.query.get("id", "") or "")
    job = plugin._library_jobs.get(job_id)
    if not job:
        return error_response("没有这个发送任务", status_code=404)
    return json_response(_public_job(job))


async def _api_config_handler(plugin, request):
    cfg = plugin.config
    if request.method == "POST":
        body = await request.json()
        if not isinstance(body, dict):
            raise web.HTTPBadRequest()
        base = qqapi.normalize_api_base(body.get("apiBase"))
        token = body.get("apiToken", "")
        if (
            not base
            or not _valid_api_base(base)
            or not isinstance(token, str)
            or token
            and token == cfg.web_password
        ):
            return error_response("API 地址或配置格式错误", status_code=400)
        mode_keep = "cardOutputMode" not in body
        raw_mode = body.get("cardOutputMode")
        if not mode_keep and not (
            isinstance(raw_mode, bool)
            or raw_mode in ("static", "video", "mp4")
        ):
            return error_response("卡片输出设置无效", status_code=400)
        if cfg.token_managed and (
            token or base != qqapi.normalize_api_base(cfg["apiBase"])
        ):
            return error_response(
                "API 凭据由宿主环境管理，请在宿主配置中修改。", status_code=409
            )
        if (
            not token
            and _has_api_token(plugin)
            and base != qqapi.normalize_api_base(cfg["apiBase"])
        ):
            return error_response("切换服务地址需重新填写对应 Token。", status_code=409)
        old = dict(cfg)
        try:
            cfg["apiBase"] = base
            if token:
                cfg["apiToken"] = token
            if not mode_keep:
                cfg["cardOutputMode"] = card_output_setting(raw_mode)
            cfg.save_config()
        except Exception:
            cfg.clear()
            cfg.update(old)
            raise
    mode = card_output_setting(cfg.get("cardOutputMode"))
    return json_response(
        {
            "apiBase": cfg["apiBase"],
            "hasToken": _has_api_token(plugin),
            "managed": cfg.token_managed,
            "cardOutputMode": mode or "static",
            "message": "配置已保存",
        }
    )


async def _mcp_config_handler(plugin, request):
    if request.method == "POST":
        payload = await request.json()
        if not isinstance(payload, dict) or type(payload.get("mcpEnable")) is not bool:
            raise web.HTTPBadRequest()
        await plugin.host.configure(payload["mcpEnable"])
    return json_response(
        {
            "mcpEnable": plugin.config.get("mcpEnable", False),
            "status": plugin.host.status(),
        }
    )


class Dashboard:
    """A separate loopback listener; never inherit a publicly bound bot driver."""

    def __init__(self, plugin):
        self.plugin = plugin
        self.runner = None
        self.port = None

    async def start(self):
        cfg = self.plugin.config
        if self.runner or not cfg.web_enabled:
            return
        if len(cfg.web_password) < 24 or cfg.web_password == cfg.get("apiToken"):
            raise ValueError("QQMUSIC_WEB_PASSWORD must be at least 24 characters")

        @web.middleware
        async def protect(request, handler):
            if request.host not in {f"127.0.0.1:{self.port}", f"localhost:{self.port}"}:
                raise web.HTTPForbidden()
            if request.headers.get("Origin") not in (None, "http://" + request.host):
                raise web.HTTPForbidden()
            if request.method == "POST" and (
                request.headers.get("X-QQMusic") != "1"
                or request.content_type != "application/json"
            ):
                raise web.HTTPForbidden()
            auth = request.headers.get("Authorization", "")
            expected = "Basic " + b64encode(
                ("admin:" + cfg.web_password).encode()
            ).decode("ascii")
            if not hmac.compare_digest(auth.encode(), expected.encode()):
                raise web.HTTPUnauthorized(
                    headers={
                        "WWW-Authenticate": 'Basic realm="QQMusic", charset="UTF-8"'
                    }
                )
            try:
                response = await handler(request)
            except web.HTTPException:
                raise
            except (ValueError, TypeError):
                return error_response("请求格式无效", status_code=400)
            except Exception as exc:
                logger.warning(f"QQMusic WebUI: {type(exc).__name__}")
                return error_response("操作失败，请检查配置和服务状态", status_code=500)
            response.headers.update(
                {
                    "Cache-Control": "no-store",
                    "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'",
                    "Referrer-Policy": "no-referrer",
                    "X-Content-Type-Options": "nosniff",
                }
            )
            return response

        app = web.Application(middlewares=[protect], client_max_size=65536)
        assets = Path(__file__).parent / "web"

        async def page(request):
            name = request.path.lstrip("/") or "index.html"
            return web.FileResponse(assets / name)

        for name in (
            "",
            "index.html",
            "settings.html",
            "style.css",
            "app.js",
            "bridge.js",
            "settings.js",
            "logo.png",
        ):
            app.router.add_get("/" + name, page)

        def route(handler):
            async def call(request):
                return await handler(self.plugin, request)

            return call

        for name, handler, methods in [
            ("groups", _groups_handler, ["GET"]),
            ("search", _search_handler, ["GET"]),
            ("send", _send_handler, ["POST"]),
            ("job", _job_handler, ["GET"]),
            ("api-config", _api_config_handler, ["GET", "POST"]),
            ("plugin-config", _plugin_config_handler, ["GET", "POST"]),
            ("mcp-config", _mcp_config_handler, ["GET", "POST"]),
        ]:
            for method in methods:
                app.router.add_route(method, "/library/" + name, route(handler))
        runner = web.AppRunner(app, access_log=None)
        await runner.setup()
        try:
            await web.TCPSite(runner, "127.0.0.1", cfg.web_port).start()
        except BaseException:
            await runner.cleanup()
            raise
        self.runner = runner
        self.port = runner.addresses[0][1]
        logger.info(f"QQMusic WebUI: http://127.0.0.1:{self.port}/")

    async def close(self):
        if self.runner:
            await self.runner.cleanup()
            self.runner = None
            self.port = None
