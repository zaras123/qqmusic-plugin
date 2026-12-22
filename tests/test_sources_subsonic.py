import json
import sys
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch
from aiohttp import web
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from tests import fixtures as f


class SourceSubsonicTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = f.ServiceTests.asyncSetUp

    async def api(self, req):
        if req.path == "/search" and req.query.get("source") == "subsonic":
            self.calls.append((req.method, req.path, dict(req.query), "fixture"))
            return web.json_response(
                {
                    "result": 100,
                    "source": "subsonic",
                    "data": {
                        "list": [
                            {
                                "songmid": "ss_dDE",
                                "songName": "自建播放测试",
                                "singerName": "歌手",
                                "source": "subsonic",
                                "external": True,
                            }
                        ]
                    },
                }
            )
        if req.path.startswith("/subsonic/"):
            data = (
                {"configured": True, "connected": True}
                if req.path.endswith("status")
                else {
                    "songs": [
                        {
                            "songmid": "ss_dDE",
                            "songName": "私有歌曲",
                            "singerName": "歌手",
                            "source": "subsonic",
                            "external": True,
                        }
                    ]
                }
                if req.path.endswith(("random", "album", "playlist", "favorites"))
                else {"artists": [{"id": "ssr_YTE", "name": "歌手"}]}
            )
            return web.json_response(
                {"result": 100, "data": data, "source": "subsonic"}
            )
        return await f.ServiceTests.api(self, req)

    def enable(self):
        self.config.update(
            mcpEnable=True,
            unlockV2=True,
            enabledSources=["netease", "kugou", "subsonic"],
        )

    async def call(self, event, name, args):
        return await self.star.host.bridge.dispatch(
            {
                "name": name,
                "arguments": args,
                "context": self.star.host.bridge.issue_context(event, name),
            }
        )

    async def test_source_command_is_global_and_supports_kugou_and_navidrome(self):
        self.enable()
        for source, expected in [
            ("酷狗", "kugou"),
            ("Navidrome", "subsonic"),
            ("QQ音乐", "qq"),
        ]:
            await self.star.primary_provider_command(
                f.FakeEvent("#qqm源 " + source, admin=True)
            )
            self.assertEqual(self.config["primaryProvider"], expected)
        await self.star.primary_provider_command(
            f.FakeEvent("#qqm源 网易云", admin=False)
        )
        self.assertEqual(self.config["primaryProvider"], "qq")

    async def test_mcp_source_requires_current_event_owner_and_explicit_confirmation(
        self,
    ):
        self.enable()
        denied = await self.call(
            f.FakeEvent(admin=False),
            "qqmusic_source",
            {"provider": "kugou", "confirm": True},
        )
        self.assertEqual(denied["code"], "FORBIDDEN")
        pending = await self.call(
            f.FakeEvent(admin=True), "qqmusic_source", {"provider": "kugou"}
        )
        self.assertEqual(pending["code"], "CONFIRM_REQUIRED")
        changed = await self.call(
            f.FakeEvent(admin=True),
            "qqmusic_source",
            {"provider": "kugou", "confirm": True},
        )
        self.assertTrue(changed["ok"])
        self.assertEqual(self.config["primaryProvider"], "kugou")

    async def test_mcp_subsonic_lists_create_scoped_playable_references_in_private_and_group(
        self,
    ):
        self.enable()
        for group in ["", "g"]:
            event = f.FakeEvent(group=group, sender="owner")
            result = await self.call(event, "qqmusic_subsonic_random", {"limit": 3})
            self.assertTrue(result["ok"])
            self.assertEqual(result["songs"][0]["source"], "subsonic")
            denied = json.loads(
                await self.star._tools.play(
                    f.FakeEvent(group=group, sender="other"),
                    search_id=result["search_id"],
                )
            )
            self.assertEqual(denied["code"], "SEARCH_EXPIRED")

    async def test_ordinary_subsonic_command_works_when_mcp_is_disabled(self):
        self.enable()
        self.config["mcpEnable"] = False
        event = f.FakeEvent("#qqm自建 随机")
        await self.star.subsonic_command(event)
        self.assertIn("私有歌曲", event.text)

    async def test_failed_configuration_save_rolls_back_current_source(self):
        self.enable()
        self.config["primaryProvider"] = "qq"
        with patch.object(
            self.config, "save_config", side_effect=OSError("private path")
        ):
            result = await self.call(
                f.FakeEvent(admin=True),
                "qqmusic_source",
                {"provider": "subsonic", "confirm": True},
            )
        self.assertEqual(result["code"], "SAVE_FAILED")
        self.assertEqual(self.config["primaryProvider"], "qq")

    async def test_subsonic_does_not_pretend_to_have_public_charts(self):
        self.enable()
        self.config["primaryProvider"] = "subsonic"
        event = f.FakeEvent("#qqm排行")
        await self.star.chart(event)
        self.assertIn("没有统一公共排行榜", event.text)
        self.assertFalse([x for x in self.calls if x[1].startswith("/top")])

    async def test_selfhosted_default_search_and_audio_delivery_in_private_and_group(
        self,
    ):
        self.enable()
        self.config.update(
            primaryProvider="subsonic",
            sendVocal=True,
            uploadFile=False,
            localLibrary=False,
        )
        for group in ("", "private-library-group"):
            event = f.FakeEvent(group=group)
            result = json.loads(await self.star._tools.play(event, keyword="测试"))
            self.assertTrue(result["ok"], result)
            self.assertEqual(result["song"]["source"], "subsonic")
            self.assertTrue(
                any(
                    isinstance(c, f.C.Record)
                    for message in event.sent
                    for c in message.chain
                )
            )
        self.assertTrue(
            all(
                x[2].get("source") == "subsonic"
                for x in self.calls
                if x[1] == "/search"
            )
        )

    async def test_official_mcp_client_calls_source_switch_and_selfhosted_tool(self):
        self.enable()
        self.config.update(mcpPort=0, mcpToken="fixture-private-mcp-token-" * 3)
        await self.star.host.bridge.start()
        root = Path(__file__).resolve().parents[1]
        env = {
            "PYTHONUTF8": "1",
            "QQMUSIC_BRIDGE_URL": f"http://127.0.0.1:{self.star.host.bridge.port}",
            "QQMUSIC_MCP_TOKEN": self.star.host.bridge.token,
        }
        params = StdioServerParameters(
            command=sys.executable, args=[str(f.ROOT / "mcp_service/server.py")], env=env
        )
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                names = {t.name for t in (await session.list_tools()).tools}
                self.assertIn("qqmusic_source", names)
                self.assertIn("qqmusic_subsonic_album", names)
                owner = f.FakeEvent(admin=True)
                key = self.star.host.bridge.issue_context(owner, "qqmusic_source")
                result = await session.call_tool(
                    "qqmusic_source",
                    {"provider": "kugou", "confirm": True, "_context": key},
                )
                self.assertFalse(result.isError, result)
                self.assertEqual(result.structuredContent["provider"], "kugou")
                key = self.star.host.bridge.issue_context(owner, "qqmusic_subsonic_random")
                result = await session.call_tool(
                    "qqmusic_subsonic_random", {"limit": 3, "_context": key}
                )
                self.assertFalse(result.isError, result)
                self.assertTrue(result.structuredContent["search_id"])

    async def test_old_api_search_cannot_masquerade_as_private_library(self):
        for body in [
            {"data": {"list": [{"songmid": "qq123", "source": "qq"}]}},
            {
                "source": "subsonic",
                "data": {
                    "list": [{"songmid": "qq123", "source": "qq", "songName": "wrong"}]
                },
            },
        ]:
            with patch.object(f.main.qqapi, "request", AsyncMock(return_value=body)):
                with self.assertRaises(f.main.qqapi.ApiError):
                    await f.main.qqapi.search_songs("test", source="subsonic")
