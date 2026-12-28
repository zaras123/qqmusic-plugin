"""Source-scoped browsing through the enhanced API's existing vendor adapters."""
import asyncio
import re
from . import api
from .primary_provider import ALIAS, PREFIX, LABELS

ACTIONS = {"热搜":"hot", "新歌":"new", "日推":"daily", "每日推荐":"daily",
           "电台":"radio", "推荐":"recommend", "推荐歌单":"recommend", "歌单":"playlists", "歌单详情":"playlist",
           "专辑":"albums", "专辑详情":"album", "歌手":"artists", "歌手详情":"artist",
           "我的歌单":"user_playlists", "收藏":"favorites", "评论":"comments", "MV":"mv",
           "功能":"help", "帮助":"help", "登录":"login", "登陆":"login",
           "状态":"status", "登录状态":"status", "登陆状态":"status",
           "登出":"logout", "注销":"logout", "解绑":"logout",
           "刷新":"refresh", "续期":"refresh", "refresh":"refresh",
           "同步":"sync", "拉取":"sync", "sync":"sync", "推荐听":"select", "听":"select",
           "我的喜欢":"favorites", "喜欢":"like", "取消喜欢":"unlike", "最近播放":"recent"}
VERBS = "|".join(sorted(ACTIONS, key=len, reverse=True))
COMMAND = rf"(?i)^#?qqm\s*(?:({PREFIX})\s*)?({VERBS})\s*(.*)$"
HELP = "点歌 / 播放 / 歌词 / 音质 / 登录 / 状态 / 登出 / 排行榜 / 热搜 / 新歌 / 日推 / 电台 / 推荐歌单 / 歌单 关键词 / 歌单详情 ID / 专辑 关键词 / 专辑详情 ID / 歌手 关键词 / 歌手详情 ID / 我的歌单 UID / 收藏 UID / 评论 关键词或序号 / MV 关键词 / MV播放 序号 / MV下载 序号"
QISHUI_HELP = "\n".join([
    "汽水支持：",
    "· 点歌关键词（或 #qqm源 汽水 设为主音源）",
    "· 歌单 关键词（搜汽水歌单）→ 歌单详情 ID",
    "· 歌手详情 歌手ID（热门歌曲）",
    "· 我的歌单 / 我的喜欢（或收藏）/ 最近播放",
    "· 电台（场景推荐流）",
    "· 喜欢 [序号/ID]（不带参数=查看我的喜欢）/ 取消喜欢 序号/ID",
    "· 车机扫码登录：#qqm汽水车机登录（票证自动续期，个人曲库/写操作需先授权）",
    "· PC 登录（无损取流 Cookie）：#qqm汽水登录 / 私聊 #qqm汽水ck",
    "· 直接发汽水分享链接或分享文案可自动解析点歌/歌单",
])


async def query(plugin, event, source, action, arg="", limit=None):
    cap = min(30, int(limit or plugin._cfg().get("maxList") or 10))
    params = {"source": source, "action": action, "limit": cap}
    params["id" if action in {"playlist", "album", "artist", "user_playlists", "favorites", "comments", "mv_url", "radio"} else "keyword"] = arg
    result = api.unwrap_data(await plugin._api.request("/music-platform", params, user_key=plugin._user_key(event),
        shared=source != "qishui" and action not in {"daily", "radio", "user_playlists", "favorites", "recent"}))
    if result.get("source") != source:
        raise api.ApiError("API 未返回匹配的音源标记，请更新配套 API")
    return result


def _platform_enabled(cfg, sid):
    p = (cfg.get("platforms") or {}).get(sid)
    if p is False:
        return False
    return True if not p else p.get("enabled", True) is not False


