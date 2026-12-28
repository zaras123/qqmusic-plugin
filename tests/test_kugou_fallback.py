"""酷狗满页补曲 + 取链失败真实原因透传与同名跨源补播回归。"""
from __future__ import annotations

from unittest.mock import AsyncMock, patch

from tests import test_astrbot as f
main = f.main


class KugouFallbackTests(f.AstrBotTests):
    async def test_primary_full_page_still_appends_supplement(self):
        self.config.update(primaryProvider="kugou", enabledSources=["netease", "kuwo"], extraSources=True)
        primary = [{"songmid": f"ku_{i:032x}", "songName": f"酷狗{i}", "source": "kugou"} for i in range(10)]
        extra = [{"songmid": "ne_1", "songName": "同名补曲", "source": "netease"}]
        search = AsyncMock(side_effect=[primary, extra])
        with patch.object(main.qqapi, "search_songs", search):
            rows = await self.star._search(f.FakeEvent("#qqm点歌 晴天"), "晴天", size=10, fill=True)
        self.assertEqual(len(rows), 11)
        self.assertTrue(rows[-1]["supplement"])
        self.assertEqual(rows[-1]["songmid"], "ne_1")

    async def test_failed_url_shows_real_reason_and_switches_to_same_name(self):
        self.config.update(primaryProvider="kugou", enabledSources=["netease"], extraSources=True)
        song = {"songmid": "ku_" + "0" * 32, "songName": "晴天", "singerName": "周杰伦", "source": "kugou"}
        alt = {"songmid": "ne_2026", "songName": "晴天", "singerName": "周杰伦", "source": "netease"}
        detail_err = Exception("酷狗取链接口返回错误码 35104（Hash not found）")
        resolve = AsyncMock(side_effect=[{"url": "", "error": str(detail_err)}, {"url": self.base + "/audio", "quality": "128"}])
        with patch.object(self.star, "_resolve_play", resolve), \
             patch.object(main.qqapi, "search_local_library", AsyncMock(return_value=[])), \
             patch.object(main.qqapi, "search_songs", AsyncMock(return_value=[alt])):
            fb = await self.star._resolve_play_with_fallback(song, self.config, "u")
        self.assertTrue(fb["switched"])
        self.assertEqual(fb["song"]["songmid"], "ne_2026")
        self.assertEqual(fb["fromLabel"], "酷狗音乐")
        self.assertEqual(fb["toLabel"], "网易云音乐")
        self.assertEqual(self.star._play_fail_text({"error": str(detail_err)}),
                         "未取得播放链接，无法发送语音和文件。\n原因：酷狗取链接口返回错误码 35104（Hash not found）")

    async def test_failed_url_without_match_keeps_original_error(self):
        self.config.update(primaryProvider="kugou", enabledSources=["netease"], extraSources=True)
        song = {"songmid": "ku_" + "0" * 32, "songName": "冷门歌曲", "singerName": "无名", "source": "kugou"}
        with patch.object(self.star, "_resolve_play", AsyncMock(return_value={"url": "", "error": "上游：Hash not found"})), \
             patch.object(main.qqapi, "search_local_library", AsyncMock(return_value=[])), \
             patch.object(main.qqapi, "search_songs", AsyncMock(return_value=[])):
            fb = await self.star._resolve_play_with_fallback(song, self.config, "u")
        self.assertFalse(fb["switched"])
        self.assertEqual(fb["song"]["songmid"], song["songmid"])
        self.assertIn("Hash not found", self.star._play_fail_text(fb["play"]))
