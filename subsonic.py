"""Read-only private music queries, shared by ordinary commands and MCP."""

import re
from . import api

COMMAND = r"(?i)^#?qqm\s*(?:自建|Navidrome|OpenSubsonic|subsonic)\s*(?:(状态|歌手|专辑详情|专辑|歌单详情|歌单|随机|收藏)\s*(.*))?$"
ACTIONS = {
    "状态": "status",
    "歌手": "artists",
    "专辑": "albums",
    "专辑详情": "album",
    "歌单": "playlists",
    "歌单详情": "playlist",
    "随机": "random",
    "收藏": "favorites",
}


async def query(plugin, event, action, **args):
    if action not in ACTIONS.values():
        raise api.ApiError("不支持该自建音乐操作")
    if (
        plugin._cfg().get("enable", True) is False
        or "subsonic" not in plugin._enabled_sources()
    ):
        raise api.ApiError("自建音乐源未启用")
    body = await api.for_plugin(plugin).request(
        "/subsonic/" + action, args, user_key=plugin._user_key(event)
    )
    if body.get("source") != "subsonic":
        raise api.ApiError("API未提供自建音乐接口，请同步更新后端")
    data = api.unwrap_data(body)
    songs = data.get("songs") or []
    if any(
        not isinstance(s, dict)
        or s.get("source") != "subsonic"
        or not str(s.get("songmid", "")).startswith("ss_")
        for s in songs
    ):
        raise api.ApiError("自建音乐返回的歌曲来源不匹配")
    return data


async def command(plugin, event):
    match = re.fullmatch(COMMAND, event.message_str.strip(), re.I)
    action = ACTIONS.get((match[1] if match else "") or "状态", "status")
    arg = (match[2] if match else "") or ""
    args = {"limit": 20}
    if action in {"album", "playlist"}:
        args["id"] = arg.strip()
    elif arg:
        args["query"] = arg.strip()
    try:
        data = await query(plugin, event, action, **args)
        if data.get("songs"):
            songs = [
                api._normalize_search_item(s, i) for i, s in enumerate(data["songs"])
            ]
            await plugin._song_list(event, "自建音乐服务器", [s for s in songs if s])
        elif action == "status":
            await plugin._reply(
                event,
                "自建音乐："
                + ("已连接" if data.get("connected") else "未配置或未连接")
                + "；凭据仅在配套API配置",
            )
        else:
            rows = (
                data.get("artists") or data.get("albums") or data.get("playlists") or []
            )
            await plugin._reply(
                event,
                "自建音乐查询\n"
                + "\n".join(f"{x.get('name', '')} · {x.get('id', '')}" for x in rows)
                + "\n专辑/歌单详情会生成可选曲列表；未返回结果时请检查查询条件",
            )
    except (api.ApiError, ValueError):
        await plugin._reply(
            event, "自建音乐查询失败，请检查音源开关、后端配置及接口支持"
        )
    event.stop_event()
