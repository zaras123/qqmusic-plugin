import unittest
from pathlib import Path
from types import SimpleNamespace

from tests import fixtures as f
from nonebot_plugin_qqmusic import render
from nonebot_plugin_qqmusic.motion_photo import build_lyric_timeline

FakeEvent, main = f.FakeEvent, f.main


class CardVideoModelTests(unittest.TestCase):
    def test_video_mode_only_for_animated_cards(self):
        # 只有歌词播放器卡可以出视频；详情/列表/解析/帮助一律静态图（video 档也不生成视频）
        for mode in ("video", "mp4", "VIDEO", "motion", "live", True):
            self.assertTrue(render.video_enabled("qqmusic-player", {"cardOutputMode": mode}), mode)
            self.assertFalse(render.video_enabled("list", {"cardOutputMode": mode}), mode)
            self.assertFalse(render.video_enabled("qqmusic-list", {"cardOutputMode": mode}), mode)
            self.assertFalse(render.video_enabled("qqmusic-detail", {"cardOutputMode": mode}), mode)
            self.assertFalse(render.video_enabled("qqmusic-parse", {"cardOutputMode": mode}), mode)
        for kind in ("qqmusic-detail", "qqmusic-player"):
            self.assertFalse(render.video_enabled(kind, {"cardOutputMode": "static"}))
            self.assertFalse(render.video_enabled(kind, {"cardOutputMode": False}))
            self.assertFalse(render.video_enabled(kind, {"cardOutputMode": "video", "renderEngine": "pillow"}))
        self.assertFalse(render.video_enabled("help", {"cardOutputMode": "video"}))
        self.assertEqual(render.card_video_mode("qqmusic-player", {"cardOutputMode": "video"}), "video")

    def test_card_output_labels_and_legacy_motion(self):
        self.assertEqual(f.features.card_output_setting("motion"), "video")
        self.assertEqual(f.features.card_output_setting("live"), "video")
        self.assertEqual(f.features.card_output_setting("实况"), "video")
        self.assertEqual(f.features.card_output_setting(True), "video")
        self.assertEqual(f.features.card_output_setting("mp4"), "video")
        self.assertIs(f.features.card_output_setting("static"), False)
        self.assertIs(f.features.card_output_setting(False), False)
        self.assertEqual(f.features.card_output_label("motion"), "MP4 视频")
        self.assertEqual(f.features.card_output_label(None), "静态图")

    def test_lyric_timeline_clamps_and_keeps_column_order(self):
        data = {
            "interval": 180,
            "pageStart": 10,
            "pageEnd": 60,
            "columns": [
                [{"text": "第一句", "time": 10}, {"text": "第二句", "time": 25}],
                [{"text": "第三句", "time": 40}],
            ],
        }
        timeline = build_lyric_timeline(data)
        self.assertEqual([line["text"] for line in timeline["lines"]], ["第一句", "第二句", "第三句"])
        self.assertEqual([line["time"] for line in timeline["lines"]], [10.0, 25.0, 40.0])
        # 1:1 实时播放：整页时间跨度（最长 600 秒），超出部分按真实秒数推进
        self.assertEqual((timeline["start"], timeline["end"], timeline["total"]), (10.0, 60.0, 180.0))
        self.assertEqual(timeline["duration"], 50.0)
        self.assertEqual(timeline["frames"], 1000)

        capped = build_lyric_timeline({"interval": 1200, "pageStart": 0, "pageEnd": 1200, "columns": [[{"text": "一句", "time": 0}]]})
        self.assertEqual((capped["end"], capped["duration"], capped["frames"]), (600.0, 600.0, 12000))

        short = build_lyric_timeline({"interval": 20, "pageStart": 5, "pageEnd": 7, "columns": [[{"text": "一句", "time": 5}]]})
        self.assertEqual((short["duration"], short["frames"]), (3.0, 60))

    def test_player_pages_expose_video_bounds(self):
        from nonebot_plugin_qqmusic.lyric_layout import player_pages
        pages = list(player_pages(
            {"songName": "晴天", "interval": 180, "duration": "3:00"},
            "[00:10.00]第一句\n[00:20.00]第二句\n[02:50.00]最后一句",
        ))
        self.assertEqual(len(pages), 1)
        page = pages[0]
        self.assertEqual((page["pageStart"], page["pageEnd"], page["interval"]), (10, 180, 180))
        timeline = build_lyric_timeline(page)
        self.assertEqual((timeline["start"], timeline["end"]), (10.0, 180.0))
        self.assertEqual(timeline["lines"][-1]["text"], "最后一句")

    def test_lyric_timeline_handles_untimed_and_left_right_payload(self):
        timeline = build_lyric_timeline({
            "duration": "0:30",
            "left": [{"text": "左一"}],
            "right": [{"text": "右一"}],
        })
        self.assertEqual([line["text"] for line in timeline["lines"]], ["左一", "右一"])
        self.assertEqual([line["time"] for line in timeline["lines"]], [None, None])
        self.assertEqual((timeline["start"], timeline["end"], timeline["total"]), (0.0, 30.0, 30.0))
        self.assertEqual(timeline["duration"], 30.0)
        fallback = build_lyric_timeline({"left": [{"text": "暂无可用歌词"}]})
        self.assertEqual((fallback["start"], fallback["end"], fallback["duration"]), (0.0, 3.0, 3.0))

    def test_lyric_timeline_passes_audio_analysis_fields(self):
        timeline = build_lyric_timeline({
            "interval": 180, "pageStart": 10, "pageEnd": 60,
            "videoStart": 12.0,
            "videoMood": {"key": "happy", "chips": [{"key": "happy"}]},
            "videoWords": [{"text": "第一句", "time": 12, "chars": [{"text": "第", "time": 12}]}],
            "videoChorus": [{"start": 48, "end": 62, "peak": 55, "strength": 0.48}],
            "columns": [[{"text": "第一句", "time": 12}]],
        })
        self.assertEqual(timeline["start"], 12.0)
        self.assertEqual(timeline["end"], 60.0)
        self.assertEqual(timeline["mood"]["key"], "happy")
        self.assertEqual(timeline["words"][0]["chars"][0]["text"], "第")
        self.assertEqual(timeline["chorus"][0]["start"], 48)

    def test_qrc_parse_and_translation(self):
        import base64
        from nonebot_plugin_qqmusic.qrc import parse_qrc, parse_trans_lrc

        raw = (
            '<QrcInfos><LyricInfo LyricContent="'
            '[0,1500]晴(0,160)天(160,160) - (320,160)周(480,160)杰(640,160)伦(800,160)\n'
            '[1500,2000]故(1500,200)事(1700,200)的(1900,200)小(2100,200)黄(2300,200)花(2500,200)'
            '"/></QrcInfos>'
        )
        parsed = parse_qrc(raw)
        self.assertTrue(parsed["enhanced"])
        self.assertEqual([row["text"] for row in parsed["rows"]], ["晴天 - 周杰伦", "故事的小黄花"])
        self.assertEqual(parsed["rows"][1]["chars"][0]["time"], 1.5)
        self.assertAlmostEqual(parsed["rows"][1]["chars"][0]["end"], 1.7)

        lrc = base64.b64encode("[00:01.50]Story of little yellow flower\n[00:03.00]//".encode()).decode()
        rows = parse_trans_lrc(lrc)
        self.assertEqual(rows, [{"time": 1.5, "text": "Story of little yellow flower"}])
        self.assertIsNone(parse_trans_lrc("not base64 lrc"))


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


