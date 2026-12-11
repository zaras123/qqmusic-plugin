"""Cross-layer regression guarantees, using local API/MCP fixtures only."""
import ast
import asyncio
import importlib
import json
from pathlib import Path
from runpy import run_path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from astrbot.core.provider.entities import ProviderRequest
from tests import test_astrbot as f
from tests import test_mcp_tasks as task_fixture

ROOT = Path(__file__).resolve().parents[1]
render = importlib.import_module(f.NAME + ".render")


class PackageIntegrityTests(f.unittest.TestCase):
    def test_all_local_runtime_imports_are_packaged(self):
        package = run_path(str(ROOT / "scripts/package_astrbot.py"))
        files = set(package["FILES"] + package["collect_assets"]())
        missing = []
        for file in sorted(files):
            if not file.endswith(".py"):
                continue
            for node in ast.walk(ast.parse((ROOT / file).read_bytes())):
                if isinstance(node, ast.ImportFrom) and node.level == 1:
                    names = [node.module.split(".")[0]] if node.module else [a.name for a in node.names]
                    for name in names:
                        candidate = name + ".py"
                        if (ROOT / candidate).is_file() and candidate not in files:
                            missing.append((file, candidate))
        self.assertEqual(missing, [])
        self.assertIn("login_flow.py", files)

    def test_summary_template_exists_in_each_shared_theme(self):
        for theme in ("classic", "apple", "nebula", "multi"):
            path = ROOT / "resources" / "themes" / theme / "qqmusic-summary.html"
            text = path.read_text(encoding="utf8")
            self.assertIn("data.rows", text)
            self.assertIn("data.title", text)


class FunctionalIntegrityTests(f.unittest.IsolatedAsyncioTestCase):
    asyncSetUp = f.AstrBotTests.asyncSetUp
    api = f.AstrBotTests.api
    prepare = task_fixture.SemanticTaskTests.prepare

    def subscription(self):
        return dict(id="sub", kind="sub", scope="webchat_1:GroupMessage:g",
                    uid="audit", platform="webchat", singer="singer", known=[], label="singer")

    async def test_readonly_action_succeeds_through_real_mcp(self):
        await self.prepare([{"name":"qqmusic_lyrics","arguments":{"argument":"晴天"}}])
        event = f.FakeEvent("查询晴天歌词")
        req = ProviderRequest(prompt=event.message_str)
        await self.star.mcp_request(event, req)
        data = json.loads(req.extra_user_content_parts[-1].text.split("\n",1)[1])
        self.assertIs(data[0]["result"]["ok"], True)
        self.assertEqual(data[0]["result"]["status"], "response")
        self.assertIn("测试歌词", event.text)

    async def test_failed_push_keeps_songs_unseen(self):
        item = self.subscription()
        self.kv["push-jobs"] = [dict(item)]
        self.star.context.send_message.return_value = False
        with patch.object(f.features.api, "singer_songs", new=AsyncMock(return_value={"list":[{"songmid":"new"}]})):
            await self.star._deliver_job(item)
        self.assertEqual(self.kv["push-jobs"][0]["known"], [])

    async def test_only_announced_songs_are_marked_known(self):
        item = self.subscription()
        self.kv["push-jobs"] = [dict(item)]
        rows = [{"songmid":str(i)} for i in range(5)]
        with patch.object(f.features.api, "singer_songs", new=AsyncMock(return_value={"list":rows})):
            await self.star._deliver_job(item)
        self.assertEqual(self.kv["push-jobs"][0]["known"], ["0","1","2"])

    async def test_unsubscribe_during_network_prevents_push(self):
        item = self.subscription()
        self.kv["push-jobs"] = [dict(item)]
        async def songs(*args, **kwargs):
            self.kv["push-jobs"] = []
            return {"list":[{"songmid":"new"}]}
        with patch.object(f.features.api, "singer_songs", new=AsyncMock(side_effect=songs)):
            await self.star._deliver_job(item)
        self.star.context.send_message.assert_not_awaited()

    async def test_plugin_instances_have_separate_api_configs_and_sessions(self):
        config = f.Config(dict(self.config))
        config["apiBase"] = self.base + "/second-instance"
        second = f.main.QQMusicPlugin(SimpleNamespace(send_message=AsyncMock()), config)
        try:
            await second._api.open()
            self.assertIsNot(self.star._api.session, second._api.session)
            await asyncio.gather(self.star._search(f.FakeEvent(), "one", 1),
                                 second._search(f.FakeEvent(), "two", 1))
            self.assertEqual({x[1] for x in self.calls}, {"/search","/second-instance/search"})
            await second._api.close()
            self.assertFalse(self.star._api.session.closed)
            await self.star._search(f.FakeEvent(), "three", 1)
            self.assertEqual(self.calls[-1][1], "/search")
        finally:
            await second._api.close()
            await second._renderer.close()

    async def test_preview_failure_cannot_be_a_successful_action_response(self):
        self.config["mcpEnable"] = True
        delivery = importlib.import_module(f.NAME + ".delivery")
        with patch.object(delivery, "download_audio", new=AsyncMock(side_effect=RuntimeError("private"))):
            result = json.loads(await self.star._tools.action(f.FakeEvent(), "preview", "song"))
        self.assertIs(result["ok"], False)
        self.assertIs(result["audioSent"], False)
        self.assertEqual(result["status"], "failed")

    async def test_each_summary_selects_html_template_without_fallback(self):
        renderer = render.Renderer()
        self.addAsyncCleanup(renderer.close)
        renderer._host.get = AsyncMock(return_value=object())
        target = Path(self.tmp.name) / "summary.png"
        async def capture(*args):
            target.write_bytes(b"fixture")
            return (100, 100)
        renderer._capture = AsyncMock(side_effect=capture)
        for theme in ("classic", "apple", "nebula", "multi"):
            self.assertTrue(await renderer._render_html("summary",
                {"title":"状态","rows":["item"]}, str(target), {"uiTheme":theme}))
            self.assertEqual(renderer._capture.call_args.args[2].name, "qqmusic-summary.html")
