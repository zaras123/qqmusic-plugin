from __future__ import annotations

import json
import re
import inspect
from contextvars import ContextVar
from functools import wraps
from typing import Any

import aiohttp

from .quality import platform_quality_label

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

_active_client = ContextVar("qqmusic_api_client", default=None)


class ApiClient:
    """HTTP 会话与配置访问器的实例化容器。

    插件通过 self._api 持有会话及配置。协议函数在 task-local 绑定下复用，
    并发请求及重载交叠不会覆盖其他实例的配置或关闭其他实例的会话。
    """

    def __init__(self, config_getter=None) -> None:
        self._cfg_getter = config_getter
        self._session: aiohttp.ClientSession | None = None

    def __getattr__(self, name):
        # Reuse the API protocol functions under a task-local client binding.
        # No process-wide getter/session mutation; nested requests inherit this binding.
        fn = globals().get(name)
        if fn is None or name.startswith("__"):
            raise AttributeError(name)
        if not callable(fn) or inspect.isclass(fn):
            return fn
        if inspect.iscoroutinefunction(fn):
            @wraps(fn)
            async def bound(*args, **kwargs):
                token = _active_client.set(self)
                try:
                    return await fn(*args, **kwargs)
                finally:
                    _active_client.reset(token)
        else:
            @wraps(fn)
            def bound(*args, **kwargs):
                token = _active_client.set(self)
                try:
                    return fn(*args, **kwargs)
                finally:
                    _active_client.reset(token)
        return bound

    def set_config_getter(self, fn) -> None:
        self._cfg_getter = fn

    def cfg(self) -> dict:
        if self._cfg_getter is not None:
            try:
                return self._cfg_getter() or {}
            except Exception:
                return {}
        return {}

    @property
    def session(self) -> aiohttp.ClientSession | None:
        return self._session

    async def open(self) -> None:
        if self._session is None or self._session.closed:
            self._session = aiohttp.ClientSession()

    async def close(self) -> None:
        if self._session is not None:
            await self._session.close()
            self._session = None


# 兼容旧模块调用的默认实例；真实插件各自持有 self._api，不再修改此实例。
client = ApiClient()


def open_client():
    return client.open()


def close_client():
    return client.close()


def set_config_getter(fn):
    client.set_config_getter(fn)


def _current_client():
    return _active_client.get() or client


def for_plugin(plugin):
    """Explicit client selection; lightweight standalone helper fixtures keep legacy support."""
    return getattr(plugin, "_api", client)


def _cfg() -> dict:
    return _current_client().cfg()


def normalize_api_base(raw: Any) -> str:
    """与 Yunzai/Karin 对齐：补协议、去全角冒号/引号/零宽字符和尾部斜杠。"""
    text = str(raw or "")
    text = re.sub(r"[\u200B-\u200D\u2060\uFEFF]", "", text)
    text = text.strip().strip("\"'`").replace("：", ":").strip()
    if not text:
        return ""
    if re.match(r"^https?://", text, re.IGNORECASE):
        return text.rstrip("/")
    if not re.match(r"^[a-z][a-z0-9+.-]*://", text, re.IGNORECASE):
        text = text.lstrip("/")
        authority = re.split(r"[/?#]", text, maxsplit=1)[0]
        direct = re.fullmatch(
            r"(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:.%]+\])(?::\d+)?",
            authority,
            re.IGNORECASE,
        )
        text = f"{'http' if direct else 'https'}://{text}"
    return text.rstrip("/")


class ApiError(Exception):
    def __init__(
        self, message: str, *, code=None, payload=None, pay=None, retcode=None, tip=None
    ):
        super().__init__(message)
        self.code = code
        self.payload = payload
        self.pay = pay
        self.retcode = retcode
        self.tip = tip


def _get_base() -> str:
    return normalize_api_base(_cfg().get("apiBase"))


def _token_from_cfg(cfg: dict) -> str:
    if "apiToken" in cfg:
        return str(cfg.get("apiToken") or "").strip()
    return str(cfg.get("api_token") or "").strip()


def _get_token() -> str:
    c = _cfg()
    token = _token_from_cfg(c)
    if not token:
        # 与 JS 版一致：支持环境变量 QQMUSIC_API_TOKEN（对应 API 端 .env 的 QQMUSIC_API_TOKEN）
        import os

        token = os.environ.get("QQMUSIC_API_TOKEN") or ""
    return str(token).strip()


def _sanitize_for_header(value: str) -> str:

    return re.sub(
        r"[\r\n\t]", "", re.sub(r"[^\x20-\x7E]", "", str(value or ""))
    ).strip()


def _query_safe_params(params: dict) -> dict:

    out: dict = {}
    for k, v in params.items():
        if isinstance(v, bool):
            out[k] = int(v)
        elif v is None:
            continue
        elif isinstance(v, (str, int, float)):
            out[k] = v
        else:
            out[k] = str(v)
    return out


def _empty_url_result(type_: str, media_id: str, extra: dict | None = None) -> dict:
    base = {
        "url": "",
        "quality": type_,
        "mediaId": media_id,
        "tip": "",
        "retcode": None,
        "hasLogin": None,
        "pay": None,
        "refreshed": None,
        "refreshReason": None,
        "triedChannels": None,
        "raw": None,
    }
    if extra:
        base.update(extra)
    return base


# 外部平台（酷狗/网易云/…）的路径 / 标记：这些请求的凭据是「一人一号 + 共享回落」，
# 不能被「一律走主人账号」改写成主人槽位（否则某人的登录态会对不上 → 搜不到）。
_EXTERNAL_PLATFORM_IDS = (
    "netease", "kugou", "kuwo", "bilibili", "qishui", "migu",
    "youtube", "apple", "spotify", "subsonic", "jiosaavn", "audius",
)
_EXTERNAL_PREFIXES = ("ne_", "ku_", "kw_", "bi_", "qs_", "mg_", "yt_", "ap_", "sp_", "ss_", "js_", "au_")


def _is_external_request(pathname: str, params: dict | None) -> bool:
    p = str(pathname or "")
    if p.startswith("/music-platform"):
        return True
    if any(p == f"/{pid}" or p.startswith(f"/{pid}/") for pid in _EXTERNAL_PLATFORM_IDS):
        return True
    if p.startswith("/resolve/"):
        seg = p.split("/")[2] if len(p.split("/")) > 2 else ""
        if seg and seg != "qq":
            return True
    q = params if isinstance(params, dict) else {}
    source = str(q.get("source") or "").strip().lower()
    if source and source != "qq":
        return True
    sources = [x.strip().lower() for x in str(q.get("sources") or "").split(",") if x.strip()]
    if any(x != "qq" for x in sources):
        return True
    mid = str(q.get("mediaId") or q.get("media_id") or q.get("songmid") or q.get("id") or "")
    return bool(mid) and mid.startswith(_EXTERNAL_PREFIXES)


