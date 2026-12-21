"""Offline playback delivery checks using the existing HTTP and event fixtures."""
import unittest
from unittest.mock import AsyncMock

import test_astrbot as fixture


class PaginationTests(unittest.TestCase):
    def test_entire_lyrics_across_pages(self):
        lines = ["作词：南岸", "[Verse]"] + [f"第{i}句" for i in range(240)] + ["长" * 725 + "尾句"]
        pages = list(fixture.main.player_pages({}, "\n".join(lines)))
        self.assertGreater(len(pages), 1)
        self.assertTrue(pages[0]["left"][0]["credit"])
        rows = [row["text"] for page in pages for row in page["left"] + page["right"]]
        self.assertEqual(rows[:-3], lines[:-1])
        self.assertEqual("".join(rows[-3:]), lines[-1])
        self.assertEqual(rows, [line for page in pages for line in page["lines"]])

    def test_repeated_timestamps_and_untimed_sections(self):
        page = next(fixture.main.player_pages({}, "[00:14.1][00:01.0]回来\n[00:07.2]出发"))
        self.assertEqual(page["lines"], ["回来", "出发", "回来"])
        self.assertEqual(page["left"][0]["mark"], "0:01")
        self.assertEqual(next(fixture.main.player_pages({}, "无时间戳"))["left"][0]["mark"], "")


class PlayerTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = fixture.AstrBotTests.asyncSetUp
    api = fixture.AstrBotTests.api

    async def test_player_follows_audio_without_blocking_delivery(self):
        await self.star.pick_song(fixture.FakeEvent("#qqm点歌 星光"))
        self.config["renderListCard"] = True
        rendered = []

        async def render(event, data, template):
            rendered.append((template, data))
            return str(fixture.ROOT / "logo.png")

        self.star._render_card = render
        for mode in ("pick", "direct", "resolve", "disabled", "failure"):
            rendered.clear()
            self.config["renderPlayerCard"] = mode != "disabled"
            event = fixture.FakeEvent("#qqm听1")
            if mode == "direct":
                event.message_str = "#qqm播放 星光"
                await self.star.play_direct(event)
            elif mode == "resolve":
                self.star._ids_to_song = AsyncMock(return_value={
                    "songmid": "testMID001", "songName": "星光", "interval": 180,
                })
                await self.star._handle_resolve(event, "https://y.qq.com/n/ryqq/songDetail/testMID001", self.config)
            else:
                if mode == "failure":
                    self.star._api.lyric = AsyncMock(side_effect=TimeoutError())
                await self.star.choose_song(event)
            kinds = [type(part) for msg in event.sent for part in msg.chain]
            self.assertIn(fixture.C.Record, kinds, mode)
            expected = ["qqmusic-detail"] + ([] if mode == "disabled" else ["qqmusic-player"])
            self.assertEqual([name for name, _ in rendered], expected, mode)
            self.assertEqual(kinds[:kinds.index(fixture.C.Record)].count(fixture.C.Image), 1, mode)
            self.assertEqual(kinds.count(fixture.C.Image), len(expected), mode)
            if mode != "disabled":
                self.assertIs(kinds[-1], fixture.C.Image)
            if mode != "disabled":
                self.assertEqual(rendered[1][1]["lines"], ["暂无可用歌词" if mode == "failure" else "测试歌词"])