class CardOutputSettingTests(f.ServiceTests):
    async def test_appearance_commands_switch_modes(self):
        for text, expected, label in [
            ("卡片 静态", False, "静态图"),
            ("卡片模式 视频", "video", "MP4 视频"),
            ("卡片输出 MP4", "video", "MP4 视频"),
            ("输出 视频", "video", "MP4 视频"),
            ("界面 静态", False, "静态图"),
            ("界面 视频", "video", "MP4 视频"),
            ("界面 卡片 mp4", "video", "MP4 视频"),
            ("主题 视频", "video", "MP4 视频"),
        ]:
            self.config["cardOutputMode"] = "invalid-initial"
            event = f.FakeEvent("x", admin=True)
            await self.star._appearance(event, text)
            self.assertEqual(self.config["cardOutputMode"], expected, (text, event.text))
            self.assertIn(label, event.text)
            self.assertIn("已保存", event.text)
            self.assertTrue(f.features.EXTRA_RE.fullmatch("#qqm" + text), text)

    async def test_permission_summary_persistence_and_invalid(self):
        self.config["cardOutputMode"] = False
        denied = f.FakeEvent("#qqm界面 视频", admin=False)
        await self.star._appearance(denied, "界面 视频")
        self.assertIn("仅 NoneBot 管理员", denied.text)
        self.assertFalse(self.config["cardOutputMode"])

        summary = f.FakeEvent("#qqm界面")
        await self.star._appearance(summary, "界面")
        self.assertIn("卡片输出：静态图", summary.text)
        self.assertIn("#qqm界面 静态 / 视频", summary.text)
        self.assertNotIn("实况", summary.text)

        card_summary = f.FakeEvent("#qqm卡片")
        await self.star._appearance(card_summary, "卡片")
        self.assertIn("当前：静态图", card_summary.text)

        removed = f.FakeEvent("#qqm卡片 实况", admin=True)
        await self.star._appearance(removed, "卡片 实况")
        self.assertIn("未知卡片输出方式", removed.text)
        self.assertFalse(self.config["cardOutputMode"])

        event = f.FakeEvent("#qqm界面 视频", admin=True)
        await self.star._appearance(event, "界面 视频")
        self.assertEqual(self.config["cardOutputMode"], "video")
        reloaded = f.Settings(f.Config(qqmusic_data_dir=Path(self.tmp.name)))
        self.assertEqual(reloaded["cardOutputMode"], "video")

        invalid = f.FakeEvent("#qqm卡片 gif", admin=True)
        await self.star._appearance(invalid, "卡片 gif")
        self.assertIn("未知卡片输出方式", invalid.text)
        self.assertEqual(self.config["cardOutputMode"], "video")

