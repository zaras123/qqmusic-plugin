"""Semantic plans choose MCP calls; real stdio/API/media fixtures execute them."""
import asyncio
import importlib
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from tests import test_astrbot as f
from astrbot.core.provider.entities import ProviderRequest

module = importlib.import_module(f.NAME+'.mcp_tasks')

class SemanticTaskTests(f.unittest.IsolatedAsyncioTestCase):
    async def test_protocol_error_cannot_be_reported_as_success(self):
        from mcp.types import CallToolResult, TextContent
        await self.prepare([{'name':'qqmusic_capabilities','arguments':{}}])
        result=CallToolResult(isError=True, structuredContent={'ok':True},content=[TextContent(type='text',text='{"ok":true}')])
        with patch.object(self.star._mcp_host.client.session,'call_tool',AsyncMock(return_value=result)):
            req=ProviderRequest(prompt='查看音乐能力')
            await self.star.mcp_request(f.FakeEvent(req.prompt),req)
        self.assertNotIn('MCP任务成功',self.star._mcp_host.tasks.state)
        self.assertIn('"ok": false',req.extra_user_content_parts[-1].text)

    async def test_context_failure_records_exact_pretransport_stage(self):
        await self.prepare([{'name':'qqmusic_play','arguments':{'keyword':'北京欢迎你'}}])
        req = ProviderRequest(prompt='点首歌 北京欢迎你')
        with patch.object(self.star._mcp, 'issue_context', side_effect=ValueError('private-value')):
            await self.star.mcp_request(f.FakeEvent(req.prompt), req)
        self.assertEqual(self.star._mcp_host.call_count, 0)
        self.assertIn('CONTEXT_BIND_FAILED', self.star._mcp_host.status())
        self.assertIn('CONTEXT_BIND_FAILED', req.extra_user_content_parts[-1].text)
        self.assertNotIn('private-value', self.star._mcp_host.status())
        self.assertFalse(self.star._mcp_host.tasks.state.startswith('MCP任务成功'))

    async def test_text_only_mcp_result_is_not_discarded(self):
        from mcp.types import CallToolResult, TextContent
        await self.prepare([{'name':'qqmusic_capabilities','arguments':{}}])
        result = CallToolResult(content=[TextContent(type='text', text='{"ok":true,"message":"fixture"}')])
        with patch.object(self.star._mcp_host.client.session,'call_tool',AsyncMock(return_value=result)):
            req=ProviderRequest(prompt='查看音乐能力')
            await self.star.mcp_request(f.FakeEvent(req.prompt),req)
        self.assertIn('"ok": true',req.extra_user_content_parts[-1].text)
        self.assertIn('MCP任务成功',self.star._mcp_host.tasks.state)

    asyncSetUp = f.AstrBotTests.asyncSetUp
    api = f.AstrBotTests.api

    async def prepare(self, calls):
        self.config.update(mcpEnable=True,mcpPort=0,mcpToken='')
        self.generate = AsyncMock(return_value=SimpleNamespace(completion_text=json.dumps({'calls':calls},ensure_ascii=False)))
        self.provider = AsyncMock(return_value='current-session-provider')
        self.star.context = SimpleNamespace(get_current_chat_provider_id=self.provider,llm_generate=self.generate)
        await self.star._mcp_host.start()
        self.addAsyncCleanup(self.star._mcp_host.close)
        self.addAsyncCleanup(self.star._mcp.close)

    async def test_natural_language_plan_executes_real_mcp_and_media_private_and_group(self):
        await self.prepare([{'name':'qqmusic_play','arguments':{'keyword':'北京欢迎你'}}])
        for group in ['', 'fixture-group']:
            event=f.FakeEvent('来首北京欢迎你听听',group=group)
            req=ProviderRequest(prompt=event.message_str)
            await self.star.mcp_request(event,req)
            self.assertTrue(any(isinstance(c,f.C.Record) for msg in event.sent for c in msg.chain))
            self.assertIn('qqmusic_play',req.system_prompt)
            self.assertIn('"ok": true',req.extra_user_content_parts[-1].text)
            self.assertEqual(len(req.func_tool.tools),0) # already attempted: do not replay via native tools
        self.assertEqual(self.star._mcp_host.call_count,2)
        self.assertEqual(self.generate.await_count,2)
        self.provider.assert_any_await(event.unified_msg_origin)
        payload=self.generate.call_args.kwargs
        self.assertEqual(payload['chat_provider_id'],'current-session-provider')
        self.assertNotIn('\"_context\":',payload['system_prompt'])
        self.assertNotIn(self.config['mcpToken'],str(payload))

    async def test_chat_none_command_and_optout_do_not_execute(self):
        await self.prepare([])
        event=f.FakeEvent('早就睡啦')
        req=ProviderRequest(prompt=event.message_str)
        await self.star.mcp_request(event,req)
        self.assertFalse(event.sent)
        self.assertEqual(self.star._mcp_host.call_count,0)
        self.assertEqual(len(req.func_tool.tools),39)
        self.assertEqual(self.generate.await_count,1)
        await self.star.mcp_request(f.FakeEvent('#qqmMCP 状态'),ProviderRequest())
        self.config['mcpSemanticExecute']=False
        await self.star.mcp_request(f.FakeEvent('来首晴天'),ProviderRequest())
        self.assertEqual(self.generate.await_count,1)

    async def test_validate_whole_plan_before_any_action_and_reject_forged_identity(self):
        await self.prepare([{'name':'qqmusic_play','arguments':{'keyword':'晴天'}},
                            {'name':'qqmusic_search','arguments':{'keyword':'x','user_id':'other'}}])
        event=f.FakeEvent('搜索并点歌')
        await self.star.mcp_request(event,ProviderRequest(prompt=event.message_str))
        self.assertFalse(event.sent)
        self.assertEqual(self.star._mcp_host.call_count,0)
        self.assertIn('判定失败',self.star._mcp_host.tasks.state)

    async def test_duplicate_request_and_concurrency_do_not_double_play(self):
        await self.prepare([{'name':'qqmusic_play','arguments':{'keyword':'晴天'}}])
        event=f.FakeEvent('来首晴天')
        await asyncio.gather(*(self.star.mcp_request(event,ProviderRequest(prompt=event.message_str)) for _ in range(2)))
        self.assertEqual(self.generate.await_count,1)
        self.assertEqual(self.star._mcp_host.call_count,1)
        self.assertEqual(sum(isinstance(c,f.C.Record) for msg in event.sent for c in msg.chain),1)

    async def test_uncertain_transport_failure_is_recorded_not_retried(self):
        await self.prepare([{'name':'qqmusic_play','arguments':{'keyword':'晴天'}}])
        call=AsyncMock(side_effect=TimeoutError('do-not-expose-this-value'))
        event=f.FakeEvent('来首晴天')
        with patch.object(self.star._mcp_host.client.session,'call_tool',call):
            for _ in range(2):
                req=ProviderRequest(prompt=event.message_str)
                await self.star.mcp_request(event,req)
                self.assertIn('CALL_FAILED_NO_RETRY',req.extra_user_content_parts[-1].text)
                self.assertNotIn('do-not-expose-this-value',req.system_prompt)
        self.assertEqual(call.await_count,1)
        self.assertEqual(self.generate.await_count,1)
        self.assertFalse(event.sent)

    async def test_framework_llm_generate_calls_current_provider_before_real_mcp(self):
        from types import MethodType
        from unittest.mock import Mock
        from astrbot.core.star.context import Context
        from astrbot.core.provider.provider import Provider
        from astrbot.core.provider.entities import LLMResponse
        await self.prepare([])
        provider=Mock(spec=Provider)
        provider.text_chat=AsyncMock(return_value=LLMResponse(role='assistant',completion_text='{"calls":[{"name":"qqmusic_play","arguments":{"keyword":"北京欢迎你"}}]}'))
        self.star.context.provider_manager=SimpleNamespace(get_provider_by_id=AsyncMock(return_value=provider))
        self.star.context.llm_generate=MethodType(Context.llm_generate,self.star.context)
        event=f.FakeEvent('来首北京欢迎你听听',group='')
        req=ProviderRequest(prompt=event.message_str)
        await self.star.mcp_request(event,req)
        provider.text_chat.assert_awaited_once()
        self.assertIn('北京欢迎你',provider.text_chat.call_args.kwargs['prompt'])
        self.assertTrue(any(isinstance(c,f.C.Record) for msg in event.sent for c in msg.chain))
        self.assertIn('"ok": true',req.extra_user_content_parts[-1].text)
        self.assertEqual(self.star._mcp_host.call_count,1)

    async def test_untrusted_result_is_data_not_system_instruction(self):
        from mcp.types import CallToolResult,TextContent
        payload='UNTRUSTED_TEST_INSTRUCTION'
        await self.prepare([{'name':'qqmusic_capabilities','arguments':{}}])
        result=CallToolResult(content=[TextContent(type='text',text='fixture')],structuredContent={'ok':True,'title':payload})
        with patch.object(self.star._mcp_host.client.session,'call_tool',AsyncMock(return_value=result)):
            req=ProviderRequest(prompt='查下音乐能力')
            await self.star.mcp_request(f.FakeEvent('查下音乐能力'),req)
        self.assertNotIn(payload,req.system_prompt)
        self.assertIn(payload,req.extra_user_content_parts[-1].text)

    async def test_planning_timeout_never_executes_or_exposes_exception(self):
        await self.prepare([])
        self.generate.side_effect=TimeoutError('private-value')
        req=ProviderRequest(prompt='来首晴天')
        await self.star.mcp_request(f.FakeEvent('来首晴天'),req)
        self.assertEqual(self.star._mcp_host.call_count,0)
        self.assertNotIn('private-value',self.star._mcp_host.status())
        self.assertEqual(len(req.func_tool.tools),39)

    async def test_cancellation_after_dispatch_cannot_replay(self):
        await self.prepare([{'name':'qqmusic_play','arguments':{'keyword':'晴天'}}])
        started=asyncio.Event()
        async def blocked(*args,**kwargs):
            started.set()
            await asyncio.sleep(100)
        call=AsyncMock(side_effect=blocked)
        event=f.FakeEvent('来首晴天')
        with patch.object(self.star._mcp_host.client.session,'call_tool',call):
            task=asyncio.create_task(self.star.mcp_request(event,ProviderRequest(prompt=event.message_str)))
            await started.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):await task
            req=ProviderRequest(prompt=event.message_str)
            await self.star.mcp_request(event,req)
        self.assertEqual(call.await_count,1)
        self.assertIn('UNCONFIRMED_NO_RETRY',req.extra_user_content_parts[-1].text)
        self.assertFalse(event.sent)

    async def test_state_changes_duplicate_calls_and_invented_tools_are_rejected(self):
        await self.prepare([])
        tools={t.name:t for t in self.star._mcp_host.tools}
        for calls in [
          [{'name':'qqmusic_source','arguments':{'provider':'netease','confirm':True}}],
          [{'name':'made_up_tool','arguments':{}}],
          [{'name':'qqmusic_play','arguments':{'keyword':'x','_context':'forged'}}],
          [{'name':'qqmusic_play','arguments':{'keyword':'x'}}]*2,
        ]:
            with self.assertRaises(ValueError):module.parse_plan(json.dumps({'calls':calls}),tools)
        self.assertFalse(module.parse_plan('{"calls":[]}',tools))

    async def test_decision_prefilter_skips_only_planning(self):
        await self.prepare([])
        self.config["mcpDecisionPrefilter"] = True
        judge = AsyncMock(return_value=False)
        self.star.context.decision = SimpleNamespace(yes_no=judge)
        event = f.FakeEvent("晚安")
        for _ in range(2):
            req = ProviderRequest(prompt="晚安")
            await self.star.mcp_request(event, req)
            self.assertIsNotNone(req.func_tool.get_tool("qqmusic_play"))
        judge.assert_awaited_once()
        self.assertEqual(judge.call_args.kwargs["state"], {"text": "晚安"})
        self.assertNotIn("provider_id", judge.call_args.kwargs)
        self.generate.assert_not_awaited()
        self.assertFalse(event.sent)

    async def test_decision_unavailable_preserves_planner(self):
        await self.prepare([])
        self.config["mcpDecisionPrefilter"] = True
        self.star.context.decision = SimpleNamespace(yes_no=AsyncMock(side_effect=TimeoutError()))
        await self.star.mcp_request(f.FakeEvent("点歌"), ProviderRequest(prompt="点歌"))
        self.generate.assert_awaited_once()

    async def test_disable_during_plan_cancels_dispatch(self):
        await self.prepare([{"name":"qqmusic_capabilities", "arguments":{}}])
        async def disable(**kwargs):
            self.config["mcpSemanticExecute"] = False
            return self.generate.return_value
        self.generate.side_effect = disable
        await self.star.mcp_request(f.FakeEvent("音乐能力"), ProviderRequest(prompt="音乐能力"))
        self.assertEqual(self.star._mcp_host.call_count, 0)