async def supports_shared_login() -> bool:
    """API 是否声明支持「主密钥且不带 userKey = 写/清全站共享那份」（/health.sharedLoginScope）。

    老 API 返回 False，调用方据此回退到「写自己那份」，不会把主人的凭据悄悄写进 default 槽。
    """
    try:
        body = await request("/health", {}, "get", "", timeout_s=5)
        caps = body.get("caps") if isinstance(body, dict) else None
        return isinstance(body, dict) and (
            body.get("sharedLoginScope") is True
            or (isinstance(caps, dict) and caps.get("sharedLoginScope") is True)
        )
    except Exception:
        return False


async def login_scope_user_key(user_key: str = "", is_master: bool = False) -> str:
    """平台扫码/凭据接口实际传给 API 的 userKey：主人 + 新 API → ''（全站共享那份）；其余照旧。"""
    if not is_master:
        return user_key
    return "" if await supports_shared_login() else user_key


async def request(
    pathname: str, params: dict | None = None, method: str = "get", user_key: str = "",
    *, timeout_s: int = 20, shared: bool = False,
) -> Any:

    params = dict(params or {})
    base = _get_base()
    if not re.match(r"^https?://", base, re.I):
        raise ApiError("请先在 NoneBot 插件设置中配置 API 地址")
    url = f"{base}{pathname if pathname.startswith('/') else '/' + pathname}"
    public = str(_cfg().get("publicAccount") or _cfg().get("lastLoginUserKey") or "")
    # 外部平台按请求者自己的槽位走（API 侧一人一号 + 共享回落）；QQ 音乐才套用主人账号
    external_scoped = _is_external_request(pathname, params)
    if shared and public and _cfg().get("forceMasterAccount", True) and not external_scoped:
        user_key = public
    if user_key:
        params["userKey"] = user_key

    token = _get_token()
    headers = {}
    safe_user_key = _sanitize_for_header(user_key)
    if safe_user_key:
        headers["x-qqmusic-user"] = safe_user_key
    if shared and public:
        headers["x-qqmusic-public-user"] = _sanitize_for_header(public)
    if token:
        headers["x-api-token"] = token
        headers["Authorization"] = f"Bearer {token}"

    timeout = aiohttp.ClientTimeout(total=timeout_s)
    own = _current_client().session is None or _current_client().session.closed
    sess = aiohttp.ClientSession() if own else _current_client().session
    try:
        payload = {"params": _query_safe_params(params)} if method == "get" else {"json": params}
        async with sess.request(method.upper(), url, headers=headers, timeout=timeout, allow_redirects=False, **payload) as res:
            return await _handle_response(res, base, url)
    except (aiohttp.ClientError, TimeoutError) as e:
        raise ApiError("QQ 音乐 API 连接失败或超时", code=503) from e
    finally:
        if own:
            await sess.close()


async def _handle_response(res: aiohttp.ClientResponse, base: str, url: str):
    status = res.status
    if 300 <= status < 400:
        raise ApiError("API 地址发生重定向，请配置最终地址（建议 HTTPS）")
    if status == 401:
        raise ApiError(
            "API 鉴权失败（401）：请检查插件 apiToken 与 API 的 QQMUSIC_API_TOKEN 是否一致"
        )
    if status == 403:
        raise ApiError("API 拒绝访问（403）：IP 可能不在白名单")
    if status == 429:
        raise ApiError("API 限流（429）：请求过于频繁")
    if status >= 400:
        raise ApiError(f"HTTP {status}", code=status)
    try:
        data = await res.json(content_type=None)
    except Exception:
        raise ApiError("API 返回了非 JSON 响应")

    result = data.get("result") if isinstance(data, dict) else None
    if result not in (None, 100, 0):
        err_msg = data.get("errMsg") or f"API result={result}"
        raise ApiError(
            err_msg,
            code=result,
            payload=data,
            pay=data.get("pay"),
            retcode=data.get("retcode"),
            tip=data.get("tip"),
        )
    return data


# ──────────── 通用取值辅助（统一各处的剥壳/回退写法） ────────────


def unwrap_data(body) -> dict:


    return (body or {}).get("data") or body or {}


def payplay_of(item: dict) -> Any:


    pay = item.get("pay") if isinstance(item.get("pay"), dict) else {}
    for k in ("payplay", "pay_play"):
        if pay.get(k) is not None:
            return pay[k]
    return item.get("payplay")


def singer_text(item: dict) -> str:


    arr = item.get("singer")
    if isinstance(arr, list) and arr:
        names = [
            str(s.get("name") or s.get("title") or "")
            for s in arr
            if isinstance(s, dict) and (s.get("name") or s.get("title"))
        ]
        if names:
            return " / ".join(names)
    return str(
        item.get("singername")
        or item.get("singerName")
        or item.get("singer_name")
        or item.get("singer")
        or ""
    )


# ──────────── 登录态 ────────────


async def pull_login_meta(user_key: str = "") -> dict:
    st = await request("/login/status", {}, "get", user_key)
    d = (st or {}).get("data") or {}
    return {
        "login": bool(d.get("login")),
        "userKey": d.get("userKey") or user_key or "default",
        "uin": re.sub(r"\D", "", str(d.get("uin") or "")),
        "nick": d.get("nick") or "",
        "hasKey": bool(d.get("hasKey")),
        "hasRefresh": bool(d.get("hasRefresh")),
        "loginType": d.get("login_type"),
        "tmeLoginType": d.get("tmeLoginType"),
        "keyAgeSec": d.get("keyAgeSec"),
    }


async def list_accounts() -> list:
    body = await request("/login/accounts")
    return (((body or {}).get("data") or {}).get("accounts")) or []


async def refresh_login(user_key: str = ""):
    try:
        return await request("/login/refresh", {}, "post", user_key)
    except ApiError:
        return await request("/user/refresh", {}, "get", user_key)


# ──────────── 搜索 ────────────


_PLATFORM_LABELS = {
    "netease": "网易云", "kugou": "酷狗", "kuwo": "酷我", "bilibili": "B站",
    "qishui": "汽水", "migu": "咪咕", "youtube": "YouTube", "apple": "Apple Music",
    "spotify": "Spotify", "subsonic": "自建音乐",
}


