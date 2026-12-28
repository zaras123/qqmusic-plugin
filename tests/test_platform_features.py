"""Provider browsing contracts, source isolation and MV routing using local fixtures."""
import importlib
import unittest
from unittest.mock import AsyncMock, patch
from aiohttp import web
from tests import test_astrbot as f

features = importlib.import_module(f"{f.NAME}.provider_features")


class PlatformFeaturesTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = f.AstrBotTests.asyncSetUp

    async def api(self, req):
        if req.path == "/music-platform":
            self.feature_calls = getattr(self, "feature_calls", []) + [dict(req.query)]
            source, action = req.query["source"], req.query["action"]
            if action == "mv":
                data = {"source":source,"kind":"videos","items":[{"id":"123","name":"fixture MV"}]}
            elif action == "mv_url":
                data = {"source":source,"url":self.config["apiBase"] + "/fixture.mp4"}
            elif action in {"new", "daily", "playlist", "album", "artist"}:
                mid = "ne_123" if source == "netease" else "ku_" + "A"*32
                data = {"source":source,"kind":"songs","songs":[{"songmid":mid,"songName":"fixture song","source":source,"songid":"123"}]}
            else:
                data = {"source":source,"kind":"playlist","items":[{"id":"123","name":"fixture list"}]}
            return web.json_response({"result":100,"data":data})
        if req.path == "/music-platform/bilibili-mv":
            self.video_reference = req.query["id"]
            return web.json_response({"result":100,"data":{"source":"bilibili","url":self.config["apiBase"]+"/fixture.mp4"}})
        return await f.AstrBotTests.api(self, req)

    def enable(self):
        self.config.update(unlockV2=True, enabledSources=["netease","kugou","bilibili"])

    async def test_switch_routes_bare_account_commands_and_preserves_explicit_source(self):
        self.enable()
        for source in ["netease", "kugou"]:
            await self.star.primary_provider_command(f.FakeEvent("#qqm源 " + source, admin=True))
            with patch.object(self.star, "_provider_credentials", AsyncMock()) as account:
                event = f.FakeEvent("#qqm登录", group="", admin=True)
                await self.star.platform_features(event)
                account.assert_awaited_once_with(event, source, "登录", "")
                self.assertTrue(event.stopped)
            with patch.object(self.star, "_platform_command", AsyncMock()) as status:
                event = f.FakeEvent("#qqm状态")
                await self.star.platform_features(event)
                status.assert_awaited_once_with(event, source + "状态")
        with patch.object(self.star, "_provider_credentials", AsyncMock()) as account:
            event = f.FakeEvent("#qqm网易登录", group="", admin=True)
            await self.star.platform_features(event)
            account.assert_awaited_once_with(event, "netease", "登录", "")

    async def test_default_account_commands_keep_permissions_and_never_refresh_qq(self):
        self.enable()
        self.config["primaryProvider"] = "netease"
        with patch.object(self.star, "_provider_credentials", AsyncMock()) as account:
            event = f.FakeEvent("#qqm登录", group="", admin=False)
            await self.star.platform_features(event)
            self.assertIn("管理员", event.text)
            account.assert_not_awaited()
        with patch.object(self.star._api, "request", AsyncMock()) as request:
            event = f.FakeEvent("#qqm刷新", admin=True)
            await self.star.platform_features(event)
            self.assertIn("尚未接入", event.text)
            request.assert_not_awaited()

    async def test_entity_selection_keeps_original_source_after_switch(self):
        self.enable()
        self.config["primaryProvider"] = "netease"
        event = f.FakeEvent("#qqm推荐")
        await self.star.platform_features(event)
        self.config["primaryProvider"] = "kugou"
        event = f.FakeEvent("#qqm推荐听1")
        await self.star.platform_features(event)
        self.assertEqual(self.feature_calls[-1]["source"], "netease")
        self.assertEqual(self.feature_calls[-1]["action"], "playlist")

    async def test_clear_uses_provider_clear_endpoint(self):
        self.enable()
        with patch.object(self.star._api, "request", AsyncMock(return_value={"result":100,"data":{"cleared":True}})) as request:
            await self.star._provider_credentials(f.FakeEvent(group=""), "kugou", "清ck", "")
            self.assertEqual(request.await_args.args[0], "/kugou/cookies/clear")

    async def test_long_english_lyric_keyword_follows_primary_source(self):
        self.enable()
        self.config["primaryProvider"] = "netease"
        with patch.object(self.star, "_search", AsyncMock(return_value=[{"source":"netease","songmid":"ne_123","songName":"SummerParadise"}])) as search, \
             patch.object(self.star._api, "lyric", AsyncMock(return_value={"lyric":"[00:01]fixture"})) as lyric, \
             patch.object(self.star, "_reply_card_or_text", AsyncMock(return_value=True)):
            event=f.FakeEvent("#qqm歌词 SummerParadise")
            await self.star.get_lyric(event)
            search.assert_awaited_once_with(event,"SummerParadise",size=1)
            self.assertEqual(lyric.await_args.args[0],"ne_123")

    async def test_both_sources_browse_and_create_playable_sessions(self):
        self.enable()
        for alias, source in [("网易", "netease"), ("酷狗", "kugou")]:
            for verb, action in [("新歌","new"),("日推","daily"),("歌单详情 123","playlist"),("专辑详情 123","album"),("歌手详情 123","artist")]:
                event=f.FakeEvent("#qqm"+alias+verb)
                await self.star.platform_features(event)
                self.assertTrue(event.stopped)
                self.assertEqual(self.feature_calls[-1]["source"],source)
                self.assertEqual(self.feature_calls[-1]["action"],action)
                session=await self.star._session_get(event)
                self.assertEqual(session["data"][0]["source"],source)

    async def test_default_daily_follows_provider_and_requester_account(self):
        self.enable()
        self.config.update(primaryProvider="netease",forceMasterAccount=True,publicAccount="owner")
        await self.star.platform_features(f.FakeEvent("#qqm日推",sender="listener"))
        self.assertEqual(self.feature_calls[-1]["source"],"netease")
        self.assertNotEqual(self.feature_calls[-1]["userKey"],"owner")

    async def test_missing_source_marker_is_rejected(self):
        self.enable()
        with patch.object(self.star._api,"request",AsyncMock(return_value={"data":{"source":"qq","songs":[]}})):
            event=f.FakeEvent("#qqm网易日推")
            await self.star.platform_features(event)
            self.assertIn("不会改用 QQ",event.text)

    async def test_mv_session_keeps_source_and_download_routes(self):
        self.enable()
        for alias, source in [("网易","netease"),("酷狗","kugou"),("B站","bilibili")]:
            with patch.object(self.star._api,"search_songs",AsyncMock(return_value=[{"source":"bilibili","songmid":"bi_BV1xx411c7mD_p2","songName":"B MV"}])):
                event=f.FakeEvent("#qqm"+alias+"MV fixture")
                await self.star.platform_features(event)
            session=await self.star._session_get(event)
            self.assertEqual(session["source"],source)
            with patch.object(f.delivery,"deliver_video",AsyncMock(return_value={"ok":True})) as send:
                await self.star.platform_features(f.FakeEvent("#qqm"+alias+"MV下载 1"))
                self.assertTrue(send.await_args.kwargs["download"])
            if source=="bilibili":
                self.assertEqual(self.video_reference,"bi_BV1xx411c7mD_p2")

    async def test_bilibili_scope_and_foreign_mv_selection_do_not_call_qq(self):
        self.enable()
        event=f.FakeEvent("#qqmB站歌单 fixture")
        await self.star.platform_features(event)
        self.assertIn("仅接入点歌和 MV",event.text)
        self.assertFalse(getattr(self,"feature_calls",[]))
        await self.star._session_set(event,{"type":"mvList","source":"netease","data":[{"id":"123","name":"MV"}]})
        event=f.FakeEvent("#qqm酷狗MV播放 1")
        await self.star.platform_features(event)
        self.assertIn("查询失败",event.text)
        self.assertFalse(getattr(self,"feature_calls",[]))

    async def test_all_daily_merges_sources_and_isolates_failures(self):
        self.enable()
        qq_song = {"songmid": "QQ1", "songName": "QQ日推", "singer": [{"name": "A"}]}
        with patch.object(self.star._api, "daily_recommend", AsyncMock(return_value={"songs": [qq_song], "title": "每日推荐"})):
            event = f.FakeEvent("#qqm全源日推")
            await self.star.all_daily(event)
        self.assertTrue(event.stopped)
        session = await self.star._session_get(event)
        mids = [s["songmid"] for s in session["data"]]
        self.assertIn("QQ1", mids)
        self.assertIn("ne_123", mids)
        self.assertIn("ku_" + "A" * 32, mids)
        self.assertIn("全源日推", event.text)
        self.assertIn("[网易云音乐]", event.text)
        calls = [c["source"] for c in getattr(self, "feature_calls", []) if c.get("action") == "daily"]
        self.assertEqual(sorted(calls), ["kugou", "netease"])

    async def test_qishui_browse_help_personal_library_and_like(self):
        self.enable()
        self.config.update(primaryProvider="qishui", forceMasterAccount=True, publicAccount="owner")
        calls = []
        async def fake_request(path, params=None, method="get", user_key="", **kw):
            calls.append((path, method, dict(params or {}), user_key, kw))
            if path == "/music-platform":
                action = params["action"]
                if action == "favorites":
                    return {"result":100,"data":{"source":"qishui","kind":"songs","songs":[{"songmid":"qs_123456","songName":"我的喜欢曲","source":"qishui","songid":"123456","interval":180}]}}
                if action == "recent":
                    return {"result":100,"data":{"source":"qishui","kind":"songs","songs":[{"songmid":"qs_654321","songName":"最近播放曲","source":"qishui","songid":"654321","interval":180}]}}
                return {"result":100,"data":{"source":"qishui","kind":"songs","songs":[]}}
            if path == "/qishui/like":
                return {"result":100,"data":{"liked":params.get("liked")}}
            if path == "/qishui/resolve":
                return {"result":100,"data":{"type":"track","id":"7649216965722589222"}}
            raise AssertionError(path)
        with patch.object(self.star._api, "request", AsyncMock(side_effect=fake_request)), \
             patch.object(self.star, "_reply_card_or_text", AsyncMock(return_value=False)):
            event = f.FakeEvent("#qqm汽水帮助")
            await self.star.platform_features(event)
            self.assertIn("汽水车机登录", event.text)
            self.assertIn("分享", event.text)
            event = f.FakeEvent("#qqm汽水喜欢", sender="listener")
            await self.star.platform_features(event)
            call = [c for c in calls if c[0] == "/music-platform"][-1]
            self.assertEqual(call[2]["action"], "favorites")
            self.assertEqual(call[2]["source"], "qishui")
            self.assertNotEqual(call[3], "owner")
            self.assertFalse(call[4].get("shared"))
            event = f.FakeEvent("#qqm汽水最近播放", sender="listener")
            await self.star.platform_features(event)
            call = [c for c in calls if c[0] == "/music-platform"][-1]
            self.assertEqual(call[2]["action"], "recent")
            sess_event = f.FakeEvent("#qqm听1", sender="listener")
            await self.star._session_set(sess_event, {"keyword":"q","data":[{"songmid":"qs_7649216965722589222","source":"qishui"}]})
            event = f.FakeEvent("#qqm汽水喜欢 1", sender="listener", admin=True)
            await self.star.platform_features(event)
            like_call = [c for c in calls if c[0] == "/qishui/like"][-1]
            self.assertEqual(like_call[1], "post")
            self.assertEqual(like_call[2]["id"], "7649216965722589222")
            self.assertTrue(like_call[2]["liked"])
            before = len([c for c in calls if c[0] == "/qishui/like"])
            event = f.FakeEvent("#qqm汽水喜欢 1", sender="listener", admin=False)
            await self.star.platform_features(event)
            self.assertIn("仅限主人", event.text)
            self.assertEqual(before, len([c for c in calls if c[0] == "/qishui/like"]))
            event = f.FakeEvent("#qqm汽水MV 测试")
            await self.star.platform_features(event)
            self.assertIn("暂不支持", event.text)

    async def test_qishui_share_links_and_car_login_command(self):
        self.enable()
        cmds = importlib.import_module(f"{f.NAME}.features")
        ref = cmds.external_ref("7.94 复制打开汽水音乐 https://qishui.douyin.com/s/iXH1pkhK/ 快来听")
        self.assertEqual(ref[:2], ("qishui", "link"))
        ref = cmds.external_ref("https://music.douyin.com/qishui/share/track?track_id=7649216965722589222&x=1")
        self.assertEqual(ref[:2], ("qishui", "track"))
        ref = cmds.external_ref("https://www.qishui.com/share/playlist?playlist_id=7096700219496368135")
        self.assertEqual(ref[:2], ("qishui", "playlist"))
        self.assertIsNone(cmds.external_ref("https://www.douyin.com/video/7123456789"))
        self.assertTrue(cmds.EXTRA_RE.fullmatch("#qqm汽水车机登录"))
        async def fake_request(path, params=None, method="get", user_key="", **kw):
            if path == "/qishui/resolve":
                if "playlist" in str(params.get("url")):
                    return {"result":100,"data":{"type":"playlist","id":"7096700219496368135"}}
                return {"result":100,"data":{"type":"track","id":"7649216965722589222","songmid":"qs_7649216965722589222","track":{"name":"如愿","artists":"王菲","album":"如愿","cover":"https://img.test/c.jpg","duration":250000}}}
            if path == "/qishui/playlist":
                return {"result":100,"data":{"playlist":{"id":"7096700219496368135","title":"摇滚精选","trackCount":2},"tracks":[{"id":"7649216965722589222","songmid":"qs_7649216965722589222","name":"如愿","artists":"王菲","album":"如愿","duration":250000},{"id":"111","songmid":"qs_111","name":"第二首","artists":"甲","album":"专","duration":180000}]}}
            raise AssertionError(path)
        with patch.object(self.star._api, "request", AsyncMock(side_effect=fake_request)), \
             patch.object(self.star, "_play_song", AsyncMock()) as play, \
             patch.object(self.star, "_song_list", AsyncMock()) as song_list:
            event = f.FakeEvent("分享文案 https://qishui.douyin.com/s/iXH1pkhK/")
            await self.star._external_share(event, cmds.external_ref(event.message_str))
            play.assert_awaited_once()
            song = play.await_args.args[1]
            self.assertEqual(song["songmid"], "qs_7649216965722589222")
            self.assertEqual(song["source"], "qishui")
            self.assertEqual(song["singerName"], "王菲")
            event = f.FakeEvent("分享文案 https://qishui.douyin.com/s/playlistShare/")
            await self.star._external_share(event, cmds.external_ref(event.message_str))
            song_list.assert_awaited_once()
            title, songs = song_list.await_args.args[1], song_list.await_args.args[2]
            self.assertIn("摇滚精选", title)
            self.assertEqual(len(songs), 2)
            self.assertTrue(all(s["songmid"].startswith("qs_") for s in songs))
        with patch.object(self.star, "_start_provider_qr", AsyncMock()) as start:
            event = f.FakeEvent("#qqm汽水车机登录", group="", admin=True)
            await self.star._qishui_car_login(event)
            start.assert_awaited_once_with(event, "qishui", self.star._user_key(event), car=True)
        event = f.FakeEvent("#qqm汽水车机登录", group="", admin=False)
        await self.star._qishui_car_login(event)
        self.assertIn("管理员", event.text)
        event = f.FakeEvent("#qqm汽水车机登录", group="g", admin=True)
        await self.star._qishui_car_login(event)
        self.assertIn("私聊", event.text)
