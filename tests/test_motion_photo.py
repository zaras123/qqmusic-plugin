import unittest
from io import BytesIO
from PIL import Image

from test_astrbot import main
from astrbot_plugin_qqmusic.motion_photo import pack


class MotionPhotoTests(unittest.TestCase):
    def test_only_opt_in_music_cards(self):
        for kind in ("qqmusic-player",):
            self.assertFalse(main.motion_enabled(kind, {}))
            self.assertFalse(main.motion_enabled(kind, {"cardOutputMode": False}))
            self.assertTrue(main.motion_enabled(kind, {"cardOutputMode": True}))
            self.assertFalse(main.motion_enabled(kind, {"cardOutputMode": "static"}))
            self.assertTrue(main.motion_enabled(kind, {"cardOutputMode": "motion"}))
            self.assertFalse(main.motion_enabled(kind, {"cardOutputMode": "motion", "renderEngine": "pillow"}))
        # 只有歌词播放器卡会动；列表/解析卡始终为静态图片
        for kind in ("list", "qqmusic-list", "qqmusic-detail", "qqmusic-help"):
            for mode in (True, "motion", "live", "实况", "video", "mp4"):
                self.assertFalse(main.motion_enabled(kind, {"cardOutputMode": mode}), (kind, mode))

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


class LyricVideoTests(unittest.TestCase):
    def test_video_mode_only_for_player(self):
        for mode in ("video", "mp4", "VIDEO", "motion", "live", "实况", True):
            self.assertEqual(main.card_video_mode("qqmusic-player", {"cardOutputMode": mode}), "video", mode)
            self.assertEqual(main.card_video_mode("qqmusic-detail", {"cardOutputMode": mode}), "", mode)
            self.assertEqual(main.card_video_mode("list", {"cardOutputMode": mode}), "", mode)
        self.assertEqual(main.card_video_mode("qqmusic-player", {"cardOutputMode": False}), "")
        self.assertEqual(main.card_video_mode("qqmusic-player", {"cardOutputMode": "static"}), "")
        self.assertEqual(
            main.card_video_mode("qqmusic-player", {"cardOutputMode": "video", "renderEngine": "pillow"}), ""
        )
        # 只有歌词播放器卡走实况照片，列表/解析卡保持静态
        self.assertFalse(main.motion_enabled("qqmusic-detail", {"cardOutputMode": True}))
        self.assertFalse(main.motion_enabled("qqmusic-list", {"cardOutputMode": True}))
        self.assertTrue(main.motion_enabled("qqmusic-player", {"cardOutputMode": True}))

    def test_lyric_timeline_real_time_window_and_analysis_fields(self):
        import astrbot_plugin_qqmusic.motion_photo as mp

        timeline = mp.build_lyric_timeline({
            "interval": 180, "pageStart": 10, "pageEnd": 60,
            "videoStart": 12.0,
            "videoMood": {"key": "happy", "chips": [{"key": "happy"}]},
            "videoWords": [{"text": "第一句", "time": 12, "chars": [{"text": "第", "time": 12}]}],
            "videoChorus": [{"start": 48, "end": 62, "peak": 55, "strength": 0.48}],
            "columns": [[{"text": "第一句", "time": 12}, {"text": "第二句", "time": 25}]],
        })
        self.assertEqual((timeline["start"], timeline["end"], timeline["total"]), (12.0, 60.0, 180.0))
        self.assertEqual((timeline["duration"], timeline["frames"]), (48.0, 960))

        capped = mp.build_lyric_timeline({"interval": 1200, "pageStart": 0, "pageEnd": 1200, "columns": [[{"text": "一句", "time": 0}]]})
        self.assertEqual((capped["end"], capped["duration"], capped["frames"]), (600.0, 600.0, 12000))
        self.assertEqual(timeline["mood"]["key"], "happy")
        self.assertEqual(timeline["words"][0]["chars"][0]["text"], "第")
        self.assertEqual(timeline["chorus"][0]["start"], 48)

        short = mp.build_lyric_timeline({"interval": 20, "pageStart": 5, "pageEnd": 7, "columns": [[{"text": "一句", "time": 5}]]})
        self.assertEqual((short["duration"], short["frames"]), (3.0, 60))

    def test_qrc_parse_and_translation(self):
        import base64
        from astrbot_plugin_qqmusic.qrc import parse_qrc, parse_trans_lrc

        raw = (
            '<QrcInfos><LyricInfo LyricContent="'
            '[0,1500]晴(0,160)天(160,160) - (320,160)周(480,160)杰(640,160)伦(800,160)\n'
            '[1500,2000]故(1500,200)事(1700,200)的(1900,200)小(2100,200)黄(2300,200)花(2500,200)'
            '"/></QrcInfos>'
        )
        parsed = parse_qrc(raw)
        self.assertTrue(parsed["enhanced"])
        self.assertEqual([row["text"] for row in parsed["rows"]], ["晴天 - 周杰伦", "故事的小黄花"])
        self.assertAlmostEqual(parsed["rows"][1]["chars"][0]["end"], 1.7)

        lrc = base64.b64encode("[00:01.50]Story of little yellow flower\n[00:03.00]//".encode()).decode()
        self.assertEqual(parse_trans_lrc(lrc), [{"time": 1.5, "text": "Story of little yellow flower"}])
        self.assertIsNone(parse_trans_lrc("not base64 lrc"))

    def test_translation_attach_and_video_window_start(self):
        from astrbot_plugin_qqmusic.lyric_layout import (
            attach_translations, player_pages, video_window_start,
        )

        pages = list(player_pages(
            {"songName": "Lovesong", "interval": 120},
            "[00:00.00]Lovesong - Adele\n[00:04.00]作词：Someone\n[00:08.00]You make me feel like\n[00:12.00]I am home",
        ))
        page = pages[0]
        self.assertEqual(video_window_start(page, {"songName": "Lovesong"}), 8.0)
        attach_translations(pages, [
            {"time": 8.0, "text": "你让我感觉"},
            {"time": 12.0, "text": "我回到了家"},
        ])
        rows = [row for column in page["columns"] for row in column]
        by_text = {row["text"]: row for row in rows}
        self.assertEqual(by_text["You make me feel like"].get("trans"), "你让我感觉")
        self.assertEqual(by_text["I am home"].get("trans"), "我回到了家")
        self.assertNotIn("trans", by_text["Lovesong - Adele"])

        # 中文歌不显示翻译
        cn_pages = list(player_pages({"songName": "晴天", "interval": 120}, "[00:08.00]故事的小黄花"))
        attach_translations(cn_pages, [{"time": 8.0, "text": "The little yellow flower"}])
        self.assertNotIn("trans", cn_pages[0]["columns"][0][0])