async def all_daily(plugin, event):
    """合并 QQ音乐 / 网易云 / 酷狗 的每日推荐，各源独立结算，按 songmid 去重并保留来源。"""
    cfg = plugin._cfg()
    user_key = plugin._user_key(event)
    sources = []
    if cfg.get("qqEnabled", True):
        sources.append("qq")
    for sid in ("netease", "kugou"):
        if _platform_enabled(cfg, sid):
            sources.append(sid)
    if not sources:
        await plugin._reply(event, "没有可用的日推音源，请在配置面板开启音源")
        return
    await plugin._reply(event, "正在获取 " + " / ".join(LABELS.get(s, s) for s in sources) + " 的每日推荐...")

    async def fetch(source):
        if source == "qq":
            res = await plugin._api.daily_recommend(song_num=30, user_key=user_key)
            return [({**s, "source": "qq"} if not s.get("source") else s) for s in (res.get("songs") or [])]
        data = await query(plugin, event, source, "daily", "", limit=30)
        label = LABELS.get(source, source)
        rows = []
        for i, s in enumerate(data.get("songs") or []):
            norm = api._normalize_search_item(s, i)
            if norm:
                norm["source"] = norm.get("source") or source
                # 日推里的外源曲是主来源而不是「点歌补全」，列表卡按平台标注（避免显示成“补全 · 网易云”）
                norm["channelKind"] = "platform"
                norm["sourceLabel"] = norm.get("sourceLabel") or label
                rows.append(norm)
        return rows

    results = await asyncio.gather(*(fetch(s) for s in sources), return_exceptions=True)
    merged, seen, summary = [], set(), []
    for source, res in zip(sources, results):
        label = LABELS.get(source, source)
        if isinstance(res, BaseException):
            summary.append(label + "失败")
            plugin._log_warn(f"全源日推 {label} 失败: {res}")
            continue
        added = 0
        for s in res:
            mid = str(s.get("songmid") or "")
            if not mid or mid in seen:
                continue
            seen.add(mid)
            merged.append(s)
            added += 1
        summary.append(f"{label} {added}首")
    if not merged:
        await plugin._reply(event, "📭 全源日推均为空（" + " / ".join(summary)
            + "）\nQQ音乐需 #qqm登录；网易云/酷狗需对应平台登录并更新配套 API 后重试")
        return
    title = "全源日推（" + " / ".join(summary) + "）"
    await plugin._session_set(event, {"type": "daily", "data": merged, "title": title})
    lines = ["♫ " + title]
    for i, s in enumerate(merged, 1):
        tag = LABELS.get(s.get("source") or "qq", s.get("source") or "QQ音乐")
        dur = f" ({s['duration']})" if s.get("duration") else ""
        lines.append(f"{i}. [{tag}] {s.get('songName') or s.get('title') or '未知'} - "
            f"{s.get('singerName') or s.get('singer') or '未知'}{dur}")
    lines.append(f"\n发送 #qqm听序号 播放（共{len(merged)}首）")
    if cfg.get("renderListCard", True):
        try:
            from . import cards as cardlib
            data = cardlib.build_list_card_data(
                "全源日推",
                merged,
                {"title": "全源日推", "sourceLabel": " / ".join(summary), "tip": "播放全源日推中的指定歌曲"},
                cfg=cfg,
            )
            if await plugin._reply_card_or_text(
                event,
                tpl_name="qqmusic-list",
                data=data,
                format_text=lambda d: "\n".join(lines),
            ):
                return
        except Exception as err:  # noqa: BLE001
            plugin._log_warn(f"全源日推卡片渲染失败: {err}")
    await plugin._reply_list(event, "\n".join(lines))


