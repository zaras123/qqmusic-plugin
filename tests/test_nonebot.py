"""Real NoneBot driver and dispatcher; only the QQ wire and API upstream are simulated."""

import sys
import io
import wave
import shutil
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch

import nonebot
import pytest
from aiohttp import web
from nonebot.adapters.onebot.v11 import (
    Adapter,
    Bot,
    GroupMessageEvent,
    PrivateMessageEvent,
    Message,
)
from nonebot.message import handle_event


@pytest.mark.asyncio
async def test_plugin(tmp_path):
    requests = []

    async def mock_api(request):
        requests.append((request.path, dict(request.query)))
        if request.path == "/song/url":
            data = {"url": base + "/audio.wav", "quality": "128"}
        elif request.path == "/audio.wav":
            buf = io.BytesIO()
            with wave.open(buf, "wb") as wav:
                wav.setparams((1, 2, 16000, 0, "NONE", "NONE"))
                wav.writeframes(bytes(64000))
            return web.Response(body=buf.getvalue(), content_type="audio/wav")
        elif request.path == "/search":
            data = {
                "list": [
                    {
                        "songmid": "testMID001",
                        "songname": "海上明月",
                        "singer": [{"name": "歌手"}],
                    }
                ]
            }
        elif request.path == "/lyric":
            data = {"lyric": "[00:01]月亮升起\n[00:02]晚风"}
        else:
            data = {"list": []}
        return web.json_response({"result": 100, "code": 0, "data": data})

    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", mock_api)
    async with server(app) as base:
        driver = nonebot.get_driver()
        bot = Bot(nonebot.get_adapter(Adapter), "123456")
        plugin = nonebot.get_plugin("nonebot_plugin_qqmusic")
        assert plugin and plugin.metadata and plugin.matcher
        mod = plugin.module
        assert len(mod.routes) >= 40 and "astrbot" not in sys.modules
        svc = mod.runtime
        svc.config.directory = svc._data_dir = tmp_path
        svc.config.path = tmp_path / "settings.json"
        svc.config.update(
            apiBase=base,
            renderListCard=False,
            renderEngine="pillow",
            extraSources=False,
        )
        api = AsyncMock(return_value={"message_id": 42})

        async def dispatch(text, group=22222, uid=20002):
            api.reset_mock()
            args = dict(
                time=1,
                self_id=123456,
                post_type="message",
                message_id=3,
                user_id=uid,
                message=Message(text),
                original_message=Message(text),
                raw_message=text,
                font=0,
                sender={"user_id": uid, "nickname": "听众", "role": "owner"},
            )
            if group:
                event = GroupMessageEvent(
                    **args, message_type="group", sub_type="normal", group_id=group
                )
            else:
                event = PrivateMessageEvent(
                    **args, message_type="private", sub_type="friend"
                )
            await handle_event(bot, event)
            for call in api.await_args_list:
                assert call.kwargs.get("group_id" if group else "user_id") == (
                    group or uid
                )
            return "\n".join(
                str(c.kwargs.get("message", "")) for c in api.await_args_list
            )

        async with driver.server_app.router.lifespan_context(driver.server_app):
            assert svc._api._session and svc._jobs
            with patch.object(Bot, "call_api", api):
                assert not await dispatch("普通消息")
                assert "超级用户" in await dispatch("#qqm关闭解析")
                assert svc.config["enableResolve"]
                assert "已关闭" in await dispatch("#qqm关闭解析", 0, 10001)
                assert not svc.config["enableResolve"]
                assert "test-only" not in (tmp_path / "settings.json").read_text("utf8")
                assert "海上明月" in await dispatch("#qqm点歌 月亮")
                assert requests[0][0] == "/search" and requests[0][1]["key"] == "月亮"
                assert "海上明月" in await dispatch("#qqm点歌 月亮", 0)
                assert "总帮助" in await dispatch("#qqm帮助")
                svc.config["renderListCard"] = True
                assert "image" in await dispatch("#qqm帮助")
                assert "image" in await dispatch("#qqm歌词 1")
                assert any(k == "/lyric" for k, q in requests)
                assert not await dispatch("#听1", group=33333)
                for group in (22222, 0):
                    await dispatch("#qqm听1", group)
                    actions = [c.args[0] for c in api.await_args_list]
                    assert (
                        "upload_group_file" if group else "upload_private_file"
                    ) in actions
                    if shutil.which("ffmpeg"):
                        assert any(
                            seg.type == "record"
                            and seg.data["file"].startswith("base64://")
                            for c in api.await_args_list
                            for seg in c.kwargs.get("message", [])
                        )
                assert any(k == "/audio.wav" for k, q in requests)
                svc.config.update(
                    unlockV2=True, enabledSources=["netease", "kugou", "bilibili"]
                )
                for prefix, source in [
                    ("网易云", "netease"),
                    ("酷狗", "kugou"),
                    ("B站", "bilibili"),
                ]:
                    requests.clear()
                    await dispatch("#qqm" + prefix + "点歌 月亮")
                    assert requests and requests[0][1].get("source") == source
                from nonebot_plugin_qqmusic.lyric_layout import player_pages

                for n, cols in [(24, 2), (88, 2), (89, 3), (240, 3)]:
                    page = next(player_pages({}, "[kana:あ1]\n" + "正文\n" * n))
                    assert page["columnCount"] == cols and len(page["lines"]) == n
        assert svc._jobs.done() and (
            svc._api._session is None or svc._api._session.closed
        )


@asynccontextmanager
async def server(app):
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    try:
        yield "http://127.0.0.1:" + str(runner.addresses[0][1])
    finally:
        await runner.cleanup()
