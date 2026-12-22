"""QQ Music for NoneBot 2.5 and OneBot V11."""

from nonebot import get_driver, get_plugin_config, logger, on_message, require
from nonebot.adapters.onebot.v11 import Bot, MessageEvent
from nonebot.matcher import Matcher
from nonebot.permission import SUPERUSER
from nonebot.plugin import PluginMetadata
from nonebot.rule import Rule
from nonebot.typing import T_State

require("nonebot_plugin_localstore")

from .config import Config, Settings
from .service import QQMusicPlugin, _collect_message_text, _is_plugin_command_msg, SHARE
from .session import Session

__plugin_meta__ = PluginMetadata(
    name="QQ音乐点歌",
    description="多音源点歌、歌词、MV、分享解析、平台任务、AI 翻唱、MCP 工具与本机曲库 WebUI",
    usage="#qqm帮助 | #qqm点歌 歌名 | #qqm听1 | #qqm歌词 歌名 | #qqmMV 歌名 | #qqm翻唱 歌名 | #qqmAI 来首晴天",
    type="application",
    homepage="https://github.com/zaras123/nonebot-plugin-qqmusic",
    config=Config,
    supported_adapters={"~onebot.v11"},
)

runtime = QQMusicPlugin(Settings(get_plugin_config(Config)))
driver = get_driver()
driver.on_startup(runtime.initialize)
driver.on_shutdown(runtime.terminate)

# A provider route can decline a command and let its QQ equivalent handle it.
routes = sorted(
    (fn for fn in vars(QQMusicPlugin).values() if hasattr(fn, "route")),
    key=lambda fn: -fn.route[0],
)


def candidates(text):
    short = runtime.config.get("defaultPickSong") is True
    expanded = None
    if short and text.startswith("#") and not text.lower().startswith("#qqm"):
        expanded = "#qqm" + text[1:]
    elif short and text.startswith("点歌"):
        expanded = "#qqm" + text
    for fn in routes:
        regex = fn.route[1]
        if regex.match(text):
            yield fn, text
        elif expanded and regex.match(expanded):
            yield fn, expanded


async def accepts(bot: Bot, event: MessageEvent, state: T_State) -> bool:
    if not runtime.config.get("enable", True) or event.get_user_id() == bot.self_id:
        return False
    session = Session(bot, event, False)
    text = session.message_str
    if len(text) > 16384:
        return False
    matched = list(candidates(text))
    if (
        not matched
        and runtime.config.get("enableResolve", True)
        and not _is_plugin_command_msg(text)
    ):
        if SHARE.search(_collect_message_text(session)):
            matched.append((QQMusicPlugin.resolve, text))
    if not matched:
        return False
    session.admin = await SUPERUSER(bot, event)
    state["qqmusic_request"] = (session, matched)
    return True


music = on_message(rule=Rule(accepts), priority=10, block=False)


@music.handle()
async def handle(matcher: Matcher, state: T_State):
    session, matched = state["qqmusic_request"]
    for fn, text in matched:
        if getattr(fn, "admin_only", False) and not session.admin:
            await runtime._reply(session, "仅 NoneBot 超级用户可执行此命令。")
            matcher.stop_propagation()
            return
        session.message_str = text
        try:
            await fn(runtime, session)
        except Exception as exc:
            logger.warning(f"QQMusic {fn.__name__} failed: {type(exc).__name__}")
            await runtime._reply(session, "音乐请求失败，请检查 API 服务及插件配置。")
            matcher.stop_propagation()
            return
        if session.stopped or session.sent:
            matcher.stop_propagation()
            return


def register_planner(planner):
    """Register a trusted async (system_prompt, user_text) -> JSON str callback."""
    if planner is not None and not callable(planner):
        raise TypeError("expected async planner")
    runtime.host.planner = planner


async def _bound_session(bot: Bot, event: MessageEvent):
    if (
        not isinstance(bot, Bot)
        or not isinstance(event, MessageEvent)
        or str(event.self_id) != bot.self_id
    ):
        raise ValueError("OneBot event does not belong to this bot")
    return Session(bot, event, await SUPERUSER(bot, event))


async def list_music_tools(bot: Bot, event: MessageEvent):
    """Schemas safe for model-side use. Routing and user identity remain private."""
    from .mcp_tasks import public_schema

    session = await _bound_session(bot, event)
    return [
        {"name": n, "description": t.description, "inputSchema": public_schema(t)}
        for n, t in runtime.host.visible(session).items()
    ]


async def call_music_tool(bot: Bot, event: MessageEvent, name: str, arguments: dict):
    return await runtime.host.call(await _bound_session(bot, event), name, arguments)


async def run_music_task(bot: Bot, event: MessageEvent):
    session = await _bound_session(bot, event)
    return await runtime.host.plan(session, session.message_str)