def _normalize_local_item(item, idx=0):
    if not isinstance(item, dict):
        return None
    library_id = str(item.get("id") or item.get("libraryId") or "")
    status = str(item.get("status") or "")
    if not library_id or item.get("filePresent") is False or status in {"missing", "quarantined"}:
        return None
    if not library_id.startswith("lib_") and item.get("filePresent") is None and not item.get("file"):
        return None
    source = str(item.get("source") or "library")
    if source.lower() in {"apple", "spotify", "subsonic"}:
        return None
    # 旧条目 duration 可能是 0（未验收时长），API 现在会带 expectedSeconds（原曲时长）兜底
    raw_dur = float(item.get("interval") or item.get("duration") or item.get("expectedSeconds") or 0)
    interval = int(round(raw_dur / 1000)) if raw_dur > 3600 else int(round(raw_dur))
    duration = f"{interval // 60:02d}:{interval % 60:02d}" if interval > 0 else ""
    songmid = item.get("songmid") or item.get("mid") or library_id
    return {
        "index": idx + 1, "songmid": songmid, "songid": item.get("songid") or 0,
        "source": source, "sourceLabel": "本地曲库", "quality": item.get("quality") or "",
        "external": False, "local": True, "libraryId": library_id,
        "channelKind": "local", "channelLabel": "本地音乐库",
        "media_mid": songmid, "songName": item.get("title") or item.get("songName") or item.get("songname") or "未知歌曲",
        "singerName": item.get("artist") or item.get("singerName") or item.get("singername") or "",
        "albumName": item.get("album") or item.get("albumName") or item.get("albumname") or "",
        "albummid": item.get("albummid") or "", "cover": item.get("cover") or "",
        "duration": duration, "interval": interval, "durationSeconds": interval, "payplay": 0, "raw": item,
    }


async def search_local_library(keyword: str, *, page_size: int = 5, user_key: str = "") -> list:
    """插件侧主动查询本地曲库（兼容未合入本地混排或单音源分支的 API）。"""
    limit = max(1, min(int(page_size or 5), 20))
    attempts = (
        ("/library/list", {"q": keyword, "limit": limit, "offset": 0}),
        ("/library/search", {"key": keyword, "limit": limit, "offset": 0}),
    )
    for path, params in attempts:
        try:
            body = await request(path, params, "get", user_key)
        except Exception:
            continue
        data = (body or {}).get("data") or {}
        items = data.get("items") if isinstance(data, dict) else None
        if not isinstance(items, list) and isinstance(data, dict):
            items = data.get("list")
        if not isinstance(items, list):
            return []
        return [s for i, it in enumerate(items) if (s := _normalize_local_item(it, i))][:limit]
    try:
        body = await request("/search", {"key": keyword, "t": 0, "pageNo": 1, "pageSize": max(limit, 10), "local": 1},
                             "get", user_key)
        raw_list = (((body or {}).get("data") or {}).get("list")) or []
        return [s for i, it in enumerate(raw_list) if (s := _normalize_search_item(it, i)) and s.get("local")]
    except Exception:
        return []


def _merge_local_online(rows, local_rows, *, size, local, label="", tag_platform=True):
    size = max(1, int(size or 10))
    local_cap = min(5, size)
    merged_local, keys, local_mids = [], set(), set()
    extra = list(local_rows or []) + [s for s in rows if s.get("local")]
    for row in extra:
        if not local:
            break
        key = row.get("libraryId") or row.get("songmid")
        if not key or key in keys:
            continue
        keys.add(key)
        if row.get("songmid"):
            local_mids.add(str(row["songmid"]))
        merged_local.append({**row, "local": True, "channelKind": "local"})
        if len(merged_local) >= local_cap:
            break
    online, seen = [], set(local_mids)
    for row in rows:
        if row.get("local"):
            continue
        mid = str(row.get("songmid") or "")
        if mid and mid in seen:
            continue
        if mid:
            seen.add(mid)
        if tag_platform:
            online.append({**row, "channelKind": "platform",
                           "channelLabel": label or row.get("channelLabel") or _PLATFORM_LABELS.get(row.get("source"), row.get("source") or ""),
                           "sourceLabel": label or row.get("sourceLabel") or _PLATFORM_LABELS.get(row.get("source"), row.get("source") or "")})
        else:
            online.append(row)
    return [{**s, "index": i + 1} for i, s in enumerate((merged_local + online)[:size])]


async def search_songs(
    keyword: str, *, page_no: int = 1, page_size: int = 10, user_key: str = "",
    source: str = "", sources: list[str] | None = None, fill: bool = False, local: bool = True,
) -> list:
    want_local = bool(local and _cfg().get("localLibrary", True))
    size = max(1, min(int(page_size or 10), 20))
    params = {"key": keyword, "t": 0, "pageNo": page_no, "pageSize": size, "local": int(want_local)}
    if source or sources:
        params.update({"source" if source else "sources": source or ",".join(sources or ()), "limit": size})
    if fill:
        params.update(fill=1, fillLimit=5)
    try:
        body = await request(
            "/search",
            params,
            "get",
            user_key,
            shared=source not in {"apple", "spotify"},
        )
    except Exception:
        # 主音源在线搜索失败时仍返回本地曲库命中，别把本地结果一起吞掉
        if source != "subsonic" and want_local:
            local_only = await search_local_library(keyword, page_size=min(5, size), user_key=user_key)
            if local_only:
                return [{**s, "index": i + 1, "local": True, "channelKind": "local"}
                        for i, s in enumerate(local_only[:size])]
        raise
    if source == "subsonic" and (body or {}).get("source") != "subsonic":
        raise ApiError("API未返回自建来源标记，请更新配套API")
    raw_list = (((body or {}).get("data") or {}).get("list")) or []
    out = []
    for idx, item in enumerate(raw_list):
        norm = _normalize_search_item(item, idx)
        if norm:
            out.append(norm)
    if source == "subsonic" and any(
        s.get("source") != "subsonic" or not str(s.get("songmid", "")).startswith("ss_")
        for s in out
    ):
        raise ApiError("API返回了不匹配的自建来源")
    if source == "subsonic":
        return out
    want_extra_local = want_local and ((source and source not in {"qq", "subsonic"}) or (sources and not source))
    extra_local = await search_local_library(keyword, page_size=min(5, size), user_key=user_key) if want_extra_local else []
    if source and source != "qq":
        label = next((s.get("sourceLabel") for s in out if not s.get("local") and s.get("sourceLabel")), "") or _PLATFORM_LABELS.get(source, source)
        out = _merge_local_online(out, extra_local, size=size, local=want_local, label=label, tag_platform=True)
    else:
        out = _merge_local_online(out, extra_local, size=size, local=want_local, tag_platform=False)
    return out


