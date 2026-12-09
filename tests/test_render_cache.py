"""Resource-cache regression tests; no browser or network required."""
from __future__ import annotations

import asyncio
import importlib
import importlib.util
import os
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import AsyncMock, patch

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("ASTRBOT_ROOT", str(ROOT / "temp" / "astrbot-tests"))
NAME = "astrbot_plugin_qqmusic"
if NAME not in sys.modules:
    spec = importlib.util.spec_from_file_location(NAME, ROOT / "__init__.py", submodule_search_locations=[str(ROOT)])
    package = importlib.util.module_from_spec(spec)
    sys.modules[NAME] = package
    spec.loader.exec_module(package)
render = importlib.import_module(f"{NAME}.render")


class TextCacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.file = self.root / "template.html"
        self.file.write_text("first", encoding="utf-8")
        self.cache = render._TextCache(limit=2)

    def test_hits_avoid_reads_and_same_size_edit_invalidates(self):
        original = Path.read_text
        reads = []
        def read(path, *args, **kwargs):
            reads.append(path)
            return original(path, *args, **kwargs)
        with patch.object(Path, "read_text", read):
            self.assertEqual(self.cache.read(self.file), "first")
            self.assertEqual(self.cache.read(self.file), "first")
            self.assertEqual(len(reads), 1)
            stamp = self.file.stat().st_mtime_ns
            self.file.write_text("other", encoding="utf-8")
            os.utime(self.file, ns=(stamp + 1_000_000, stamp + 1_000_000))
            self.assertEqual(self.cache.read(self.file), "other")
            self.assertEqual(len(reads), 2)

    def test_deleted_or_unreadable_files_do_not_serve_stale_content(self):
        self.cache.read(self.file)
        self.file.unlink()
        with self.assertRaises(FileNotFoundError):
            self.cache.read(self.file)
        self.assertNotIn(self.file, self.cache._items)
        self.file.write_bytes(b"\xff")
        with self.assertRaises(UnicodeError):
            self.cache.read(self.file)
        self.file.write_text("fixed", encoding="utf-8")
        self.assertEqual(self.cache.read(self.file), "fixed")

    def test_lru_capacity_and_clear(self):
        files = [self.file, self.root / "two", self.root / "three"]
        for file in files[1:]:
            file.write_text(file.name, encoding="utf-8")
        self.cache.read(files[0])
        self.cache.read(files[1])
        self.cache.read(files[0])
        self.cache.read(files[2])
        self.assertEqual(list(self.cache._items), [files[0], files[2]])
        self.cache.clear()
        self.assertFalse(self.cache._items)

    def test_concurrent_readers_share_one_load(self):
        original = Path.read_text
        reads = []
        def read(path, *args, **kwargs):
            reads.append(path)
            return original(path, *args, **kwargs)
        with patch.object(Path, "read_text", read), ThreadPoolExecutor(max_workers=4) as pool:
            self.assertEqual(list(pool.map(self.cache.read, [self.file] * 8)), ["first"] * 8)
        self.assertEqual(len(reads), 1)


class RendererCacheTests(unittest.IsolatedAsyncioTestCase):
    async def test_html_path_uses_cache_off_thread_and_close_clears_it(self):
        renderer = render.Renderer()
        self.addAsyncCleanup(renderer.close)
        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "card.png"
            renderer._host.get = AsyncMock(return_value=object())
            async def capture(*args):
                target.write_bytes(b"fixture")
                return (10, 10)
            renderer._capture = AsyncMock(side_effect=capture)
            with patch.object(render.asyncio, "to_thread", wraps=asyncio.to_thread) as worker:
                for _ in range(2):
                    self.assertTrue(await renderer._render_html("help", {}, str(target), {"uiTheme": "classic"}))
                self.assertEqual(worker.await_count, 2)
            self.assertEqual(len(renderer._text_cache._items), 2)
            await renderer.close()
            self.assertFalse(renderer._text_cache._items)


if __name__ == "__main__":
    unittest.main()