class FastVideoNoGhostTests(unittest.TestCase):
    def test_prebake_and_filter_avoid_lyric_ghost_and_geq(self):
        import os
        from pathlib import Path
        from astrbot_plugin_qqmusic import motion_photo as mp

        shared = Path(mp.__file__).parent / "resources" / "shared" / "lyric-prebake.js"
        prebake = shared.read_text(encoding="utf-8")
        src = Path(mp.__file__).read_text(encoding="utf-8")
        self.assertIn("const singleScale = !!P.opts?.fastV2Fixed", prebake)
        self.assertIn("lutScale = fastV2Fixed ? 1 : 1.032", prebake)
        self.assertIn("await saveCanvas(tflC, 'tf_lut.png')", prebake)
        self.assertIn('loop_in("tf_lut.png")', src)
        self.assertIn("chip.style.setProperty('--mood'", (shared.parent / "lyric-video.js").read_text(encoding="utf-8"))
        self.assertEqual(mp.PROFILE_PRESETS["quality"], {"preset": "veryfast", "crf": 20, "fps": mp.LYRIC_FPS})
        self.assertEqual(mp.PROFILE_PRESETS["eco"], {"preset": "ultrafast", "crf": 20, "fps": 12})
        self.assertEqual(mp.PROFILE_PRESETS["fast"], {"preset": "ultrafast", "crf": 20, "fps": 15})
        old = os.environ.get("QQM_VIDEO_PROFILE")
        try:
            os.environ["QQM_VIDEO_PROFILE"] = "fast"
            self.assertEqual(mp._video_fps(), 15)
            self.assertEqual(mp._video_crf(), 22)
            os.environ["QQM_VIDEO_SCALE"] = "0.7"
            self.assertEqual(mp._video_scale(), 0.7)
            os.environ["QQM_VIDEO_SCALE"] = "2"
            self.assertEqual(mp._video_scale(), 1.0, 'out-of-range scale falls back to 1')
            os.environ["QQM_VIDEO_BG_DRIFT"] = "0"
            self.assertTrue(mp._video_bg_static())
            os.environ.pop("QQM_VIDEO_BG_DRIFT", None)
            self.assertFalse(mp._video_bg_static())
            ad = mp._detect_android()
            self.assertIsInstance(ad[0], bool)
            self.assertIsInstance(ad[1], str)
            self.assertEqual(mp._probe_optimal_scale(None, {}, None, {}, 1, "", {}, 0.7, auto=False)["scale"], 0.7)
            self.assertEqual(mp._video_scale(), 1.0, "clarity-first full resolution by default")
            self.assertEqual(mp._env_int("QQM_VIDEO_ANALYSIS_WAIT_MS", 12000, 500, 60000), 12000)
            self.assertIn("QQM_VIDEO_ANALYSIS_WAIT_MS", src)
            self.assertIn('"max_workers": 2', src)
            self.assertIn("3600 * (22 /", src)
            os.environ["QQM_VIDEO_FPS"] = "18"
            self.assertEqual(mp._video_fps(), 18)
        finally:
            os.environ.pop("QQM_VIDEO_SCALE", None)
            os.environ.pop("QQM_VIDEO_FPS", None)
            if old is None:
                os.environ.pop("QQM_VIDEO_PROFILE", None)
            else:
                os.environ["QQM_VIDEO_PROFILE"] = old

