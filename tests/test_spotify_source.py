"""Spotify 音源接入：平台切换/音质偏好/凭据与 OAuth 命令（本地假 API，不连真实 Spotify）。"""
import asyncio
import base64
import importlib
import unittest
from io import BytesIO
from aiohttp import web
from PIL import Image as PillowImage
from tests import test_astrbot as f

features = importlib.import_module(f"{f.NAME}.features")
primary = importlib.import_module(f"{f.NAME}.primary_provider")
quality = importlib.import_module(f"{f.NAME}.quality")


def png_b64():
    out = BytesIO()
    PillowImage.new("RGB", (16, 16), "green").save(out, format="PNG")
    return base64.b64encode(out.getvalue()).decode("ascii")


class SpotifySourceTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = f.AstrBotTests.asyncSetUp

    def enable(self):
        self.config.update(unlockV2=True, enabledSources=["spotify"], primaryProvider="qq")

    async def api(self, req):
        body = await req.json() if req.method == "POST" else dict(req.query)
        self.calls.append((req.method, req.path, body, req.headers.get("x-qqmusic-user")))
        if req.path == "/platforms":
            return web.json_response({"result": 100, "data": {"list": [
                {"name": "spotify", "label": "Spotify", "kind": "spotify", "loggedIn": True, "configured": True,
                 "stateText": "已登录", "note": "Premium 账号：按曲目能拿多高取多高", "product": "premium",
                 "quality": "flac"}]}})
        if req.path == "/spotify/account" and req.method == "POST":
            return web.json_response({"result": 100, "data": {
                "bound": True, "account": "u", "username": body.get("username"), "premium": True, "quality": "flac"}})
        if req.path == "/spotify/account" and req.method == "DELETE":
            return web.json_response({"result": 100, "data": {"removed": True, "account": "u"}})
        if req.path == "/spotify/oauth/start":
            return web.json_response({"result": 100, "data": {
                "ok": True, "state": "pending", "url": "https://accounts.spotify.com/authorize?client_id=x",
                "redirectUri": "http://127.0.0.1:5588/login", "expiresIn": 600,
                "qr": "data:image/png;base64," + png_b64()}})
        if req.path == "/spotify/oauth/status":
            return web.json_response({"result": 100, "data": {
                "ok": True, "state": "success", "username": "prem_oauth", "premium": True, "quality": "flac"}})
        if req.path == "/spotify/oauth/complete":
            return web.json_response({"result": 100, "data": {
                "ok": True, "state": "success", "username": "prem_oauth", "premium": True, "quality": "flac"}})
        if req.path == "/spotify/oauth/cancel":
            return web.json_response({"result": 100, "data": {"ok": True, "cancelled": True}})
        return await f.AstrBotTests.api(self, req)

    async def test_platform_switch_quality_and_status(self):
        self.enable()
        self.assertIn("spotify", self.star._enabled_sources())
        self.assertEqual(features.PLATFORMS["spotify"][0], "Spotify")
        await self.star.primary_provider_command(f.FakeEvent("#qqm源 spotify", admin=True))
        self.assertEqual(self.config.get("primaryProvider"), "spotify")
        # 音质偏好：无损→flac、母带→hires、320→320
        for text, want in (("#qqmSpotify音质 无损", "flac"), ("#qqmSpotify音质 母带", "hires"), ("#qqmSpotify音质 320", "320")):
            msg = primary.quality_message(self.star, f.FakeEvent(text, admin=True))
            self.assertEqual(self.config.get("spotifyQuality"), want, msg)
        self.assertEqual(quality.quality_value("spotify", "hi-res"), "hires")
        # 状态卡：Spotify + 已登录 + 候选档位
        event = f.FakeEvent("#qqmSpotify状态")
        await self.star._platform_command(event, "Spotify状态")
        self.assertIn("Spotify", event.text)
        self.assertIn("已登录", event.text)
        self.assertIn("FLAC", event.text)

    async def test_password_bind_callback_and_clear(self):
        self.enable()
        event = f.FakeEvent("#qqmSpotify登录 user pass", group="", admin=True)
        await self.star._platform_command(event, "Spotify登录 user pass")
        self.assertIn("Premium", event.text)
        calls = [c for c in self.calls if c[1] == "/spotify/account" and c[0] == "POST"]
        self.assertEqual(calls[-1][2].get("username"), "user")
        self.assertEqual(calls[-1][2].get("password"), "pass")

        link = "http://127.0.0.1:5588/login?code=abc123&state=st"
        event = f.FakeEvent("#qqmSpotify回调 " + link, group="", admin=True)
        await self.star._platform_command(event, "Spotify回调 " + link)
        self.assertIn("授权成功", event.text)
        done = [c for c in self.calls if c[1] == "/spotify/oauth/complete"]
        self.assertEqual(done[-1][2].get("url"), link)

        event = f.FakeEvent("#qqmSpotify清ck", group="", admin=True)
        await self.star._platform_command(event, "Spotify清ck")
        self.assertIn("已撤销", event.text)
        self.assertTrue(any(c[1] == "/spotify/oauth/cancel" for c in self.calls))
        self.assertTrue(any(c[1] == "/spotify/account" and c[0] == "DELETE" for c in self.calls))

    async def test_oauth_login_sends_link_qr_and_polls_success(self):
        self.enable()
        event = f.FakeEvent("#qqmSpotify登录", group="", admin=True)
        await self.star._platform_command(event, "Spotify登录")
        # 等后台轮询任务结束（轮询间隔 2s）
        for _ in range(60):
            tasks = [t for t in list(self.star._login_tasks) if not t.done()]
            if not tasks:
                break
            await asyncio.sleep(0.1)
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        await asyncio.sleep(0.05)
        self.assertTrue(any(c[1] == "/spotify/oauth/start" for c in self.calls))
        self.assertTrue(any(c[1] == "/spotify/oauth/status" for c in self.calls))
        parts = [c for m in event.sent for c in m.chain]
        self.assertTrue(any(isinstance(c, f.C.Image) for c in parts), "应发送授权链接二维码")
        self.assertIn("accounts.spotify.com", event.text)
        self.assertIn("授权成功", event.text)
        self.assertIn("Premium", event.text)

    async def test_non_private_credentials_rejected(self):
        self.enable()
        event = f.FakeEvent("#qqmSpotify登录", group="g1", admin=True)
        await self.star._platform_command(event, "Spotify登录")
        self.assertIn("私聊", event.text)
        self.assertFalse(any(c[1].startswith("/spotify/oauth") for c in self.calls))


if __name__ == "__main__":
    unittest.main(verbosity=2)
