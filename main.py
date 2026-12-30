from __future__ import annotations

import asyncio
from functools import wraps
import json
import os
import random
import re
import time
from uuid import uuid4
from hashlib import sha256
from pathlib import Path

from astrbot.api import AstrBotConfig, logger
from astrbot.api.event import AstrMessageEvent, filter
from astrbot.api.message_components import Image, Plain
from astrbot.api.star import Context, Star, StarTools

from . import api as qqapi
from . import cards as cardlib
from .ai_sing import Singer
from .delivery import deliver_song, send_native_music_card
from .quality import quality_preference, song_source, QUALITY_LABEL, platform_quality_label, requested_quality_label
from .astrbot_transport import SHARE, inbound_segments, send_chain
from .render import Renderer, card_video_mode, motion_enabled
from .features import EXTRA_RE, FeatureCommands, external_ref
from .plugin_tools import QQMusicTools
from .mcp_bridge import MCPBridge
from .mcp_host import MCPHost
from .help_navigation import HELP_RE, handle as help_center
from . import primary_provider, subsonic, provider_features
from .login_flow import LoginDomain
from .listening import COMMAND_RE as LISTENING_RE, ListeningClient, error_text as listening_error_text, parse_command as parse_listening_command

PLUGIN_DIR = str(Path(__file__).resolve().parent)

# 播放投递时跳过全部附加卡片/文案（文本+原生卡+自定义卡）
_SKIP_ALL = {
    "skipTextInfo": True,
    "skipNativeCard": True,
    "skipCustomCard": True,
}
# 仅跳过文本信息（详情卡已含歌名/歌手/音质），原生/自定义音乐卡按配置发送
_SKIP_TEXT = {"skipTextInfo": True}


def _safe_int(v, default: int = 0) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return default


def _is_plugin_command_msg(msg: str) -> bool:

    # 注意 m 后不能用 \b（Python 的 \w 含 CJK，\b 对「#qqm点歌 xxx」不生效）：
    # 排除的只是 ASCII 字母数字/下划线，CJK 后缀（点歌/歌词…）与空格、结尾均通过
    return bool(
        re.match(
            r"^#?(?:qqm(?!usic://)|qq音乐|qq状态|qms$|qm帮助|听\s*[1-9])",
            str(msg or "").strip(),
            re.IGNORECASE,
        )
    )


def _is_qqmusic_message(text: str) -> bool:
    if not text:
        return False
    return bool(
        re.search(
            r"y\.qq\.com|c6\.y\.qq\.com|i\.y\.qq\.com|qqmusic|QQ音乐|"
            r"100497308|com\.tencent\.(structmsg|music\.lua)|"
            r"sdkshare_music|songmid=|playsong\.html",
            text,
            re.IGNORECASE,
        )
    )


def _collect_message_text(event: AstrMessageEvent) -> str:
    return "\n".join([
        event.message_str or "",
        *(raw if isinstance(raw, str) else json.dumps(raw, ensure_ascii=False)
          for seg in inbound_segments(event) if (raw := seg.get("data")) is not None),
    ])



def player_pages(song, raw):
    from .lyric_layout import player_pages as layout_pages
    yield from layout_pages(song, raw)


# 每个命令仍使用自己的正则和权限过滤器；未开启时不唤醒短命令。
class CommandMode:
    config = None


def _command(pattern, **options):
    regex = re.compile(pattern)

    def canonical(text, config):
        if regex.match(text):
            return text
        if not (config and config.get("defaultPickSong") is True):
            return None
        if text.startswith("#") and not text.lower().startswith("#qqm"):
            candidate = "#qqm" + text[1:]
        elif text.startswith("点歌"):  # 兼容原来的无井号点歌
            candidate = "#qqm" + text
        else:
            return None
        return candidate if regex.match(candidate) else None

    class CommandFilter(filter.CustomFilter):
        def filter(self, event, cfg):
            return canonical(event.message_str or "", CommandMode.config) is not None

    def register(handler):
        @wraps(handler)
        async def dispatch(self, event, *args, **kwargs):
            original = event.message_str
            text = canonical(original or "", self.config)
            if text is None:
                return
            if text == original:
                return await handler(self, event, *args, **kwargs)
            event.message_str = text
            try:
                return await handler(self, event, *args, **kwargs)
            finally:
                event.message_str = original

        return filter.custom_filter(CommandFilter, **options)(dispatch)

    return register


class QQMusicButton(filter.CustomFilter):
    def filter(self, event, cfg):
        click = event.get_button_interaction()
        return bool(click and click.action_id.startswith("qqmusic.") and
                    event.get_platform_name() in ("qq_official", "qq_official_webhook"))


class MusicShares(filter.CustomFilter):
    def filter(self, event: AstrMessageEvent, cfg: AstrBotConfig) -> bool:
        if _is_plugin_command_msg(event.message_str):
            return False
        return bool(SHARE.search(_collect_message_text(event)))


