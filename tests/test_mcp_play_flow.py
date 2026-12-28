"""Real local stdio MCP and HTTP fixtures; no live QQ account."""
import importlib
import json
from unittest.mock import AsyncMock, patch
from astrbot.core.provider.entities import ProviderRequest
from mcp.types import CallToolResult, TextContent
from tests import test_astrbot as f
from tests import test_mcp_tasks as task_fixture

delivery = importlib.import_module(f.NAME + ".delivery")
host_module = importlib.import_module(f.NAME + ".mcp_host")


class MCPPlayFlowTests(f.unittest.IsolatedAsyncioTestCase):
    asyncSetUp = f.AstrBotTests.asyncSetUp
    api = f.AstrBotTests.api
    prepare = task_fixture.SemanticTaskTests.prepare

    async def request_play(self, group=""):
        event = f.FakeEvent("点首北京欢迎你", group=group)
        req = ProviderRequest(prompt=event.message_str)
        await self.star.mcp_request(event, req)
        receipt = json.loads(req.extra_user_content_parts[-1].text.split("\n", 1)[1])
        return event, req, receipt[0]["result"]

    async def test_card_sent_download_failed_is_error_through_real_mcp(self):
        await self.prepare([{"name": "qqmusic_play", "arguments": {"keyword": "北京欢迎你"}}])
        async def card(event, *args, **kwargs):
            await self.star._send_chain(event, f.C.Image.fromURL("https://example.invalid/card.png"))
        with patch.object(self.star, "_send_detail_card", new=AsyncMock(side_effect=card)), patch.object(
            delivery, "download_audio", new=AsyncMock(side_effect=RuntimeError("token=PRIVATE"))
        ):
            event, req, result = await self.request_play()
        parts = [p for msg in event.sent for p in msg.chain]
        self.assertTrue(any(isinstance(p, f.C.Image) for p in parts))
        self.assertFalse(any(isinstance(p, (f.C.Record, f.C.File)) for p in parts))
        self.assertIs(result["ok"], False)
        self.assertIs(result["audioSent"], False)
        self.assertIs(result["detailSent"], True)
        self.assertEqual(result["code"], "DOWNLOAD_FAILED")
        self.assertEqual(result["stage"], "download")
        self.assertIn("DOWNLOAD_FAILED", self.star._mcp_host.status())
        self.assertNotIn("PRIVATE", self.star._mcp_host.status() + str(result))
        self.assertEqual(req.func_tool.tools, [])  # a failure receipt must not expose automatic replay

    async def test_detail_card_failure_does_not_prevent_audio_private_or_group(self):
        await self.prepare([{"name": "qqmusic_play", "arguments": {"keyword": "北京欢迎你"}}])
        with patch.object(self.star, "_send_detail_card", new=AsyncMock(side_effect=RuntimeError("render failed"))):
            for group in ("", "fixture-group"):
                event, req, result = await self.request_play(group)
                self.assertIs(result["ok"], True, result)
                self.assertIs(result["audioSent"], True)
                self.assertEqual(result["stage"], "sent")
                self.assertTrue(any(isinstance(p, f.C.Record) for msg in event.sent for p in msg.chain))

    async def test_audio_rejection_reports_failure_not_card_count(self):
        await self.prepare([{"name": "qqmusic_play", "arguments": {"keyword": "北京欢迎你"}}])
        original = f.FakeEvent.send
        async def reject_audio(event, chain):
            if any(isinstance(p, (f.C.Record, f.C.File)) for p in chain.chain):
                return False
            return await original(event, chain)
        with patch.object(f.FakeEvent, "send", new=reject_audio):
            event, req, result = await self.request_play()
        self.assertIs(result["ok"], False)
        self.assertIs(result["audioSent"], False)
        self.assertEqual(result["code"], "FILE_SEND_FAILED")
        self.assertEqual(result["stage"], "send_file")
        self.assertIn("FILE_SEND_FAILED", self.star._mcp_host.status())
        self.assertFalse(self.star._mcp_host.tasks.state.startswith("MCP任务成功"))

    async def test_mcp_large_mp3_retries_smaller_file(self):
        import subprocess
        from pathlib import Path

        await self.prepare([{"name": "qqmusic_play", "arguments": {"keyword": "北京欢迎你"}}])
        self.config.update(sendVocal=False, uploadFile=True)
        path = Path(self.tmp.name) / "fixture.mp3"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                        "sine=duration=3", "-b:a", "320k", str(path)], check=True)
        sizes = []
        original = f.FakeEvent.send

        async def capped(event, chain):
            for part in chain.chain:
                if isinstance(part, f.C.File):
                    sizes.append(Path(part.file).stat().st_size)
                    if sizes[-1] > 40000:
                        return False
            return await original(event, chain)

        # 这里只测「大文件发送被拒后重试小文件」；3 秒合成音频与假接口的 180 秒元数据不符，
        # 时长验收（另测）在这条用例里不参与
        with patch.object(f.FakeEvent, "send", new=capped), patch.object(
            delivery, "download_audio", new=AsyncMock(return_value={"filePath": str(path)})
        ), patch.object(self.star, "_send_detail_card", new=AsyncMock()), patch.object(
            delivery, "_duration_ok", new=AsyncMock(return_value=True)
        ):
            _, _, result = await self.request_play()
        self.assertTrue(result["audioSent"], (sizes, result))
        self.assertEqual(len(sizes), 2)
        self.assertGreater(sizes[0], 40000)
        self.assertLessEqual(sizes[1], 40000)

    async def test_disabled_audio_rejected_before_progress_card(self):
        await self.prepare([{"name": "qqmusic_play", "arguments": {"keyword": "北京欢迎你"}}])
        self.config.update(sendVocal=False, uploadFile=False)
        event, req, result = await self.request_play()
        self.assertIs(result["ok"], False)
        self.assertIs(result["audioSent"], False)
        self.assertEqual(result["code"], "NO_MEDIA")
        self.assertEqual(result["stage"], "preflight")
        self.assertFalse(event.sent)
        self.assertFalse(any(path == "/song/url" for _, path, _, _ in self.calls))

    async def test_onebot_negative_upload_receipt_does_not_count_as_audio(self):
        from types import SimpleNamespace
        await self.prepare([])
        self.config.update(sendVocal=False, uploadFile=True)
        bot = SimpleNamespace(call_action=AsyncMock(return_value={"retcode": 100, "status": "failed"}))
        event = f.FakeEvent("点歌", platform="aiocqhttp", group="", sender="12345", bot=bot)
        event.send = AsyncMock(return_value=False)
        tool = next(t for t in self.star._mcp_host.tools if t.name == "qqmusic_play")
        bound = host_module.EventMCPTool(self.star._mcp_host, event, tool)
        with patch.object(self.star, "_send_detail_card", new=AsyncMock()):
            result = await bound.call(None, keyword="北京欢迎你")
        self.assertTrue(result.isError)
        self.assertIs(result.structuredContent["audioSent"], False)
        self.assertEqual(result.structuredContent["code"], "FILE_SEND_FAILED")
        # Original WAV and compact MP3: each tries path then inline exactly once.
        self.assertEqual(
            [call.kwargs["file"].startswith("base64://") for call in bot.call_action.await_args_list],
            [False, True, False, True],
        )
        self.assertTrue(all(call.args[0] == "upload_private_file" for call in bot.call_action.await_args_list))
        event.send.assert_awaited()

    async def test_unproven_success_receipt_is_rejected(self):
        await self.prepare([{"name": "qqmusic_play", "arguments": {"keyword": "北京欢迎你"}}])
        tool = next(t for t in self.star._mcp_host.tools if t.name == "qqmusic_play")
        bound = host_module.EventMCPTool(self.star._mcp_host, f.FakeEvent(), tool)
        fake = CallToolResult(
            content=[TextContent(type="text", text='{"ok":true,"status":"sent","cardSent":true}')],
            structuredContent={"ok": True, "status": "sent", "cardSent": True},
        )
        with patch.object(self.star._mcp_host.client.session, "call_tool", new=AsyncMock(return_value=fake)):
            result = await bound.call(None, keyword="北京欢迎你")
        self.assertTrue(result.isError)
        self.assertIs(result.structuredContent["ok"], False)
        self.assertEqual(result.structuredContent["code"], "UNCONFIRMED_NO_RETRY")
