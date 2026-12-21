import unittest
from io import BytesIO
from PIL import Image

from tests.fixtures import main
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
        self.assertFalse(main.motion_enabled("help", {"cardOutputMode": "motion"}))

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
