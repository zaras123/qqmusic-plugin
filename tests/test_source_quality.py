import unittest
from unittest.mock import AsyncMock, patch

from tests import test_astrbot as f


class SourceQualityTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = f.AstrBotTests.asyncSetUp
    api = f.AstrBotTests.api

    async def test_shared_local_rows_do_not_require_original_online_source_enabled(self):
        self.config.update(unlockV2=True, primaryProvider="netease", enabledSources=["netease"])
        local = {"songmid": "bi_local", "source": "bilibili", "local": True,
                 "libraryId": "lib_fixture", "songName": "本地歌"}
        with patch.object(self.star._api, "search_songs", AsyncMock(return_value=[local])):
            rows = await self.star._search(f.FakeEvent(), "本地歌")
        self.assertEqual(rows[0]["libraryId"], "lib_fixture")

    async def test_switch_and_play(self):
        self.config.update(unlockV2=True, enabledSources=["netease", "kugou", "bilibili", "qishui"])
        for alias, source in [("WYY", "netease"), ("kg", "kugou"), ("qs", "qishui"), ("B", "bilibili")]:
            await self.star.primary_provider_command(f.FakeEvent("#qqm切换音源 " + alias, admin=True))
            self.assertEqual(self.config["primaryProvider"], source)
        event = f.FakeEvent("#qqm音质 192", admin=True)
        await self.star.set_quality(event)
        self.assertEqual(self.config["bilibiliQuality"], "192")
        self.assertEqual((await self.star._search(event, "test"))[0]["source"], "bilibili")
        for alias, value, mid, expected in [
            ("网易", "无损", "ne_1", "lossless"), ("kg", "320k", "ku_123", "320"), ("b", "192", "bi_test", "192")
        ]:
            msg = "#qqm" + alias + "音质 " + value
            self.assertFalse(f.features.EXTRA_RE.match(msg))
            self.assertTrue(f.main.primary_provider.QUALITY_COMMAND.fullmatch(msg))
            await self.star.set_quality(f.FakeEvent(msg, admin=True))
            await self.star._resolve_play({"songmid": mid}, self.config, "fixture")
            self.assertEqual(self.calls[-1][2]["quality"], expected)
        self.assertEqual(self.config["quality"], "auto")
        await self.star.set_quality(f.FakeEvent("#qqm网易音质 320"))
        self.assertEqual(self.config["neteaseQuality"], "lossless")
        with patch.object(self.config, "save_config", side_effect=OSError()):
            await self.star.set_quality(f.FakeEvent("#qqm网易音质 320", admin=True))
        self.assertEqual(self.config["neteaseQuality"], "lossless")

    async def test_status_name_and_eligibility(self):
        self.config.update(unlockV2=True, enabledSources=["netease"], neteaseQuality="lossless")
        row = {"name": "netease", "quality": "128k", "loggedIn": False}
        with patch.object(self.star._api, "request", AsyncMock(return_value={"data": {"list": [row]}})):
            for logged in (False, True):
                row["loggedIn"] = logged
                event = f.FakeEvent("#qqmwyy状态")
                await self.star._dispatch_extra(event)
                self.assertIn("偏好：无损", event.text)
                self.assertEqual("Hi-Res" in event.text, logged)
        result = f.main.qqapi._map_song_url_body({"data": {"url": "fixture", "quality": "standard",
            "qualityLabel": "128K", "qualityNote": "回落"}}, "lossless", "ne_1")
        self.assertEqual(result["qualityLabel"], "128K")
        self.assertEqual(result["qualityNote"], "回落")

    async def test_string_data_song_url_body(self):
        # /song/url 的 data 为纯字符串 URL 时不得对 data 调 .get()（曾抛 'str' object has no attribute 'get'）
        body = {"data": "http://fixture/audio.mp3", "relayUrl": "http://relay/audio.mp3", "durationSeconds": 180}
        result = f.main.qqapi._map_song_url_body(body, "128", "ne_1")
        self.assertEqual(result["url"], "http://fixture/audio.mp3")
        self.assertEqual(result["relayUrl"], "http://relay/audio.mp3")
        self.assertEqual(result["durationSeconds"], 180)
        self.assertEqual(result["quality"], "128")
        nested = f.main.qqapi._map_song_url_body(
            {"data": {"url": "http://fixture/a.mp3", "relayUrl": "http://relay/a.mp3"}}, "128", "ne_1")
        self.assertEqual(nested["relayUrl"], "http://relay/a.mp3")
        bare = f.main.qqapi._map_song_url_body({"data": "http://fixture/b.mp3"}, "128", "ne_1")
        self.assertEqual(bare["relayUrl"], "")

    async def test_poll_uses_backoff_and_requires_login(self):
        event = f.FakeEvent(group="", admin=True)
        replies = [{"sharedLoginScope": True},
                   {"qrcode": self.qq_qr, "token": "fixture", "expiresInMs": 299000},
                   f.main.qqapi.ApiError("temporary", code=502),
                   {"status": "scanned", "rateLimited": True, "retryAfterMs": 16000},
                   {"status": "success", "loggedIn": False}, {"status": "success", "loggedIn": True}]
        request = AsyncMock(side_effect=replies)
        with patch.object(self.star._api, "request", request), \
                patch.object(f.main.qqapi, "request", request), \
                patch.object(f.features.asyncio, "sleep", AsyncMock()) as sleep:
            await self.star._start_provider_qr(event, "qishui", "uid")
            await self.star._active_logins["uid"]["task"]
            self.assertIn(16, [c.args[0] for c in sleep.call_args_list])
            # 管理员 + API 声明 sharedLoginScope → 扫码请求不传 userKey（写全站共享那份）
            self.assertEqual(request.await_args_list[0].args[0], "/health")
            self.assertEqual(request.await_args_list[1].args[0], "/qishui/login/qrcode")
            self.assertEqual(request.await_args_list[1].kwargs.get("user_key"), "")
            self.assertEqual(request.await_count, 6)
            self.assertEqual(event.text.count("扫码成功"), 1)
            self.assertNotIn("uid", self.star._active_logins)

    async def test_security_check_is_terminal(self):
        event = f.FakeEvent(group="", admin=True)
        with patch.object(self.star._api, "request", AsyncMock(return_value={"needVerify": True})), \
                patch.object(f.features.asyncio, "sleep", AsyncMock()):
            await self.star._poll_provider(event, "qishui", "uid", {}, "fixture", float("inf"))
            self.assertIn("安全验证", event.text)
            self.assertNotIn("扫码成功", event.text)

    async def test_apple_login(self):
        self.config.update(unlockV2=True, enabledSources=["apple"])
        row = {"name": "apple", "configured": True, "stateText": "未登录"}
        self.assertIn("未登录", self.star._status_row(row))
        with patch.object(self.star._api, "request", AsyncMock(side_effect=[{"data": {"list": [row]}},
                {"data": {"subscription": False}}, {"data": {"subscription": True}}])) as request:
            for msg, expected in [("登录", "苹果ck"), ("ck fixture", "未验证通过"), ("ck fixture", "登录成功")]:
                event = f.FakeEvent("#qqm苹果" + msg, group="")
                await self.star._dispatch_extra(event)
                self.assertIn(expected, event.text)
            self.assertEqual(request.await_args.kwargs["timeout_s"], 70)
            await self.star._dispatch_extra(f.FakeEvent("#qqm苹果ck fixture", group="group"))
            self.assertEqual(request.await_count, 3)
