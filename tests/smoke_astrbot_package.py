"""Run AstrBot's actual plugin manager against the unpacked release."""
from __future__ import annotations

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from zipfile import ZipFile


async def smoke():
    from astrbot import __version__
    from astrbot.core import astrbot_config, db_helper, sp
    from astrbot.core.star.star import star_map
    from astrbot.core.star.star_handler import star_handlers_registry
    from astrbot.core.star.star_manager import PluginManager
    from astrbot.dashboard.services.plugin_service import PluginService

    assert __version__ in {"4.29.4", "4.30.4", "4.30.5"}
    await db_helper.initialize()
    await sp.initialize()
    context = SimpleNamespace(get_all_stars=lambda: tuple(star_map.values()))
    if __version__ in {"4.30.4", "4.30.5"}:
        from astrbot.core.star.plugin_service import PluginServiceRegistry
        context.service = PluginServiceRegistry()
    manager = PluginManager(context, astrbot_config)
    name = "astrbot_plugin_qqmusic"
    module = f"data.plugins.{name}.main"
    try:
        ok, error = await manager.load(specified_dir_name=name)
        assert ok, error
        loaded = star_map[module]
        first = loaded.star_cls
        from data.plugins.astrbot_plugin_qqmusic.updater import get_local_version

        assert "v" + get_local_version(Path(loaded.module.__file__).parent) == loaded.version
        assert loaded.short_desc and "多音源点歌" in loaded.short_desc
        dashboard = PluginService(None, manager)
        changelog, _ = dashboard.get_plugin_changelog(name)
        assert f"## {loaded.version}" in changelog["content"]
        assert first.config["apiBase"] == "http://127.0.0.1:3300"
        assert first._jobs and not first._jobs.done()
        plugin_dir = Path(loaded.module.__file__).parent
        assert (plugin_dir / "views" / "library" / "index.html").is_file()
        assert (plugin_dir / "views" / "library" / "bridge.js").is_file()
        assert (plugin_dir / "resources" / "themes" / "classic" / "qqmusic-poster.html").is_file()
        assert (plugin_dir / ".astrbot-plugin" / "i18n" / "zh-CN.json").is_file()
        handlers = star_handlers_registry.get_handlers_by_module_name(module)
        assert any(h.handler_name == "pick_song" for h in handlers)
        from astrbot.core.star.register.star_handler import llm_tools
        for tool_name in ("qqmusic_search", "qqmusic_play", "qqmusic_action", "qqmusic_capabilities"):
            assert llm_tools.get_func(tool_name) is None
        assert (plugin_dir / "mcp_service/server.py").is_file()
        assert first._mcp.runner is None  # disabled by default
        print("MCP service packaged; legacy native tools removed", flush=True)
        messages = []

        class HelpEvent:
            message_str = "#qqm帮助"
            unified_msg_origin = "webchat:FriendMessage:smoke"

            def is_admin(self):
                return False

            def get_platform_name(self):
                return "webchat"

            async def send(self, chain):
                messages.extend(chain.chain)

            def stop_event(self):
                pass

        first.config["renderListCard"] = False
        await next(h for h in handlers if h.handler_name == "help").handler(HelpEvent())
        assert any("QQ音乐总帮助" in getattr(c, "text", "") for c in messages)
        assert any("#qqmAI帮助" in getattr(c, "text", "") for c in messages)
        messages.clear()
        event = HelpEvent()
        event.message_str = "#qqm更新日志"
        with patch("asyncio.create_subprocess_exec", side_effect=AssertionError("changelog requires git")):
            await next(h for h in handlers if h.handler_name == "update_log").handler(event)
        text = "\n".join(getattr(c, "text", "") for c in messages)
        assert loaded.version in text
        print(f"Dashboard changelog + ZIP update command + short description OK | {loaded.version}", flush=True)
        first.config.update(mcpEnable=True, mcpToken="package-smoke-token-" * 3, mcpPort=0)
        await first._mcp.start()
        assert first._mcp.runner is not None
        first._mcp.issue_context(SimpleNamespace(get_sender_id=lambda: "smoke", unified_msg_origin="webchat:FriendMessage:smoke"), "qqmusic_search")
        if output := os.environ.get("QQMUSIC_SMOKE_PREVIEW"):
            from astrbot.api.message_components import Image

            first.config["renderListCard"] = True
            messages.clear()
            with patch("asyncio.create_subprocess_exec", side_effect=AssertionError("renderer tried to spawn a process")):
                await next(h for h in handlers if h.handler_name == "help").handler(HelpEvent())
            preview = next(c for c in messages if isinstance(c, Image))
            image = Path(await preview.convert_to_file_path()).read_bytes()
            assert image[:3] == b"\xff\xd8\xff"
            Path(output).write_bytes(image)
            print(f"Bundled local Pillow help JPEG: {len(image)} bytes", flush=True)
        ok, error = await manager.reload(name)
        assert ok, error
        second = star_map[module].star_cls
        assert first._jobs.cancelled() and second is not first and not second._jobs.done()
        assert first._mcp.runner is None and not first._mcp.contexts
        assert second._mcp is not first._mcp
        assert llm_tools.get_func("qqmusic_search") is None
        print("MCP resources isolated across plugin reload", flush=True)
        print(f"SDK {__version__} | ZIP load + help dispatch + reload OK | {len(handlers)} handlers", flush=True)
    finally:
        if module in star_map and star_map[module].star_cls:
            await star_map[module].star_cls.terminate()
        await sp.close()
        await db_helper.engine.dispose()


def main(argv):
    package = Path(argv[1]).resolve()
    checkout = Path(__file__).resolve().parents[1]
    # 运行时目录：默认仓库 temp/；设 QQM_TEST_TMP 可改（只读/受限环境用）
    runtime_dir = Path(os.environ["QQM_TEST_TMP"]) if os.environ.get("QQM_TEST_TMP") else (checkout / "temp")
    runtime_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="astrbot-package-", dir=runtime_dir) as runtime:
        root = Path(runtime)
        plugins = root / "data" / "plugins"
        plugins.mkdir(parents=True)
        (root / "data" / "config").mkdir()
        with ZipFile(package) as archive:
            for member in archive.namelist():
                target = (plugins / member).resolve()
                if not target.is_relative_to(plugins):
                    raise ValueError(member)
            archive.extractall(plugins)
        os.environ["ASTRBOT_ROOT"] = runtime
        sys.path.insert(0, runtime)
        asyncio.run(smoke())


if __name__ == "__main__":
    main(sys.argv)
