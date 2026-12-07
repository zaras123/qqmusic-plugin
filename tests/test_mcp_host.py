from unittest.mock import AsyncMock, patch
from tests import test_astrbot as f
from astrbot.core.agent.tool import ToolSet
from astrbot.core.provider.entities import ProviderRequest


class AutoMCPTests(f.unittest.IsolatedAsyncioTestCase):
    async def test_model_visible_alias_never_used_as_mcp_wire_name(self):
        await self.enable()
        module = __import__(f.NAME + ".mcp_host", fromlist=["EventMCPTool"])
        event = f.FakeEvent("点首歌 北京欢迎你", group="")
        raw = next(t for t in self.star._mcp_host.tools if t.name == "qqmusic_play")
        tool = module.EventMCPTool(self.star._mcp_host, event, raw)
        tool.name = "qqmusic__qqmusic_play"  # SDK/model-facing alias is not the wire identity.
        result = await tool.call(None, keyword="北京欢迎你")
        self.assertFalse(result.isError, result)
        self.assertEqual(self.star._mcp_host.call_count, 1)
        self.assertTrue(event.sent)

    async def test_predispatch_failure_is_distinguished_and_has_no_exception_payload(self):
        await self.enable()
        req = ProviderRequest(prompt="点歌")
        await self.star.mcp_request(f.FakeEvent(), req)
        with patch.object(self.star._mcp, "issue_context", side_effect=ValueError("private-value")):
            result = await req.func_tool.get_tool("qqmusic_play").call(None, keyword="test")
        self.assertTrue(result.isError)
        self.assertEqual(self.star._mcp_host.call_count, 0)
        self.assertIn("CONTEXT_BIND_FAILED", self.star._mcp_host.status())
        self.assertNotIn("private-value", self.star._mcp_host.status())

    asyncSetUp = f.AstrBotTests.asyncSetUp
    api = f.AstrBotTests.api

    async def enable(self):
        self.config.update(mcpEnable=True, mcpPort=0, mcpToken="")
        await self.star._mcp_host.start()
        self.assertIsNotNone(self.star._mcp_host.client, self.star._mcp_host.status())

    async def test_request_exposes_real_tools_and_plays_in_private_and_group(self):
        await self.enable()
        self.assertGreaterEqual(len(self.config["mcpToken"]), 32)
        shared = ToolSet()
        for group in ("", "g"):
            event = f.FakeEvent("点歌 北京欢迎你", group=group)
            req = ProviderRequest(prompt="点歌 北京欢迎你", func_tool=shared)
            await self.star.mcp_request(event, req)
            self.assertEqual(len(req.func_tool.tools), 39)
            self.assertEqual(len(shared.tools), 0)
            tool = req.func_tool.get_tool("qqmusic_play")
            self.assertNotIn("_context", tool.parameters["properties"])
            await self.star.mcp_context(event, tool, {})
            result = await tool.call(None, keyword="北京欢迎你")
            self.assertFalse(result.isError, result)
            self.assertTrue(
                any(isinstance(c, f.C.Record) for msg in event.sent for c in msg.chain)
            )
        self.assertTrue(
            any(
                x[1] == "/search" and x[2].get("key") == "北京欢迎你"
                for x in self.calls
            )
        )

    async def test_disabled_optout_reuse_shutdown_and_no_native_tools(self):
        req = ProviderRequest(prompt="点歌")
        await self.star.mcp_request(f.FakeEvent(), req)
        self.assertIsNone(req.func_tool)
        await self.enable()
        client = self.star._mcp_host.client
        await self.star._mcp_host.start()
        self.assertIs(client, self.star._mcp_host.client)
        event = f.FakeEvent()
        await self.star.mcp_request(event, req)
        tool = req.func_tool.get_tool("qqmusic_play")
        self.config["mcpEnable"] = False
        self.assertTrue((await tool.call(None, keyword="test")).isError)
        await self.star._mcp_host.close()
        self.assertIsNone(self.star._mcp_host.client)
        self.assertIsNone(client.session)
        from astrbot.core.star.register.star_handler import llm_tools

        self.assertIsNone(llm_tools.get_func("qqmusic_play"))

    async def test_owner_enable_and_failure_has_no_false_ready_or_secret(self):
        await self.star.mcp_manage(f.FakeEvent("#qqmMCP 开启", admin=False))
        self.assertFalse(self.config["mcpEnable"])
        event = f.FakeEvent("#qqmMCP 开启", admin=True)
        await self.star.mcp_manage(event)
        self.assertIn("就绪", event.text)
        self.assertNotIn(self.config["mcpToken"], event.text)
        await self.star.mcp_manage(f.FakeEvent("#qqmMCP 关闭", admin=True))
        self.assertIsNone(self.star._mcp_host.client)

    async def test_transport_failure_is_not_replayed(self):
        await self.enable()
        req = ProviderRequest(prompt="点歌")
        await self.star.mcp_request(f.FakeEvent(), req)
        tool = req.func_tool.get_tool("qqmusic_play")
        call = AsyncMock(side_effect=RuntimeError("secret-token-value"))
        with patch.object(self.star._mcp_host.client.session, "call_tool", call):
            result = await tool.call(None, keyword="test")
        self.assertEqual(call.await_count, 1)
        self.assertTrue(result.isError)
        self.assertNotIn("secret-token-value", str(result))

    async def test_request_reuse_rebinds_event_and_context_cannot_be_forged(self):
        await self.enable()
        first = f.FakeEvent(group="first", sender="alice")
        req = ProviderRequest(prompt="点歌")
        await self.star.mcp_request(first, req)
        second = f.FakeEvent(group="", sender="bob")
        await self.star.mcp_request(second, req)
        tool = req.func_tool.get_tool("qqmusic_play")
        self.assertIs(tool.event, second)
        self.assertEqual(len(req.func_tool.tools), 39)
        self.assertTrue(
            (await tool.call(None, keyword="test", _context="forged")).isError
        )
        self.assertFalse(first.sent)

    async def test_connection_failure_is_visible_without_claiming_tools_available(self):
        self.config.update(mcpEnable=True, mcpPort=0)
        host_module = __import__(f.NAME + ".mcp_host", fromlist=["MCPClient"])
        with patch.object(
            host_module.MCPClient,
            "connect_to_server",
            AsyncMock(side_effect=RuntimeError("private-token")),
        ):
            req = ProviderRequest(prompt="点歌")
            await self.star.mcp_request(f.FakeEvent(), req)
        self.assertIsNone(req.func_tool)
        self.assertIn("连接失败", req.system_prompt)
        self.assertNotIn("private-token", self.star._mcp_host.status())
