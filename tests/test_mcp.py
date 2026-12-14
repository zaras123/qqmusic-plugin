"""Real SDK / local fixtures. Never use live platform credentials."""
import os
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace

import httpx
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from tests import test_astrbot as fixture

ROOT = Path(__file__).resolve().parents[1]


class MCPTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = fixture.AstrBotTests.asyncSetUp
    api = fixture.AstrBotTests.api

    async def asyncTearDown(self):
        await self.star._mcp.close()

    def enable(self):
        self.config.update(mcpEnable=True, mcpToken="test-mcp-token-" * 4, mcpPort=0)

    async def call(self, event, name, **arguments):
        return await self.star._mcp.dispatch({"name": name, "arguments": arguments,
            "context": self.star._mcp.issue_context(event, name)})

    async def test_old_native_tools_removed_and_catalog_split(self):
        from astrbot.core.star.register.star_handler import llm_tools
        for name in ("qqmusic_search", "qqmusic_play", "qqmusic_action", "qqmusic_capabilities"):
            self.assertIsNone(llm_tools.get_func(name))
        from astrbot_plugin_qqmusic.mcp_bridge import CATALOG
        self.assertIn("qqmusic_lyrics", CATALOG)
        self.assertNotIn("qqmusic_action", CATALOG)

    async def test_private_group_and_cross_user_group_bot_references(self):
        self.enable()
        E = fixture.FakeEvent
        for group in ("", "group-1"):
            event = E(group=group, sender="alice")
            result = await self.call(event, "qqmusic_search", keyword="测试")
            self.assertTrue(result["ok"])
            for other in (E(group=group, sender="bob"), E(group="other", sender="alice"), E(group=group, platform="telegram", sender="alice")):
                denied = await self.call(other, "qqmusic_play", search_id=result["search_id"])
                self.assertEqual(denied["code"], "SEARCH_EXPIRED")
            played = await self.call(event, "qqmusic_play", search_id=result["search_id"])
            self.assertTrue(played["ok"], played)
            self.assertTrue(any(isinstance(c, fixture.C.Record) for msg in event.sent for c in msg.chain))

    async def test_expiry_replay_tool_binding_and_injected_target_denied(self):
        self.enable()
        b = self.star._mcp
        event = fixture.FakeEvent()
        key = b.issue_context(event, "qqmusic_search")
        payload = {"name": "qqmusic_search", "arguments": {"keyword": "测试"}, "context": key}
        self.assertTrue((await b.dispatch(payload))["ok"])
        self.assertEqual((await b.dispatch(payload))["code"], "CONTEXT_EXPIRED")
        key = b.issue_context(event, "qqmusic_search")
        b.contexts[key] = (time.monotonic() - 1, "qqmusic_search", event)
        self.assertEqual((await b.dispatch({**payload, "context": key}))["code"], "CONTEXT_EXPIRED")
        key = b.issue_context(event, "qqmusic_search")
        self.assertEqual((await b.dispatch({"name": "qqmusic_play", "arguments": {"keyword": "测试"}, "context": key}))["code"], "CONTEXT_EXPIRED")
        denied = await self.call(event, "qqmusic_search", keyword="test", group_id="other")
        self.assertEqual(denied["code"], "INVALID_ARGUMENT")

    async def test_hook_only_matches_exact_local_stdio_service(self):
        self.enable()
        cfg = {"args": [str(ROOT / "mcp_service/server.py")]}
        tool = SimpleNamespace(name="qqmusic_search", mcp_server_name="qqmusic", mcp_client=SimpleNamespace(_mcp_server_config=cfg))
        args = {"keyword": "test", "_context": "forged"}
        await self.star.mcp_context(fixture.FakeEvent(group=""), tool, args)
        self.assertNotEqual(args["_context"], "forged")
        self.assertIn(args["_context"], self.star._mcp.contexts)
        tool.mcp_tool = SimpleNamespace(name="qqmusic_search")
        tool.name = "mcp__qqmusic__qqmusic_search"
        manual = {}
        await self.star.mcp_context(fixture.FakeEvent(), tool, manual)
        self.assertEqual(self.star._mcp.contexts[manual["_context"]][1], "qqmusic_search")
        cfg["url"] = "https://other.invalid/mcp"
        unchanged = {"keyword": "test"}
        await self.star.mcp_context(fixture.FakeEvent(), tool, unchanged)
        self.assertNotIn("_context", unchanged)

    async def test_http_auth_origin_input_and_shutdown(self):
        self.enable()
        b = self.star._mcp
        await b.start()
        url = f"http://127.0.0.1:{b.port}/call"
        async with httpx.AsyncClient(trust_env=False) as client:
            self.assertEqual((await client.post(url, json={})).status_code, 401)
            auth = {"Authorization": "Bearer " + self.config["mcpToken"]}
            self.assertEqual((await client.post(url, json={}, headers={**auth, "Origin": "http://localhost"})).status_code, 403)
            self.assertEqual((await client.post(url, json=[], headers=auth)).json()["code"], "INVALID_ARGUMENT")
        self.assertFalse(self.calls)
        await b.close()
        self.assertIsNone(b.runner)

    async def test_official_stdio_client_initialize_list_call(self):
        self.enable()
        await self.star._mcp.start()
        event = fixture.FakeEvent(group="", sender="stdio-user")
        env = {**os.environ, "QQMUSIC_BRIDGE_URL": f"http://127.0.0.1:{self.star._mcp.port}",
               "QQMUSIC_MCP_TOKEN": self.config["mcpToken"]}
        params = StdioServerParameters(command=sys.executable, args=[str(ROOT / "mcp_service/server.py")], env=env)
        async with stdio_client(params) as (read, write):
            async with ClientSession(read, write) as session:
                info = await session.initialize()
                self.assertEqual(info.serverInfo.name, "qqmusic")
                tools = (await session.list_tools()).tools
                self.assertGreaterEqual(len(tools), 25)
                missing = await session.call_tool("qqmusic_search", {"keyword": "测试"})
                self.assertTrue(missing.isError)
                key = self.star._mcp.issue_context(event, "qqmusic_search")
                result = await session.call_tool("qqmusic_search", {"keyword": "测试", "_context": key})
                self.assertFalse(result.isError, result)
                self.assertTrue(result.structuredContent["search_id"])
                replay = await session.call_tool("qqmusic_search", {"keyword": "测试", "_context": key})
                self.assertTrue(replay.isError)
