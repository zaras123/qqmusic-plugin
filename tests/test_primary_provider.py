import json
import unittest
from unittest.mock import AsyncMock, patch
from aiohttp import web
from tests import test_astrbot as f


class PrimaryProviderTests(unittest.IsolatedAsyncioTestCase):
    asyncSetUp = f.AstrBotTests.asyncSetUp

    async def api(self, req):
        if req.path in {'/top/category', '/top'}:
            source = req.query.get('source', 'qq')
            self.calls.append((req.method, req.path, dict(req.query), 'fixture'))
            data = [{'title': source, 'list': [{'topId': '3778678', 'label': '热歌榜', 'source': source}]}] if req.path.endswith('category') else {
                'source': source, 'list': [{'songmid': 'ne_123' if source == 'netease' else 'qq123', 'songName': '榜单歌曲', 'source': source, 'external': source == 'netease', 'albumName': '榜单专辑'}]}
            return web.json_response({'result': 100, 'data': data, 'source': source})
        return await f.AstrBotTests.api(self, req)

    async def test_primary_fill_then_choose_netease_voice_file_before_player(self):
        self.config.update(primaryProvider="netease", unlockV2=True, enabledSources=["netease", "kuwo"],
                           neteaseQuality="lossless", sendVocal=True, uploadFile=True, extraSources=True,
                           sendTextInfo=False, keepFileSec=0)
        song = dict(songmid="ne_123", source="netease", songName="测试", interval=1)
        extra = dict(songmid="kw_2", source="kuwo")
        event = f.FakeEvent("#听1", platform="qq_official", group="12345")
        search = AsyncMock(side_effect=[[song], [song, extra, extra]])
        with patch.object(f.main.qqapi, "search_songs", search):
            rows = await self.star._search(event, "测试", fill=True)
        self.assertEqual([x["songmid"] for x in rows], ["ne_123", "kw_2"])
        self.assertEqual(search.await_args_list[1].kwargs["sources"], ["kuwo"])
        await self.star._session_set(event, {"keyword": "测试", "data": rows})
        resolve = AsyncMock(return_value={"url": self.base + "/audio", "quality": "lossless"})
        async def player(*args, **kwargs):
            gate = kwargs.get("send_gate")
            if gate is not None:
                await gate.wait()  # 播放器卡与音频投递并行，gate 放行后再检查语音/文件已发出
            parts = [c for msg in event.sent for c in msg.chain]
            self.assertTrue(any(isinstance(c, f.C.Record) for c in parts))
            self.assertTrue(any(isinstance(c, f.C.File) for c in parts))
        with patch.object(f.main.qqapi, "song_url_best", resolve), patch.object(
            self.star, "_send_detail_card", AsyncMock(return_value=True)
        ), patch.object(self.star, "_send_player", AsyncMock(side_effect=player)) as render:
            await self.star.choose_song(event)
        self.assertEqual(resolve.await_args.kwargs["quality"], "lossless")
        render.assert_awaited_once()

    async def test_global_netease_search_and_charts_for_private_and_groups(self):
        self.config.update(primaryProvider='netease', unlockV2=True, enabledSources=['netease'])
        for group in ('', 'group1', 'group2'):
            event = f.FakeEvent('#qqm排行 热歌榜', group=group)
            songs = await self.star._search(event, '测试')
            self.assertEqual(songs[0]['source'], 'netease')
            await self.star.chart(event)
            calls = [c for c in self.calls if c[1] in {'/top/category', '/top'}]
            self.assertTrue(calls)
            self.assertTrue(all(c[2].get('source') == 'netease' for c in calls))
            session = await self.star._session_get(event)
            self.assertEqual(session['data'][0]['songmid'], 'ne_123')
            self.assertEqual(session['data'][0]['songName'], '榜单歌曲')
            self.assertEqual(session['data'][0]['albumName'], '榜单专辑')
            self.assertEqual(session['data'][0]['source'], 'netease')
            self.assertTrue(session['data'][0]['external'])
            with patch.object(f.main.qqapi, 'song_url_best', new=AsyncMock(return_value={'url': ''})) as resolver:
                await self.star._resolve_play(session['data'][0], self.config, self.star._user_key(event))
                self.assertEqual(resolver.call_args.kwargs['source'], 'netease')
                self.assertEqual(resolver.call_args.args[0], 'ne_123')

    async def test_global_overrides_old_pref_but_explicit_source_wins(self):
        event = f.FakeEvent()
        await self.star.put_kv_data('source:' + self.star._scope(event), 'qq')
        self.config.update(primaryProvider='netease', unlockV2=True, enabledSources=['netease'])
        self.assertEqual(await self.star._source_for(event), 'netease')
        self.assertEqual((await self.star._search(event,'x',source='qq'))[0]['source'], '')
        self.config['primaryProvider'] = 'qq'
        self.assertEqual(await self.star._source_for(event), 'qq')

    async def test_only_admin_can_switch_and_config_is_persisted(self):
        event = f.FakeEvent('#qqm主提供商 网易云', admin=False)
        await self.star.primary_provider_command(event)
        self.assertNotEqual(self.config.get('primaryProvider'), 'netease')
        self.config.update(unlockV2=True, enabledSources=['netease'])
        await self.star.primary_provider_command(f.FakeEvent('#qqm主提供商 网易云', admin=True))
        self.assertEqual(self.config['primaryProvider'], 'netease')
        await self.star.primary_provider_command(f.FakeEvent('#qqm主提供商 QQ音乐', admin=True))
        self.assertEqual(self.config['primaryProvider'], 'qq')

    async def test_explicit_qq_charts_and_mcp_follow_primary(self):
        self.config.update(primaryProvider='netease', unlockV2=True, enabledSources=['netease'], mcpEnable=True)
        await self.star.chart(f.FakeEvent('#qqmQQ排行 热歌榜'))
        self.assertFalse(any(c[2].get('source') == 'netease' for c in self.calls if c[1] == '/top'))
        result = json.loads(await self.star._tools.action(f.FakeEvent(), 'charts', '热歌榜'))
        self.assertEqual(result['status'], 'response')
        self.assertEqual([c for c in self.calls if c[1] == '/top'][-1][2].get('source'), 'netease')

    async def test_primary_netease_works_without_unlock_v2(self):
        self.config.update(primaryProvider='netease', unlockV2=False, enabledSources=['netease'])
        event = f.FakeEvent('#qqm排行')
        await self.star.chart(event)
        top_calls = [c for c in self.calls if c[1].startswith('/top')]
        # 主音源直接可用，不需要隐藏彩蛋开关
        self.assertTrue(top_calls)
        self.assertTrue(all(c[2].get('source') == 'netease' for c in top_calls))
        self.assertEqual(await self.star._source_for(f.FakeEvent()), 'netease')

    async def test_primary_pick_netease_with_unlock_v2_merges_local_and_selected_fill(self):
        async def fake_request(path, params=None, method='get', user_key='', **kw):
            params = params or {}
            if path == '/library/list':
                return {'result': 100, 'data': {'items': [
                    {'id': 'lib_local1', 'songmid': 'ne_dup', 'title': '本地同名曲', 'artist': '本地歌手',
                     'quality': '320k', 'duration': 180, 'filePresent': True, 'file': 'a.mp3'},
                ]}}
            if path == '/search' and params.get('sources'):
                return {'result': 100, 'data': {'list': [
                    {'songmid': 'ku_fill1', 'songName': '酷狗补全曲', 'source': 'kugou', 'external': True},
                ]}}
            if path == '/search':
                return {'result': 100, 'data': {'list': [
                    {'songmid': 'ne_dup', 'songName': '在线同名曲', 'source': 'netease', 'external': True},
                    {'songmid': 'ne_9', 'songName': '网易在线二', 'source': 'netease', 'external': True},
                ]}}
            return {'result': 100, 'data': {}}

        # 开启彩蛋后：主音源网易云直接可用；enabledSources 只勾酷狗时，结果不足用酷狗补齐，不混其它平台
        self.config.update(primaryProvider='netease', unlockV2=True, enabledSources=['kugou'],
                           localLibrary=True, renderListCard=False, extraSources=True, maxList=10)
        event = f.FakeEvent('#qqm点歌 致爱丽丝')
        with patch.object(f.main.qqapi, 'request', side_effect=fake_request):
            await self.star.pick_song(event)
        session = await self.star._session_get(event)
        rows = session['data']
        self.assertTrue(rows[0]['local'])
        self.assertEqual(rows[0]['libraryId'], 'lib_local1')
        mids = [r['songmid'] for r in rows]
        self.assertEqual(mids[:2], ['ne_dup', 'ne_9'])
        self.assertIn('ku_fill1', mids)
        self.assertEqual(mids.count('ne_dup'), 1)
        from importlib import import_module
        pkg_name = type(self.star).__module__.rsplit('.', 1)[0]
        cards_mod = import_module(pkg_name + '.cards')
        cards = cards_mod.build_list_card_data('致爱丽丝', rows, cfg=self.config)['songs']
        tags = [s['sourceTag'] for s in cards]
        self.assertTrue(any('网易云' in t and '填充' not in t for t in tags))
        self.assertTrue(any('酷狗' in t or '补全' in t for t in tags))

    async def test_primary_netease_online_failure_keeps_local_library_results(self):
        async def fake_request(path, params=None, method='get', user_key='', **kw):
            params = params or {}
            if path == '/library/list':
                return {'result': 100, 'data': {'items': [
                    {'id': 'lib_local1', 'songmid': 'ne_dup', 'title': '本地同名曲', 'artist': '本地歌手',
                     'quality': '320k', 'duration': 180, 'filePresent': True, 'file': 'a.mp3'},
                ]}}
            if path == '/search':
                raise RuntimeError('upstream 502')
            return {'result': 100, 'data': {}}

        self.config.update(primaryProvider='netease', unlockV2=False, enabledSources=[],
                           localLibrary=True, renderListCard=False, extraSources=True, maxList=10, qqEnabled=True)
        event = f.FakeEvent('#qqm点歌 致爱丽丝')
        with patch.object(f.main.qqapi, 'request', side_effect=fake_request):
            await self.star.pick_song(event)
        session = await self.star._session_get(event)
        rows = session['data']
        self.assertEqual([r['songmid'] for r in rows], ['ne_dup'])
        self.assertTrue(rows[0]['local'])

    async def test_old_search_reference_retains_platform_after_global_switch(self):
        self.config.update(primaryProvider='netease', unlockV2=True, enabledSources=['netease'], mcpEnable=True)
        event = f.FakeEvent()
        result = json.loads(await self.star._tools.search(event, '测试'))
        self.config['primaryProvider'] = 'qq'
        with patch.object(f.main.qqapi, 'song_url_best', new=AsyncMock(return_value={'url': ''})) as resolver:
            await self.star._tools.play(event, search_id=result['search_id'])
            self.assertEqual(resolver.call_args.kwargs['source'], 'netease')

    async def test_netease_stream_failure_never_sends_qq_native_card(self):
        self.config.update(primaryProvider='netease', unlockV2=True, enabledSources=['netease'], sendNativeCard=True)
        event = f.FakeEvent('#qqm听1')
        song = {'songmid': 'ne_123', 'songid': 123, 'source': 'netease', 'external': True, 'songName': '测试', 'singerName': '歌手'}
        await self.star._session_set(event, {'data': [song]})
        with patch.object(self.star, '_resolve_play', new=AsyncMock(return_value={'url': ''})), patch.object(
            f.main, 'send_native_music_card', new=AsyncMock()
        ) as send_card:
            await self.star.choose_song(event)
            send_card.assert_not_awaited()
            with patch.object(self.star, '_search', new=AsyncMock(return_value=[song])):
                await self.star.play_direct(f.FakeEvent('#qqm播放 测试'))
            send_card.assert_not_awaited()