def _normalize_search_item(item: dict, idx: int = 0) -> dict | None:
    raw = item.get("data") if isinstance(item, dict) else None
    if not isinstance(raw, dict):
        raw = item.get("track_info") if isinstance(item, dict) else None
    if not isinstance(raw, dict):
        raw = item if isinstance(item, dict) else None
    if not isinstance(raw, dict):
        return None

    singer = singer_text(raw)

    album = raw.get("album") if isinstance(raw.get("album"), dict) else {}
    albummid = raw.get("albummid") or album.get("mid") or raw.get("albumMID") or ""
    if albummid:
        cover = cover_url(albummid)
    else:
        cover = raw.get("cover") or album.get("pic") or album.get("cover") or ""
    interval = _safe_num(raw.get("interval") or raw.get("songTime") or _safe_num(raw.get("duration")) / 1000)
    interval = int(interval)
    duration = f"{interval // 60:02d}:{interval % 60:02d}" if interval > 0 else ""

    payplay = payplay_of(raw)
    return {
        "index": idx + 1,
        "songmid": raw.get("songmid") or raw.get("mid") or "",
        "songid": raw.get("songid") or raw.get("id") or 0,
        "source": raw.get("source") or "",
        "sourceLabel": raw.get("sourceLabel") or "",
        "channelKind": raw.get("channelKind") or "",
        "channelLabel": raw.get("channelLabel") or "",
        "quality": raw.get("quality") or "",
        "external": bool(raw.get("external")),
        "libraryId": raw.get("libraryId") or "",
        "local": raw.get("local") is True or bool(raw.get("libraryId")),
        "mvVid": raw.get("mvVid") or ((raw.get("mv") or {}).get("vid") if isinstance(raw.get("mv"), dict) else ""),
        "media_mid": raw.get("media_mid")
        or raw.get("strMediaMid")
        or raw.get("songmid")
        or "",
        "songName": raw.get("songname")
        or raw.get("songName")
        or _strip_tags(raw.get("songname_hilight"))
        or raw.get("name")
        or raw.get("title")
        or "",
        "singerName": singer,
        "albumName": raw.get("albumname") or raw.get("albumName") or album.get("name") or "",
        "albummid": albummid,
        "cover": cover,
        "duration": duration,
        "interval": interval,
        "durationSeconds": int(raw.get("durationSeconds") or raw.get("expectedSeconds") or 0) or interval,
        "payplay": payplay,
        "msgid": raw.get("msgid"),
        "raw": item,
    }


# ──────────── 歌曲详情/播放链 ────────────


async def song_detail(songmid: str, user_key: str = "") -> Any:
    body = await request("/song", {"songmid": songmid}, "get", user_key)
    return (body or {}).get("data")


async def song_info_batch(ids: list, *, user_key: str = "") -> list:
    """批量查歌曲详情（/song/info，一次请求），返回带 mvVid 的规范化歌曲（供列表卡 🎬 徽标）。"""
    ids = [str(i) for i in (ids or []) if str(i)]
    if not ids:
        return []
    body = await request("/song/info", {"ids": ",".join(ids)}, "get", user_key)
    raw_list = unwrap_data(body).get("list") or []
    out = []
    for idx, item in enumerate(raw_list):
        norm = _normalize_search_item(item, idx)
        if norm:
            track = item.get("track_info") if isinstance(item, dict) else None
            mv_vid = ""
            if isinstance(track, dict) and isinstance(track.get("mv"), dict):
                mv_vid = str(track["mv"].get("vid") or "")
            norm["mvVid"] = mv_vid
            out.append(norm)
    return out


def _map_song_url_body(body: dict, type_: str, real_media: str) -> dict:
    url = ""
    data = body.get("data") if isinstance(body, dict) else None
    if isinstance(data, str):
        url = data
    elif isinstance(data, dict):
        url = data.get("url") or ""

    if url:
        d = data if isinstance(data, dict) else {}
        return {
            "url": url,
            "durationSeconds": int(d.get("durationSeconds") or body.get("durationSeconds") or 0),
            "relayUrl": d.get("relayUrl") or body.get("relayUrl") or "",
            "file": body.get("file")
            or (data.get("file") if isinstance(data, dict) else None),
            "domain": body.get("domain")
            or (data.get("domain") if isinstance(data, dict) else None),
            "purl": body.get("purl")
            or (data.get("purl") if isinstance(data, dict) else None),
            **{key: data[key] for key in ("qualityOptions", "qualityLabel", "qualityNote")
               if isinstance(data, dict) and key in data},
            "quality": body.get("achieved") or body.get("quality") or (data.get("quality") if isinstance(data, dict) else None) or type_,
            "mediaId": body.get("mediaId") or real_media,
            "pay": body.get("pay")
            or (data.get("pay") if isinstance(data, dict) else None),
            "refreshed": body.get("refreshed"),
            "playChannel": body.get("playChannel") or (data.get("playChannel") if isinstance(data, dict) else None),
            "local": body.get("local") is True or body.get("playChannel") == "library",
            "libraryId": body.get("libraryId") or "",
            "mvVid": body.get("mvVid") or "",
        }
    return _empty_url_result(
        type_,
        body.get("mediaId") or real_media,
        {
            "raw": body,
            "tip": body.get("tip") or body.get("errMsg") or "",
            "retcode": body.get("retcode"),
            "hasLogin": body.get("hasLogin"),
            "pay": body.get("pay"),
            "refreshed": body.get("refreshed"),
            "refreshReason": body.get("refreshReason"),
            "triedChannels": body.get("triedChannels"),
        },
    )


async def song_url(
    songmid: str,
    *,
    type_: str = "128",
    media_id: str = "",
    channel: str = "auto",
    user_key: str = "",
    source: str = "qq",
    fallback: bool = False,
    official_only: bool = False,
) -> dict:
    real_media = media_id or songmid
    try:
        body = await request(
            "/song/url",
            {"id": songmid, "quality": type_, "mediaId": real_media, "channel": channel,
             "local": int(not official_only and _cfg().get("localLibrary", True)), "fallback": int(fallback),
             **({"archive": 0, "fresh": 1} if official_only else {})},
            "get",
            user_key,
            shared=source not in {"apple", "spotify"},
        )
        return _map_song_url_body(body or {}, type_, real_media)
    except ApiError as e:
        p = e.payload or {}
        return _empty_url_result(
            type_,
            p.get("mediaId") or real_media,
            {
                "raw": p,
                "tip": p.get("errMsg") or p.get("tip") or str(e),
                "retcode": p.get("retcode") if e.retcode is None else e.retcode,
                "hasLogin": p.get("hasLogin"),
                "pay": p.get("pay") if e.pay is None else e.pay,
                "refreshed": p.get("refreshed"),
                "refreshReason": p.get("refreshReason"),
                "triedChannels": p.get("triedChannels"),
                "error": str(e),
            },
        )


