import asyncio
from base64 import b64encode
import json
import secrets
from unittest.mock import AsyncMock, patch

import aiohttp
import nonebot
import pytest
from nonebot.adapters.onebot.v11 import Adapter, Bot, GroupMessageEvent, Message

import nonebot_plugin_qqmusic as plugin
from nonebot_plugin_qqmusic.config import Config, Settings
from nonebot_plugin_qqmusic.service import QQMusicPlugin
from nonebot_plugin_qqmusic.session import Session
from nonebot_plugin_qqmusic.mcp_tasks import parse_plan
from nonebot_plugin_qqmusic.help_navigation import build


def peer():
    bot = Bot(nonebot.get_adapter(Adapter), "123456")
    event = GroupMessageEvent(
        time=1,
        self_id=123456,
        post_type="message",
        message_id=7,
        user_id=20002,
        message=Message("来首晴天"),
        original_message=Message("来首晴天"),
        raw_message="来首晴天",
        font=0,
        sender={"user_id": 20002, "nickname": "测试"},
        message_type="group",
        sub_type="normal",
        group_id=22222,
    )
    return bot, event


@pytest.mark.asyncio
async def test_official_stdio_event_binding(tmp_path, monkeypatch):
    cfg = Settings(
        Config(
            qqmusic_data_dir=tmp_path,
            qqmusic={"mcpEnable": True, "renderListCard": False},
        )
    )
    svc = QQMusicPlugin(cfg)
    monkeypatch.setattr(plugin, "runtime", svc)
    bot, ev = peer()
    evt = Session(bot, ev, False)
    svc._search = AsyncMock(
        return_value=[{"songmid": "mid123", "songName": "晴天", "singerName": "测试"}]
    )
    await svc.initialize()
    try:
        assert len(svc.host.tools) == 40
        public = await plugin.list_music_tools(bot, ev)
        assert len(public) == 39 and "_context" not in json.dumps(public)
        for key in ["_context", "user_id", "group_id", "target"]:
            result = await plugin.call_music_tool(
                bot, ev, "qqmusic_search", {"keyword": "晴天", key: "invalid"}
            )
            assert result["code"] == "INVALID_ARGUMENT"
        assert not svc._search.called
        result = await plugin.call_music_tool(
            bot, ev, "qqmusic_search", {"keyword": "晴天"}
        )
        assert result["ok"] and result["search_id"], result
        assert (
            svc._search.await_args.args[0].unified_msg_origin
            == "ob11:123456:group:22222"
        )
        key = svc.host.bridge.issue_context(evt, "qqmusic_capabilities")
        payload = {"context": key, "name": "qqmusic_capabilities", "arguments": {}}
        assert (await svc.host.bridge.dispatch(payload))["ok"]
        assert (await svc.host.bridge.dispatch(payload))["code"] == "CONTEXT_EXPIRED"
        with pytest.raises(ValueError):
            parse_plan(
                '{"calls":[{"name":"qqmusic_source","arguments":{"provider":"qq","confirm":true}}]}',
                svc.host.tools,
            )
        plugin.register_planner(
            AsyncMock(
                return_value='{"calls":[{"name":"qqmusic_search","arguments":{"keyword":"晴天"}}]}'
            )
        )
        assert (await plugin.run_music_task(bot, ev))[0]["ok"]
        assert (await plugin.run_music_task(bot, ev))[0]["code"] == "DUPLICATE"
        assert svc._search.await_count == 2
        with patch.object(Bot, "call_api", AsyncMock()):
            await svc.mcp_manage(Session(bot, ev, False))
        assert svc.host.client
        await svc.host.configure(False)
        assert not svc.host.client and not svc.host.bridge.runner
        assert not (await plugin.call_music_tool(bot, ev, "qqmusic_capabilities", {}))[
            "ok"
        ]
        assert not Settings(Config(qqmusic_data_dir=tmp_path))["mcpEnable"]
    finally:
        await svc.terminate()


