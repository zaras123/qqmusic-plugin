import base64
import tempfile
import unittest
import wave
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace


from aiohttp import web
from PIL import Image as PillowImage
from nonebot_plugin_qqmusic import session as C, delivery, features
from nonebot_plugin_qqmusic.config import Config, Settings
import importlib

ROOT = Path(C.__file__).parent
NAME = "nonebot_plugin_qqmusic"
main = importlib.import_module(NAME + ".service")

class FakeEvent:
    def __init__(self, text="", *, platform="onebot.v11", group="g", sender="u", admin=False, bot=None):
        self.message_str, self.platform, self.group = text, platform, group
        self.sender, self.admin, self.bot = sender, admin, bot
        self.unified_msg_origin = f"{platform}_1:{'GroupMessage' if group else 'FriendMessage'}:{group or sender}"
        self.message_obj = SimpleNamespace(message=[], raw_message=None, group_id=group, message_id="one")
        self.sent, self.stopped = [], False

    def get_messages(self):
        return self.message_obj.message

    def get_platform_name(self):
        return self.platform

    def get_platform_id(self):
        return self.platform + "_1"

    def get_group_id(self):
        return self.group

    def get_sender_id(self):
        return self.sender

    def get_sender_name(self):
        return "测试用户"

    def get_self_id(self):
        return "bot_id"

    def is_private_chat(self):
        return not self.group

    def is_admin(self):
        return self.admin

    def stop_event(self):
        self.stopped = True

    async def send(self, chain):
        self.sent.append(chain)

    @property
    def text(self):
        return "\n".join(c.text for m in self.sent for c in m.chain if isinstance(c, C.Plain))


class ServiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.calls, self.kv = [], {}
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        wav = BytesIO()
        with wave.open(wav, "wb") as fh:
            fh.setnchannels(1)
            fh.setsampwidth(2)
            fh.setframerate(8000)
            # 180s 静音 wav：与假接口里的 interval=180 对齐（交付前会按原曲时长校验音频完整性）
            fh.writeframes(b"\x00\x00" * 4000 * 360)
        self.media = wav.getvalue()
        def qr(color):
            output = BytesIO()
            PillowImage.new("RGB", (16, 16), color).save(output, format="PNG")
            return base64.b64encode(output.getvalue()).decode("ascii")

        self.qq_qr = qr("white")
        self.wx_qr = qr("black")
        self.only_wx_fixture = False
        self.app = web.Application()
        self.app.router.add_route("*", "/{tail:.*}", self.api)
        self.runner = web.AppRunner(self.app)
        await self.runner.setup()
        self.addAsyncCleanup(self.runner.cleanup)
        site = web.TCPSite(self.runner, "127.0.0.1", 0)
        await site.start()
        self.base = f"http://127.0.0.1:{self.runner.addresses[0][1]}"
        self.config = Settings(Config(qqmusic_data_dir=Path(self.tmp.name)))
        self.config.update(apiBase=self.base, renderListCard=False, keepFileSec=0, statsEnable=True)
        self.star = main.QQMusicPlugin(self.config)
        await self.star.initialize()
        self.addAsyncCleanup(self.star.terminate)

    async def api(self, req):
        body = await req.json() if req.method == "POST" else dict(req.query)
        self.calls.append((req.method, req.path, body, req.headers.get("x-qqmusic-user")))
        if req.path == "/search":
            source = body.get("source", "")
            payload = {"list": [{"name": body["key"], "songmid": "testMID001", "singerName": "歌手",
                                  "source": source, "interval": 180}]}
        elif req.path == "/song/url":
            payload = {"url": self.base + "/audio", "quality": "128"}
        elif req.path == "/library/item":
            payload = {"id": "lib_demo", "fileUrl": self.base + "/bad", "quality": "128"}
        elif req.path == "/audio":
            return web.Response(body=self.media, content_type="audio/wav")
        elif req.path == "/bad":
            return web.Response(body=b"<html>" * 100, content_type="text/html")
        elif req.path == "/lyric":
            payload = {"lyric": "[00:01.00]测试歌词"}
        elif req.path == "/login/webqr":
            payload = {"sessionId": "test-webqr", "qrcodeWx": "data:image/png;base64," + self.wx_qr}
            if not self.only_wx_fixture:
                payload["qrcodeQq"] = "data:image/png;base64," + self.qq_qr
        elif req.path == "/login/qr":
            payload = {"qrcodeID": "test-app", "qrcodeBase64": self.wx_qr}
        elif req.path == "/ticket/archive":
            payload = {"list": [{"key": "e123", "name": "测试演出", "city": "北京", "priceMin": 99}],
                       "total": 8, "page": int(body.get("page", 1))}
        elif req.path == "/ticket/show":
            payload = {"name": "测试演出详情", "key": "e123", "venue": "测试场馆"}
        else:
            payload = {"ok": True}
        return web.json_response({"result": 100, "data": payload})