async def command(plugin, event):
    match = re.fullmatch(COMMAND, event.message_str.strip())
    if not match or not plugin._cfg().get("enable", True):
        return False
    explicit, verb, arg = match.groups()
    action = ACTIONS.get(verb.upper() if verb.upper() == "MV" else verb) or ACTIONS.get(verb.lower())
    if action == "help" and not explicit and arg.strip():
        return False
    if action in {"login", "status", "logout"} and arg.strip():
        return False
    source = ALIAS[explicit.casefold()] if explicit else (await plugin._source_for(event) or "qq")
    if not explicit and verb.upper() == "MV" and re.fullmatch(r"(播放|下载)\s*[1-9]\d?", arg.strip()):
        session = await plugin._session_get(event)
        if session and session.get("type") == "mvList" and session.get("source") in {"netease", "kugou", "bilibili"}:
            source = session["source"]
    selection_session = None
    if action == "select":
        selection_session = await plugin._session_get(event)
        if not selection_session or selection_session.get("type") != "providerEntities":
            return False
        if not explicit:
            source = selection_session.get("source")
    if source not in {"netease", "kugou", "bilibili", "qishui"}:
        return False
    if source != "qishui" and action in {"like", "unlike", "recent"}:
        return False
    if source not in {"netease", "kugou", "qishui"} and source not in plugin._enabled_sources():
        await plugin._reply(event, f"该平台还没加入启用列表：在配置面板的 enabledSources 里勾选{source}后再试。")
        event.stop_event()
        return True
    if action in {"login", "logout", "refresh", "sync"} and not event.is_admin():
        await plugin._reply(event, "账号操作仅限管理员")
        event.stop_event()
        return True
    if action == "login":
        await plugin._provider_credentials(event, source, "登录", "")
        event.stop_event()
        return True
    if action == "logout":
        await plugin._provider_credentials(event, source, "清ck", "")
        event.stop_event()
        return True
    if action == "status":
        await plugin._platform_command(event, source + "状态")
        event.stop_event()
        return True
    if action in {"refresh", "sync"}:
        await plugin._reply(event, LABELS[source] + "尚未接入独立的续期/同步流程，请用 #qqm登录 重新授权；不会操作 QQ 登录态")
        event.stop_event()
        return True
    if source != "qishui" and ((verb == "歌单" and re.match(r"^(新建|删除|加歌|删歌)", arg)) or (verb == "收藏" and re.match(r"^(歌单|专辑)", arg))):
        await plugin._reply(event, "当前音源未接入这项账号写操作，不会调用 QQ 写接口；本次入口仅用于读取和播放")
        event.stop_event()
        return True
    if source == "qishui" and action in {"like", "unlike"} and arg and not event.is_admin():
        await plugin._reply(event, "汽水喜欢 / 取消喜欢会修改账号曲库，仅限主人操作")
        event.stop_event()
        return True
    if action == "help":
        help_text = QISHUI_HELP if source == "qishui" else LABELS[source] + "：" + ("点歌 / 播放 / MV 关键词 / MV播放 序号 / MV下载 序号" if source == "bilibili" else HELP)
        await plugin._reply(event, help_text)
        event.stop_event()
        return True
    if source == "bilibili" and action != "mv":
        await plugin._reply(event, "B站仅接入点歌和 MV；其他音乐查询请切换网易云或酷狗")
        event.stop_event()
        return True
    if source == "qishui":
        # 汽水喜欢/取消喜欢（带参数）直接走 API 写接口；不带参数的「喜欢」= 查看我的喜欢
        if action in {"like", "unlike"} and arg:
            liked = action == "like"
            track_id = await resolve_qs_track_id(plugin, event, arg, plugin._user_key(event))
            await plugin._api.request("/qishui/like", {"id": track_id, "liked": liked}, "post", plugin._user_key(event))
            await plugin._reply(event, f"{'已喜欢' if liked else '已取消喜欢'}汽水歌曲（ID {track_id}）")
            event.stop_event()
            return True
        if action == "like" and not arg:
            action = "favorites"
        allowed = {"playlists", "playlist", "artist", "user_playlists", "favorites", "recent", "radio", "daily", "recommend", "select"}
        if action not in allowed:
            await plugin._reply(event, "汽水暂不支持这项浏览（支持：歌单 / 歌单详情 / 歌手详情 / 我的歌单 / 我的喜欢 / 最近播放 / 电台；发 #qqm汽水帮助 看全部用法）")
            event.stop_event()
            return True
    try:
        if action == "mv":
            await video_command(plugin, event, source, arg.strip())
        else:
            if action == "select":
                if not selection_session or selection_session.get("source") != source or not re.fullmatch(r"[1-9]\d?", arg.strip()):
                    raise ValueError("列表来源或序号不匹配")
                items = selection_session.get("data") or []
                if int(arg) > len(items):
                    raise ValueError("列表序号越界")
                action = {"playlist":"playlist", "album":"album", "artist":"artist", "radio":"radio"}.get(selection_session.get("kind"))
                if not action:
                    raise ValueError("不支持的列表")
                arg = str(items[int(arg)-1].get("id") or "")
            if action == "comments" and not re.fullmatch(r"\d{1,20}", arg.strip()):
                rows = await plugin._api.search_songs(arg.strip(), source=source, page_size=1,
                    user_key=plugin._user_key(event), local=False)
                if not rows:
                    raise api.ApiError("没有找到该音源歌曲")
                arg = str(rows[0].get("songid") or "")
            elif action == "comments":
                session = await plugin._session_get(event)
                n = int(arg.strip())
                rows = (session or {}).get("data") or []
                if 1 <= n <= len(rows):
                    if rows[n-1].get("source") != source:
                        raise ValueError("选曲来源不匹配")
                    arg = str(rows[n-1].get("songid") or "")
            data = await query(plugin, event, source, action, arg.strip())
            if data.get("songs"):
                prefix = {"netease": "ne_", "kugou": "ku_", "qishui": "qs_"}.get(source, "ku_")
                if any(s.get("source") != source or not str(s.get("songmid") or "").startswith(prefix) for s in data["songs"]):
                    raise api.ApiError("API 歌曲来源不匹配")
                songs = [api._normalize_search_item(s, i) for i, s in enumerate(data["songs"])]
                await plugin._song_list(event, LABELS[source] + " · " + verb, [s for s in songs if s])
            else:
                items = data.get("items") or []
                if data.get("kind") in {"playlist", "album", "artist", "radio"}:
                    await plugin._session_set(event, {"type":"providerEntities", "source":source, "kind":data["kind"], "data":items})
                lines = [f"{i+1}. {x.get('name', '')}" + (f" · ID {x['id']}" if x.get("id") else "")
                    + (f"：{x['content']}" if x.get("content") else "") for i,x in enumerate(items)]
                await plugin._reply(event, LABELS[source] + " · " + verb + "\n" + ("\n".join(lines) or "该接口未返回结果，请检查账号权益或查询条件")
                    + ("\n" + data["note"] if data.get("note") else "")
                    + ("\n使用对应「歌单详情 / 专辑详情 / 歌手详情 ID」生成可选曲列表" if data.get("kind") in {"playlist", "album", "artist"} else ""))
    except (api.ApiError, ValueError, TypeError) as exc:
        reason = " ".join(str(exc or "").split())[:120]
        await plugin._reply(event, LABELS[source] + "查询失败" + ("：" + reason if reason else "") + "；请检查配套 API 版本、该音源登录态和参数；不会改用 QQ 接口")
    event.stop_event()
    return True