async def song_url_best(
    songmid: str, *, quality: str = "auto", media_id: str = "",
    fallback: bool = True, user_key: str = "", source: str = "qq",
    library_id: str = "",
) -> dict:
    if library_id and _cfg().get("localLibrary", True):
        try:
            local = unwrap_data(await request("/library/item", {"id": library_id}, user_key=user_key, shared=True))
        except ApiError as local_error:
            # 本地这份被 API 判为试听片段/坏文件（409）→ 用同一 songmid 走在线取链，绝不把片段当全曲发
            if local_error.code != 409 or not songmid or str(songmid).startswith("lib_"):
                raise
            local = {}
        url = local.get("fileUrl") if local.get("id") == library_id else ""
        if url:
            return {**local, "url": url, "quality": local.get("quality") or "本地",
                    "libraryId": library_id, "local": True,
                    "durationSeconds": int(local.get("expectedSeconds") or local.get("duration") or 0)}
        if not songmid or str(songmid).startswith("lib_"):
            raise ApiError("本地曲库未返回可用音频")
    # The enhanced API reports the achieved quality after its own fallback
    # ladder. No second, serial ladder over the network or preflight CDN probe.
    result = await song_url(songmid, type_=(quality or "auto").lower(),
                            media_id=media_id, user_key=user_key, source=source, fallback=fallback)
    if result.get("url"):
        # 音质名按**平台自己的口径**：API 已回 qualityLabel / qualityOptions（各平台
        # 原生档位名）。QQ 表只是老 API 的兜底，别拿它覆盖外部平台的名字。
        result["qualityLabel"] = platform_quality_label(result)
        return result
    raise ApiError(result.get("tip") or "当前账号未取得播放链接", payload=result.get("raw"), pay=result.get("pay"))


# ──────────── 歌词/热搜 ────────────


async def lyric(songmid: str, user_key: str = "", extra: dict | None = None) -> Any:
    params = {"songmid": songmid, **(extra or {})}
    body = await request("/lyric", params, "get", user_key)
    return (body or {}).get("data") or body


async def hot_keys(user_key: str = "") -> list:
    body = await request("/search/hot", {}, "get", user_key)
    return (body or {}).get("data") or []


# ──────────── 排行榜 ────────────


async def top_category(user_key: str = "", *, source: str = "qq") -> list:
    body = await request("/top/category", {"source": source} if source != "qq" else {}, "get", user_key)
    if source != "qq" and body.get("source") != source:
        raise ApiError("API 未返回请求的榜单来源，请同步更新后端；不会改用 QQ 排行榜")
    return (body or {}).get("data") or []


async def top_detail(
    top_id,
    *,
    page_no: int = 1,
    page_size: int = 100,
    period: str = "",
    user_key: str = "",
    source: str = "qq",
) -> Any:
    params = {"id": top_id, "pageNo": page_no, "pageSize": page_size}
    if source != "qq":
        params["source"] = source
    if period:
        params["period"] = period
    body = await request("/top", params, "get", user_key)
    if source != "qq" and body.get("source") != source:
        raise ApiError("API 未返回请求的榜单来源，请同步更新后端；不会改用 QQ 排行榜")
    return (body or {}).get("data") or body


# ──────────── 新歌速递 ────────────


async def new_songs(type_: int = 5, *, num: int = 20, user_key: str = "") -> list:
    """新歌速递（/song/new）：type 1 内地 / 2 欧美 / 3 日本 / 4 韩国 / 5 最新 / 6 港台，默认 5"""
    body = await request(
        "/song/new", {"type": int(type_), "num": int(num)}, "get", user_key
    )
    raw_list = unwrap_data(body).get("list") or []
    return [
        n
        for n in (_normalize_search_item(it, i) for i, it in enumerate(raw_list))
        if n
    ]


# ──────────── MV ────────────


def normalize_mv_item(item: dict, idx: int = 0) -> dict | None:
    """MV 条目规范化：兼容 /mv/tag（vid/mvtitle/singer_name/picurl/publish_date/play_count）
    与 /search t=12（v_id/mv_name/mv_pic_url）两种返回结构。"""
    if not isinstance(item, dict):
        return None
    vid = item.get("vid") or item.get("v_id") or ""
    if not vid:
        return None
    title = (
        item.get("mv_name")
        or item.get("mvname")
        or item.get("name")
        or item.get("mvtitle")
        or item.get("title")
        or item.get("songname")
        or ""
    )
    return {
        "index": idx + 1,
        "vid": vid,
        "mvtitle": title,
        "name": title,
        "singerName": singer_text(item),
        "cover": (
            item.get("mv_pic_url")
            or item.get("pic")
            or item.get("picurl")
            or item.get("cover")
            or ""
        ),
        "pubdate": (
            item.get("publish_date")
            or item.get("pubdate")
            or item.get("pub_date")
            or item.get("publictime")
            or ""
        ),
        "listennum": int(
            _safe_num(
                item.get("play_count")
                or item.get("listennum")
                or item.get("listenNum")
                or item.get("playcnt")
                or item.get("cnt")
                or 0
            )
        ),
        "duration": int(
            _safe_num(
                item.get("duration")
                or item.get("durationSec")
                or item.get("mv_duration")
                or 0
            )
        ),
        "raw": item,
    }


async def search_mv(
    keyword: str, *, page_no: int = 1, page_size: int = 10, user_key: str = ""
) -> list:
    """搜索 MV（/search t=12）"""
    body = await request(
        "/search",
        {"key": keyword, "t": 12, "pageNo": page_no, "pageSize": page_size},
        "get",
        user_key,
    )
    raw_list = unwrap_data(body).get("list") or []
    return [n for n in (normalize_mv_item(it, i) for i, it in enumerate(raw_list)) if n]


async def mv_category(user_key: str = "") -> dict:
    """MV 分类（/mv/category）"""
    body = await request("/mv/category", {}, "get", user_key)
    d = unwrap_data(body)
    return {
        "area": d.get("area") if isinstance(d.get("area"), list) else [],
        "version": d.get("version") if isinstance(d.get("version"), list) else [],
        "list": d.get("list") if isinstance(d.get("list"), list) else [],
    }


