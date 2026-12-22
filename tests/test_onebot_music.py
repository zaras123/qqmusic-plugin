import base64
import subprocess
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from nonebot.adapters.onebot.v11.exception import NetworkError
from tests import fixtures as f


class OneBotMusic(f.unittest.IsolatedAsyncioTestCase):
    asyncSetUp = f.ServiceTests.asyncSetUp
    api = f.ServiceTests.api

    async def play(self, event, voice=False):
        self.config.update(sendVocal=voice, uploadFile=not voice, sendTextInfo=False)
        return await f.delivery.deliver_song(
            self.star, event, {"songName": "輪廻"}, {"url": self.base + "/audio"},
            cfg=self.config, plugin_dir=self.tmp.name)

    async def test_wsl_upload(self):
        for group in ("12345", ""):
            call = AsyncMock(side_effect=[{"retcode": 100}, {"retcode": 0}])
            event = f.FakeEvent(platform="onebot.v11", group=group, sender="67890",
                                bot=SimpleNamespace(call_api=call))
            event.message_obj.raw_message = {"self_id": 88888}
            event.send = AsyncMock(return_value=False)
            result = await self.play(event)
            self.assertTrue(result["audioSent"])
            self.assertEqual(call.await_count, 2)
            args = call.call_args.kwargs
            self.assertNotIn("self_id", args)
            self.assertEqual(args["group_id" if group else "user_id"], int(group or "67890"))
            self.assertEqual(call.call_args.args[0], "upload_group_file" if group else "upload_private_file")
            self.assertTrue(base64.b64decode(args["file"].removeprefix("base64://")).startswith(b"RIFF"))

    async def test_unknown_upload_no_replay(self):
        call = AsyncMock(side_effect=NetworkError("WebSocket API call timeout"))
        event = f.FakeEvent(platform="onebot.v11", group="12345", bot=SimpleNamespace(call_api=call))
        result = await self.play(event)
        self.assertFalse(result["audioSent"])
        self.assertEqual(call.await_count, 1)

    async def test_long_record(self):
        path = Path(self.tmp.name) / "long.mp3"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                        "sine=duration=131", str(path)], check=True)
        event = f.FakeEvent(platform="onebot.v11", group="12345")
        durations = []

        async def send(chain):
            for part in chain.chain:
                if isinstance(part, f.C.Record):
                    from nonebot_plugin_qqmusic.transport import _local
                    fp = _local(part.ref)
                    duration = float(subprocess.check_output(["ffprobe", "-v", "error",
                        "-show_entries", "format=duration", "-of", "csv=p=0", fp]))
                    durations.append(duration)
                    return duration < 60

        event.send = send
        with patch.object(f.delivery, "download_audio", new=AsyncMock(return_value={"filePath": str(path)})):
            result = await self.play(event, True)
        self.assertTrue(result["audioSent"], durations)
        self.assertEqual(len(durations), 4)
        self.assertAlmostEqual(sum(durations[1:]), 131, delta=1)