@pytest.mark.asyncio
async def test_library(tmp_path):
    password = secrets.token_urlsafe(32)
    cfg = Settings(
        Config(
            qqmusic_data_dir=tmp_path,
            qqmusic_web_enabled=True,
            qqmusic_web_password=password,
            qqmusic_web_port=0,
            qqmusic_api_token="test-api-only",
        )
    )
    svc = QQMusicPlugin(cfg)
    bot, _ = peer()
    media = {
        "id": "lib_demo",
        "title": "本地样本",
        "fileUrl": "http://localhost/private",
        "artist": "歌手",
    }

    async def api(path, *args, **kwargs):
        return {"data": {"items": [media]} if path == "/library/list" else media}

    svc._api.request = api
    await svc.initialize()
    url = f"http://127.0.0.1:{svc.web.port}"
    try:
        async with aiohttp.ClientSession() as c:
            assert (await c.get(url + "/")).status == 401
        with (
            patch(
                "nonebot_plugin_qqmusic.library_web.get_bots",
                return_value={bot.self_id: bot},
            ),
            patch("nonebot_plugin_qqmusic.session.get_bot", return_value=bot),
            patch.object(
                Bot,
                "call_api",
                AsyncMock(return_value=[{"group_id": 22222, "group_name": "授权群"}]),
            ),
            patch(
                "nonebot_plugin_qqmusic.library_web.deliver_song",
                AsyncMock(return_value={"audioSent": True}),
            ) as send,
        ):
            async with aiohttp.ClientSession(
                headers={
                    "Authorization": "Basic "
                    + b64encode(("admin:" + password).encode()).decode()
                }
            ) as c:
                assert (await c.get(url + "/")).status == 200
                assert (
                    await c.get(
                        url + "/library/groups",
                        headers={"Origin": "https://other.invalid"},
                    )
                ).status == 403
                assert (await c.get(url + "/library/groups")).status == 200
                config_body = await (await c.get(url + "/library/api-config")).text()
                assert "test-api-only" not in config_body
                config_data = json.loads(config_body)
                assert config_data["managed"] and config_data["cardOutputMode"] == "static"
                result = await (await c.get(url + "/library/search?q=x")).json()
                assert (
                    result["items"][0]["title"] == "本地样本"
                    and "fileUrl" not in result["items"][0]
                )
                payload = {
                    "ids": ["lib_demo"],
                    "targets": [{"platform": "123456", "group_id": "33333"}],
                }
                endpoint = url + "/library/send"
                assert (await c.post(endpoint, json=payload)).status == 403
                headers = {"X-QQMusic": "1"}
                assert (
                    await c.post(endpoint, json=payload, headers=headers)
                ).status == 400
                payload["targets"][0]["group_id"] = "22222"
                result = await (
                    await c.post(endpoint, json=payload, headers=headers)
                ).json()
                await asyncio.gather(*svc._library_tasks)
                job = await (
                    await c.get(url + "/library/job?id=" + result["jobId"])
                ).json()
                assert job["status"] == "done" and job["results"][0]["ok"]
                assert send.await_args.args[1].get_group_id() == "22222"
                assert (
                    await c.post(
                        url + "/library/mcp-config",
                        json={"mcpEnable": "false"},
                        headers=headers,
                    )
                ).status == 400
                assert (await c.get(url + "/library/mcp-config")).status == 200
                card_endpoint = url + "/library/api-config"
                saved = await c.post(
                    card_endpoint,
                    json={
                        "apiBase": config_data["apiBase"],
                        "apiToken": "",
                        "cardOutputMode": "video",
                    },
                    headers=headers,
                )
                assert saved.status == 200
                assert (await saved.json())["cardOutputMode"] == "video"
                assert svc.config["cardOutputMode"] == "video"
                assert (
                    await c.post(
                        card_endpoint,
                        json={
                            "apiBase": config_data["apiBase"],
                            "apiToken": "",
                            "cardOutputMode": "gif",
                        },
                        headers=headers,
                    )
                ).status == 400
                assert svc.config["cardOutputMode"] == "video"
                assert (
                    await c.post(
                        card_endpoint,
                        json={
                            "apiBase": config_data["apiBase"],
                            "apiToken": "",
                            "cardOutputMode": "motion",
                        },
                        headers=headers,
                    )
                ).status == 400
                assert svc.config["cardOutputMode"] == "video"
                restored = await c.post(
                    card_endpoint,
                    json={
                        "apiBase": config_data["apiBase"],
                        "apiToken": "",
                        "cardOutputMode": "static",
                    },
                    headers=headers,
                )
                assert restored.status == 200 and svc.config["cardOutputMode"] is False

                plugin_url = url + "/library/plugin-config"
                snapshot = await (await c.get(plugin_url)).json()
                assert snapshot["values"]["enable"] is True
                assert snapshot["values"]["aiSingKey"] == ""
                assert snapshot["values"]["aiSingKeySet"] is False
                assert "apiToken" not in snapshot["values"]
                assert "cardOutputMode" not in snapshot["values"]
                titles = [group["title"] for group in snapshot["schema"]]
                assert "基础与点歌" in titles and "AI 翻唱与 MCP" in titles

                saved_plugin = await c.post(
                    plugin_url,
                    json={
                        "enable": True,
                        "maxList": 15,
                        "uiTheme": "nebula",
                        "enabledSources": ["netease", "kugou", "netease"],
                        "aiSingKey": "fixture-ai-secret",
                    },
                    headers=headers,
                )
                assert saved_plugin.status == 200
                saved_body = await saved_plugin.text()
                assert "fixture-ai-secret" not in saved_body
                saved_data = json.loads(saved_body)
                assert saved_data["values"]["aiSingKey"] == ""
                assert saved_data["values"]["aiSingKeySet"] is True
                assert saved_data["values"]["enabledSources"] == ["netease", "kugou"]
                assert svc.config["maxList"] == 15 and svc.config["uiTheme"] == "nebula"
                assert svc.config["aiSingKey"] == "fixture-ai-secret"

                kept = await c.post(
                    plugin_url, json={"aiSingKey": ""}, headers=headers
                )
                assert kept.status == 200 and svc.config["aiSingKey"] == "fixture-ai-secret"
                for bad in (
                    {"unknownKey": True},
                    {"maxList": 99},
                    {"maxList": "10"},
                    {"uiTheme": "missing"},
                    {"enabledSources": ["http://evil"]},
                    {"aiSingKey": 123},
                ):
                    assert (
                        await c.post(plugin_url, json=bad, headers=headers)
                    ).status == 400, bad
                assert svc.config["maxList"] == 15 and svc.config["uiTheme"] == "nebula"
    finally:
        await svc.terminate()
    assert svc.web.runner is None


