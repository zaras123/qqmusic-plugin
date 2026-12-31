"""Global source selection with one shared permission/confirmation boundary."""

import re
from . import api

from .quality import quality_choices, quality_key, quality_preference, quality_value

PLATFORMS = {
    "qq": ("QQ音乐", "qq"),
    "subsonic": ("自建音乐", "自建", "Navidrome", "navidrome", "OpenSubsonic", "opensubsonic", "subsonic", "ss", "nav", "nd"),
    "netease": ("网易云音乐", "网易云", "网易", "网抑云", "netease", "163", "wyy", "wy", "ne", "ncm"),
    "kuwo": ("酷我", "kuwo", "kw"),
    "bilibili": ("B站", "哔哩哔哩", "哔哩", "bilibili", "b", "bi", "bz", "bili"),
    "kugou": ("酷狗音乐", "酷狗", "kugou", "kg", "ku"),
    "qishui": ("汽水音乐", "汽水", "qishui", "抖音音乐", "qs"),
    "migu": ("咪咕音乐", "咪咕", "migu", "mg"),
    "youtube": ("YouTube", "油管", "yt"),
    "apple": ("Apple Music", "apple", "苹果音乐", "苹果", "am"),
    "spotify": ("Spotify", "spotify", "spot", "sp"),
    "jiosaavn": ("JioSaavn", "saavn"),
    "audius": ("Audius",),
}
ALIAS = {s.casefold(): key for key, aliases in PLATFORMS.items() for s in (key, *aliases)}
PREFIX = "|".join(re.escape(a) for a in sorted(ALIAS, key=len, reverse=True))
LABELS = {key: names[0] for key, names in PLATFORMS.items() if key not in {"audius", "jiosaavn"}}
LABELS["subsonic"] = "自建音乐（Navidrome/OpenSubsonic）"
ALIASES = {name: key for name, key in ALIAS.items() if key in LABELS}
CHOICES = "QQ / 网易云(wyy) / 酷狗(kg) / B站(b) / 汽水(qs) / 酷我(kw) / 咪咕(mg) / yt / am / Spotify(sp) / 自建(ss)"
QUALITY_COMMAND = re.compile(rf"^#?qqm\s*(?:({PREFIX})\s*)?音质\s*(\S*)$", re.I)
COMMAND = r"^#?(?:qq|QQ)m\s*(?:源(?:音源)?|(?:切换)?音源(?!状态)|切换源|主提供商|主平台)\s*(.*)$"
CHART = r"^#?(?:qq|QQ)m\s*(?:(?P<provider>QQ音乐|QQ|网易云音乐|网易云|网易|netease|163|酷狗音乐|酷狗|kugou)\s*)?(?:排行榜|排行|榜单)\s*(?P<keyword>.*)$"


def configured(cfg):
    value = str(cfg.get("primaryProvider") or "").strip().casefold()
    if not value:
        return ""
    if value not in ALIASES:
        raise api.ApiError("主音源配置无效，支持：" + CHOICES)
    return ALIASES[value]


def validate(plugin, source, *, charts=False):
    if source not in LABELS:
        raise api.ApiError("不支持该主音源")
    # 主音源直接面向 API 能力开放，不依赖隐藏开关或补充曲白名单。
    if source == "subsonic" and source not in plugin._enabled_sources():
        raise api.ApiError("自建音乐源还没启用：请在配置面板的 enabledSources 里勾选「自建音乐」。")
    if source == "qq" and plugin._cfg().get("qqEnabled", True) is False:
        raise api.ApiError("QQ 音源当前已关闭，可在配置面板中重新开启")
    if charts and source == "subsonic":
        raise api.ApiError(
            "自建音乐服务器没有统一公共排行榜；请用 #qqm自建 专辑 / 随机 / 收藏"
        )
    if charts and source not in {"qq", "netease", "kugou"}:
        raise api.ApiError("该音源暂无公共排行榜，请指定 QQ、网易云或酷狗")
    return source


