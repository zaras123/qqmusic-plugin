"""WebUI save drives the real MCP host, not just a frontend checkbox."""
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch
from tests import test_astrbot as f
from astrbot.core.provider.entities import ProviderRequest

web=f.library_web

class McpWebUITests(f.unittest.IsolatedAsyncioTestCase):
    asyncSetUp=f.AstrBotTests.asyncSetUp
    api=f.AstrBotTests.api

    async def call(self, method='GET', payload=None):
        req=SimpleNamespace(method=method,json=AsyncMock(return_value=payload))
        with patch.object(web,'request',req), patch.object(web,'json_response',lambda data,**kw:data), patch.object(web,'error_response',lambda msg,**kw:{'error':msg,'status':kw.get('status_code')}):
            return await web._mcp_config_handler(self.star)

    async def test_webui_enable_disable_applies_real_runtime_without_api_token_changes(self):
        self.config.update(mcpPort=0,apiToken='fixture-api-value')
        self.assertFalse((await self.call())['mcpEnable'])
        enabled=await self.call('POST',{'mcpEnable':True})
        self.assertTrue(enabled['mcpEnable'])
        self.assertTrue(enabled['connected'])
        self.assertTrue(enabled['bridgeRunning'])
        self.assertIsNotNone(self.star._mcp_host.client)
        token=self.config['mcpToken']
        self.assertGreaterEqual(len(token),32)
        self.assertNotIn(token,json.dumps(enabled))
        self.assertNotIn('mcpToken',enabled)
        self.assertEqual(self.config['apiToken'],'fixture-api-value')
        self.assertTrue((await self.call())['mcpEnable'])
        disabled=await self.call('POST',{'mcpEnable':False})
        self.assertFalse(disabled['mcpEnable'])
        self.assertFalse(disabled['connected'])
        self.assertFalse(disabled['bridgeRunning'])
        self.assertIsNone(self.star._mcp_host.client)
        self.assertIsNone(self.star._mcp.runner)
        req=ProviderRequest(prompt='来首晴天')
        await self.star.mcp_request(f.FakeEvent('来首晴天'),req)
        self.assertIsNone(req.func_tool)
        self.assertEqual(self.star._mcp_host.call_count,0)

    async def test_only_boolean_switch_is_writable(self):
        for payload in [None,[],{'mcpEnable':'true'},{'mcpEnable':1},{'mcpEnable':True,'mcpToken':'forged'},{'apiToken':'forged'}]:
            result=await self.call('POST',payload)
            self.assertEqual(result['status'],400)
            self.assertFalse(self.config['mcpEnable'])
            self.assertIsNone(self.star._mcp_host.client)

    async def test_save_failure_restores_memory_and_does_not_start(self):
        with patch.object(self.config,'save_config',Mock(side_effect=OSError('private-value'))), patch.object(self.star._mcp_host,'start',AsyncMock()) as start:
            result=await self.call('POST',{'mcpEnable':True})
        self.assertEqual(result['status'],500)
        self.assertFalse(self.config['mcpEnable'])
        start.assert_not_awaited()
        self.assertNotIn('private-value',str(result))

    async def test_saved_switch_is_not_falsely_reported_as_connected(self):
        with patch.object(self.star._mcp_host,'start',AsyncMock(side_effect=RuntimeError('private-start-value'))):
            result=await self.call('POST',{'mcpEnable':True})
        self.assertTrue(result['mcpEnable'])
        self.assertFalse(result['connected'])
        self.assertIn('尚未就绪',result['message'])
        self.assertNotIn('private-start-value',str(result))
