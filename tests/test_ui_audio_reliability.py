"""Deterministic regressions: fragmented audio headers and transient browser failures."""
import asyncio
import importlib
import os
import tempfile
import unittest
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from tests import test_render_cache as bootstrap

render = bootstrap.render
delivery = importlib.import_module(f"{bootstrap.NAME}.delivery")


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
    async def test_periodic_temp_cleanup_removes_only_old_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            old = Path(tmp) / "qqmusic_old.mp3"
            new = Path(tmp) / "qqmusic_new.mp3"
            old.write_bytes(b"old")
            new.write_bytes(b"new")
            stamp = time.time() - 601
            os.utime(old, (stamp, stamp))
            removed = delivery.cleanup_temp_dir(
                {"tempDir": tmp, "_data_dir": tmp}, tmp, max_age_sec=600
            )
            self.assertEqual(removed, 1)
            self.assertFalse(old.exists())
            self.assertTrue(new.exists())

    async def test_netease_expired_download_refreshes_once_in_same_source(self):
        client = SimpleNamespace(song_url=AsyncMock(return_value={
            "url": "https://cdn.example/fresh", "quality": "standard"}))
        plugin = SimpleNamespace(_api=client, _user_key=lambda e: "u", _reply=AsyncMock(),
            _send_chain=AsyncMock(), _plain=lambda s: s, _log_warn=lambda s: None, _log_info=lambda s: None,
            _runtime_record=AsyncMock())
        event = SimpleNamespace(get_platform_name=lambda: "webchat")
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


    async def test_netease_403_falls_back_to_low_tier_then_api_relay(self):
        client = SimpleNamespace(
            _get_base=lambda: "https://api.example",
            song_url=AsyncMock(return_value={"url": "https://cdn.example/low-403", "quality": "standard"}),
        )
        plugin = SimpleNamespace(_api=client, _user_key=lambda e: "u", _reply=AsyncMock(),
            _send_chain=AsyncMock(), _plain=lambda s: s, _log_warn=lambda s: None, _log_info=lambda s: None,
            _runtime_record=AsyncMock())
        event = SimpleNamespace(get_platform_name=lambda: "webchat")
        downloaded = []
        async def fake_dl(url, *args, **kwargs):
            downloaded.append(url)
            if "api.example/song/relay" in url:
                path = Path(kwargs.get("client") and "" or "") if False else Path(tempfile.gettempdir()) / f"relay_test_{id(url)}.mp3"
                path.write_bytes(b"ID3" + bytes(4096))
                return {"filePath": str(path)}
            raise RuntimeError("下载失败 HTTP 403")
        with patch.object(delivery, "download_audio", side_effect=fake_dl), \
             patch.object(delivery, "supports", return_value=True), \
             patch.object(delivery, "_audio_ok", AsyncMock(return_value=True)), \
             patch.object(delivery, "_ffmpeg_mp3", AsyncMock(return_value="x.mp3")):
            result = await delivery.deliver_song(plugin, event,
                {"songName": "test", "songmid": "ne_99"},
                {"url": "https://cdn.example/vip-403", "quality": "lossless"},
                cfg={"sendVocal": False, "uploadFile": True, "qualityFallback": True}, plugin_dir=tempfile.gettempdir())
        self.assertTrue(result["ok"] or result.get("audioSent"))
        self.assertEqual(len(downloaded), 3)
        self.assertEqual(downloaded[0], "https://cdn.example/vip-403")
        self.assertEqual(downloaded[1], "https://cdn.example/low-403")
        self.assertIn("/song/relay", downloaded[2])
        self.assertEqual(client.song_url.await_args.kwargs["type_"], "standard")
        self.assertEqual(client.song_url.await_args.kwargs["source"], "netease")

    async def test_api_rejected_hint_never_leaks_secret_and_points_to_token(self):
        plugin = SimpleNamespace(_user_key=lambda e: "u", _reply=AsyncMock(), _log_warn=lambda s: None, _log_info=lambda s: None)
        event = SimpleNamespace(get_platform_name=lambda: "webchat")
        with patch.object(delivery, "download_audio", new=AsyncMock(
            side_effect=RuntimeError("下载失败 HTTP 403（API 拒绝访问：token=SECRET_IP_BAN）")
        )), patch.object(delivery, "supports", return_value=True):
            result = await delivery.deliver_song(plugin, event,
                {"songName": "test", "songmid": "ne_7"},
                {"url": "https://api.example/library/file?id=x", "quality": "128"},
                cfg={"sendVocal": False, "uploadFile": True}, plugin_dir=tempfile.gettempdir())
        joined = str(plugin._reply.call_args) + str(result)
        self.assertEqual(result["reason"], "download_failed")
        self.assertNotIn("SECRET", joined)
        self.assertIn("API Token", joined)

    async def test_delivery_returns_safe_failure_stage(self):
        plugin = SimpleNamespace(_user_key=lambda e: "u", _reply=AsyncMock(), _log_warn=lambda s: None, _log_info=lambda s: None)
        event = SimpleNamespace(get_platform_name=lambda: "webchat")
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