class MobileCpuAffinityTests(unittest.TestCase):
    def test_big_core_selection_uses_capacity_not_hardcoded_ids(self):
        import astrbot_plugin_qqmusic.motion_photo as mp

        ids = list(range(8))
        sd855 = {0: 248, 1: 248, 2: 248, 3: 248, 4: 700, 5: 700, 6: 700, 7: 1024}
        self.assertEqual(mp._format_cpu_list([4, 5, 6, 7]), "4-7")
        self.assertEqual(mp._format_cpu_list([0, 2, 3, 7]), "0,2-3,7")
        self.assertEqual(mp._format_cpu_list(mp._select_big_cores(ids, sd855)), "4-7")
        self.assertEqual(mp._select_big_cores(ids, {i: 1024 for i in ids}), [])
        self.assertEqual(mp._select_big_cores(ids, {**{i: 100 for i in ids}, 7: 1024}), [])
        self.assertEqual(mp._mobile_worker_cap(4), 2)
        self.assertEqual(mp._mobile_worker_cap(8), 4)
        self.assertEqual(mp._mobile_worker_cap(0), 1)
        self.assertEqual(mp._resolve_cpu_budget(8, 1), {"cores": 8, "reserve": 1, "usable": 7})
        self.assertEqual(mp._resolve_cpu_budget(2, 1), {"cores": 2, "reserve": 0, "usable": 2})
        self.assertEqual(mp._select_render_cores(ids, sd855, 7), [0, 1, 2, 4, 5, 6, 7])
        self.assertEqual(mp._select_render_cores(ids, sd855, 4), [4, 5, 6, 7])

class ExternalLyricTests(unittest.TestCase):
    def test_qq_tags_offset_and_plain_translation(self):
        from pathlib import Path
        import astrbot_plugin_qqmusic.lyric_layout as ll
        import astrbot_plugin_qqmusic.lyric_sources as ls
        import astrbot_plugin_qqmusic.qrc as q

        dirty = "[QQ：网易云]\n[qq:]\n[offset:1500]\n[00:01.00]Hello world\n[00:03.00]Second line"
        recs = ll.lyric_records(dirty)
        self.assertEqual(len(recs), 2)
        self.assertEqual(recs[0]["time"], 2.5)
        self.assertEqual(ls.parse_word_level_lyric(dirty)["rows"][0]["time"], 2.5)
        trans = q.parse_trans_lrc_plain("[by:译者]\n[00:02.50]你好世界")
        self.assertEqual(len(trans), 1)
        pages = list(ll.player_pages({"songName": "Test", "duration": "3:00"}, dirty))
        ll.attach_translations(pages, trans)
        rows = [r for page in pages for col in (page.get("columns") or [page.get("left") or []]) for r in (col or [])]
        self.assertTrue(any(r.get("trans") == "你好世界" for r in rows))
        yrc = ls.parse_word_level_lyric("[00:05.00]hello(0,200)world(250,300)")
        self.assertEqual(yrc["source"], "yrc")
        self.assertTrue(yrc["enhanced"])
        cascade = "[00:01.00]If I can\n[00:01.40]If I can give them all the execution\n[00:03.00]Then I can\n[00:03.40]Then I can be your only execution"
        cp = list(ll.player_pages({"songName": "T", "duration": "0:10"}, cascade))
        ll.attach_translations(cp, [
            {"time": 1.4, "text": "如果我能给他们所有执行"},
            {"time": 3.4, "text": "那么我就能成为你唯一的指令"},
        ])
        crows = [r for page in cp for col in (page.get("columns") or []) for r in col]
        self.assertNotIn("trans", crows[0])
        self.assertEqual(crows[1].get("trans"), "如果我能给他们所有执行")
        self.assertNotIn("trans", crows[2])
        self.assertEqual(crows[3].get("trans"), "那么我就能成为你唯一的指令")

class ListCardUrlSanitizeTests(unittest.TestCase):
    def test_url_song_name_is_not_printed(self):
        import astrbot_plugin_qqmusic.cards as c

        self.assertEqual(c._clean_song_text("https://g.xxx/c0?m=1"), "")
        self.assertEqual(c._clean_song_text("https://img.xxx/a.jpg", "未知歌手"), "未知歌手")
        self.assertEqual(c._clean_song_text("茶花开了", "未知歌曲"), "茶花开了")

class BalancedChunkPlanTests(unittest.TestCase):
    def test_segments_equal_worker_count_and_cover_all_frames(self):
        import astrbot_plugin_qqmusic.motion_photo as mp

        for segments in (2, 3, 7, 10, 11, 12):
            chunks = mp._plan_balanced_chunks(4300, segments)
            self.assertEqual(len(chunks), segments, "one segment per worker")
            self.assertEqual(chunks[0][0], 0)
            self.assertEqual(chunks[-1][1], 4300)
            lengths = [b - a for a, b in chunks]
            self.assertLessEqual(max(lengths) - min(lengths), 1, "balanced lengths")
            for (a0, b0), (a1, _) in zip(chunks, chunks[1:]):
                self.assertEqual(b0, a1, "contiguous")
        self.assertEqual(mp._plan_balanced_chunks(100, 999), [(i, i + 1) for i in range(100)])
        self.assertEqual(mp._plan_balanced_chunks(10, 1), [(0, 10)])