def test_help_and_defaults(tmp_path):
    cfg = Settings(Config(qqmusic_data_dir=tmp_path))
    assert not cfg.web_enabled and not cfg.get("mcpEnable")
    assert "MCP" in str(build(cfg, "2.2.4", True, "#qqmAI帮助")["sections"])


@pytest.mark.asyncio
async def test_semantic_music_delivery(tmp_path):
    """Local model fixture -> stdio -> search -> audio -> original OneBot peer."""
    import io
    import wave
    from aiohttp import web
    from tests.test_nonebot import server
    from nonebot.adapters.onebot.v11 import PrivateMessageEvent

    requests = []

    async def handler(req):
        requests.append(req.path)
        if req.path == "/v1/chat/completions":
            body = await req.json()
            assert (
                body["model"] == "offline"
                and body["messages"][1]["content"] == "来首晴天"
            )
            assert (
                "x-qqmusic-user" not in req.headers and "x-api-token" not in req.headers
            )
            result = json.dumps(
                {"calls": [{"name": "qqmusic_play", "arguments": {"keyword": "晴天"}}]}
            )
            return web.json_response({"choices": [{"message": {"content": result}}]})
        if req.path == "/search":
            data = {
                "list": [
                    {
                        "songmid": "mockMID001",
                        "songName": "晴天",
                        "singerName": "测试歌手",
                    }
                ]
            }
        elif req.path == "/song/url":
            data = {"url": base + "/demo.wav", "quality": "128"}
        elif req.path == "/demo.wav":
            buf = io.BytesIO()
            with wave.open(buf, "wb") as f:
                f.setparams((1, 2, 16000, 0, "NONE", "NONE"))
                f.writeframes(bytes(64000))
            return web.Response(body=buf.getvalue(), content_type="audio/wav")
        else:
            data = {}
        return web.json_response({"result": 100, "data": data})

    app = web.Application()
    app.router.add_route("*", "/{path:.*}", handler)
    async with server(app) as base:
        cfg = Settings(
            Config(
                qqmusic_data_dir=tmp_path,
                qqmusic_api_base=base,
                qqmusic_api_token="test-api",
                qqmusic_ai_endpoint=base + "/v1/chat/completions",
                qqmusic_ai_model="offline",
                qqmusic={
                    "mcpEnable": True,
                    "renderListCard": False,
                    "sendVocal": False,
                    "uploadFile": True,
                },
            )
        )
        svc = QQMusicPlugin(cfg)
        bot, ev = peer()
        private = PrivateMessageEvent(
            time=1,
            self_id=123456,
            post_type="message",
            message_id=7,
            user_id=20002,
            message=Message("来首晴天"),
            original_message=Message("来首晴天"),
            raw_message="来首晴天",
            font=0,
            sender={"user_id": 20002},
            message_type="private",
            sub_type="friend",
        )
        await svc.initialize()
        try:
            for event, action, key, target in [
                (ev, "upload_group_file", "group_id", 22222),
                (private, "upload_private_file", "user_id", 20002),
            ]:
                api = AsyncMock(return_value={"message_id": 11})
                with patch.object(Bot, "call_api", api):
                    session = Session(bot, event, False)
                    first, duplicate = await asyncio.gather(
                        svc.host.plan(session, "来首晴天"),
                        svc.host.plan(session, "来首晴天"),
                    )
                    assert duplicate[0]["code"] == "DUPLICATE"
                    assert first[0].get("audioSent") is True, first
                    uploads = [c for c in api.await_args_list if c.args[0] == action]
                    assert len(uploads) == 1 and uploads[0].kwargs[key] == target
            assert (
                requests.count("/demo.wav")
                == requests.count("/v1/chat/completions")
                == 2
            )
        finally:
            await svc.terminate()


@pytest.mark.asyncio
async def test_default_dashboard_and_invalid_password(tmp_path):
    cfg = Settings(Config(qqmusic_data_dir=tmp_path))
    svc = QQMusicPlugin(cfg)
    await svc.web.start()
    assert not svc.web.runner
    cfg.web_enabled = True
    with pytest.raises(ValueError):
        await svc.web.start()


def test_mcp_visibility_respects_media_switch(tmp_path):
    cfg = Settings(
        Config(
            qqmusic_data_dir=tmp_path,
            qqmusic={
                "aiSingEnabled": True,
                "aiSingAdminOnly": False,
                "mcpAllowPlay": True,
            },
        )
    )
    svc = QQMusicPlugin(cfg)
    svc.host.tools = {"qqmusic_play": object(), "qqmusic_sing": object()}
    bot, ev = peer()
    session = Session(bot, ev, False)
    assert "qqmusic_sing" in svc.host.visible(session)
    cfg["mcpAllowPlay"] = False
    assert "qqmusic_sing" not in svc.host.visible(session)
    cfg["mcpAllowPlay"] = True
    cfg["enableSongRequest"] = False
    assert "qqmusic_sing" not in svc.host.visible(session)