async def mv_by_tag(
    tag_id, *, page_no: int = 1, page_size: int = 20, user_key: str = ""
) -> dict:
    """按分类标签浏览 MV（/mv/tag）"""
    body = await request(
        "/mv/tag",
        {"tagId": tag_id, "pageNo": page_no, "pageSize": page_size},
        "get",
        user_key,
    )
    d = unwrap_data(body)
    raw = d.get("list") if isinstance(d.get("list"), list) else (d.get("mvlist") if isinstance(d.get("mvlist"), list) else [])
    return {
        "list": [n for n in (normalize_mv_item(it, i) for i, it in enumerate(raw)) if n],
        "total": int(_safe_num(d.get("total") or 0)),
    }


async def mv_url(vid: str, user_key: str = "") -> str:
    """获取 MV 播放地址（/mv/url）。仅取 code=0 可用条目，倒序优先体积小的，提高发送成功率。"""
    if not vid:
        return ""
    body = await request("/mv/url", {"id": vid}, "get", user_key)
    d = unwrap_data(body)
    mp4s = d.get("mp4") if isinstance(d.get("mp4"), list) else []
    usable = [m for m in mp4s if isinstance(m, dict) and _safe_num(m.get("code")) == 0]
    src = ""
    for m in reversed(usable):
        for key in ("freeflow_url", "comm_url"):
            arr = m.get(key)
            if isinstance(arr, list):
                for u in arr:
                    if isinstance(u, str) and u.strip():
                        src = u
                        break
                if src:
                    break
        if src:
            break
        base = ""
        if isinstance(m.get("url"), list):
            for u in m["url"]:
                if isinstance(u, str) and u.strip():
                    base = u
                    break
        url_path = m.get("urlPath")
        if base and url_path:
            p = str(url_path)
            src = base.rstrip("/") + (p if p.startswith("/") else f"/{p}")
            break
        if base and len(base) > 10:
            src = base
            break
    url = str(src or "").strip()
    return url.replace("http://", "https://", 1) if url else ""


# ──────────── 推荐 ────────────


async def recommend_hot(user_key: str = "") -> list:
    body = await request("/recommend/playlist/u", {}, "get", user_key)
    return (((body or {}).get("data") or {}).get("list")) or []


async def recommend_feed(user_key: str = "") -> list:

    import random

    try:
        body = await request(
            "/cgi",
            {
                "module": "recommend.RecommendFeedServer",
                "method": "get_recommend_feed",
                "param": json.dumps(
                    {"direction": 1, "page": 1, "v_cache": [], "v_uniq": [], "s_num": 0}
                ),
            },
            "get",
            user_key,
        )
        data = (body or {}).get("data") or {}
        inner = data.get("data") if isinstance(data.get("data"), dict) else {}
        v_shelf = inner.get("v_shelf") or data.get("v_shelf") or []
        playlists = []
        for shelf in v_shelf:
            for niche in shelf.get("v_niche") or []:
                for card in niche.get("v_card") or []:
                    if card.get("id") and card.get("type") == 500:
                        playlists.append(
                            {
                                "disstid": card.get("id"),
                                "dissname": card.get("title") or "",
                                "cover": card.get("cover") or "",
                                "listenNum": card.get("cnt") or 0,
                            }
                        )
        if not playlists:
            return []
        pl = random.choice(playlists)
        detail = await songlist_detail(pl["disstid"], user_key)
        return detail.get("songlist") or []
    except Exception:
        return []


async def personal_radio(count: int = 5, user_key: str = "") -> list:
    body = await request(
        "/cgi",
        {
            "module": "pc_track_radio_svr",
            "method": "get_radio_track",
            "param": json.dumps({"id": 99, "num": count}),
        },
        "get",
        user_key,
    )
    data = (body or {}).get("data") or {}
    inner = data.get("data") if isinstance(data.get("data"), dict) else {}
    tracks = inner.get("tracks") or data.get("tracks") or []
    return [_normalize_radio_track(t, idx) for idx, t in enumerate(tracks) if t]


def _normalize_radio_track(item: dict, idx: int = 0) -> dict | None:
    if not isinstance(item, dict):
        return None
    singer = singer_text(item)
    album = item.get("album") if isinstance(item.get("album"), dict) else {}
    albummid = item.get("albummid") or album.get("mid") or ""
    interval = int(_safe_num(item.get("interval") or 0))
    duration = f"{interval // 60:02d}:{interval % 60:02d}" if interval > 0 else ""
    f = item.get("file") if isinstance(item.get("file"), dict) else {}
    payplay = payplay_of(item)
    return {
        "index": idx + 1,
        "songmid": item.get("mid") or item.get("songmid") or "",
        "songid": item.get("id") or item.get("songid") or 0,
        "media_mid": (f.get("media_mid") if f else "")
        or item.get("media_mid")
        or item.get("mid")
        or "",
        "songName": item.get("name") or item.get("title") or item.get("songname") or "",
        "singerName": singer,
        "albumName": album.get("name") or item.get("albumname") or "",
        "albummid": albummid,
        "cover": cover_url(albummid) if albummid else album.get("cover") or "",
        "duration": duration,
        "interval": interval,
        "payplay": payplay,
        "raw": item,
    }


# ──────────── 每日推荐 / 收藏（dirid: 202=日推, 201=收藏） ────────────


async def user_diss_list(
    dirid: int = 202, *, song_begin: int = 0, song_num: int = 30, user_key: str = ""
) -> dict:
    body = await request(
        "/cgi",
        {
            "module": "srf_diss_info.DissInfoServer",
            "method": "CgiGetDiss",
            "param": json.dumps(
                {
                    "disstid": 0,
                    "dirid": dirid,
                    "onlysonglist": 0,
                    "song_begin": song_begin,
                    "song_num": song_num,
                    "userinfo": 1,
                    "pic_dpi": 800,
                    "orderlist": 1,
                }
            ),
        },
        "get",
        user_key,
    )
    d = unwrap_data(unwrap_data(body))
    songlist = d.get("songlist") or d.get("song_list") or []
    songs = [
        n for n in (_normalize_search_item(it, i) for i, it in enumerate(songlist)) if n
    ]
    dirinfo = d.get("dirinfo") or {}
    return {
        "songs": songs,
        "title": dirinfo.get("title") or "",
        "desc": dirinfo.get("desc") or "",
    }


def _diss_payload(body) -> dict:
    """把 API 专用端点返回的 { list, title, desc } 转成插件侧 { songs, title, desc }"""
    d = unwrap_data(body)
    lst = d.get("list") if isinstance(d.get("list"), list) else []
    songs = [
        n for n in (_normalize_search_item(it, i) for i, it in enumerate(lst)) if n
    ]
    return {"songs": songs, "title": d.get("title") or "", "desc": d.get("desc") or ""}


