import unittest
from io import BytesIO
from pathlib import Path
from types import SimpleNamespace

from PIL import Image

from tests.fixtures import FakeEvent, main
from nonebot_plugin_qqmusic import render
from nonebot_plugin_qqmusic.motion_photo import pack


class MotionPhotoTests(unittest.TestCase):
    def test_only_opt_in_music_cards(self):
        for kind in ("list", "qqmusic-detail", "qqmusic-player"):
            self.assertFalse(main.motion_enabled(kind, {}))
            self.assertFalse(main.motion_enabled(kind, {"cardOutputMode": False}))
            self.assertTrue(main.motion_enabled(kind, {"cardOutputMode": True}))
            self.assertFalse(main.motion_enabled(kind, {"cardOutputMode": "static"}))
            self.assertTrue(main.motion_enabled(kind, {"cardOutputMode": "motion"}))
            self.assertFalse(main.motion_enabled(kind, {"cardOutputMode": "motion", "renderEngine": "pillow"}))
            self.assertFalse(main.motion_enabled(kind, {"cardOutputMode": "video"}))
        self.assertFalse(main.motion_enabled("help", {"cardOutputMode": "motion"}))

    def test_video_mode_only_for_animated_cards(self):
        for kind in ("list", "qqmusic-detail", "qqmusic-player"):
            for mode in ("video", "mp4", "VIDEO"):
                self.assertTrue(render.video_enabled(kind, {"cardOutputMode": mode}), (kind, mode))
            self.assertFalse(render.video_enabled(kind, {"cardOutputMode": "video", "renderEngine": "pillow"}))
            self.assertFalse(render.video_enabled(kind, {"cardOutputMode": "motion"}))
        self.assertFalse(render.video_enabled("help", {"cardOutputMode": "video"}))
        self.assertEqual(render.card_motion_mode("qqmusic-player", {"cardOutputMode": "video"}), "video")

    def test_still_preserved(self):
        buf = BytesIO()
        Image.new("RGB", (12, 12), "orange").save(buf, "JPEG")
        jpg = buf.getvalue()
        video = b"\x00\x00\x00\x10ftypisom0000"
        result = pack(jpg, video)
        self.assertTrue(result.endswith(b"\xff\xd9" + video))
        self.assertIn(b'Item:Length="16"', result)
        self.assertEqual(Image.open(BytesIO(result)).tobytes(), Image.open(BytesIO(jpg)).tobytes())
        with self.assertRaises(ValueError):
            pack(jpg, b"")


class VideoCardTests(unittest.IsolatedAsyncioTestCase):
    async def test_video_mode_renders_mp4_and_sends_as_video(self):
        import tempfile
        from nonebot_plugin_qqmusic.session import Video
        with tempfile.TemporaryDirectory() as tmp:
            plugin = object.__new__(main.QQMusicPlugin)
            plugin.config = {"renderListCard": True, "cardOutputMode": "video", "tempDir": tmp}
            plugin._data_dir = Path(tmp)
            plugin._log_warn = lambda msg: None

            async def render_card(kind, data, target, cfg):
                Path(target).write_bytes(b"fake mp4")
                return Path(target)

            plugin._renderer = SimpleNamespace(render=render_card)
            path = await main.QQMusicPlugin._render_card(plugin, FakeEvent(), {}, "qqmusic-player")
            self.assertTrue(path.endswith(".mp4"))
            self.assertEqual(Path(path).read_bytes(), b"fake mp4")

            event = FakeEvent()
            await main.QQMusicPlugin._send_card_media(plugin, event, path)
            self.assertEqual(len(event.sent), 1)
            self.assertIsInstance(event.sent[0].chain[0], Video)

    async def test_static_fallback_still_sent_as_image(self):
        import tempfile
        from nonebot_plugin_qqmusic.session import Image as OutImage
        with tempfile.TemporaryDirectory() as tmp:
            plugin = object.__new__(main.QQMusicPlugin)
            plugin.config = {"renderListCard": True, "cardOutputMode": "video", "tempDir": tmp}
            plugin._data_dir = Path(tmp)
            plugin._log_warn = lambda msg: None

            async def render_card(kind, data, target, cfg):
                still = Path(target).with_suffix(".jpg")
                still.write_bytes(b"still")
                return still

            plugin._renderer = SimpleNamespace(render=render_card)
            path = await main.QQMusicPlugin._render_card(plugin, FakeEvent(), {}, "qqmusic-detail")
            self.assertTrue(path.endswith(".jpg"))
            event = FakeEvent()
            await main.QQMusicPlugin._send_card_media(plugin, event, path)
            self.assertIsInstance(event.sent[0].chain[0], OutImage)
