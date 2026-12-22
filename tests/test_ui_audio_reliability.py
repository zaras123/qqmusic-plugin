"""Deterministic regressions: fragmented audio headers and transient browser failures."""
import asyncio
import importlib
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from tests import test_render_cache as bootstrap

render = bootstrap.render
delivery = importlib.import_module("nonebot_plugin_qqmusic.delivery")


class FragmentedStream:
    def __init__(self, data):
        self.data = data

    async def read(self, n):
        data, self.data = self.data[:1], self.data[1:]
        return data

    async def readexactly(self, n):
        if len(self.data) < n:
            partial, self.data = self.data, b""
            raise asyncio.IncompleteReadError(partial, n)
        data, self.data = self.data[:n], self.data[n:]
        return data

    async def iter_chunked(self, n):
        while self.data:
            data, self.data = self.data[:n], self.data[n:]
            yield data


class Response:
    status = 200
    def __init__(self, data):
        self.content = FragmentedStream(data)
        self.content_length = len(data)
    async def __aenter__(self):
        return self
    async def __aexit__(self, *args):
        pass


class UIAudioReliabilityTests(unittest.IsolatedAsyncioTestCase):
    async def test_netease_expired_download_refreshes_once_in_same_source(self):
        client = SimpleNamespace(song_url=AsyncMock(return_value={
            "url": "https://cdn.example/fresh", "quality": "standard"}))
        plugin = SimpleNamespace(_api=client, _user_key=lambda e: "u", _reply=AsyncMock(),
            _send_chain=AsyncMock(), _plain=lambda s: s, _log_warn=lambda s: None,
            _runtime_record=AsyncMock())
        event = SimpleNamespace(get_platform_name=lambda: "onebot.v11")
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "song.mp3"
            path.write_bytes(b"ID3" + bytes(4096))
            with patch.object(delivery, "download_audio", AsyncMock(side_effect=[
                RuntimeError("下载失败 HTTP 403"), {"filePath": str(path)}])) as download, \
                patch.object(delivery, "_audio_ok", AsyncMock(return_value=True)):
                result = await delivery.deliver_song(plugin, event,
                    {"songName": "test", "songmid": "ne_1"},
                    {"url": "https://cdn.example/old", "quality": "standard"},
                    cfg={"sendVocal": False, "uploadFile": True}, plugin_dir=tmp)
                self.assertTrue(result["audioSent"])
                self.assertEqual(download.await_count, 2)
                self.assertEqual(client.song_url.await_count, 1)
                self.assertEqual(client.song_url.await_args.kwargs["source"], "netease")
                self.assertEqual(client.song_url.await_args.kwargs["type_"], "standard")
                self.assertTrue(client.song_url.await_args.kwargs["official_only"])

    async def test_fragmented_flac_header_is_not_rejected(self):
        payload = b"fLaC" + bytes(4092)
        response = Response(payload)
        class Session:
            async def __aenter__(self):
                return self
            async def __aexit__(self, *args):
                pass
            def get(self, *args, **kwargs):
                return response
        with tempfile.TemporaryDirectory() as tmp, patch.object(
            delivery.aiohttp, "ClientSession", return_value=Session()
        ), patch.object(delivery.qqapi, "_get_base", return_value="https://api.example"):
            result = await delivery.download_audio("https://cdn.example/test", tmp)
            self.assertEqual(Path(result["filePath"]).suffix, ".flac")
            self.assertEqual(Path(result["filePath"]).read_bytes(), payload)

    async def test_browser_recovers_after_cooldown(self):
        host = render._BrowserHost()
        browser = SimpleNamespace(close=AsyncMock())
        launch = AsyncMock(side_effect=[RuntimeError("temporary"), browser])
        pw = SimpleNamespace(chromium=SimpleNamespace(launch=launch), stop=AsyncMock())
        starter = SimpleNamespace(start=AsyncMock(return_value=pw))
        with patch("playwright.async_api.async_playwright", return_value=starter), patch.object(
            host, "_launch_options", return_value=[{}]
        ), patch.object(render.time, "monotonic", side_effect=[100, 101, 161, 161]):
            self.assertIsNone(await host.get())
            self.assertIsNone(await host.get())
            self.assertIs(await host.get(), browser)
        await host.close()

    async def test_delivery_returns_safe_failure_stage(self):
        plugin = SimpleNamespace(_user_key=lambda e: "u", _reply=AsyncMock(), _log_warn=lambda s: None)
        event = SimpleNamespace(get_platform_name=lambda: "onebot.v11")
        with tempfile.TemporaryDirectory() as tmp, patch.object(
            delivery, "download_audio", side_effect=RuntimeError("HTTP 403 token=SECRET")
        ):
            result = await delivery.deliver_song(
                plugin, event, {"songName": "test"}, {"url": "https://cdn.example/song"},
                cfg={}, plugin_dir=tmp,
            )
        self.assertEqual(result["reason"], "download_failed")
        self.assertEqual(result["stage"], "download")
        self.assertNotIn("SECRET", str(result) + str(plugin._reply.call_args))
