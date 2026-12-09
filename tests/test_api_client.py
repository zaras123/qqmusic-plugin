"""ApiClient 实例语义：会话生命周期、配置访问器隔离、兼容包装。"""
from __future__ import annotations

import asyncio
import importlib
import importlib.util
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
os.environ.setdefault("ASTRBOT_ROOT", str(ROOT / "temp" / "astrbot-tests"))
NAME = "astrbot_plugin_qqmusic"
if NAME not in sys.modules:
    spec = importlib.util.spec_from_file_location(NAME, ROOT / "__init__.py", submodule_search_locations=[str(ROOT)])
    package = importlib.util.module_from_spec(spec)
    sys.modules[NAME] = package
    spec.loader.exec_module(package)
api = importlib.import_module(f"{NAME}.api")


class ApiClientTests(unittest.TestCase):
    def test_instances_are_isolated(self):
        a, b = api.ApiClient(), api.ApiClient()
        a.set_config_getter(lambda: {"apiBase": "http://a"})
        self.assertEqual(a.cfg().get("apiBase"), "http://a")
        self.assertEqual(b.cfg(), {})

    def test_cfg_errors_return_empty_dict(self):
        c = api.ApiClient()
        c.set_config_getter(lambda: 1 / 0)
        self.assertEqual(c.cfg(), {})
        c.set_config_getter(None)
        self.assertEqual(c.cfg(), {})

    def test_open_close_is_idempotent(self):
        asyncio.run(self._open_close())

    async def _open_close(self):
        c = api.ApiClient()
        self.assertIsNone(c.session)
        await c.open()
        session = c.session
        self.assertIsNotNone(session)
        await c.open()  # 已打开时不重建
        self.assertIs(c.session, session)
        await c.close()
        self.assertIsNone(c.session)
        await c.close()  # 幂等

    def test_module_wrappers_delegate_to_default_instance(self):
        marker = {"k": "v"}
        api.set_config_getter(lambda: marker)
        self.assertIs(api._cfg(), marker)
        api.set_config_getter(None)
        self.assertEqual(api._cfg(), {})


if __name__ == "__main__":
    unittest.main()