async def daily_recommend(
    *, song_begin: int = 0, song_num: int = 30, user_key: str = ""
) -> dict:
    """每日推荐：优先 /recommend/daily 专用端点，失败回退 /cgi disslist(202)"""
    try:
        body = await request(
            "/recommend/daily",
            {"songBegin": song_begin, "num": song_num},
            "get",
            user_key,
        )
        return _diss_payload(body)
    except ApiError:
        return await user_diss_list(
            202, song_begin=song_begin, song_num=song_num, user_key=user_key
        )


async def user_favorites(
    *, song_begin: int = 0, song_num: int = 30, user_key: str = ""
) -> dict:
    """我的收藏：优先 /user/liked 专用端点，失败回退 /cgi disslist(201)"""
    try:
        body = await request(
            "/user/liked",
            {"songBegin": song_begin, "num": song_num},
            "get",
            user_key,
        )
        return _diss_payload(body)
    except ApiError:
        return await user_diss_list(
            201, song_begin=song_begin, song_num=song_num, user_key=user_key
        )


# ──────────── 搜索扩展 ────────────


async def search_singers(
    keyword: str, *, page_no: int = 1, page_size: int = 20, user_key: str = ""
) -> list:
    body = await request(
        "/search",
        {"key": keyword, "t": 9, "pageNo": page_no, "pageSize": page_size},
        "get",
        user_key,
    )
    raw_list = (((body or {}).get("data") or {}).get("list")) or []
    out = []
    for idx, item in enumerate(raw_list):
        mid = item.get("singerMID") or item.get("singermid") or item.get("mid") or ""
        out.append(
            {
                "index": idx + 1,
                "singermid": mid,
                "singerName": item.get("singerName")
                or item.get("name")
                or item.get("singer")
                or "",
                "songNum": item.get("songNum") or item.get("songnum") or 0,
                "albumNum": item.get("albumNum") or item.get("albumnum") or 0,
                "cover": f"https://y.gtimg.cn/music/photo_new/T001R300x300M000{mid}.jpg"
                if mid
                else "",
                "raw": item,
            }
        )
    return out


async def search_albums(
    keyword: str, *, page_no: int = 1, page_size: int = 20, user_key: str = ""
) -> list:
    body = await request(
        "/search",
        {"key": keyword, "t": 8, "pageNo": page_no, "pageSize": page_size},
        "get",
        user_key,
    )
    raw_list = (((body or {}).get("data") or {}).get("list")) or []
    out = []
    for idx, item in enumerate(raw_list):
        mid = item.get("albumMID") or item.get("albummid") or item.get("mid") or ""
        out.append(
            {
                "index": idx + 1,
                "albummid": mid,
                "albumName": item.get("albumName") or item.get("name") or "",
                "singerName": item.get("singerName") or item.get("singer") or "",
                "songCount": item.get("song_count") or item.get("songCount") or 0,
                "publicTime": item.get("publicTime") or item.get("publish_date") or "",
                "cover": cover_url(mid) if mid else "",
                "raw": item,
            }
        )
    return out


async def search_songlists(
    keyword: str, *, page_no: int = 1, page_size: int = 20, user_key: str = ""
) -> list:
    body = await request(
        "/search",
        {"key": keyword, "t": 2, "pageNo": page_no, "pageSize": page_size},
        "get",
        user_key,
    )
    raw_list = (((body or {}).get("data") or {}).get("list")) or []
    out = []
    for idx, item in enumerate(raw_list):
        creator = item.get("creator") if isinstance(item.get("creator"), dict) else {}
        out.append(
            {
                "index": idx + 1,
                "disstid": item.get("dissid")
                or item.get("disstid")
                or item.get("id")
                or "",
                "dissname": item.get("dissname")
                or item.get("title")
                or item.get("name")
                or "",
                "creator": creator.get("nick")
                or creator.get("nickname")
                or item.get("nickname")
                or "",
                "songCount": item.get("song_count")
                or item.get("songCount")
                or item.get("songnum")
                or 0,
                "listenNum": item.get("listennum") or item.get("listen_count") or 0,
                "cover": item.get("imgurl") or item.get("logo") or "",
                "raw": item,
            }
        )
    return out


# ──────────── 歌手 ────────────


async def singer_songs(
    singermid: str,
    *,
    page_no: int = 1,
    page_size: int = 50,
    order: int = 1,
    user_key: str = "",
) -> dict:
    body = await request(
        "/singer/songs",
        {
            "singermid": singermid,
            "pageNo": page_no,
            "pageSize": page_size,
            "order": order,
        },
        "get",
        user_key,
    )
    d = (body or {}).get("data") or {}
    raw_list = d.get("list") or []
    out = []
    for idx, item in enumerate(raw_list):
        raw = item.get("songInfo") if isinstance(item, dict) else None
        if not isinstance(raw, dict):
            raw = item
        norm = _normalize_search_item(raw, idx)
        if norm:
            out.append(norm)
    return {
        "list": out,
        "total": d.get("total") or 0,
        "pageNo": d.get("pageNo") or page_no,
        "singermid": singermid,
    }


async def singer_desc(singermid: str, user_key: str = "") -> Any:
    body = await request("/singer/desc", {"singermid": singermid}, "get", user_key)
    return (body or {}).get("data") or body


# ──────────── 专辑 ────────────


async def album_songs(
    albummid: str, *, begin: int = 0, num: int = 999, user_key: str = ""
) -> dict:
    body = await request(
        "/album/songs",
        {"albummid": albummid, "begin": begin, "num": num},
        "get",
        user_key,
    )
    d = (body or {}).get("data") or {}
    lst = (
        d.get("list")
        if isinstance(d.get("list"), list)
        else (d.get("songs") if isinstance(d.get("songs"), list) else [])
    )
    out = [n for n in (_normalize_search_item(it, i) for i, it in enumerate(lst)) if n]
    return {"list": out, "total": d.get("total") or 0, "albummid": albummid}


# ──────────── 歌单 ────────────


