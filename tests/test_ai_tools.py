"""AI tools use the actual SDK and local HTTP fixture, never a live account."""

import json
import math
import time
import unittest
from unittest.mock import AsyncMock, patch

from tests import test_astrbot as fixture

FakeEvent, C, main, features = (
    fixture.FakeEvent,
    fixture.C,
    fixture.main,
    fixture.features,
)
from astrbot.core.star.register.star_handler import llm_tools


class AIToolTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = fixture.AstrBotTests.asyncSetUp
    api = fixture.AstrBotTests.api

    async def test_tools_registered_with_sdk_schema(self):
        for name, params in {
            "qqmusic_capabilities": set(),
            "qqmusic_search": {"keyword", "source", "limit"},
            "qqmusic_play": {"keyword", "source", "search_id", "index"},
            "qqmusic_action": {"action", "argument"},
        }.items():
            tool = llm_tools.get_func(name)
            self.assertIsNotNone(tool, name)
            self.assertEqual(set(tool.parameters["properties"]), params)
            self.assertEqual(tool.handler.__module__, main.__name__)

    async def search(self, event=None, **kwargs):
        return json.loads(
            await self.star.ai_search(event or FakeEvent(), "测试曲", **kwargs)
        )

    async def test_search_returns_safe_metadata_and_own_reference(self):
        self.config["apiToken"] = "private-fixture-token"
        ev = FakeEvent("自然语言", sender="alice")
        result = await self.search(ev)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["songs"][0]["title"], "测试曲")
        self.assertEqual(result["songs"][0]["index"], 1)
        self.assertTrue(result["search_id"])
        self.assertNotIn("private-fixture-token", json.dumps(result))
        self.assertNotIn("raw", result["songs"][0])
        self.assertEqual(self.calls[-1][3], self.star._user_key(ev))
        self.assertEqual(ev.message_str, "自然语言")
        self.assertFalse(ev.stopped)

    async def test_disabled_switches_stop_before_network(self):
        for key in ("enable", "aiEnable", "enableSongRequest"):
            with self.subTest(key=key):
                self.config[key] = False
                result = await self.search()
                self.assertFalse(result["ok"])
                self.config[key] = True
        self.assertFalse(self.calls)

    async def test_invalid_numbers_and_unknown_source_rejected(self):
        for limit in (True, 1.5, math.nan, math.inf, 0, 21):
            self.assertFalse((await self.search(limit=limit))["ok"], limit)
        self.assertFalse((await self.search(source="http://localhost/private"))["ok"])
        self.assertFalse(self.calls)

    async def test_enabled_provider_and_user_identity_reused(self):
        self.config.update(unlockV2=True, enabledSources=["netease"])
        result = await self.search(source="网易云")
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["songs"][0]["source"], "netease")
        self.assertEqual(self.calls[-1][2]["source"], "netease")

    async def test_local_search_requires_token_and_enabled_switch(self):
        self.config.update(apiToken="", localLibrary=True)
        self.assertEqual((await self.search(source="local"))["code"], "TOKEN_REQUIRED")
        self.config.update(apiToken="fixture", localLibrary=False)
        self.assertFalse((await self.search(source="local"))["ok"])
        self.assertFalse(self.calls)

    async def test_local_search_preserves_library_channel(self):
        self.config["apiToken"] = "fixture"
        with patch.object(
            main.qqapi,
            "request",
            new=AsyncMock(
                return_value={
                    "data": {
                        "items": [
                            {
                                "id": "lib_ai",
                                "songmid": "testMID001",
                                "title": "本地测试",
                                "artist": "歌手",
                                "quality": "flac",
                            },
                            {"id": "missing", "title": "缺失", "filePresent": False},
                        ]
                    }
                }
            ),
        ):
            result = await self.search(source="local")
        self.assertTrue(result["ok"], result)
        self.assertEqual(len(result["songs"]), 1)
        self.assertTrue(result["songs"][0]["local"])
        with patch.object(
            self.star, "_resolve_play", new=AsyncMock(return_value={"url": ""})
        ) as resolve:
            played = json.loads(
                await self.star.ai_play(FakeEvent(), search_id=result["search_id"])
            )
        self.assertFalse(played["ok"])
        self.assertEqual(resolve.call_args.args[0]["libraryId"], "lib_ai")

    async def test_reference_cannot_cross_user_group_or_adapter(self):
        result = await self.search(FakeEvent(sender="alice"))
        for ev in (
            FakeEvent(sender="bob"),
            FakeEvent(sender="alice", group="other"),
            FakeEvent(sender="alice", platform="telegram"),
        ):
            response = json.loads(
                await self.star.ai_play(ev, search_id=result["search_id"])
            )
            self.assertFalse(response["ok"], response)
        self.assertFalse(any(p == "/song/url" for _, p, _, _ in self.calls))

    async def test_expired_reference_and_out_of_range_index(self):
        result = await self.search()
        for index in (0, 2, True, 1.2):
            self.assertFalse(
                json.loads(
                    await self.star.ai_play(
                        FakeEvent(), search_id=result["search_id"], index=index
                    )
                )["ok"]
            )
        with patch("time.monotonic", return_value=time.monotonic() + 700):
            self.assertFalse(
                json.loads(
                    await self.star.ai_play(FakeEvent(), search_id=result["search_id"])
                )["ok"]
            )

    async def test_play_sends_voice_and_file_in_original_chat(self):
        ev = FakeEvent("帮我放歌")
        result = json.loads(await self.star.ai_play(ev, keyword="测试曲"))
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["status"], "sent")
        components = [c for msg in ev.sent for c in msg.chain]
        self.assertTrue(any(isinstance(c, C.Record) for c in components))
        self.assertTrue(any(isinstance(c, C.File) for c in components))
        self.assertFalse(ev.stopped)
        self.assertEqual(ev.message_str, "帮我放歌")
        self.assertNotIn(self.base, json.dumps(result))

    async def test_failed_delivery_not_reported_successful(self):
        with patch.object(
            main.qqapi, "song_url_best", new=AsyncMock(return_value={"url": ""})
        ):
            result = json.loads(await self.star.ai_play(FakeEvent(), keyword="测试曲"))
        self.assertFalse(result["ok"])
        with patch.object(
            features.api,
            "song_url_best",
            new=AsyncMock(side_effect=RuntimeError("secret")),
        ):
            result = json.loads(await self.star.ai_play(FakeEvent(), keyword="测试曲"))
        self.assertFalse(result["ok"])
        self.assertNotIn("secret", json.dumps(result))

    async def test_lyric_query_returns_text_without_stopping_agent(self):
        ev = FakeEvent("歌词是什么")
        result = json.loads(await self.star.ai_action(ev, "lyrics", "晴天"))
        self.assertIn("测试歌词", result["text"])
        self.assertFalse(ev.stopped)
        self.assertEqual(ev.message_str, "歌词是什么")

    async def test_action_cannot_read_another_users_group_selection(self):
        await self.star.pick_song(FakeEvent("#qqm点歌 其他人的歌", sender="alice"))
        result = json.loads(
            await self.star.ai_action(FakeEvent(sender="bob"), "lyrics", "1")
        )
        self.assertFalse(any(p == "/lyric" for _, p, _, _ in self.calls))
        self.assertNotIn("测试歌词", result.get("text", ""))

    async def test_dangerous_actions_not_exposed_even_to_admin(self):
        for action, argument in (
            ("set_api", "http://localhost"),
            ("login", ""),
            ("歌单删除", "1 确认"),
            ("tickets", "同步 北京"),
            ("schedule", "20:00 歌"),
        ):
            result = json.loads(
                await self.star.ai_action(FakeEvent(admin=True), action, argument)
            )
            self.assertFalse(result["ok"], (action, result))
        self.assertFalse(self.calls)

    async def test_ticket_information_uses_existing_api(self):
        ev = FakeEvent()
        result = json.loads(await self.star.ai_action(ev, "tickets", "城市=北京"))
        self.assertIn("测试演出", result["text"])
        self.assertFalse(ev.stopped)
        self.assertEqual(self.calls[-1][1], "/ticket/archive")

    async def test_capabilities_and_failures_do_not_expose_secrets(self):
        self.config.update(
            apiToken="super-secret", apiBase=self.base, cookie="hidden-cookie"
        )
        result = await self.star.ai_capabilities(FakeEvent())
        self.assertNotIn("super-secret", result)
        self.assertNotIn(self.base, result)
        with patch.object(
            self.star,
            "_search",
            new=AsyncMock(side_effect=RuntimeError(self.base + "?token=super-secret")),
        ):
            result = await self.star.ai_search(FakeEvent(), "测试")
        self.assertNotIn("super-secret", result)
        self.assertNotIn(self.base, result)
        self.assertFalse(json.loads(result)["ok"])

    async def test_card_text_is_available_to_ai_with_html_rendering(self):
        self.config["renderListCard"] = True
        self.star._render_card = AsyncMock(return_value=__file__)
        result = json.loads(
            await self.star.ai_action(FakeEvent(), "tickets", "城市=北京")
        )
        self.assertIn("测试演出", result["text"])

    async def test_no_stale_list_reference_when_artist_search_returns_empty(self):
        await self.search()
        with patch.object(main.qqapi, "search_singers", new=AsyncMock(return_value=[])):
            result = json.loads(
                await self.star.ai_action(FakeEvent(), "artist", "不存在")
            )
        self.assertIn("没有找到相关歌手", result["text"])
        self.assertNotIn("search_id", result)

    async def test_ai_media_switch_still_allows_queries(self):
        self.config["aiAllowPlay"] = False
        self.assertTrue((await self.search())["ok"])
        count = len(self.calls)
        self.assertEqual(
            json.loads(await self.star.ai_play(FakeEvent(), keyword="测试"))["code"],
            "PLAY_DISABLED",
        )
        self.assertEqual(
            json.loads(await self.star.ai_action(FakeEvent(), "mv_play", "1"))["code"],
            "PLAY_DISABLED",
        )
        self.assertEqual(len(self.calls), count)

    async def test_channel_switch_is_checked_again_after_search(self):
        self.config.update(unlockV2=True, enabledSources=["netease"])
        result = await self.search(source="netease")
        self.config["enabledSources"] = []
        response = json.loads(
            await self.star.ai_play(FakeEvent(), search_id=result["search_id"])
        )
        self.assertEqual(response["code"], "SOURCE_DISABLED")

    async def test_audio_disabled_does_not_claim_card_is_audio(self):
        self.config.update(sendVocal=False, uploadFile=False)
        response = json.loads(await self.star.ai_play(FakeEvent(), keyword="测试"))
        self.assertFalse(response["ok"])
        self.assertEqual(response["status"], "failed")

    async def test_timeout_response_does_not_claim_sent(self):
        with patch.object(
            self.star, "_search", new=AsyncMock(side_effect=TimeoutError)
        ):
            response = await self.search()
        self.assertEqual(response["code"], "TIMEOUT")
        self.assertFalse(response["ok"])

    async def test_query_text_redacted_before_chat_and_model(self):
        self.config["apiToken"] = "fixture-private-token"
        ev = FakeEvent()
        result = json.loads(
            await self.star.ai_action(ev, "lyrics", "fixture-private-token")
        )
        self.assertNotIn("fixture-private-token", result["text"])
        self.assertNotIn("fixture-private-token", ev.text)

    async def test_cache_is_bounded_and_distinguishes_searches(self):
        self.star._ai.MAX_SEARCHES = 2
        keys = [(await self.search())["search_id"] for _ in range(3)]
        self.assertEqual(len(set(keys)), 3)
        self.assertEqual(len(self.star._ai.searches), 2)
        self.assertNotIn(keys[0], self.star._ai.searches)

    async def test_schema_exports_for_framework_providers(self):
        from astrbot.api import ToolSet

        names = {
            "qqmusic_capabilities",
            "qqmusic_search",
            "qqmusic_play",
            "qqmusic_action",
        }
        tools = ToolSet([llm_tools.get_func(name) for name in sorted(names)])
        self.assertEqual({x["function"]["name"] for x in tools.openai_schema()}, names)
        self.assertEqual({x["name"] for x in tools.anthropic_schema()}, names)
        self.assertTrue(tools.google_schema())


if __name__ == "__main__":
    unittest.main()