class QQMusicPlugin(LoginDomain, FeatureCommands, Star):
    def __init__(self, context: Context, config: AstrBotConfig):
        super().__init__(context)
        self.config = config
        CommandMode.config = config
        self._active_logins = {}
        self._login_tasks = set()
        self._sessions = {}
        self._renderer = Renderer()
        self._jobs = None
        self._temp_cleanup_task = None
        self._state_lock = asyncio.Lock()
        self._data_dir = Path(StarTools.get_data_dir("astrbot_plugin_qqmusic")).resolve()
        self._library_jobs = {}
        self._library_tasks = set()
        self._tools = QQMusicTools(self)
        self._ai_sing = Singer(self)
        self._mcp = MCPBridge(self)
        self._mcp_host = MCPHost(self)
        self._api = qqapi.ApiClient(self._cfg)
        self._listening = ListeningClient(call=self._api.request)
        from .library_web import register_web_api

        register_web_api(self)

    async def initialize(self):
        self._data_dir.mkdir(parents=True, exist_ok=True)
        await self._api.open()
        try:
            await self._mcp_host.start()
        except Exception as exc:
            self._log_warn(f"MCP 桥启动失败（{type(exc).__name__}），普通指令不受影响")
        self._jobs = asyncio.create_task(self._job_loop())
        self._temp_cleanup_task = asyncio.create_task(self._temp_cleanup_loop())

    # ──────────── 辅助 ────────────

    def _cfg(self) -> dict:
        return {**(self.config or {}), "_data_dir": str(self._data_dir)}

    def _log_warn(self, msg: str):
        logger.warning(f"[qqmusic] {msg}")

    def _log_info(self, msg: str):
        logger.info(f"[qqmusic] {msg}")

    async def _temp_cleanup_loop(self):
        """Event cleanup runs immediately; this only sweeps crash/restart leftovers."""
        from .delivery import cleanup_temp_dir

        while True:
            try:
                removed = await asyncio.to_thread(
                    cleanup_temp_dir, self._cfg(), PLUGIN_DIR, max_age_sec=600
                )
                if removed:
                    self._log_info(f"临时目录清理 {removed} 个超龄文件")
            except Exception as exc:
                self._log_warn(f"临时目录清理失败（{type(exc).__name__}）")
            await asyncio.sleep(300)

    def _plain(self, text: str) -> Plain:
        return Plain(text=text)

    async def _send_chain(self, event: AstrMessageEvent, *components):
        await send_chain(event, *components)

    async def _reply(self, event: AstrMessageEvent, text: str):
        try:
            await self._send_chain(event, self._plain(text))
        except Exception as e:
            self._log_warn(f"文本发送失败：{type(e).__name__}")

    def _scope(self, event: AstrMessageEvent) -> str:
        return str(event.unified_msg_origin)

    def _user_key(self, event: AstrMessageEvent) -> str:
        if getattr(event, "qqmusic_user_key", None):
            return event.qqmusic_user_key
        identity = [event.get_platform_id(), event.get_self_id(), event.get_sender_id()]
        return "as_" + sha256(json.dumps(identity, ensure_ascii=False).encode()).hexdigest()[:32]

    async def _session_get(self, event):
        scope = self._scope(event)
        own = f"{scope}:user:{self._user_key(event)}"
        session = await cardlib.SessionStore.get(self, own)
        if getattr(event, "qqmusic_mcp", False):
            return session
        return session or await cardlib.SessionStore.get(self, scope)

    async def _session_set(self, event, session):
        if getattr(event, "qqmusic_mcp", False):
            event.qqmusic_mcp_session = session
        scope = self._scope(event)
        own = f"{scope}:user:{self._user_key(event)}"
        if event.get_platform_name() in ("qq_official", "qq_official_webhook"):
            session = {**session, "button_id": session.get("button_id") or uuid4().hex}
        await cardlib.SessionStore.set(self, own, session)
        if not getattr(event, "qqmusic_mcp", False):
            await cardlib.SessionStore.set(self, scope, session)

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(LISTENING_RE, priority=6)
    async def listening_commands(self, event: AstrMessageEvent):
        if not self._cfg().get("enable", True):
            return
        # Keep this check even when called directly, outside AstrBot's filter pipeline.
        if not event.is_admin():
            await self._reply(event, "平台听歌和每日任务仅限管理员使用。")
            event.stop_event()
            return
        command = parse_listening_command(event.message_str)
        if command is None:
            return
        try:
            text = await self._listening.execute(
                command, user_key=self._user_key(event), is_admin=True,
                message_id=str(getattr(event.message_obj, "message_id", "") or ""),
                self_id=str(event.get_self_id()),
            )
        except Exception as exc:
            # API payloads can include credentials; never interpolate the exception.
            text = listening_error_text(exc)
        await self._reply(event, text)
        event.stop_event()

    @_command(EXTRA_RE, priority=5)
    async def migrated_commands(self, event: AstrMessageEvent):
        if LISTENING_RE.fullmatch(str(event.message_str or "").strip()):
            return
        await self._dispatch_extra(event)

    def _quality_label(self, q: str) -> str:
        return QUALITY_LABEL.get(q, q or "")

    async def _resolve_play(self, song: dict, cfg: dict, user_key: str = "") -> dict:
        source = song_source(song)
        quality = quality_preference(cfg, source)
        fallback = cfg.get("qualityFallback", True) is not False
        try:
            play = await self._api.song_url_best(
                song["songmid"],
                quality=quality,
                media_id=song.get("media_mid") or song.get("songmid"),
                fallback=fallback,
                user_key=user_key,
                source=source,
                library_id=song.get("libraryId") or "",
            )
            return {
                "url": play.get("url", ""),
                "quality": play.get("quality"),
                "qualityLabel": platform_quality_label(play),
                "mvVid": play.get("mvVid") or song.get("mvVid") or "",
                "raw": play, "userKey": user_key,
            }
        except Exception as e:
            return {
                "url": "",
                "quality": quality,
                # 失败回显也按平台自己的口径：从 API 失败回包的 qualityOptions 里
                # 按请求档位取原生名（B站 dolby → 「杜比全景声（要大会员）」，
                # 网易云 lossless → 「无损」），取不到才回落 QQ 表/原值
                "qualityLabel": requested_quality_label(quality, getattr(e, "payload", None)),
                "error": str(e),
                "raw": getattr(e, "payload", None),
            }


    async def _resolve_play_with_fallback(self, song: dict, cfg: dict, user_key: str = "", failed_play: dict | None = None) -> dict:
        """主源取链失败时，按「歌名 + 歌手」去本地曲库与补全音源找同名可播曲并自动补播。"""
        play = failed_play if failed_play is not None else await self._resolve_play(song, cfg, user_key)
        reason = " ".join(str(play.get("error") or "").split())[:120]
        if play.get("url") or cfg.get("enableSongFallback") is False:
            return {"song": song, "play": play, "switched": False, "reason": reason}
        title = str(song.get("songName") or "").strip()
        singer = str(song.get("singerName") or "").split("/")[0].strip()
        if not title:
            return {"song": song, "play": play, "switched": False, "reason": reason}

        source_id = song_source(song) or "qq"
        sources = [s for s in self._fill_sources(source_id, self._enabled_sources()) if s != source_id]
        labels = {k: v[0] for k, v in primary_provider.PLATFORMS.items()}

        def label_of(row: dict) -> str:
            if row.get("local"):
                return "本地曲库"
            sid = row.get("source") or song_source(row) or "qq"
            return labels.get(sid) or sid

        candidates: list[dict] = []
        kw = f"{title} {singer}".strip()
        queries = [kw] if kw == title else [kw, title]
        if cfg.get("localLibrary", True) is not False and not song.get("local"):
            for q in queries:
                try:
                    locals_ = await qqapi.search_local_library(q, page_size=3, user_key=user_key)
                except Exception:
                    locals_ = []
                if locals_:
                    candidates.extend(locals_)
                    break
        if sources and cfg.get("extraSources") is not False:
            rows: list[dict] = []
            for q in queries:
                try:
                    rows = await qqapi.search_songs(q, page_size=5, user_key=user_key, sources=sources, local=False)
                except Exception:
                    rows = []
                if rows:
                    break
            norm = lambda s: re.sub(r"[\s\-_/\\·•()（）\[\]【】「」~～,.，。！!？?'\"’]+", "", str(s or "").lower())
            want_title = norm(title)
            scored = []
            for idx, r in enumerate(rows or []):
                mid = r.get("songmid")
                if not mid or mid == song.get("songmid") or r.get("local"):
                    continue
                t = norm(r.get("songName"))
                score = 0
                if t and t == want_title:
                    score += 3
                elif t and (t.startswith(want_title) or want_title.startswith(t)):
                    score += 1
                if singer and singer in str(r.get("singerName") or ""):
                    score += 2
                if score > 0:
                    scored.append((score, idx, r))
            scored.sort(key=lambda x: (-x[0], x[1]))
            for _, _, r in scored:
                if len(candidates) >= 6:
                    break
                if not any(c.get("songmid") == r.get("songmid") for c in candidates):
                    candidates.append(r)

        for cand in candidates[:4]:
            try:
                alt = await self._resolve_play(cand, cfg, user_key)
            except Exception:
                alt = {}
            if alt.get("url"):
                from_label, to_label = label_of(song), label_of(cand)
                self._log_info(f"{source_id} 取链失败，已自动换源补播成功：{to_label} songmid={cand.get('songmid')}")
                return {"song": cand, "play": alt, "switched": True,
                        "fromLabel": from_label, "toLabel": to_label, "reason": reason}
        return {"song": song, "play": play, "switched": False, "reason": reason}

    @staticmethod
    def _play_fail_text(play: dict) -> str:
        reason = " ".join(str(play.get("error") or "").split())[:150]
        if reason:
            return f"未取得播放链接，无法发送语音和文件。\n原因：{reason}"
        return "未取得播放链接，无法发送语音和文件。请检查当前音源登录状态或更换音质。"

    async def _render_card(
        self, event: AstrMessageEvent, data: dict, tpl_name: str
    ) -> str | None:

        if not self._cfg().get("renderListCard", True):
            return None
        from .delivery import get_temp_dir, _schedule_cleanup

        cfg = self._cfg()
        if card_video_mode(tpl_name, cfg) == "video":
            ext = "mp4"
        elif motion_enabled(tpl_name, cfg):
            ext = "MP.jpg"
        else:
            ext = "png" if cfg.get("imageFormat") == "png" else "jpg"
        out = Path(get_temp_dir(self._cfg(), PLUGIN_DIR)) / f"card_{uuid4().hex}.{ext}"
        try:
            rendered = await self._renderer.render(tpl_name, data, out, cfg)
            final = Path(rendered) if rendered else out
            if not final.exists():
                final = out
            _schedule_cleanup(str(out), 120)
            if final != out:
                _schedule_cleanup(str(final), 120)
            return str(final)
        except Exception as exc:
            out.unlink(missing_ok=True)
            self._log_warn(f"{tpl_name} 本地绘图失败（{type(exc).__name__}），回退文本")
            return None

    async def _qq_buttons(self, event, template):
        if template not in ("qqmusic-list", "qqmusic-help") or not hasattr(filter, "button_action"):
            return
        if getattr(event, "qqmusic_mcp", False) or event.get_platform_name() not in ("qq_official", "qq_official_webhook"):
            return
        try:
            from astrbot.api.message_components import ActionRow, Button

            session = await self._session_get(event) if template == "qqmusic-list" else None
            count = min(20, len((session or {}).get("data") or []))
            prefix = "歌单" if (session or {}).get("type") == "recommend" else "听"
            if prefix == "歌单":
                count = min(count, 15)

            def button(label, key):
                return Button(id="qqmusic." + key, label=label,
                              action=Button.CallbackAction(data=session.get("button_id") if session else None))

            rows = [ActionRow(buttons=[button(f"{prefix}{i}", str(i))
                                       for i in range(start, min(start + 5, count + 1))],
                              action_timeout=600) for start in range(1, count + 1, 5)]
            nav = [("热搜", "hot"), ("新歌", "new"), ("排行榜", "chart"), ("推荐", "recommend"),
                   ("帮助", "help") if count else ("点歌帮助", "guide")]
            rows.append(ActionRow(buttons=[button(*item) for item in nav], action_timeout=600))
            await self._send_chain(event, self._plain("选择歌曲或功能" if count else "快捷功能"), *rows)
        except Exception as exc:
            self._log_warn(f"QQ 按钮不可用，保留原消息：{type(exc).__name__}")

    async def _reply_list(self, event, text):
        await self._reply(event, text)
        await self._qq_buttons(event, "qqmusic-list")

    if hasattr(filter, "button_action"):
        @filter.button_action()
        @filter.custom_filter(QQMusicButton)
        async def qq_button(self, event: AstrMessageEvent):
            if not self._cfg().get("enable", True):
                return
            click = event.get_button_interaction()
            key = click.action_id.removeprefix("qqmusic.")
            # 仅允许固定的只读入口和当前用户列表序号，不把回调内容当作命令执行。
            actions = {"hot": ("热搜", self.hot_search), "new": ("新歌", self.new_songs),
                       "chart": ("排行榜", self.chart), "recommend": ("推荐", self.recommend),
                       "help": ("帮助", self.help), "guide": ("点歌帮助", self.help)}
            if key in actions:
                command, handler = actions[key]
            elif re.fullmatch(r"(?:[1-9]|1[0-9]|20)", key):
                own = f"{self._scope(event)}:user:{self._user_key(event)}"
                session = await cardlib.SessionStore.get(self, own)
                if not click.data or not session or session.get("button_id") != click.data:
                    return await self._reply(event, "列表已更新或不属于你，请重新点歌。")
                command, handler = "听" + key, self.choose_song
            else:
                return
            original = event.message_str
            try:
                event.message_str = "#qqm" + command
                await handler(event)
            finally:
                event.message_str = original

    async def _reply_card_or_text(
        self,
        event: AstrMessageEvent,
        *,
        tpl_name: str,
        data: dict,
        format_text,
    ):

        capture = getattr(event, "qqmusic_mcp_capture", None)
        if callable(capture):
            capture(format_text(data))
        try:
            url = await self._render_card(event, data, tpl_name)
            if url:
                await self._send_chain(event, Image.fromFileSystem(url))
                await self._qq_buttons(event, tpl_name)
                return True
        except Exception as e:
            self._log_warn(f"{tpl_name} 卡片渲染失败，回退文本: {e}")
        try:
            text = format_text(data)
            if text:
                await self._send_chain(event, self._plain(text))
                await self._qq_buttons(event, tpl_name)
                return True
        except Exception as e:
            self._log_warn(f"{tpl_name} 文本兜底失败: {e}")
        return False

    # ══════════════════ 点歌 ══════════════════

    @_command(provider_features.COMMAND, priority=9)
    async def platform_features(self, event: AstrMessageEvent):
        await provider_features.command(self, event)

    @_command(r"^#?(qq|QQ)m\s*点歌\s*(.+)$")
    async def pick_song(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True) or cfg.get("enableSongRequest") is False:
            return
        m = re.match(
            r"^#?(?:qq|QQ)m\s*点歌\s*(.+)$", event.message_str.strip(), re.IGNORECASE
        )
        keyword = m.group(1).strip() if m else ""
        if not keyword:
            await self._reply(event, "用法：#qqm点歌 关键词")
            return
        try:
            cur_source = await self._source_for(event)
            list_title = ("QQ音乐点歌结果" if cur_source in ("", "qq")
                          else f"{primary_provider.LABELS.get(cur_source, '当前音源')} 点歌结果")
            source_label = primary_provider.LABELS.get(cur_source, "当前音源") if cur_source not in ("", "qq") else "QQ音乐"
            await self._reply(event, f"正在用 {source_label} 搜索「{keyword}」…")
            page_size = min(int(cfg.get("maxList") or 10), 20)
            lst = await self._search(event, keyword, size=page_size, fill=True)
            if not lst:
                await self._reply(event, f"在{source_label}没有找到「{keyword}」，换个关键词试试吧")
                return
            # 批量查各曲是否带 MV（一次 /song/info），只查 QQ 官方曲，不拿外源/本地 ID 白打请求
            try:
                mids = [s["songmid"] for s in lst if s.get("songmid") and not s.get("external") and not s.get("local") and (s.get("source") or "qq") == "qq"]
                infos = await self._api.song_info_batch(
                    mids, user_key=self._user_key(event)
                )
                mv_map = {
                    n["songmid"]: n.get("mvVid")
                    for n in infos
                    if n.get("songmid") and n.get("mvVid")
                }
                for s in lst:
                    if s.get("songmid") and s["songmid"] in mv_map:
                        s["mvVid"] = mv_map[s["songmid"]]
            except Exception:
                pass  # MV 徽标失败不影响点歌
            scope = self._scope(event)
            await self._session_set(
                event,
                {"keyword": keyword, "data": lst},
            )
            if cfg.get("renderListCard", True):
                data = cardlib.build_list_card_data(keyword, lst, cfg=self._cfg())
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-list",
                    data=data,
                    format_text=lambda d: cardlib.format_list_text(lst, title=list_title),
                ):
                    return
            await self._reply_list(event, cardlib.format_list_text(lst, title=list_title))
        except Exception as err:
            self._log_warn(f"点歌失败: {err}")
            await self._reply(event, f"点歌失败：{err}")
        finally:
            event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*(推荐)?听\s*([1-9][0-9]?)$|^#?听\s*([1-9][0-9]?)$")
    async def choose_song(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True) or cfg.get("enableSongRequest") is False:
            return
        m = re.match(
            r"^#?(?:qq|QQ)m\s*(推荐)?听\s*([1-9][0-9]?)$|^#?听\s*([1-9][0-9]?)$",
            event.message_str.strip(),
            re.IGNORECASE,
        )
        n = 0
        want_recommend = False
        if m:
            want_recommend = bool(m.group(1))  # #qqm推荐听N 变体
            n = int(m.group(2) or m.group(3) or 0)
        scope = self._scope(event)
        session = await self._session_get(event)
        if not session or not session.get("data"):
            # 无本插件会话时不抢其它插件的 #听
            return
        stype = session.get("type") or "pick"  # 点歌会话未写 type
        if stype == "mvList":
            # MV 列表会话：音频播放流程不适用，放行
            return
        if want_recommend and stype != "recommend":
            return  # 推荐听只作用于推荐歌单会话，不抢其它
        if stype == "topCategory":
            # 榜单分类会话的 data 是分类对象，不是歌曲
            await self._reply(event, "该会话是榜单分类，请先 #qqm排行 榜单名 查看歌曲")
            event.stop_event()
            return
        if stype == "recommend":
            # 推荐歌单会话：展开所选歌单（原「#qqm推荐听序号」提示是死指令）
            await self._expand_recommend(event, session, n)
            return
        if n < 1 or n > len(session["data"]):
            await self._reply(event, f"请选择 1-{len(session['data'])}")
            event.stop_event()
            return
        song = session["data"][n - 1]
        _t_all = time.monotonic()
        _stages = []
        _lap = lambda name: _stages.append(f"{name}={time.monotonic() - _t_all:.1f}s")
        user_key = self._user_key(event)
        play = await self._resolve_play(song, cfg, user_key)
        if not play.get("url"):
            fb = await self._resolve_play_with_fallback(song, cfg, user_key, failed_play=play)
            song, play = fb["song"], fb["play"]
            if fb["switched"]:
                await self._reply(event, f"{fb['fromLabel']}暂时取不到链接{('（原因：' + fb['reason'] + '）') if fb.get('reason') else ''}，已自动改用「{fb['toLabel']}」播放同名歌曲：{song.get('songName')} - {song.get('singerName')}")
        _lap("resolve")
        # 记住本曲 MV，支持「#qqmMV 播放/下载」（不带参数）直接操作该曲 MV
        mv_vid = play.get("mvVid") or ""
        if mv_vid and session.get("data"):
            await self._session_set(
                event,
                {**session, "lastMvVid": mv_vid},
            )
        detail = await self._send_detail_card(event, song, play, source="点歌", mv_vid=mv_vid)
        _lap("detail")
        if not play.get("url"):
            if (cfg.get("sendNativeCard") and song.get("songid")
                    and (song.get("source") or "qq") == "qq"
                    and not (song.get("external") or song.get("local") or song.get("libraryId"))):
                await send_native_music_card(event, "qq", song["songid"])
            event.stop_event()
            return
        # 歌词视频渲染与音频投递并行（发送顺序仍排在语音/文件之后）
        player = self._start_player(event, song) if detail else None
        try:
            await deliver_song(
                self,
                event,
                song,
                play,
                cfg=self._cfg(),
                plugin_dir=PLUGIN_DIR,
                options=_SKIP_TEXT,
            )
        except BaseException:
            if player:
                player[1].set()
            raise
        _lap("deliver")
        if player:
            player[1].set()
            await player[0]
            _lap("player")
        self._log_info(f"点歌全链路耗时: {' '.join(_stages)} total={time.monotonic() - _t_all:.1f}s")
        event.stop_event()

    async def _expand_recommend(self, event: AstrMessageEvent, session: dict, n: int):


        lst = session["data"]
        if n < 1 or n > len(lst):
            await self._reply(event, f"请选择 1-{len(lst)}")
            event.stop_event()
            return
        pl = lst[n - 1]
        disstid = pl.get("disstid") or pl.get("dissid") or pl.get("tid")
        if not disstid:
            await self._reply(event, "该歌单缺少 ID，无法展开")
            event.stop_event()
            return
        try:
            detail = await self._api.songlist_detail(disstid, self._user_key(event))
        except Exception as err:
            self._log_warn(f"推荐歌单展开失败: {err}")
            await self._reply(event, f"歌单展开失败：{err}")
            event.stop_event()
            return
        songs = detail.get("songlist") if isinstance(detail, dict) else []
        if not songs:
            await self._reply(event, "该歌单暂无歌曲")
            event.stop_event()
            return
        title = (
            detail.get("dissname")
            or pl.get("title")
            or pl.get("dissname")
            or "推荐歌单"
        )
        scope = self._scope(event)
        await self._session_set(
            event,
            {
                "type": "playlist",
                "data": songs,
            },
        )
        cfg = self._cfg()
        if cfg.get("renderListCard", True):
            data = cardlib.build_list_card_data(title, songs, cfg=cfg)
            if await self._reply_card_or_text(
                event,
                tpl_name="qqmusic-list",
                data=data,
                format_text=lambda d: cardlib.format_song_list(songs, title),
            ):
                event.stop_event()
                return
        await self._reply_list(event, cardlib.format_song_list(songs, title))
        event.stop_event()

    @_command(r"(?i)^#?qqm\s*(?:ai)?翻唱\s*.+$")
    async def sing_direct(self, event: AstrMessageEvent):
        if not self._cfg().get("enable", True):
            return
        event.stop_event()
        term = re.sub(r"(?i)^#?qqm\s*(?:ai)?翻唱\s*", "", event.message_str.strip())
        result = json.loads(await self._tools.sing_direct(event, term))
        await self._reply(event, result["message"])

    @_command(r"^#?(qq|QQ)m\s*播放\s*(.+)$")
    async def play_direct(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True) or cfg.get("enableSongRequest") is False:
            return
        m = re.match(
            r"^#?(?:qq|QQ)m\s*播放\s*(.+)$", event.message_str.strip(), re.IGNORECASE
        )
        keyword = m.group(1).strip() if m else ""
        if not keyword:
            await self._reply(event, "用法：#qqm播放 关键词")
            event.stop_event()
            return
        try:
            lst = await self._search(event, keyword, size=1)
            if not lst:
                await self._reply(event, "没有搜到相关歌曲")
                event.stop_event()
                return
            song = lst[0]
            user_key = self._user_key(event)
            play = await self._resolve_play(song, cfg, user_key)
            if not play.get("url"):
                fb = await self._resolve_play_with_fallback(song, cfg, user_key, failed_play=play)
                song, play = fb["song"], fb["play"]
                if fb["switched"]:
                    await self._reply(event, f"{fb['fromLabel']}暂时取不到链接{('（原因：' + fb['reason'] + '）') if fb.get('reason') else ''}，已自动改用「{fb['toLabel']}」播放同名歌曲：{song.get('songName')} - {song.get('singerName')}")
            detail = await self._send_detail_card(
                event, song, play, source="播放", mv_vid=play.get("mvVid") or ""
            )
            if not play.get("url"):
                if (cfg.get("sendNativeCard") and song.get("songid")
                    and (song.get("source") or "qq") == "qq"
                    and not (song.get("external") or song.get("local") or song.get("libraryId"))):
                    await send_native_music_card(event, "qq", song["songid"])
                event.stop_event()
                return
            # 歌词视频渲染与音频投递并行（发送顺序仍排在语音/文件之后）
            player = self._start_player(event, song) if detail else None
            try:
                await deliver_song(
                    self,
                    event,
                    song,
                    play,
                    cfg=self._cfg(),
                    plugin_dir=PLUGIN_DIR,
                    options=_SKIP_TEXT,
                )
            except BaseException:
                if player:
                    player[1].set()
                raise
            if player:
                player[1].set()
                await player[0]
        except Exception as err:
            await self._reply(event, f"播放失败：{err}")
        event.stop_event()

    async def _send_card_media(self, event: AstrMessageEvent, path: str) -> None:
        """发送渲染结果：图片直接发送，MP4 歌词视频卡优先 Video 再降级文件。"""
        card = Path(path)
        if card.suffix.lower() != ".mp4":
            await self._send_chain(event, Image.fromFileSystem(path))
            return
        from astrbot.api.message_components import File, Video

        try:
            await self._send_chain(event, Video.fromFileSystem(str(card)))
            from .delivery import _schedule_cleanup
            _schedule_cleanup(str(card), 0)
            return
        except Exception as exc:
            self._log_warn(f"视频卡片投递失败，尝试文件发送（{type(exc).__name__}）")
        try:
            await self._send_chain(event, File(card.name, file=str(card)))
        finally:
            from .delivery import _schedule_cleanup
            _schedule_cleanup(str(card), 0)

    async def _prepare_player_audio(self, event: AstrMessageEvent, song: dict):
        """下载歌词视频卡用的音频（128k 即可），失败返回 None 走无声视频。"""
        from .delivery import download_audio, get_temp_dir

        songmid = str(song.get("songmid") or "")
        library_id = str(song.get("libraryId") or "")
        if not songmid and not library_id:
            return None
        try:
            play = await asyncio.wait_for(
                self._api.song_url_best(
                    songmid,
                    quality="128",
                    media_id=song.get("media_mid") or songmid,
                    fallback=True,
                    user_key=self._user_key(event),
                    source=song_source(song),
                    library_id=library_id,
                ),
                12,
            )
            url = play.get("url")
            if not url:
                return None
            dl = await asyncio.wait_for(
                download_audio(
                    url,
                    get_temp_dir(self._cfg(), PLUGIN_DIR),
                    "qqmv",
                    20000,
                    str(play.get("quality") or ""),
                    self._user_key(event),
                    client=self._api,
                ),
                25,
            )
            path = (dl or {}).get("filePath")
            return path if path and Path(path).is_file() else None
        except Exception as exc:
            self._log_warn(f"视频卡片音频准备失败，按无声视频生成（{type(exc).__name__}）")
            return None

    async def _send_player(self, event: AstrMessageEvent, song, send_gate=None):
        if not self._cfg().get("renderPlayerCard", True) or getattr(event, "qqmusic_mcp", False):
            return
        _t_all = time.monotonic()
        _stages = []
        _lap = lambda name: _stages.append(f"{name}={time.monotonic() - _t_all:.1f}s")
        try:
            raw = song.get("lyric") or ""
            trans_raw = song.get("trans") or ""
            yrc_raw = song.get("yrc") or ""
            trans_offset_ms = 0
            if song.get("songmid") and not song.get("local"):
                try:
                    result = await asyncio.wait_for(
                        self._api.lyric(song["songmid"], self._user_key(event), {
                            "title": song.get("songName") or "",
                            "artist": song.get("singerName") or "",
                            "duration": song.get("interval") or "",
                            "qrc": 1,
                        }), 4.0)
                    if not raw:
                        raw = (result or {}).get("lyric") or ""
                    if not trans_raw:
                        trans_raw = (result or {}).get("trans") or ""
                    if not yrc_raw:
                        yrc_raw = (result or {}).get("yrc") or ""
                    om = re.search(r"\[offset\s*[:：]\s*([+-]?\d+)\s*\]", str((result or {}).get("lyric") or ""), re.I)
                    if om:
                        trans_offset_ms = float(om.group(1)) or 0
                except Exception:
                    pass  # 无歌词时仍展示封面与播放信息
            pages = list(player_pages(song, raw))
            _lap("lyric")
            cfg = self._cfg()
            video = card_video_mode("qqmusic-player", cfg) == "video" and bool(pages)
            audio_task = None
            if video:
                from .lyric_layout import attach_translations, video_window_start
                from .qrc import fetch_qrc, parse_trans_lrc_plain

                songmid = str(song.get("songmid") or song.get("media_mid") or "")
                meta = None
                if re.match(r"^[0-9A-Za-z]{10,}$", songmid):
                    try:
                        meta = await fetch_qrc(songmid, timeout=2.6)
                    except Exception:
                        meta = None
                text = ""
                words = None
                trans_rows = None
                if meta and meta.get("rows"):
                    text = "\n".join(row["text"] for row in meta["rows"])
                    words = [
                        {
                            "text": row["text"],
                            "time": row["time"],
                            "end": row["end"],
                            "chars": [
                                {"text": c["text"], "time": c["time"], "end": c["end"]}
                                for c in row["chars"]
                            ],
                        }
                        for row in meta["rows"]
                    ]
                    trans_rows = meta.get("trans_rows")
                elif raw:
                    # QRC 不可用时直接消费自带字级时间的歌词源（TTML / YRC / 增强 LRC），
                    # 避免明明有逐字时间却退化成整行高亮
                    from .lyric_sources import parse_word_level_lyric, rows_to_words
                    src = parse_word_level_lyric(raw)
                    if src["enhanced"]:
                        text = "\n".join(r["text"] for r in src["rows"])
                        words = rows_to_words(src["rows"])
                if not text:
                    rows = []
                    for page in pages:
                        for column in page.get("columns") or [page.get("left") or []]:
                            rows.extend(str(row.get("text") or "") for row in column or [])
                    text = "\n".join(rows)
                if not trans_rows:
                    trans_rows = parse_trans_lrc_plain(trans_raw)
                if trans_rows:
                    attach_translations(pages, trans_rows, 0 if meta else trans_offset_ms)
                for index, page in enumerate(pages):
                    # 完整歌曲视频从 0:00 开始（进度条 0%、歌词从第一行起）；
                    # 声学分析仍从第一句真正唱的歌词开始，避免把前奏/制作信息当成人声。
                    page["videoStart"] = 0.0 if index == 0 else float(page.get("pageStart") or 0.0)
                # 音频下载与卡片渲染并行：先起后台任务，渲染帧时继续下载，编码前有界等待
                audio_task = asyncio.create_task(self._prepare_player_audio(event, song))
                for page in pages:
                    page["_videoMode"] = True
                    page["_videoText"] = text
                    page["_videoWords"] = words
                    page["_videoAudio"] = {
                        "task": audio_task,
                        "start": page.get("videoStart", 0.0),
                        "analysisStart": video_window_start(page, song),
                    }
            _lap("audio")
            try:
                for page in pages:
                    path = await self._render_card(event, page, "qqmusic-player")
                    _lap("render")
                    if path:
                        # 渲染可与音频投递并行，但发送等 gate 放行，保持「详情卡 → 语音/文件 → 歌词视频」顺序
                        if send_gate is not None:
                            await send_gate.wait()
                        await self._send_card_media(event, path)
                        _lap("send")
            finally:
                if audio_task is not None:
                    audio_path = None
                    try:
                        audio_path = await asyncio.wait_for(asyncio.shield(audio_task), timeout=30)
                    except Exception:
                        audio_path = None
                    if audio_path:
                        from .delivery import _schedule_cleanup
                        _schedule_cleanup(str(audio_path), 0)
            self._log_info(f"歌词播放器卡耗时: pages={len(pages)} {' '.join(_stages)} total={time.monotonic() - _t_all:.1f}s")
        except Exception as exc:
            self._log_warn(f"歌词播放器卡片不可用（{type(exc).__name__}），继续音频投递")

    def _start_player(self, event: AstrMessageEvent, song):
        """歌词播放器卡与音频投递并行：先起渲染任务，发送由 gate 拦住，投递完成后再放行。"""
        gate = asyncio.Event()
        return asyncio.create_task(self._send_player(event, song, send_gate=gate)), gate

    async def _send_detail_card(
        self,
        event: AstrMessageEvent,
        song: dict,
        play: dict,
        *,
        source: str,
        mv_vid: str = "",
    ):

        q_label = play.get("qualityLabel") or play.get("quality") or ""
        card_data = cardlib.build_detail_card_data(
            song,
            quality_label=q_label,
            payplay=bool(song.get("payplay")),
            source=source,
            has_url=bool(play.get("url")),
            mv_vid=mv_vid,
        )
        card_data["tip"] = (
            f"正在下载并发送语音（{q_label or '默认音质'}）..."
            if play.get("url")
            else f"获取播放链接失败{('：' + play['error']) if play.get('error') else ''}\n请检查当前音源账号权益、音质及 API 配置"
        ) + (f" · 🎬 该曲有 MV：#qqmMV 播放/下载 直接操作" if mv_vid else "")
        note = play["raw"].get("qualityNote") if isinstance(play.get("raw"), dict) else ""
        if note:
            card_data["tip"] = note
        url = await self._render_card(event, card_data, "qqmusic-detail")
        if url:
            try:
                await self._send_chain(event, Image.fromFileSystem(url))
                if not play.get("url"):
                    await self._reply(event, self._play_fail_text(play))
                return True
            except Exception as exc:
                self._log_warn(f"详情图片投递失败（{type(exc).__name__}），回退文本")
        await self._reply(
            event,
            cardlib.format_detail_text(
                song, quality_label=q_label, has_url=bool(play.get("url"))
            ) + ("\n" + note if note else ""),
        )

    # ══════════════════ 歌词/热搜/帮助 ══════════════════

    @_command(r"^#?(qq|QQ)m\s*歌词\s*(.+)$")
    async def get_lyric(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        m = re.match(
            r"^#?(?:qq|QQ)m\s*歌词\s*(.+)$", event.message_str.strip(), re.IGNORECASE
        )
        key = m.group(1).strip() if m else ""
        if not key:
            await self._reply(event, "用法：#qqm歌词 关键词")
            event.stop_event()
            return
        try:
            songmid = key
            song_meta = {
                "songName": key,
                "singerName": "",
                "cover": "",
                "albumName": "",
            }
            if re.fullmatch(r"[1-9]\d?", key):
                lst = [await self._song_arg(event, key)]
            elif song_source({"songmid": key}) != "qq":
                lst = None
            elif (await self._source_for(event) or "qq") != "qq" or not re.match(r"^[0-9A-Za-z]{10,}$", key):
                lst = await self._search(event, key, size=1)
            else:
                lst = None
            if lst is not None:
                if not lst:
                    await self._reply(event, "未找到歌曲")
                    event.stop_event()
                    return
                songmid = lst[0]["songmid"]
                song_meta = {
                    k: lst[0].get(k) or ""
                    for k in ("songName", "singerName", "cover", "albumName")
                }
                song_meta["songName"] = song_meta["songName"] or key
            data = await self._api.lyric(songmid, self._user_key(event))
            text = (data or {}).get("lyric") or ""
            lines = [
                re.sub(r"^\[[^\]]*]", "", l).strip()
                for l in text.split("\n")
                if l.strip()
            ]
            lines = [l for l in lines if l][:40]
            if not lines:
                await self._reply(event, "暂无歌词")
                event.stop_event()
                return
            card = cardlib.build_lyric_card_data(
                song_name=song_meta.get("songName") or key,
                singer_name=song_meta.get("singerName") or "",
                cover=song_meta.get("cover") or "",
                album_name=song_meta.get("albumName") or "",
                songmid=songmid,
                lines=lines,
                cfg=self._cfg(),
            )
            await self._reply_card_or_text(
                event,
                tpl_name="qqmusic-lyric",
                data=card,
                format_text=cardlib.format_lyric_text,
            )
        except Exception as err:
            await self._reply(event, f"歌词失败：{err}")
        event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*热搜$")
    async def hot_search(self, event: AstrMessageEvent):


        try:
            lst = await self._api.hot_keys(self._user_key(event))
            tops = (lst if isinstance(lst, list) else [])[:15]
            if not tops:
                await self._reply(event, "暂无热搜")
                event.stop_event()
                return
            data = cardlib.build_hot_card_data(tops, cfg=self._cfg())
            await self._reply_card_or_text(
                event,
                tpl_name="qqmusic-hot",
                data=data,
                format_text=lambda d: cardlib.format_hot_text(tops),
            )
        except Exception as err:
            await self._reply(event, f"热搜失败：{err}")
        event.stop_event()

    @_command(HELP_RE, priority=4)
    async def help(self, event: AstrMessageEvent):
        await help_center(self, event)

    # ══════════════════ 排行/推荐/电台/日推/收藏 ══════════════════

    @_command(primary_provider.CHART)
    async def chart(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        m = re.match(primary_provider.CHART, event.message_str.strip(), re.IGNORECASE)
        keyword = (m.group("keyword") if m else "").strip()
        try:
            source = await primary_provider.chart_source(self, event, m.group("provider") or "" if m else "")
        except qqapi.ApiError as exc:
            await self._reply(event, str(exc))
            event.stop_event()
            return
        scope = self._scope(event)
        user_key = self._user_key(event)
        if not keyword:
            try:
                groups = await self._api.top_category(user_key, source=source)
                if not groups:
                    await self._reply(event, "获取排行榜失败")
                    event.stop_event()
                    return
                all_tops = []
                lines = [f"♫ {primary_provider.LABELS[source]}排行榜"]
                for g in groups:
                    lines.append(f"【{g.get('title', '')}】")
                    for t in g.get("list") or []:
                        all_tops.append({**t, "group": g.get("title")})
                        lines.append(
                            f"  {t.get('label', '')}（#qqm排行 {t.get('label', '')}）"
                        )
                lines.append("\n发送 #qqm排行 榜单名 查看具体榜单")
                await self._session_set(
                    event,
                    {
                        "type": "topCategory",
                        "data": all_tops,
                    },
                )
                await self._reply(event, "\n".join(lines))
            except Exception as err:
                self._log_warn(f"排行失败: {err}")
                await self._reply(event, "排行失败，请稍后重试")
            event.stop_event()
            return
        try:
            groups = await self._api.top_category(user_key, source=source)
            all_tops = [t for g in groups for t in (g.get("list") or [])]
            match = (
                next(
                    (t for t in all_tops if t.get("label") and keyword in t["label"]),
                    None,
                )
                or next(
                    (t for t in all_tops if t.get("label") and t["label"] in keyword),
                    None,
                )
                or next(
                    (
                        t
                        for t in all_tops
                        if t.get("topId") and str(t["topId"]) == keyword
                    ),
                    None,
                )
            )
            if not match:
                names = "、".join(
                    t.get("label", "") for t in all_tops if t.get("label")
                )[:200]
                await self._reply(event, f"未找到「{keyword}」\n可用榜单：{names}")
                event.stop_event()
                return
            await self._reply(event, f"正在获取 {match.get('label')}...")
            detail = await self._api.top_detail(match["topId"], user_key=user_key, source=source)
            # 对应 JS chart.js: detail.list || detail.data?.list || []（避免非 dict 时 .get 抛错）
            if isinstance(detail, dict):
                songs_raw = (
                    detail.get("list") or (detail.get("data") or {}).get("list") or []
                )
            else:
                songs_raw = []
            songs = [qqapi._normalize_search_item(s, i) for i, s in enumerate(songs_raw or [])]
            songs = [s for s in songs if s]
            if not songs:
                await self._reply(event, "该榜单暂无数据")
                event.stop_event()
                return
            await self._session_set(
                event,
                {
                    "type": "top",
                    "data": songs,
                },
            )
            if cfg.get("renderListCard", True):
                data = cardlib.build_list_card_data(
                    match.get("label", ""), songs, cfg=self._cfg()
                )
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-list",
                    data=data,
                    format_text=lambda d: cardlib.format_song_list(
                        songs, match.get("label", "")
                    ),
                ):
                    event.stop_event()
                    return
            await self._reply_list(
                event, cardlib.format_song_list(songs, match.get("label", ""))
            )
        except Exception as err:
            self._log_warn(f"排行失败: {err}")
            await self._reply(event, "排行失败，请稍后重试")
        event.stop_event()

    def _normalize_song(self, item: dict, idx: int = 0) -> dict | None:
        if not isinstance(item, dict):
            return None
        singer = qqapi.singer_text(item)
        album = item.get("album") if isinstance(item.get("album"), dict) else {}
        albummid = item.get("albummid") or album.get("mid") or item.get("albumMID") or ""
        interval = _safe_int(item.get("interval") or item.get("songTime") or 0)
        duration = f"{interval // 60:02d}:{interval % 60:02d}" if interval > 0 else ""
        payplay = qqapi.payplay_of(item)
        return {
            "index": idx + 1,
            "songmid": item.get("songmid") or item.get("mid") or "",
            "songid": item.get("songid") or item.get("id") or 0,
            "media_mid": item.get("media_mid")
            or item.get("strMediaMid")
            or item.get("songmid")
            or "",
            "songName": item.get("songname")
            or re.sub(r"<[^>]+>", "", item.get("songname_hilight") or "")
            or item.get("title")
            or item.get("name")
            or "",
            "singerName": singer,
            "albumName": item.get("albumname") or album.get("name") or "",
            "albummid": albummid,
            "cover": qqapi.cover_url(albummid) if albummid else (item.get("cover") or album.get("pic") or album.get("cover") or ""),
            "duration": duration,
            "interval": interval,
            "payplay": payplay,
            "raw": item,
        }

    @_command(r"^#?(qq|QQ)m\s*新歌(?:\s*(\d+))?$")
    async def new_songs(self, event: AstrMessageEvent):
        """新歌速递：type 1 内地 / 2 欧美 / 3 日本 / 4 韩国 / 5 最新 / 6 港台，默认 5"""


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        scope = self._scope(event)
        user_key = self._user_key(event)
        m = re.match(
            r"^#?(?:qq|QQ)m\s*新歌(?:\s*(\d+))?$",
            event.message_str.strip(),
            re.IGNORECASE,
        )
        type_ = int(m.group(1)) if (m and m.group(1)) else 5
        try:
            await self._reply(event, "正在获取新歌速递...")
            songs = await self._api.new_songs(type_, num=20, user_key=user_key)
            if not songs:
                await self._reply(event, "获取新歌失败，请稍后重试")
                event.stop_event()
                return
            title = "新歌速递"
            await self._session_set(
                event,
                {
                    "type": "newSongs",
                    "data": songs,
                },
            )
            if cfg.get("renderListCard", True):
                data = cardlib.build_list_card_data(title, songs, cfg=cfg)
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-list",
                    data=data,
                    format_text=lambda d: cardlib.format_song_list(songs, title),
                ):
                    event.stop_event()
                    return
            await self._reply_list(event, cardlib.format_song_list(songs, title))
        except Exception as err:
            self._log_warn(f"新歌失败: {err}")
            await self._reply(event, "新歌速递获取失败，请稍后重试")
        event.stop_event()

    # ══════════════════ MV ══════════════════

    @_command(r"^#?(qq|QQ)m\s*(MV|mv)\s*(.*)$")
    async def mv(self, event: AstrMessageEvent):
        """MV：搜索 / 播放 / 下载 / 分类浏览"""


        cfg = self._cfg()
        if not cfg.get("enable", True) or cfg.get("enableSongRequest") is False:
            return
        m = re.match(
            r"^#?(?:qq|QQ)m\s*(?:MV|mv)\s*(.*)$",
            event.message_str.strip(),
            re.IGNORECASE,
        )
        rest = (m.group(1).strip() if m else "").strip()
        scope = self._scope(event)
        user_key = self._user_key(event)

        # 播放/下载/搜索 前缀分发（兼容紧凑写法：播放1 / 搜索周杰伦）
        verb_match = re.match(r"^(播放|下载|搜索)[:：]?\s*(.*)$", rest)
        verb = verb_match.group(1) if verb_match else ""
        arg_text = (verb_match.group(2).strip() if verb_match else rest).strip()
        is_play = verb == "播放"
        is_dl = verb == "下载"
        is_search = verb == "搜索"

        # ── 搜索 ──
        if is_search:
            if not arg_text:
                await self._reply(event, "用法：#qqmMV 搜索 关键词")
                event.stop_event()
                return
            try:
                lst = await self._api.search_mv(arg_text, page_size=10, user_key=user_key)
                if not lst:
                    await self._reply(event, "没有搜到相关 MV")
                    event.stop_event()
                    return
                await self._session_set(
                    event,
                    {
                        "type": "mvList",
                        "data": lst,
                    },
                )
                await self._reply(
                    event,
                    cardlib.format_mv_list_text(lst)
                    + "\n\n发 #qqmMV 播放 / 下载 序号",
                )
            except Exception as err:
                self._log_warn(f"MV 搜索失败: {err}")
                await self._reply(event, f"MV 搜索失败：{err}")
            event.stop_event()
            return

        # ── 播放 / 下载 ──
        if is_play or is_dl:
            session = await self._session_get(event)
            mv_obj = None
            if not arg_text:
                # 无目标：试试点歌后记住的「本曲 MV」
                last_vid = (session or {}).get("lastMvVid") or ""
                if last_vid:
                    mv_obj = {
                        "vid": last_vid,
                        "mvtitle": "本曲 MV",
                        "name": "本曲 MV",
                        "singerName": "",
                    }
                else:
                    await self._reply(
                        event,
                        "用法：#qqmMV 播放/下载 序号 或 vid；点歌后再发 #qqmMV 播放/下载 可直接操作该曲 MV",
                    )
                    event.stop_event()
                    return
            elif re.fullmatch(r"\d+", arg_text):
                # 序号：MV 列表直接取；歌曲列表取带 🎬 的那首
                n = int(arg_text)
                if not session or not session.get("data"):
                    await self._reply(event, "请先 #qqm点歌 / #qqmMV 搜索 出列表")
                    event.stop_event()
                    return
                if n < 1 or n > len(session["data"]):
                    await self._reply(event, f"请选择 1-{len(session['data'])}")
                    event.stop_event()
                    return
                if session.get("type") == "mvList":
                    mv_obj = session["data"][n - 1]
                else:
                    song = session["data"][n - 1]
                    song_vid = song.get("mvVid") or ""
                    if not song_vid:
                        await self._reply(event, "该曲没有 MV")
                        event.stop_event()
                        return
                    mv_obj = {
                        "vid": song_vid,
                        "mvtitle": song.get("songName") or "本曲 MV",
                        "name": song.get("songName") or "本曲 MV",
                        "singerName": song.get("singerName") or "",
                        "cover": song.get("cover") or "",
                    }
            else:
                # 直接 vid
                mv_obj = {
                    "vid": arg_text,
                    "mvtitle": arg_text,
                    "name": arg_text,
                    "singerName": "",
                }

            try:
                url = await self._api.mv_url(mv_obj["vid"], user_key)
                if not url:
                    await self._reply(event, "获取 MV 播放链接失败，可能需 #qqm登录")
                    event.stop_event()
                    return
            except Exception as err:
                await self._reply(event, f"获取 MV 播放链接失败：{err}")
                event.stop_event()
                return

            # MV 详情卡（复用 qqmusic-detail 模板）
            # 受限平台（qq_official 被动回复受限）把卡片并入视频同一条消息，省被动回复额度
            from .delivery import _is_passive_limited, deliver_video

            passive_limited = _is_passive_limited(event)
            img_path = ""
            try:
                card = cardlib.build_mv_card_data(mv_obj, cfg=self._cfg())
                img_path = await self._render_card(event, card, "qqmusic-detail") or ""
                if img_path and not passive_limited:
                    await self._send_chain(event, Image.fromFileSystem(img_path))
                elif not img_path:
                    await self._reply(event, cardlib.format_mv_text(mv_obj))
            except Exception:
                await self._reply(event, cardlib.format_mv_text(mv_obj))

            ret = await deliver_video(
                self,
                event,
                mv_obj,
                url,
                cfg=self._cfg(),
                plugin_dir=PLUGIN_DIR,
                download=is_dl,
                extra=[Image.fromFileSystem(img_path)] if (img_path and passive_limited) else None,
            )
            if not ret.get("ok"):
                # 视频/文件均失败：本地文件还在则再试一次发下载文件，否则回退链接
                fp = ret.get("filePath") or ""
                sent_file = False
                if fp and os.path.exists(fp):
                    from .delivery import _schedule_cleanup

                    title_f = mv_obj.get("mvtitle") or mv_obj.get("name") or "MV"
                    try:
                        from astrbot.api.message_components import File as _File

                        await self._send_chain(
                            event,
                            _File(
                                re.sub(r'[\\/:*?"<>|]', "", str(title_f))[:30] + ".mp4",
                                file=fp,
                            ),
                        )
                        sent_file = True
                        _schedule_cleanup(fp, int(self._cfg().get("keepFileSec", 120)))
                    except Exception:
                        pass
                if sent_file:
                    await self._reply(event, "视频消息发送失败，已改发下载文件")
                else:
                    mv_ref = mv_obj.get("vid") or mv_obj.get("mvVid") or mv_obj.get("mv_id") or ""
                    original = f"https://y.qq.com/n/ryqq/mv/{mv_ref}" if re.fullmatch(r"[A-Za-z0-9]+", str(mv_ref)) else ""
                    await self._reply(event, "视频发送失败，可在 QQ 音乐查看。" + (f"\n{original}" if original else ""))
            event.stop_event()
            return

        # ── 分类浏览（无动词）──
        try:
            cats = await self._api.mv_category(user_key)
        except Exception as err:
            self._log_warn(f"MV 分类失败: {err}")
            cats = {"area": [], "version": [], "list": []}
        all_cats = (
            (cats.get("area") or [])
            + (cats.get("version") or [])
            + (cats.get("list") or [])
        )
        if not all_cats:
            await self._reply(event, "没有获取到 MV 分类")
            event.stop_event()
            return
        if not rest:
            lines = ["♫ MV 分类"]
            for i, t in enumerate(all_cats):
                lines.append(f"{i + 1}. {t.get('name') or t.get('title') or ''}")
            lines.append("\n发送 #qqmMV 序号 或 #qqmMV 分类名 浏览该类 MV")
            await self._reply(event, "\n".join(lines))
            event.stop_event()
            return
        try:
            idx = int(rest) - 1
            tag = all_cats[idx] if (idx >= 0 and idx < len(all_cats)) else None
        except (ValueError, TypeError):
            tag = next(
                (
                    t
                    for t in all_cats
                    if rest in str(t.get("name") or t.get("title") or "")
                ),
                None,
            )
        if not tag:
            await self._reply(event, f"未找到分类「{rest}」")
            event.stop_event()
            return
        try:
            res = await self._api.mv_by_tag(
                tag.get("id") or tag.get("tagId"), page_size=20, user_key=user_key
            )
            lst = res.get("list") or []
            if not lst:
                await self._reply(event, "该分类暂无 MV")
                event.stop_event()
                return
            await self._session_set(
                event,
                {
                    "type": "mvList",
                    "data": lst,
                },
            )
            await self._reply(
                event,
                cardlib.format_mv_list_text(lst[:15])
                + "\n\n发 #qqmMV 播放 / 下载 序号",
            )
        except Exception as err:
            self._log_warn(f"MV 分类浏览失败: {err}")
            await self._reply(event, f"MV 分类浏览失败：{err}")
        event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*推荐$")
    async def recommend(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        scope = self._scope(event)
        user_key = self._user_key(event)
        try:
            await self._reply(event, "正在获取推荐歌单...")
            lst = await self._api.recommend_hot(user_key)
            if not lst:
                await self._reply(event, "获取推荐失败")
                event.stop_event()
                return
            lines = ["♫ 热门推荐歌单"]
            for i, p in enumerate(lst[:15]):
                lines.append(
                    f"{i + 1}. {p.get('title') or p.get('dissname') or '未知'} ({p.get('listenNum') or p.get('listennum') or 0}次播放)"
                )
            lines.append("\n发送 #qqm推荐听序号 查看歌单歌曲")
            await self._session_set(
                event,
                {"type": "recommend", "data": lst},
            )
            if cfg.get("renderListCard", True):
                hot_items = [
                    {
                        "k": p.get("title") or p.get("dissname") or "",
                        "n": p.get("listenNum") or p.get("listennum") or 0,
                    }
                    for p in lst[:15]
                ]
                data = cardlib.build_hot_card_data(hot_items, cfg=self._cfg())
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-hot",
                    data=data,
                    format_text=lambda d: "\n".join(lines),
                ):
                    await self._qq_buttons(event, "qqmusic-list")
                    event.stop_event()
                    return
            await self._reply_list(event, "\n".join(lines))
        except Exception as err:
            self._log_warn(f"推荐失败: {err}")
            await self._reply(event, "推荐失败，请稍后重试")
        event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*(来首歌|随机|放一首|来一首)$")
    async def random_song(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        user_key = self._user_key(event)
        try:
            await self._reply(event, "正在为你推荐...")
            songs = await self._api.recommend_feed(user_key)
            if not songs:
                await self._reply(event, "获取推荐失败，请重试")
                event.stop_event()
                return
            song = random.choice(songs)
            await self._reply(
                event, f"♪ {song.get('songName')} - {song.get('singerName')}"
            )
            play = await self._api.song_url_best(
                song["songmid"],
                quality=quality_preference(cfg, song_source(song)),
                source=song_source(song),
                media_id=song.get("media_mid") or song.get("songmid"),
                fallback=cfg.get("qualityFallback", True) is not False,
                user_key=user_key,
            )
            if not play.get("url"):
                await self._reply(event, "获取播放链失败，请 #qqm登录")
                event.stop_event()
                return
            await deliver_song(
                self, event, song, play, cfg=self._cfg(), plugin_dir=PLUGIN_DIR
            )
        except Exception as err:
            self._log_warn(f"推荐失败: {err}")
            await self._reply(event, "推荐失败，请稍后重试")
        event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*电台$")
    async def radio(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        scope = self._scope(event)
        user_key = self._user_key(event)
        try:
            await self._reply(event, "正在获取个性电台...")
            songs = await self._api.personal_radio(5, user_key)
            if not songs:
                await self._reply(event, "获取电台失败，请重试")
                event.stop_event()
                return
            await self._session_set(
                event,
                {
                    "type": "radio",
                    "data": songs,
                },
            )
            await self._reply_list(event, cardlib.format_song_list(songs, "个性电台"))
        except Exception as err:
            self._log_warn(f"电台失败: {err}")
            await self._reply(event, "电台失败，请稍后重试")
        event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*(全源日推|日推\s*全部|日推\s*all|每日推荐\s*全部)$", priority=5)
    async def all_daily(self, event: AstrMessageEvent):
        if not self._cfg().get("enable", True):
            return
        await provider_features.all_daily(self, event)
        event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*(日推|每日推荐)$")
    async def daily(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        scope = self._scope(event)
        user_key = self._user_key(event)
        try:
            await self._reply(event, "正在获取每日推荐...")
            res = await self._api.daily_recommend(song_num=30, user_key=user_key)
            songs = res.get("songs") or []
            if not songs:
                await self._reply(
                    event,
                    "📭 每日推荐为空\n可能原因：\n1. 今日已获取过，请明天再试\n2. 账号无听歌记录，无法生成推荐\n请先 #qqm登录 绑定有听歌记录的账号",
                )
                event.stop_event()
                return
            title = res.get("title") or "每日推荐"
            await self._session_set(
                event,
                {
                    "type": "daily",
                    "data": songs,
                },
            )
            if cfg.get("renderListCard", True):
                data = cardlib.build_list_card_data(title, songs, cfg=cfg)
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-list",
                    data=data,
                    format_text=lambda d: cardlib.format_song_list(songs, title),
                ):
                    event.stop_event()
                    return
            await self._reply_list(event, cardlib.format_song_list(songs, title))
        except Exception as err:
            self._log_warn(f"日推失败: {err}")
            # 对应 JS chart.js: err.code === -1 || 文案含登录（API result=-1 表示未登录）
            if (
                getattr(err, "code", None) == -1
                or "登录" in str(err)
                or "login" in str(err).lower()
            ):
                await self._reply(event, "日推失败，请先 #qqm登录 后重试")
            else:
                await self._reply(event, f"日推失败：{err}")
        event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*收藏$")
    async def favorites(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        scope = self._scope(event)
        user_key = self._user_key(event)
        try:
            await self._reply(event, "正在获取收藏...")
            res = await self._api.user_favorites(song_num=30, user_key=user_key)
            songs = res.get("songs") or []
            if not songs:
                await self._reply(
                    event,
                    "📭 我的收藏为空\n你的 QQ 音乐「我喜欢」歌单还没有收藏任何歌曲\n\n💡 你可以在 QQ 音乐 App 中收藏歌曲后再来查看",
                )
                event.stop_event()
                return
            title = res.get("title") or "我的收藏"
            await self._session_set(
                event,
                {
                    "type": "favorites",
                    "data": songs,
                },
            )
            if cfg.get("renderListCard", True):
                data = cardlib.build_list_card_data(title, songs, cfg=cfg)
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-list",
                    data=data,
                    format_text=lambda d: cardlib.format_song_list(songs, title),
                ):
                    event.stop_event()
                    return
            await self._reply_list(event, cardlib.format_song_list(songs, title))
        except Exception as err:
            self._log_warn(f"收藏失败: {err}")
            # 对应 JS chart.js: err.code === -1 || 文案含登录
            if (
                getattr(err, "code", None) == -1
                or "登录" in str(err)
                or "login" in str(err).lower()
            ):
                await self._reply(event, "收藏失败，请先 #qqm登录 后重试")
            else:
                await self._reply(event, f"收藏失败：{err}")
        event.stop_event()

    # ══════════════════ 歌手/专辑/歌单/评论 ══════════════════

    @_command(r"^#?(qq|QQ)m\s*歌手\s+(.+)$")
    async def artist(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        m = re.match(
            r"^#?(?:qq|QQ)m\s*歌手\s+(.+)$", event.message_str.strip(), re.IGNORECASE
        )
        keyword = m.group(1).strip() if m else ""
        if not keyword:
            return
        scope = self._scope(event)
        user_key = self._user_key(event)
        try:
            await self._reply(event, f"正在搜索歌手：{keyword}")
            singers = await self._api.search_singers(
                keyword, page_size=5, user_key=user_key
            )
            if not singers:
                await self._reply(event, "没有找到相关歌手")
                event.stop_event()
                return
            singer = singers[0]
            result = await self._api.singer_songs(
                singer["singermid"], page_size=30, user_key=user_key
            )
            if not result.get("list"):
                await self._reply(event, "该歌手暂无歌曲")
                event.stop_event()
                return
            title = f"{singer.get('singerName', '')} 热门歌曲"
            await self._session_set(
                event,
                {
                    "type": "singer",
                    "data": result["list"],
                    "singer": singer,
                },
            )
            if cfg.get("renderListCard", True):
                data = cardlib.build_list_card_data(
                    title,
                    result["list"],
                    {
                        "tip": f"发送 #qqm听序号 播放「{singer.get('singerName', '')}」的歌曲"
                    },
                    cfg=self._cfg(),
                )
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-list",
                    data=data,
                    format_text=lambda d: cardlib.format_song_list(
                        result["list"], title
                    ),
                ):
                    await self._send_singer_desc(event, singer, user_key)
                    event.stop_event()
                    return
            await self._reply_list(event, cardlib.format_song_list(result["list"], title))
            await self._send_singer_desc(event, singer, user_key)
        except Exception as err:
            self._log_warn(f"歌手搜索失败: {err}")
            await self._reply(event, "歌手搜索失败，请稍后重试")
        event.stop_event()

    async def _send_singer_desc(
        self, event: AstrMessageEvent, singer: dict, user_key: str
    ):
        try:
            desc = await self._api.singer_desc(singer["singermid"], user_key)
            d = desc.get("desc") if isinstance(desc, dict) else None
            if d:
                brief = str(d)[:200]
                suffix = "..." if len(d) > 200 else ""
                await self._reply(
                    event, f"【{singer.get('singerName', '')}】{brief}{suffix}"
                )
        except Exception:
            pass

    @_command(r"^#?(qq|QQ)m\s*专辑\s+(.+)$")
    async def album(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        m = re.match(
            r"^#?(?:qq|QQ)m\s*专辑\s+(.+)$", event.message_str.strip(), re.IGNORECASE
        )
        keyword = m.group(1).strip() if m else ""
        if not keyword:
            return
        scope = self._scope(event)
        user_key = self._user_key(event)
        try:
            await self._reply(event, f"正在搜索专辑：{keyword}")
            albums = await self._api.search_albums(keyword, page_size=5, user_key=user_key)
            if not albums:
                await self._reply(event, "没有找到相关专辑")
                event.stop_event()
                return
            alb = albums[0]
            result = await self._api.album_songs(alb["albummid"], user_key=user_key)
            if not result.get("list"):
                await self._reply(event, "该专辑暂无曲目")
                event.stop_event()
                return
            title = f"{alb.get('singerName', '')} - {alb.get('albumName', '')}"
            await self._session_set(
                event,
                {
                    "type": "album",
                    "data": result["list"],
                    "album": alb,
                },
            )
            if cfg.get("renderListCard", True):
                data = cardlib.build_list_card_data(
                    title,
                    result["list"],
                    {"tip": f"发送 #qqm听序号 播放「{alb.get('albumName', '')}」"},
                    cfg=self._cfg(),
                )
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-list",
                    data=data,
                    format_text=lambda d: cardlib.format_song_list(
                        result["list"], title
                    ),
                ):
                    if alb.get("publicTime"):
                        await self._reply(event, f"发行时间：{alb['publicTime']}")
                    event.stop_event()
                    return
            await self._reply_list(event, cardlib.format_song_list(result["list"], title))
            if alb.get("publicTime"):
                await self._reply(event, f"发行时间：{alb['publicTime']}")
        except Exception as err:
            self._log_warn(f"专辑搜索失败: {err}")
            await self._reply(event, "专辑搜索失败，请稍后重试")
        event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*歌单\s+(.+)$")
    async def playlist(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        m = re.match(
            r"^#?(?:qq|QQ)m\s*歌单\s+(.+)$", event.message_str.strip(), re.IGNORECASE
        )
        keyword = m.group(1).strip() if m else ""
        if not keyword:
            return
        scope = self._scope(event)
        user_key = self._user_key(event)
        try:
            await self._reply(event, f"正在搜索歌单：{keyword}")
            lists = await self._api.search_songlists(
                keyword, page_size=5, user_key=user_key
            )
            if not lists:
                await self._reply(event, "没有找到相关歌单")
                event.stop_event()
                return
            pl = lists[0]
            detail = await self._api.songlist_detail(pl["disstid"], user_key)
            songs = detail.get("songlist") or []
            if not songs:
                await self._reply(event, "该歌单暂无歌曲")
                event.stop_event()
                return
            title = detail.get("dissname") or pl.get("dissname") or "歌单"
            await self._session_set(
                event,
                {
                    "type": "playlist",
                    "data": songs,
                    "playlist": pl,
                },
            )
            if cfg.get("renderListCard", True):
                data = cardlib.build_list_card_data(title, songs, cfg=self._cfg())
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-list",
                    data=data,
                    format_text=lambda d: cardlib.format_song_list(songs, title),
                ):
                    event.stop_event()
                    return
            await self._reply_list(event, cardlib.format_song_list(songs, title))
        except Exception as err:
            self._log_warn(f"歌单搜索失败: {err}")
            await self._reply(event, "歌单搜索失败，请稍后重试")
        event.stop_event()

    @_command(r"^#?(qq|QQ)m\s*评论\s+(.+)$")
    async def get_comment(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        m = re.match(
            r"^#?(?:qq|QQ)m\s*评论\s+(.+)$", event.message_str.strip(), re.IGNORECASE
        )
        keyword = m.group(1).strip() if m else ""
        if not keyword:
            return
        user_key = self._user_key(event)
        try:
            await self._reply(event, f"正在搜索：{keyword}")
            lst = await self._api.search_songs(keyword, page_size=3, user_key=user_key)
            if not lst:
                await self._reply(event, "没有找到相关歌曲")
                event.stop_event()
                return
            song = next((s for s in lst if s.get("songid")), lst[0])
            if not song.get("songid"):
                await self._reply(event, "未能获取歌曲ID，无法查询评论")
                event.stop_event()
                return
            result = await self._api.comment(
                song["songid"], page_size=20, user_key=user_key
            )
            hot = (
                (result.get("hot_comment") or {}).get("commentlist")
                if isinstance(result.get("hot_comment"), dict)
                else result.get("hot_comment") or []
            )
            normal = (
                (result.get("comment") or {}).get("commentlist")
                if isinstance(result.get("comment"), dict)
                else result.get("comment") or []
            )
            all_comments = (hot if isinstance(hot, list) else []) + (
                normal if isinstance(normal, list) else []
            )
            if not all_comments:
                await self._reply(
                    event,
                    f"【{song.get('songName')} - {song.get('singerName')}】\n暂无评论",
                )
                event.stop_event()
                return
            # 对齐原插件：cleanCommentText 清洗（表情代码/[音频]标记/\\r\\n）+ middlecommentcontent 字段
            comment_lines = []
            for i, c in enumerate(all_comments[:10]):
                nick = c.get("nick") or c.get("nickname") or "匿名"
                text = cardlib.clean_comment_text(
                    c.get("rootcommentcontent")
                    or c.get("middlecommentcontent")
                    or c.get("content")
                    or c.get("comment")
                )
                likes = c.get("praisenum") or c.get("likeCount") or 0
                comment_lines.append(f"{i + 1}. {nick}（{likes}赞）：{str(text)[:80]}")
            if cfg.get("renderListCard", True):
                # 独立评论卡片：每条评论一个格子（头像 + 昵称 + 时间 + 内容 + 赞数）
                card = cardlib.build_comment_card_data(
                    song_name=song.get("songName", ""),
                    singer_name=song.get("singerName", ""),
                    cover=song.get("cover") or "",
                    album_name=song.get("albumName") or "",
                    songmid=song.get("songmid") or "",
                    comments=all_comments[:10],
                    cfg=self._cfg(),
                )
                header = [
                    f"♫ {song.get('songName')} - {song.get('singerName')} 热门评论",
                    "",
                ]
                if await self._reply_card_or_text(
                    event,
                    tpl_name="qqmusic-comment",
                    data=card,
                    format_text=lambda d: "\n".join(header + comment_lines),
                ):
                    event.stop_event()
                    return
            await self._reply(
                event,
                "\n".join(
                    [
                        f"♫ {song.get('songName')} - {song.get('singerName')} 热门评论",
                        "",
                    ]
                    + comment_lines
                ),
            )
        except Exception as err:
            self._log_warn(f"评论失败: {err}")
            await self._reply(event, "评论获取失败，请稍后重试")
        event.stop_event()

    # ══════════════════ 智能解析 ══════════════════

    @filter.custom_filter(MusicShares, priority=8)
    async def resolve(self, event: AstrMessageEvent):


        cfg = self._cfg()
        if not cfg.get("enable", True) or cfg.get("enableResolve") is False:
            return
        text = _collect_message_text(event)
        if not SHARE.search(text):
            return
        if _is_plugin_command_msg(event.message_str):
            return
        try:
            ref = external_ref(text) if cfg.get("resolveExternal", True) else None
            if ref:
                await self._external_share(event, ref)
                event.stop_event()
                return
            ok = await self._handle_resolve(event, text, cfg)
            if ok:
                event.stop_event()
        except Exception as err:
            self._log_warn(f"解析失败: {err}")

    async def _handle_resolve(
        self, event: AstrMessageEvent, text: str, cfg: dict
    ) -> bool:
        user_key = self._user_key(event)
        song = None
        from_card = False

        if cfg.get("resolveCards", True):
            raw_cards = [seg.get("data") for seg in inbound_segments(event)]
            card = next((parsed for raw in [*raw_cards, text]
                         if (parsed := qqapi.parse_qqmusic_card(raw if isinstance(raw, str) else json.dumps(raw, ensure_ascii=False)))), None)
            if card:
                from_card = True
                self._log_info(f"识别卡片: {card.get('title')} - {card.get('desc')}")
                song = await self._card_to_song(card, user_key)

        if not song and cfg.get("resolveLinks", True):
            url_match = re.search(
                r"https?://(?:[a-z0-9-]+\.)?(?:y\.qq\.com|c6\.y\.qq\.com)[^\s一-龥]*",
                text,
                re.IGNORECASE,
            )
            if url_match:
                url = url_match.group(0)
                self._log_info(f"识别链接: {url}")
                ext_ids = qqapi.parse_qqmusic_extended_ids(url)
                scope = self._scope(event)

                if ext_ids.get("albummid"):
                    try:
                        result = await self._api.album_songs(
                            ext_ids["albummid"], user_key=user_key
                        )
                        songs = result.get("list") or []
                        if songs:
                            # 统一用链接里的 albummid（专辑曲目接口返回的字段可能缺失）
                            for s in songs:
                                s["albummid"] = s.get("albummid") or ext_ids["albummid"]
                            await self._session_set(
                                event,
                                {
                                    "type": "album",
                                    "data": songs,
                                },
                            )
                            await self._reply(
                                event,
                                f"识别到专辑链接，共{len(songs)}首。发送 #qqm听序号 播放",
                            )
                            return True
                    except Exception as err:
                        self._log_warn(f"专辑解析失败: {err}")

                if ext_ids.get("disstid"):
                    try:
                        detail = await self._api.songlist_detail(
                            ext_ids["disstid"], user_key
                        )
                        songs = detail.get("songlist") or []
                        if songs:
                            title = (
                                detail.get("dissname") or detail.get("title") or "歌单"
                            )
                            await self._session_set(
                                event,
                                {
                                    "type": "playlist",
                                    "data": songs,
                                },
                            )
                            await self._reply(
                                event,
                                f"识别到歌单「{title}」，共{len(songs)}首。发送 #qqm听序号 播放",
                            )
                            return True
                    except Exception as err:
                        self._log_warn(f"歌单解析失败: {err}")

                if ext_ids.get("singermid"):
                    try:
                        result = await self._api.singer_songs(
                            ext_ids["singermid"], page_size=30, user_key=user_key
                        )
                        if result.get("list"):
                            await self._session_set(
                                event,
                                {
                                    "type": "singer",
                                    "data": result["list"],
                                },
                            )
                            await self._reply(
                                event,
                                f"识别到歌手链接，热门歌曲{len(result['list'])}首。发送 #qqm听序号 播放",
                            )
                            return True
                    except Exception as err:
                        self._log_warn(f"歌手解析失败: {err}")

                ids = qqapi.parse_qqmusic_ids(url)
                song = await self._ids_to_song(ids, text, user_key)

        if not song:
            if from_card:
                await self._reply(event, "识别到 QQ 音乐分享，但未能提取歌曲信息")
                return True
            return False

        play = {
            "url": "",
            "quality": quality_preference(cfg, song_source(song)),
            "qualityLabel": "",
        }
        if song.get("songmid"):
            try:
                if not song.get("media_mid") or song.get("media_mid") == song.get(
                    "songmid"
                ):
                    try:
                        detail = await self._api.song_detail(song["songmid"], user_key)
                        ti = (
                            (detail or {}).get("track_info")
                            if isinstance(detail, dict)
                            else None
                        )
                        if ti:
                            file = ti.get("file") if isinstance(ti, dict) else None
                            if isinstance(file, dict) and file.get("media_mid"):
                                song["media_mid"] = file["media_mid"]
                            if not song.get("songid") and ti.get("id"):
                                song["songid"] = ti["id"]
                            if (
                                not song.get("albummid")
                                and isinstance(ti.get("album"), dict)
                                and ti["album"].get("mid")
                            ):
                                song["albummid"] = ti["album"]["mid"]
                    except Exception:
                        pass
                play = await self._api.song_url_best(
                    song["songmid"],
                    quality=quality_preference(cfg, song_source(song)),
                    source=song_source(song),
                    media_id=song.get("media_mid") or song.get("songmid"),
                    fallback=cfg.get("qualityFallback", True) is not False,
                    user_key=user_key,
                )
                play = {
                    "url": play.get("url", ""),
                    "quality": play.get("quality"),
                    "qualityLabel": platform_quality_label(play),
                    "raw": play,
                }
            except Exception as err:
                self._log_warn(f"播放链: {err}")
                play["error"] = str(err)

        # 成功优先用 API 回的 qualityLabel；失败时从 raw（失败回包）的 qualityOptions
        # 里按平台原生名取请求档位 —— 都不行才原样，别把英文档位值甩给用户
        q_label = (
            play.get("qualityLabel")
            or requested_quality_label(play.get("quality", ""), play.get("raw"))
            or ""
        )
        prefix = cfg.get("identifyPrefix") or "识别："
        fail_hint = ""
        if not play.get("url"):
            err_text = str(play.get("error") or "")[:220]
            raw = play.get("raw") if isinstance(play.get("raw"), dict) else {}
            pay = (
                raw.get("pay") if isinstance(raw.get("pay"), dict) else play.get("pay")
            )
            if err_text:
                fail_hint = f"⚠ {err_text}"
            elif pay and _safe_int(pay.get("pay_play")) == 1:
                fail_hint = "⚠ 该曲需会员播放，请 #qqm登录"
            else:
                fail_hint = (
                    "⚠ 未获取到播放链（请 #qqm登录 重新扫码；或 #qqm刷新 后重试）"
                )

        card_data = cardlib.build_detail_card_data(
            song,
            quality_label=q_label,
            payplay=bool(song.get("payplay")),
            source=("卡片" if from_card else "链接"),
            has_url=bool(play.get("url")),
        )
        card_data["tip"] = (
            f"正在下载并发送语音（{q_label or '默认音质'}）..."
            if play.get("url")
            else (fail_hint or "未获取到播放链接")
        )
        note = play["raw"].get("qualityNote") if isinstance(play.get("raw"), dict) else ""
        if note:
            card_data["tip"] = note
        url = await self._render_card(event, card_data, "qqmusic-detail")
        if url:
            await self._send_chain(event, Image.fromFileSystem(url))
        else:
            text_block = [
                f"{prefix}QQ音乐 · 解析下载中",
                cardlib.format_detail_text(
                    song, quality_label=q_label, has_url=bool(play.get("url"))
                ),
            ]
            if fail_hint:
                text_block.append(fail_hint)
            await self._reply(event, "\n".join(t for t in text_block if t))

        # 歌词视频渲染与音频投递并行（发送顺序仍排在语音/文件之后）
        player = self._start_player(event, song) if url else None
        try:
            await deliver_song(
                self,
                event,
                song,
                play,
                cfg=self._cfg(),
                plugin_dir=PLUGIN_DIR,
                options=_SKIP_ALL,
            )
        except BaseException:
            if player:
                player[1].set()
            raise
        if player:
            player[1].set()
            await player[0]
        return True

    async def _card_to_song(self, card: dict, user_key: str = "") -> dict | None:
        if card.get("songmid"):
            return await self._ids_to_song(card, "", user_key)
        if card.get("keyword") or card.get("title"):
            kw = (
                card.get("keyword") or f"{card.get('title', '')} {card.get('desc', '')}"
            ).strip()
            lst = await self._api.search_songs(kw, page_size=5)
            if lst:
                hit = lst[0]
                # 标题匹配最佳结果
                for s in lst:
                    if card.get("title") and (
                        card["title"][:8] in s.get("songName", "")
                        or s.get("songName", "")[:8] in card["title"]
                    ):
                        hit = s
                        break
                if card.get("cover"):
                    hit["cover"] = card["cover"]
                return hit
        return {
            "songmid": card.get("songmid") or "",
            "songid": card.get("songid") or 0,
            "media_mid": card.get("media_mid") or "",
            "songName": card.get("title") or "未知",
            "singerName": card.get("desc") or "",
            "cover": card.get("cover") or "",
            "albumName": "",
            "albummid": card.get("albummid") or "",
        }

    async def _ids_to_song(
        self, ids: dict, fallback_text: str = "", user_key: str = ""
    ) -> dict | None:
        songmid = ids.get("songmid") or ""
        songid = ids.get("songid") or 0
        media_mid = ids.get("media_mid") or ""
        albummid = ids.get("albummid") or ""

        if songmid:
            try:
                detail = await self._api.song_detail(songmid, user_key)
                track = (
                    (detail or {}).get("track_info")
                    if isinstance(detail, dict)
                    else None
                )
                if not isinstance(track, dict):
                    track = (
                        (detail or {}).get("info") if isinstance(detail, dict) else None
                    )
                if not isinstance(track, dict):
                    track = detail if isinstance(detail, dict) else {}
                name = (
                    track.get("name")
                    or track.get("title")
                    or (detail or {}).get("name")
                    or songmid
                )
                singers = (
                    track.get("singer")
                    if isinstance(track.get("singer"), list)
                    else None
                )
                if singers:
                    singer = " / ".join(
                        s.get("name", "") for s in singers if isinstance(s, dict)
                    )
                else:
                    singer = track.get("singername") or ""
                album = (
                    track.get("album") if isinstance(track.get("album"), dict) else {}
                )
                albummid = albummid or album.get("mid") or ""
                file = (
                    track.get("file") if isinstance(track.get("file"), dict) else None
                )
                media_mid = (
                    media_mid
                    or (file.get("media_mid") if file else "")
                    or track.get("media_mid")
                    or songmid
                )
                songid = songid or track.get("id") or 0
                return {
                    "songmid": songmid,
                    "songid": songid,
                    "media_mid": media_mid,
                    "songName": name,
                    "singerName": singer,
                    "albumName": album.get("name") or "",
                    "interval": _safe_int(track.get("interval") or track.get("songTime")),
                    "albummid": albummid,
                    "cover": qqapi.cover_url(albummid) if albummid else "",
                }
            except Exception as err:
                self._log_warn(f"详情失败: {err}")

        prefix = (
            re.sub(r"@\S+", "", re.sub(r"https?://\S+", "", fallback_text))
            .replace("《", " ")
            .replace("》", " ")
            .strip()
        )
        if prefix:
            lst = await self._api.search_songs(prefix, page_size=3)
            if lst:
                return lst[0]

        if songid and not songmid:
            return {
                "songmid": "",
                "songid": songid,
                "media_mid": "",
                "songName": f"歌曲{songid}",
                "singerName": "",
                "albumName": "",
                "albummid": "",
                "cover": "",
            }
        return None

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(
        re.compile(r"^#?(?:qqm|qq音乐)(?:登录|登陆)(?:qq|app|微信|wx)$", re.IGNORECASE),
        priority=6,
    )
    async def start_qr_login(self, event: AstrMessageEvent):
        if not event.is_private_chat():
            await self._reply(event, "请在私聊操作扫码或绑定。")
            event.stop_event()
            return


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        if cfg.get("qrLoginEnable") is False:
            await self._reply(event, "扫码登录已在配置中关闭")
            event.stop_event()
            return
        self._stop_poll(self._user_key(event))
        user_key = self._user_key(event)
        try:
            await self._reply(event, "正在获取 QQ 音乐登录二维码…")
            body = await self._api.request("/login/qr", {}, "get", user_key)
            data = qqapi.unwrap_data(body)
            if not data.get("qrcodeID"):
                await self._reply(
                    event, f"获取二维码失败：{(body or {}).get('errMsg') or '未知错误'}"
                )
                event.stop_event()
                return
            qrcode_id = data.get("qrcodeID")
            qrcode_b64 = data.get("qrcodeBase64")
            qrcode = data.get("qrcode")
            try:
                expires_in = int(
                    data.get("expiresIn") or 900
                )  # 对应 JS Number(expiresIn || 900)
            except (TypeError, ValueError):
                expires_in = 900
            tips = data.get("tips") or "请使用 QQ 音乐 App 扫码；微信账号请先在 App 中用微信登录"
            tip_text = "\n".join(
                x for x in [tips, f"二维码 {round(expires_in / 60)} 分钟内有效"] if x
            )
            # 准备二维码图片
            qr_path = None
            if qrcode_b64:
                qr_path = await self._save_qr_image(qrcode_b64)
            elif qrcode and qrcode.startswith("data:"):
                b64 = qrcode.split(",", 1)[1]
                qr_path = await self._save_qr_image(b64)
            img_sent = False
            if qr_path:
                try:
                    # 图片+提示合并为一条消息（QQ 官方可省一次被动回复额度）
                    await self._send_chain(
                        event, Image.fromFileSystem(qr_path), self._plain(tip_text)
                    )
                    img_sent = True
                except Exception:
                    pass
                # 120s 后清理
                loop = asyncio.get_event_loop()
                loop.call_later(120, lambda: self._safe_unlink(qr_path))
            if not img_sent:
                await self._reply(
                    event, tip_text + "\n（图片发送失败可重新 #qqm登录qq）"
                )
            # 轮询间隔按 API 建议（pollInterval，秒），默认 2s（开发指南 6.2）
            try:
                poll_interval = float(data.get("pollInterval") or 2)
            except (TypeError, ValueError):
                poll_interval = 2
            if poll_interval <= 0 or poll_interval > 30:
                poll_interval = 2
            self._start_poll(event, qrcode_id, expires_in, poll_interval)
        except Exception as err:
            await self._reply(event, f"扫码登录失败：{err}")
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(
        re.compile(
            r"^#?(?:qqm|qq音乐)(?:登录|登陆)$",
            re.IGNORECASE,
        ),
        priority=6,
    )
    async def start_webqr_login(self, event: AstrMessageEvent):
        if not event.is_private_chat():
            await self._reply(event, "请在私聊操作扫码或绑定。")
            event.stop_event()
            return


        cfg = self._cfg()
        if not cfg.get("enable", True):
            return
        if cfg.get("qrLoginEnable") is False:
            await self._reply(event, "扫码登录已在配置中关闭")
            event.stop_event()
            return
        self._stop_poll(self._user_key(event))
        user_key = self._user_key(event)
        try:
            await self._reply(event, "正在生成登录二维码…")
            body = await self._api.request("/login/webqr", {}, "post", user_key)
            data = qqapi.unwrap_data(body)
            session_id = data.get("sessionId")
            qrcode_qq = data.get("qrcodeQq")
            if not session_id or not isinstance(qrcode_qq, str) or not qrcode_qq.startswith("data:image/"):
                await self._reply(event, "没有收到 QQ 登录二维码；可改用 #qqm登录app。")
                event.stop_event()
                return
            try:
                expires_in = int(data.get("expiresIn") or 180)
            except (TypeError, ValueError):
                expires_in = 180
            qr_path = await self._save_qr_image(qrcode_qq.split(",", 1)[1])
            asyncio.get_running_loop().call_later(120, self._safe_unlink, qr_path)
            await self._send_chain(
                event, Image.fromFileSystem(qr_path),
                self._plain(f"请使用 QQ 扫码，{round(expires_in / 60)} 分钟内有效。"),
            )
            self._start_webqr_poll(event, session_id, expires_in)
        except Exception as err:
            await self._reply(event, f"扫码登录失败：{err}")
        event.stop_event()

    @_command(
        re.compile(
            r"^#?(qqm状态|qqm登录状态|qqm登陆状态|qq音乐状态|qq状态|qms)$",
            re.IGNORECASE,
        ),
        priority=6,
    )
    async def login_status(self, event: AstrMessageEvent):


        user_key = self._user_key(event)
        try:
            await self._reply(event, "正在生成 QQ 音乐状态卡片…")
            api_hint = ""
            try:
                st = await self._api.request("/login/status", {}, "get", user_key)
                d = (st or {}).get("data") or {}
                if d.get("login"):
                    api_hint = f"API已登录 uin={d.get('uin')} key={'有' if d.get('hasKey') else '无'} refresh={'有' if d.get('hasRefresh') else '无'}"
                    if d.get("keyAgeSec") is not None:
                        api_hint += f" age={d['keyAgeSec']}s"
                else:
                    api_hint = "API 显示未登录"
                self._log_info(api_hint)
            except Exception as err:
                api_hint = f"API状态查询失败: {err}"
            data = await self._build_status_data(user_key)
            if not data.get("loggedIn") and api_hint:
                data["vipExpireText"] = api_hint
            url = await self._render_card(event, data, "qqmusic-status")
            if url:
                await self._send_chain(event, Image.fromFileSystem(url))
            else:
                await self._reply(
                    event,
                    cardlib.format_status_text(data)
                    + (f"\n{api_hint}" if api_hint else ""),
                )
        except Exception as err:
            self._log_warn(f"状态卡片失败: {err}")
            await self._reply(event, f"获取状态失败：{err}")
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(
        re.compile(
            r"^#?(qqm登出|qqm注销|qqm解绑|qq音乐登出|qq音乐解绑)$", re.IGNORECASE
        ),
        priority=6,
    )
    async def logout(self, event: AstrMessageEvent):


        self._stop_poll(self._user_key(event))
        user_key = self._user_key(event)
        try:
            await self._api.request("/login/logout", {}, "post", user_key)
            await self._reply(event, "已解除登录绑定")
        except Exception as err:
            await self._reply(event, f"登出失败：{err}")
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(
        re.compile(r"^#?qqm(同步|拉取|sync)(登录态)?$", re.IGNORECASE),
        priority=6,
    )
    async def sync_from_api(self, event: AstrMessageEvent):


        user_key = self._user_key(event)
        try:
            meta = await self._api.pull_login_meta(user_key)
            if not meta.get("login") or not meta.get("hasKey"):
                await self._reply(event, "API 当前未登录，请先 #qqm登录")
                event.stop_event()
                return
            lines = ["✅ 登录态正常"]
            if meta.get("uin"):
                lines.append(f"uin: {meta['uin']}")
            if meta.get("nick"):
                lines.append(f"昵称: {meta['nick']}")
            if meta.get("hasRefresh"):
                lines.append("含 refresh，可自动续期")
            else:
                lines.append("⚠️ 无 refresh")
            if meta.get("keyAgeSec") is not None:
                lines.append(f"key 已用 {meta['keyAgeSec']}s")
            await self._reply(event, "\n".join(lines))
        except Exception as err:
            await self._reply(event, f"查询失败：{err}")
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(
        re.compile(r"^#?qqm(刷新|续期|refresh)(登录|key)?$", re.IGNORECASE),
        priority=6,
    )
    async def refresh_key(self, event: AstrMessageEvent):


        user_key = self._user_key(event)
        try:
            await self._reply(event, "正在刷新登录 key…")
            body = await self._api.refresh_login(user_key)
            d = qqapi.unwrap_data(body)
            result = (body or {}).get("result")
            if result is not None and result not in (100, 0):
                lines = [
                    f"刷新失败：{(body or {}).get('errMsg') or result}",
                    (body or {}).get("tip") or d.get("tip") or "",
                    "请重新 #qqm登录",
                ]
                await self._reply(event, "\n".join(x for x in lines if x))
                event.stop_event()
                return
            lines = ["✅ key 已刷新"]
            if d.get("uin"):
                lines.append(f"uin: {d['uin']}")
            if d.get("changed") is False:
                lines.append("（key 未变化）")
            if d.get("hasRefresh") is False:
                lines.append("⚠️ 无 refresh，过期后需重新扫码")
            elif d.get("hasRefresh"):
                lines.append("含 refresh，后续可自动续期")
            await self._reply(event, "\n".join(lines))
        except Exception as err:
            await self._reply(event, f"刷新失败：{err}\n请重新 #qqm登录")
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(
        re.compile(r"^#?(qqm绑定|qqm导入)(?:\s.*)?$", re.IGNORECASE), priority=6
    )
    async def bind_manual(self, event: AstrMessageEvent):
        if not event.is_private_chat():
            await self._reply(event, "请在私聊操作扫码或绑定。")
            event.stop_event()
            return

        text = event.message_str.strip()
        m = re.match(r"^#?(?:qq|QQ)m(?:绑定|导入)\s*(.+)$", text, re.IGNORECASE)
        raw = m.group(1).strip() if m else ""
        if not raw:
            await self._reply(event, "用法：#qqm绑定 qqmusic://...")
            event.stop_event()
            return
        try:
            body = await self._api.request(
                "/login/deeplink", {"url": raw}, "post", self._user_key(event)
            )
            d = (body or {}).get("data") or {}
            await self._on_login_success(
                event, {**d, "channel": d.get("channel") or "deeplink"}
            )
        except Exception as err:
            await self._reply(event, f"绑定失败：{err}")
        event.stop_event()

    @filter.regex(r"qqmusic://")
    @filter.permission_type(filter.PermissionType.ADMIN)
    async def import_deeplink(self, event: AstrMessageEvent):
        if not event.is_private_chat():
            await self._reply(event, "请在私聊操作扫码或绑定。")
            event.stop_event()
            return


        text = event.message_str
        m = re.search(r"qqmusic://[^\s]+", text, re.IGNORECASE)
        if not m:
            return
        try:
            body = await self._api.request(
                "/login/deeplink", {"url": m.group(0)}, "post", self._user_key(event)
            )
            d = (body or {}).get("data") or {}
            self._stop_poll(self._user_key(event))
            await self._on_login_success(
                event, {**d, "channel": d.get("channel") or "deeplink"}
            )
        except Exception as err:
            await self._reply(event, f"DeepLink 导入失败：{err}")
        event.stop_event()

    # ══════════════════ 管理 ══════════════════

    @_command(
        re.compile(r"^#?(qqm设置|qqm配置|qq音乐设置)$", re.IGNORECASE), priority=6
    )
    async def show_config(self, event: AstrMessageEvent):


        try:
            data = await self._build_settings_data(event)
            url = await self._render_card(event, data, "qqmusic-settings")
            if url:
                await self._send_chain(event, Image.fromFileSystem(url))
                event.stop_event()
                return
        except Exception as err:
            self._log_warn(f"设置卡片渲染失败，回退文本: {err}")
        # 文本兜底
        c = self._cfg()
        login_line = "login: (查询失败)"
        try:
            st = await self._api.request("/login/status", {}, "get", self._user_key(event))
            d = (st or {}).get("data") or {}
            login_line = (
                f"login: 已绑定 uin={d.get('uin')} ({d.get('nick')})"
                if d.get("login")
                else "login: 未绑定（#qqm登录 扫码）"
            )
        except Exception:
            pass
        adapter_line = f"adapter: {self._platform_name(event)}"
        try:
            from .updater import get_local_version

            version_line = f"version: v{get_local_version(PLUGIN_DIR)}"
        except Exception:
            version_line = ""
        await self._reply(
            event,
            "\n".join(
                [
                    "【QQ音乐插件配置】",
                    f"enable: {c.get('enable', True)}",
                    f"apiBase: {cardlib.mask_api_base(c.get('apiBase', ''))}",
                    login_line,
                    adapter_line,
                    version_line,
                    f"点歌: {c.get('enableSongRequest', True)}  解析: {c.get('enableResolve', True)}",
                    f"音质: {c.get('quality', 'auto')}（自动降级: {c.get('qualityFallback', True) is not False}）  列表: {c.get('maxList', 10)}",
                    f"语音: {c.get('sendVocal', True)}  群文件: {c.get('uploadFile', True)}",
                    f"原生卡: {c.get('sendNativeCard', False)}  自定义卡: {c.get('sendCustomCard', False)}",
                    "",
                    "主人命令：",
                    "#qqm登录          无感扫码（QQ 码，覆盖 QQ/App，主通道）",
                    "#qqm登录微信      QQ 音乐 App 扫码（App 内使用微信账号）",
                    "#qqm登录qq        QQ音乐 App 扫码（备用）",
                    "#qqm状态 / #qms   状态图片卡片",
                    "#qqm绑定 deeplink",
                    "#qqm api <地址>   （设置 API 地址）",
                    "#qqm 开启点歌 / #qqm 关闭解析",
                    "#qqm 音质 flac",
                    "#qqm 测试",
                ]
            ),
        )
        event.stop_event()

    def _platform_name(self, event: AstrMessageEvent) -> str:
        try:
            p = event.platform
            return getattr(p, "name", None) or type(p).__name__ or "unknown"
        except Exception:
            return "unknown"

    async def _build_settings_data(self, event: AstrMessageEvent) -> dict:
        c = self._cfg()
        login = {"ok": False, "text": "查询失败"}
        try:
            st = await self._api.request("/login/status")
            d = (st or {}).get("data") or {}
            if d.get("login"):
                login = {
                    "ok": True,
                    "text": f"已绑定{(' · ' + d.get('nick', '')) if d.get('nick') else ''}",
                }
            else:
                login = {"ok": False, "text": "未绑定（#qqm登录）"}
        except Exception:
            login = {"ok": False, "text": "API 异常"}

        q = c.get("quality") or "auto"
        quality_label = QUALITY_LABEL.get(q, str(q).upper())
        api_base_view = cardlib.mask_api_base(c.get("apiBase", ""))
        api_hint = (
            f"API · {api_base_view.replace('https://', '').replace('http://', '')}"
            if c.get("apiBase")
            else "API 未配置"
        )
        on_off = lambda v: "关" if v is False else "开"

        return {
            "title": "QQ音乐设置",
            "subtitle": "当前插件运行配置一览",
            "tip": "修改配置后重新发送 #qqm设置 即可看到变化；卡片主题可在配置页切换。",
            "apiBase": api_base_view,
            "apiHint": api_hint,
            "quality": quality_label,
            "loginOk": login["ok"],
            "tiles": [
                {
                    "label": "点歌",
                    "value": on_off(c.get("enableSongRequest")),
                    "on": c.get("enableSongRequest") is not False,
                },
                {
                    "label": "解析",
                    "value": on_off(c.get("enableResolve")),
                    "on": c.get("enableResolve") is not False,
                },
                {
                    "label": "列表卡",
                    "value": on_off(c.get("renderListCard")),
                    "on": c.get("renderListCard") is not False,
                },
                {
                    "label": "语音",
                    "value": on_off(c.get("sendVocal")),
                    "on": c.get("sendVocal") is not False,
                },
                {
                    "label": "群文件",
                    "value": on_off(c.get("uploadFile")),
                    "on": c.get("uploadFile") is not False,
                },
                {
                    "label": "降级",
                    "value": on_off(c.get("qualityFallback")),
                    "on": c.get("qualityFallback") is not False,
                },
            ],
            "rows": [
                {"k": "API", "v": api_base_view},
                {"k": "登录", "v": login["text"]},
                {"k": "适配器", "v": self._platform_name(event)},
                {
                    "k": "音质",
                    "v": f"{quality_label}{' · 自动降级' if c.get('qualityFallback') is not False else ''}",
                },
                {"k": "列表数", "v": str(int(c.get("maxList") or 10))},
                {
                    "k": "发送",
                    "v": f"语音 {on_off(c.get('sendVocal'))} / 文件 {on_off(c.get('uploadFile'))} / 原生卡 {on_off(c.get('sendNativeCard'))} / 自定义卡 {on_off(c.get('sendCustomCard'))}",
                },
            ],
            "commands": [
                {
                    "name": "无感扫码",
                    "desc": "主通道：一张 QQ 码覆盖 QQ / QQ音乐 App 用户",
                    "example": "#qqm登录",
                },
                {
                    "name": "微信扫码",
                    "desc": "在 QQ 音乐 App 使用微信账号登录后扫码",
                    "example": "#qqm登录微信",
                },
                {
                    "name": "App 扫码",
                    "desc": "QQ音乐 App 扫码（MQTT 备用通道）",
                    "example": "#qqm登录qq",
                },
                {
                    "name": "状态卡片",
                    "desc": "查看当前插件运行状态",
                    "example": "#qqm状态",
                },
                {
                    "name": "改 API",
                    "desc": "切换 qqmusic-api 地址（主人）",
                    "example": "#qqm api <地址>",
                },
                {
                    "name": "改音质",
                    "desc": "设置最高播放音质",
                    "example": "#qqm 音质 flac",
                },
                {
                    "name": "开关点歌",
                    "desc": "开启 / 关闭点歌功能",
                    "example": "#qqm 开启点歌",
                },
                {
                    "name": "连通测试",
                    "desc": "测试 API 是否正常响应",
                    "example": "#qqm 测试",
                },
            ],
            "tip": "详细开关可在 AstrBot 管理面板修改",
        }

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(r"^#?(qq|QQ)m\s*api\s*(https?://\S+)$")
    async def set_api(self, event: AstrMessageEvent):


        m = re.search(r"api\s*(https?://\S+)", event.message_str, re.IGNORECASE)
        url = m.group(1).rstrip("/") if m else ""
        from urllib.parse import urlsplit

        try:
            address = urlsplit(url)
            valid = address.scheme in ("http", "https") and address.hostname and not (
                address.username or address.password or address.query or address.fragment
            )
            _ = address.port
        except ValueError:
            valid = False
        if not valid:
            await self._reply(event, "用法：#qqm api http://你的API地址:端口")
            event.stop_event()
            return
        self.config["apiBase"] = url
        try:
            self.config.save_config()
        except Exception as e:
            self._log_warn(f"配置保存失败: {e}")
        await self._reply(event, "API 地址已更新")
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(r"^#?(qq|QQ)m\s*(开启|关闭)(点歌|解析)$")
    async def toggle(self, event: AstrMessageEvent):


        m = re.search(r"(开启|关闭)(点歌|解析)", event.message_str)
        if not m:
            event.stop_event()
            return
        on = m.group(1) == "开启"
        key = "enableSongRequest" if m.group(2) == "点歌" else "enableResolve"
        self.config[key] = on
        try:
            self.config.save_config()
        except Exception as e:
            self._log_warn(f"配置保存失败: {e}")
        await self._reply(event, f"已{m.group(1)}{m.group(2)}")
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(primary_provider.QUALITY_COMMAND, priority=6)
    async def set_quality(self, event: AstrMessageEvent):
        try:
            message = primary_provider.quality_message(self, event)
        except qqapi.ApiError as exc:
            message = str(exc)
        await self._reply(event, message)
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(re.compile(r"^#?(qqm测试|qq音乐测试)$", re.IGNORECASE), priority=6)
    async def ping(self, event: AstrMessageEvent):


        try:
            data = await self._api.request("/")
            await self._reply(
                event,
                f"API 正常\nroutes: {len(data.get('routes') or [])}\n已登录: {len(data.get('accounts') or [])}",
            )
        except Exception as err:
            await self._reply(event, f"API 不可用：{err}")
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(
        re.compile(r"^#?qqm\s*(账号|accounts|已登录)$", re.IGNORECASE), priority=6
    )
    async def list_accounts(self, event: AstrMessageEvent):


        try:
            lst = await self._api.list_accounts()
            if not lst:
                await self._reply(event, "当前没有任何账号登录")
                event.stop_event()
                return
            out = []
            for i, a in enumerate(lst):
                nick = a.get("nick")
                out.append(
                    f"{i + 1}. userKey={a.get('userKey')} uin={a.get('uin')}"
                    + (f" ({nick})" if nick else "")
                )
            lines = out
            await self._reply(event, f"已登录账号 {len(lst)} 个：\n" + "\n".join(lines))
        except Exception as err:
            await self._reply(event, f"查询失败：{err}")
        event.stop_event()

    # ──────────── 更新（git） ────────────

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(re.compile(r"^#?(qqm更新|qq音乐更新)$", re.IGNORECASE), priority=6)
    async def update(self, event: AstrMessageEvent):


        from .updater import get_local_version

        await self._reply(
            event, f"开始更新 qqmusic-plugin（v{get_local_version(PLUGIN_DIR)}）…"
        )
        ret = {"message": "请从 AstrBot 插件管理更新 astrbot 分支，更新完成后重载插件。"}
        await self._reply(
            event, ret.get("message") or ("更新完成" if ret.get("ok") else "更新失败")
        )
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(
        re.compile(r"^#?(qqm强制更新|qq音乐强制更新)$", re.IGNORECASE), priority=6
    )
    async def force_update(self, event: AstrMessageEvent):


        from .updater import get_local_version

        await self._reply(
            event,
            f"开始强制更新 qqmusic-plugin（v{get_local_version(PLUGIN_DIR)}）…",
        )
        ret = {"message": "AstrBot 不在聊天中执行破坏性重置；请在插件管理中更新或重新安装 astrbot 分支。"}
        await self._reply(
            event,
            ret.get("message") or ("强制更新完成" if ret.get("ok") else "强制更新失败"),
        )
        event.stop_event()

    @filter.permission_type(filter.PermissionType.ADMIN)
    @_command(
        re.compile(r"^#?(qqm更新日志|qq音乐更新日志)$", re.IGNORECASE), priority=6
    )
    async def update_log(self, event: AstrMessageEvent):


        from .updater import get_update_log

        ret = await get_update_log(PLUGIN_DIR)
        await self._reply(event, ret.get("message") or "暂无更新日志")
        event.stop_event()

    @_command(primary_provider.COMMAND, priority=5)
    async def primary_provider_command(self, event: AstrMessageEvent):
        await primary_provider.command(self, event)

    @_command(subsonic.COMMAND, priority=5)
    async def subsonic_command(self, event: AstrMessageEvent):
        await subsonic.command(self, event)

    @filter.on_using_llm_tool()
    async def mcp_context(self, event: AstrMessageEvent, tool, tool_args):
        """Only inject current-event authority into this plugin MCP service."""
        if not getattr(tool, "_qqmusic_bound", False):
            self._mcp.inject_context(event, tool, tool_args)

    @filter.on_llm_request()
    async def mcp_request(self, event: AstrMessageEvent, req):
        await self._mcp_host.attach(event, req)

    @_command(r"^#?qqm\s*[Mm][Cc][Pp](?:\s+(?:开启|关闭|状态|重连))?\s*$", priority=5)
    async def mcp_manage(self, event: AstrMessageEvent):
        await self._mcp_host.command(event)

    async def terminate(self):
        await self._ai_sing.close()
        await self._mcp_host.close()
        await self._mcp.close()
        tasks = list(self._login_tasks) + list(self._library_tasks)
        for uid in list(self._active_logins):
            self._stop_poll(uid)
        if self._jobs:
            tasks.append(self._jobs)
        if self._temp_cleanup_task:
            tasks.append(self._temp_cleanup_task)
        for task in tasks:
            task.cancel()
        try:
            await asyncio.gather(*(task for task in tasks if isinstance(task, asyncio.Task)), return_exceptions=True)
            await self._renderer.close()
        finally:
            await self._api.close()