async def resolve_qs_track_id(plugin, event, arg, user_key):
    """解析「喜欢/取消喜欢」的目标：当前歌单会话序号、qs_ 前缀 ID、纯数字 ID 或汽水分享链接 → 汽水 track id。"""
    s = str(arg or "").strip()
    if re.fullmatch(r"[1-9]\d?", s):
        session = await plugin._session_get(event)
        n = int(s)
        rows = (session or {}).get("data") or []
        item = rows[n - 1] if 1 <= n <= len(rows) else None
        mid = str((item or {}).get("songmid") or (item or {}).get("mid") or "")
        if not mid.startswith("qs_"):
            raise ValueError("序号不在当前汽水歌曲列表中（请先列出汽水歌曲，或直接给 qs_ ID / 链接）")
        return mid[3:]
    m_id = re.fullmatch(r"(?:qs_)?(\d{6,30})", s, re.I)
    if m_id:
        return m_id.group(1)
    if re.match(r"^https?://", s, re.I):
        r = api.unwrap_data(await plugin._api.request("/qishui/resolve", {"url": s}, "get", user_key))
        if r.get("type") == "playlist":
            raise ValueError(f"这是汽水歌单链接，不能直接喜欢单曲，请先 #qqm汽水歌单详情 {r.get('id', '')}")
        if r.get("type") == "track" and r.get("id"):
            return str(r["id"])
    raise ValueError("无法识别目标歌曲：请给当前列表序号、qs_ 歌曲 ID 或汽水单曲链接")


async def video_command(plugin, event, source, arg):
    from .delivery import deliver_video
    m = re.match(r"^(播放|下载|搜索)\s*(.*)$", arg)
    verb, value = m.groups() if m else ("搜索", arg)
    if verb == "搜索":
        if not value:
            raise ValueError("请填写 MV 关键词")
        if source == "bilibili":
            songs = await plugin._api.search_songs(value, source=source, local=False,
                user_key=plugin._user_key(event), page_size=10)
            if any(s.get("source") != source or not str(s.get("songmid") or "").startswith("bi_") for s in songs):
                raise api.ApiError("API 视频来源不匹配")
            items = [{"id":s["songmid"], "name":s["songName"], "source":source} for s in songs]
        else:
            items = (await query(plugin, event, source, "mv", value)).get("items") or []
        await plugin._session_set(event, {"type":"mvList", "source":source, "data":items})
        await plugin._reply(event, LABELS[source] + " MV\n" + ("\n".join(f"{i+1}. {x['name']}" for i,x in enumerate(items)) or "没有找到 MV")
            + f"\n#qqm{LABELS[source]}MV播放 序号 / MV下载 序号")
        return
    session = await plugin._session_get(event)
    if re.fullmatch(r"[1-9]\d?", value or ""):
        if not session or session.get("type") != "mvList" or session.get("source") != source or int(value) > len(session.get("data") or []):
            raise ValueError("MV 列表已过期或来源不匹配")
        item = session["data"][int(value)-1]
    elif value:
        item = {"id":value,"name":LABELS[source]+" MV"}
    else:
        raise ValueError("请指定 MV 序号或 ID")
    if source == "bilibili":
        play = api.unwrap_data(await plugin._api.request("/music-platform/bilibili-mv", {"id":item["id"]}, user_key=plugin._user_key(event)))
        if play.get("source") != source:
            raise api.ApiError("API 来源不匹配")
    else:
        play = await query(plugin, event, source, "mv_url", item["id"])
    if not play.get("url"):
        raise api.ApiError("未返回视频链接")
    await deliver_video(plugin, event, {"mvtitle":item["name"]}, play["url"], cfg=plugin._cfg(),
        plugin_dir=str(plugin._data_dir), download=verb == "下载")
