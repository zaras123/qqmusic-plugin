import asyncio
import base64
import importlib
import json
import shutil
import sys
from pathlib import Path
from unittest.mock import patch

from aiohttp import web
from tests import fixtures as f
from unittest.mock import AsyncMock

sing = importlib.import_module(f.NAME + ".ai_sing")


class SingingTests(f.unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await f.ServiceTests.asyncSetUp(self)
        self.config.update(
            aiSingEnabled=True,
            aiSingProvider="mimo",
            aiSingModel="mimo-v2.5-tts",
            aiSingVoice="mimo_default",
            aiSingBase=self.base + "/v1",
            aiSingKey="test-only-key",
        )
        self.requests = []
        self.url = self.base + "/audio"

    async def api(self, req):
        if req.path.startswith("/v1/"):
            body = await req.json()
            self.requests.append(body)
            self.assertNotIn("x-api-token", req.headers)
            self.assertEqual(req.headers["Authorization"], "Bearer test-only-key")
            if req.path == "/v1/audio/speech":
                return web.Response(body=self.media)
            msg = {"audio": {"data": base64.b64encode(self.media).decode()}}
            if body["model"] == "sing-song":
                msg = {
                    "content": json.dumps(
                        {"type": "audio", "source": {"url": self.url}}
                    )
                }
            return web.json_response({"choices": [{"message": msg}]})
        if req.path == "/audio" and self.config["aiSingProvider"] == "gateway":
            self.assertNotIn("Authorization", req.headers)
        return await f.ServiceTests.api(self, req)

    async def finish(self, event, sent=True):
        await asyncio.gather(*self.star._ai_sing.tasks)
        media = [
            p
            for m in event.sent
            for p in m.chain
            if isinstance(p, (f.C.Record, f.C.File))
        ]
        self.assertEqual(bool(media), sent, event.text)

    async def direct(self, sent=True):
        ev = f.FakeEvent("#qqm翻唱 北京欢迎你", admin=True)
        await self.star.sing_direct(ev)
        self.assertIn("已受理", ev.text)
        await self.finish(ev, sent)
        return ev

    async def test_mimo_stdio(self):
        await self.star.host.configure(True)
        event = f.FakeEvent("请你翻唱北京欢迎你", admin=True)
        self.star.host.planner = AsyncMock(
            return_value=json.dumps(
                {
                    "calls": [
                        {"name": "qqmusic_sing", "arguments": {"keyword": "北京欢迎你"}}
                    ]
                }
            )
        )
        receipt = (await self.star.host.plan(event, event.message_str))[0]
        self.assertEqual(receipt.get("status"), "queued", receipt)
        self.assertFalse(receipt["audioSent"])
        await self.finish(event)
        self.assertEqual(self.requests[0]["messages"][1]["content"], "(唱歌)测试歌词")
        self.assertNotIn("/song/url", [c[1] for c in self.calls])

    async def test_permission(self):
        ev = f.FakeEvent("#qqm翻唱 北京欢迎你")
        await self.star.sing_direct(ev)
        self.assertIn("无权限", ev.text)
        self.assertFalse(self.requests)
        self.config.update(mcpEnable=True, mcpAllowPlay=False)
        result = await self.star._tools.sing(f.FakeEvent(admin=True), keyword="测试")
        self.assertEqual(json.loads(result)["code"], "PLAY_DISABLED")

    async def test_speech(self):
        self.config.update(aiSingProvider="speech")
        ev = await self.direct()
        self.assertIn("朗读", ev.text)
        self.assertEqual(self.requests[0]["input"], "测试歌词")
        result = await self.star._tools.sing_direct(ev, "北京欢迎你")
        self.assertFalse(json.loads(result)["ok"])
        self.assertEqual(len(self.requests), 1)

    async def test_gateway(self):
        self.config.update(aiSingProvider="gateway", aiSingModel="sing-song")
        await self.direct()
        args = json.loads(self.requests[0]["messages"][0]["content"])
        self.assertIn("北京欢迎你", args["song"])
        self.assertEqual(args["duration"], 60)

    async def test_reject_external_media(self):
        self.config.update(aiSingProvider="gateway", aiSingModel="sing-song")
        self.url = "https://untrusted.invalid/audio"
        ev = await self.direct(False)
        self.assertIn("未授权", ev.text)
        self.assertNotIn("/song/url", [c[1] for c in self.calls])

    async def test_local_pipeline(self):
        root = Path(self.tmp.name).resolve()
        for name in ["assets/weights/demo.pth", "tools/infer_cli.py"]:
            path = root / name
            path.parent.mkdir(parents=True)
            path.touch()
        self.config.update(
            aiSingProvider="rvc",
            aiSingPython=sys.executable,
            aiSingModel="demo.pth",
            aiSingRvcRoot=str(root),
        )
        real = sing.command
        stages = []

        async def fixture(*args, cwd=None):
            if args[0] == "ffmpeg":
                return await real(*args, cwd=cwd)
            self.assertEqual(cwd, root)
            if "demucs.separate" in args:
                stems = args[-1].parent / "htdemucs/clip"
                stems.mkdir(parents=True)
                for file in ("vocals.wav", "no_vocals.wav"):
                    shutil.copyfile(args[-1], stems / file)
                stages.append("split")
            else:
                self.assertEqual(args[1], "tools/infer_cli.py")
                self.assertIn("demo.pth", args)
                shutil.copyfile(
                    args[args.index("--input_path") + 1],
                    args[args.index("--opt_path") + 1],
                )
                stages.append("convert")

        with patch.object(sing, "command", fixture):
            await self.direct()
        self.assertEqual(stages, ["split", "convert"])
        self.assertFalse(self.requests)
        self.assertFalse(list(root.rglob("clip.wav")))

    async def test_invalid_audio_never_falls_back(self):
        self.media = b"not an audio response"
        ev = await self.direct(False)
        self.assertIn("失败", ev.text)
        self.assertNotIn("test-only-key", ev.text)
        self.assertNotIn("/song/url", [c[1] for c in self.calls])

    async def test_cancel_on_shutdown(self):
        started = asyncio.Event()

        async def wait(*args):
            started.set()
            await asyncio.Event().wait()

        with patch.object(self.star._ai_sing, "_remote", wait):
            event = f.FakeEvent("#qqm翻唱 测试", admin=True)
            await self.star.sing_direct(event)
            await asyncio.wait_for(started.wait(), 5)
            await self.star._ai_sing.close()
        self.assertFalse(self.star._ai_sing.tasks)
        await self.finish(event, False)

    async def test_no_media_no_billing(self):
        self.config.update(sendVocal=False, uploadFile=False)
        event = f.FakeEvent("#qqm翻唱 测试", admin=True)
        await self.star.sing_direct(event)
        self.assertIn("未投递", event.text)
        self.assertFalse(self.requests)
        self.assertFalse(self.star._ai_sing.tasks)