async def songlist_detail(disstid: str, user_key: str = "") -> dict:
    body = await request("/songlist", {"id": disstid}, "get", user_key)
    d = unwrap_data(body)
    raw = d.get("songlist") or d.get("songs") or d.get("list") or []
    songs = []
    for idx, item in enumerate(raw if isinstance(raw, list) else []):
        if not isinstance(item, dict):
            continue
        singer = singer_text(item)
        album = item.get("album") if isinstance(item.get("album"), dict) else {}
        albummid = item.get("albummid") or album.get("mid") or ""
        payplay = payplay_of(item)
        songs.append(
            {
                "index": idx + 1,
                "songmid": item.get("songmid") or item.get("mid") or "",
                "songid": item.get("songid") or item.get("id") or 0,
                "media_mid": item.get("media_mid") or item.get("songmid") or "",
                "songName": item.get("songname")
                or item.get("title")
                or item.get("name")
                or "",
                "singerName": singer,
                "albumName": item.get("albumname") or album.get("name") or "",
                "albummid": albummid,
                "cover": cover_url(albummid) if albummid else "",
                "payplay": payplay,
            }
        )
    songs = [s for s in songs if s.get("songmid")]
    creator_obj = d.get("creator") if isinstance(d.get("creator"), dict) else {}
    creator = (
        (creator_obj.get("nick") or creator_obj.get("nickname") or "")
        or d.get("nickname")
        or ""
    )
    return {
        "dissname": d.get("dissname") or d.get("title") or d.get("name") or "",
        "songCount": d.get("song_count") or d.get("songCount") or len(songs),
        "listenNum": d.get("listennum") or d.get("listenNum") or 0,
        "disstid": disstid,
        "creator": creator,
        "songlist": songs,
        "raw": d,
    }


# ──────────── 评论 ────────────


async def comment(
    songid,
    *,
    page_no: int = 1,
    page_size: int = 20,
    biztype: int = 1,
    user_key: str = "",
) -> Any:
    body = await request(
        "/comment",
        {"id": songid, "pageNo": page_no, "pageSize": page_size, "biztype": biztype},
        "get",
        user_key,
    )
    return (body or {}).get("data") or body


# ──────────── 用户 ────────────


async def user_detail(qq_id: str, user_key: str = "") -> Any:
    body = await request("/user/detail", {"id": qq_id}, "get", user_key)
    return (body or {}).get("data") or body


async def user_cookie(user_key: str = "") -> Any:
    body = await request("/user/cookie", {}, "get", user_key)
    return (body or {}).get("data") or body


# ──────────── 链接/卡片解析 ────────────


def parse_qqmusic_ids(text: str = "") -> dict:
    s = str(text or "")
    out = {"songmid": "", "songid": "", "albummid": "", "media_mid": ""}

    m = (
        re.search(r"[?&]songmid=([A-Za-z0-9]+)", s, re.IGNORECASE)
        or re.search(r"/songDetail/([A-Za-z0-9]+)", s, re.IGNORECASE)
        or re.search(r"/song/([A-Za-z0-9]{14})", s, re.IGNORECASE)
    )
    if m:
        out["songmid"] = m.group(1)
    m = re.search(r"[?&]songid=(\d+)", s, re.IGNORECASE) or re.search(
        r"[?&]id=(\d{5,})", s, re.IGNORECASE
    )
    if m:
        out["songid"] = m.group(1)
    m = re.search(r"[?&]albummid=([A-Za-z0-9]+)", s, re.IGNORECASE)
    if m:
        out["albummid"] = m.group(1)
    m = re.search(r"[?&]media_mid=([A-Za-z0-9]+)", s, re.IGNORECASE)
    if m:
        out["media_mid"] = m.group(1)
    return out


def parse_qqmusic_extended_ids(text: str = "") -> dict:
    s = str(text or "")
    out = parse_qqmusic_ids(s)

    m = re.search(r"/album/([A-Za-z0-9]+)", s, re.IGNORECASE) or re.search(
        r"[?&]albummid=([A-Za-z0-9]+)", s, re.IGNORECASE
    )
    if m and not out["albummid"]:
        out["albummid"] = m.group(1)

    m = re.search(r"/playlist/(\d+)", s, re.IGNORECASE) or re.search(
        r"disstid[=:](\d+)", s, re.IGNORECASE
    )
    if m:
        out["disstid"] = m.group(1)

    m = re.search(r"/singer/([A-Za-z0-9]+)", s, re.IGNORECASE) or re.search(
        r"[?&]singermid=([A-Za-z0-9]+)", s, re.IGNORECASE
    )
    if m:
        out["singermid"] = m.group(1)
    return out


def _try_parse_json_loose(text: str):

    if not text or not isinstance(text, str):
        return None
    t = text.strip()
    if not t.startswith("{"):
        return None
    try:
        return json.loads(t)
    except Exception:
        try:
            return json.loads(t.replace('\\"', '"').replace("\\\\", "\\"))
        except Exception:
            return None


def parse_qqmusic_card(msg) -> dict | None:
    text = msg if isinstance(msg, str) else ""
    if not text:
        return None
    obj = _try_parse_json_loose(text)
    if obj is None:
        return None
    if not isinstance(obj, dict):
        return None

    app = str(obj.get("app") or "")
    blob = json.dumps(obj, ensure_ascii=False)
    looks_qqmusic = bool(re.search(r"(?:tencent\.qqmusic|music\.lua|100497308|(?:^|[./])y\.qq\.com|QQ音乐)", app + " " + blob, re.I))
    if not looks_qqmusic:
        return None

    # 防御：畸形/第三方分享卡片里 meta 下可能是非 dict（如字符串），逐个 isinstance 兜底
    meta = obj.get("meta") if isinstance(obj.get("meta"), dict) else {}
    news = meta.get("news") if isinstance(meta.get("news"), dict) else {}
    music = meta.get("music") if isinstance(meta.get("music"), dict) else {}
    title = str(news.get("title") or music.get("title") or obj.get("prompt") or "")
    desc = str(news.get("desc") or music.get("desc") or music.get("tag") or "")
    jump_url = str(
        news.get("jumpUrl") or music.get("jumpUrl") or music.get("musicUrl") or ""
    )
    preview = str(
        news.get("preview") or music.get("preview") or music.get("picture") or ""
    )
    ids = parse_qqmusic_ids(jump_url or blob)

    keyword = " ".join(x for x in [title, desc] if x)
    keyword = re.sub(r"[《》【】\[\]]", " ", keyword).strip()
    return {
        "title": title.replace("…", "").strip(),
        "desc": str(desc).strip(),
        "jumpUrl": jump_url,
        "cover": preview,
        "keyword": keyword,
        **ids,
        "raw": obj,
    }


def cover_url(albummid: str, size: int = 300) -> str:
    if not albummid:
        return ""
    return f"https://y.gtimg.cn/music/photo_new/T002R{size}x{size}M000{albummid}.jpg"


# ──────────── 辅助 ────────────


def _safe_num(v) -> float:
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0


def _strip_tags(s) -> str:
    if not s:
        return ""
    return re.sub(r"<[^>]+>", "", str(s))