class FastVideoNoGhostTests(unittest.TestCase):
    def test_prebake_and_filter_avoid_lyric_ghost_and_geq(self):
        import os
        from pathlib import Path
        from nonebot_plugin_qqmusic import motion_photo as mp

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
        import nonebot_plugin_qqmusic.motion_photo as mp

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
        import nonebot_plugin_qqmusic.lyric_layout as ll
        import nonebot_plugin_qqmusic.lyric_sources as ls
        import nonebot_plugin_qqmusic.qrc as q

        dirty = "[QQ：网易云]\n[qq:]\n[offset:1500]\n[00:01.00]Hello world\n[00:03.00]Second line"
        recs = ll.lyric_records(dirty)
        self.assertEqual(len(recs), 2)
        self.assertEqual(recs[0]["time"], 2.5)
        self.assertEqual(ls.parse_word_level_lyric(dirty)["rows"][0]["time"], 2.5)
        trans = q.parse_trans_lrc_plain("[by:译者]\n[00:02.50]你好世界")
        self.assertEqual(len(trans), 1)
        pages = list(ll.player_pages({"songName": "Test", "duration": "3:00"}, dirty))
        rows = [r for page in pages for col in (page.get("columns") or [page.get("left") or []]) for r in (col or [])]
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
        import nonebot_plugin_qqmusic.cards as c

        self.assertEqual(c._clean_song_text("https://g.xxx/c0?m=1"), "")
        self.assertEqual(c._clean_song_text("https://img.xxx/a.jpg", "未知歌手"), "未知歌手")
        self.assertEqual(c._clean_song_text("茶花开了", "未知歌曲"), "茶花开了")

class BalancedChunkPlanTests(unittest.TestCase):
    def test_segments_equal_worker_count_and_cover_all_frames(self):
        import nonebot_plugin_qqmusic.motion_photo as mp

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