async def chart_source(plugin, event, explicit=""):
    source = (
        ALIASES.get(explicit.casefold())
        if explicit
        else (await plugin._source_for(event) or "qq")
    )
    return validate(plugin, source, charts=True)


async def switch(plugin, event, provider="", confirm=False):
    try:
        current = configured(plugin._cfg())
        if not provider:
            return {
                "ok": True,
                "provider": current or "legacy",
                "label": LABELS.get(current, "QQ音乐（默认）"),
                "available": LABELS,
                "can_switch": bool(event.is_admin()),
            }
        if not event.is_admin():
            return {
                "ok": False,
                "code": "FORBIDDEN",
                "message": "仅NoneBot管理员可切换全局音源",
            }
        if confirm is not True:
            return {
                "ok": False,
                "code": "CONFIRM_REQUIRED",
                "message": "切换影响所有群聊和私聊；需要主人明确要求并确认",
            }
        value = str(provider).strip().casefold()
        source = (
            ""
            if value in {"兼容", "legacy"}
            else "qq"
            if value in {"默认", "恢复", "重置"}
            else ALIASES.get(value)
        )
        if source is None:
            return {
                "ok": False,
                "code": "INVALID_SOURCE",
                "message": "支持：" + CHOICES,
            }
        if source:
            validate(plugin, source)
        existed = "primaryProvider" in plugin.config
        old = plugin.config.get("primaryProvider")
        plugin.config["primaryProvider"] = source
        try:
            plugin.config.save_config()
        except Exception:
            if existed:
                plugin.config["primaryProvider"] = old
            else:
                plugin.config.pop("primaryProvider", None)
            return {
                "ok": False,
                "code": "SAVE_FAILED",
                "message": "配置保存失败，未切换音源",
            }
        return {
            "ok": True,
            "changed": current != source,
            "provider": source or "legacy",
            "label": LABELS.get(source, "兼容旧偏好"),
            "message": "全局音源已更新，所有群聊/私聊默认请求跟随；原选曲引用保留渠道",
        }
    except (api.ApiError, ValueError) as exc:
        return {
            "ok": False,
            "code": "SOURCE_DISABLED",
            "message": str(exc) or "音源不可用，请检查音源配置",
        }


def quality_message(plugin, event):
    if not event.is_admin():
        return "仅 NoneBot 管理员可设置音质"
    cfg = plugin._cfg()
    match = QUALITY_COMMAND.fullmatch(event.message_str.strip())
    if not match:
        return "用法：#qqm网易音质 无损"
    source = ALIAS[match[1].casefold()] if match[1] else configured(cfg) or "qq"
    validate(plugin, source)
    field = quality_key(source)
    options = quality_choices(source)
    label = LABELS[source]
    if len(options) < 2:
        return f"{label} 仅支持原文件或自动档"
    value = quality_value(source, match[2])
    if not value:
        current = quality_preference(cfg, source)
        title = "不支持该档位" if match[2] else "音质偏好：" + options[current]
        choices = " / ".join(f"{v} {name}" for v, name in options.items())
        return f"{label} {title}\n可选：{choices}"
    existed = field in plugin.config
    previous = plugin.config.get(field)
    plugin.config[field] = value
    try:
        plugin.config.save_config()
    except Exception:
        if existed:
            plugin.config[field] = previous
        else:
            plugin.config.pop(field, None)
        return "配置保存失败，未修改音质"
    return f"{label} 音质偏好已设为 {options[value]}，实际档位取决于账号权益及曲目。"


async def command(plugin, event):
    match = re.fullmatch(COMMAND, event.message_str.strip(), re.I)
    arg = (match[1] if match else "").strip()
    result = await switch(plugin, event, arg, confirm=True)
    if result.get("ok"):
        message = ("当前全局音源：" if not arg else "已切换全局音源：") + result[
            "label"
        ]
        message += "\n#qqm源 " + CHOICES + "；#qqm源 兼容 恢复旧偏好"
    else:
        message = result["message"]
    await plugin._reply(event, message)
    event.stop_event()
