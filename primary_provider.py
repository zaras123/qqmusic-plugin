"""Global source selection with one shared permission/confirmation boundary."""

import re
from . import api

LABELS = {
    "qq": "QQ音乐",
    "netease": "网易云音乐",
    "kugou": "酷狗音乐",
    "subsonic": "自建音乐（Navidrome/OpenSubsonic）",
}
ALIASES = {
    "qq": "qq",
    "qq音乐": "qq",
    "网易": "netease",
    "网易云": "netease",
    "网易云音乐": "netease",
    "netease": "netease",
    "163": "netease",
    "酷狗": "kugou",
    "酷狗音乐": "kugou",
    "kugou": "kugou",
    "自建": "subsonic",
    "自建音乐": "subsonic",
    "navidrome": "subsonic",
    "opensubsonic": "subsonic",
    "subsonic": "subsonic",
}
COMMAND = r"^#?(?:qq|QQ)m\s*(?:源(?:音源)?|主提供商|主平台)\s*(.*)$"
CHART = r"^#?(?:qq|QQ)m\s*(?:(?P<provider>QQ音乐|QQ|网易云音乐|网易云|网易|netease|163|酷狗音乐|酷狗|kugou)\s*)?(?:排行榜|排行|榜单)\s*(?P<keyword>.*)$"


def configured(cfg):
    value = str(cfg.get("primaryProvider") or "").strip().casefold()
    if not value:
        return ""
    if value not in ALIASES:
        raise api.ApiError("主音源配置无效，支持QQ音乐/网易云/酷狗/自建音乐")
    return ALIASES[value]


def validate(plugin, source, *, charts=False):
    if source not in LABELS:
        raise api.ApiError("不支持该主音源")
    if source != "qq" and source not in plugin._enabled_sources():
        raise api.ApiError(f"{LABELS[source]}未启用，请先配置多平台音源")
    if source == "qq" and plugin._cfg().get("qqEnabled", True) is False:
        raise api.ApiError("QQ音乐主音源未启用")
    if charts and source == "subsonic":
        raise api.ApiError(
            "自建音乐服务器没有统一公共排行榜；请用 #qqm自建 专辑 / 随机 / 收藏"
        )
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
                "label": LABELS.get(current, "兼容旧偏好（默认QQ音乐）"),
                "available": LABELS,
                "can_switch": bool(event.is_admin()),
            }
        if not event.is_admin():
            return {
                "ok": False,
                "code": "FORBIDDEN",
                "message": "仅AstrBot管理员可切换全局音源",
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
                "message": "支持QQ音乐、网易云、酷狗、Navidrome/OpenSubsonic",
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
            "message": "全局音源已更新，所有群聊/私聊/MCP默认请求跟随；原选曲引用保留渠道",
        }
    except (api.ApiError, ValueError):
        return {
            "ok": False,
            "code": "SOURCE_DISABLED",
            "message": "音源未启用或配置无效，请检查插件配置",
        }


async def command(plugin, event):
    match = re.fullmatch(COMMAND, event.message_str.strip(), re.I)
    arg = (match[1] if match else "").strip()
    result = await switch(plugin, event, arg, confirm=True)
    if result.get("ok"):
        message = ("当前全局音源：" if not arg else "已切换全局音源：") + result[
            "label"
        ]
        message += "\n#qqm源 QQ音乐 / 网易云 / 酷狗 / Navidrome；#qqm源 兼容 恢复旧偏好"
    else:
        message = result["message"]
    await plugin._reply(event, message)
    event.stop_event()
