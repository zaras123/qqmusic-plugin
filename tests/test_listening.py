"""Native Python task commands and real AstrBot handlers; upstream writes are never contacted."""
from __future__ import annotations

import importlib
import re
import unittest
from unittest.mock import AsyncMock

from aiohttp import web
from tests import test_astrbot as fixture

L = importlib.import_module(f"{fixture.NAME}.listening")


class ParsingTests(unittest.TestCase):
    def test_all_advertised_examples_parse(self):
        for line in L.HELP.splitlines():
            if not line.startswith("#"):
                continue
            for command in line.split(" / "):
                self.assertNotEqual(L.parse_command(command)["action"], "invalid", command)
        self.assertEqual(L.parse_command("#QQM刷歌 NE 10 12345 确认")["platform"], "netease")
        self.assertEqual(L.parse_command("#qqm刷歌每天 QQ 周杰伦 确认")["platform"], "qq")
        self.assertEqual(L.parse_command("#qqm刷歌每天 网易云 专辑 叶惠美 30分 20次 08:30 确认")["totalRounds"], 20)

    def test_missing_confirmation_and_invalid_parameters_are_not_commands_to_execute(self):
        for text in ["#qqm刷歌 网易云 10 晴天", "#qqm刷歌 网易云 10 确认", "#qqm刷歌 酷狗 0 确认", "#qqm刷歌 酷狗 1.5 确认",
                     "#qqm刷歌 酷狗 10 晴天 确认", "#qqm刷歌停止", "#qqm平台任务 酷狗 自动", "#qqm平台任务 网易云 每天 25:00 确认",
                     "#qqm平台任务 酷狗 自动 9007199254740992 确认", "#qqm平台任务 网易云 自动 42 确认", "#qqm平台任务 QQ 自动 确认",
                     "#qqm刷歌 酷狗 " + "9" * 5000 + " 确认"]:
            self.assertEqual(L.parse_command(text)["action"], "invalid", text[:100])
        for text in ["#qqm听歌", "#qqm平台", "#qqm点歌 晴天", "#听1"]:
            self.assertIsNone(L.parse_command(text))

    def test_new_tasks_do_not_overlap_source_selection(self):
        self.assertIsNone(fixture.features.EXTRA_RE.fullmatch("#qqm平台任务 网易云 自动 确认"))
        self.assertIsNotNone(fixture.features.EXTRA_RE.fullmatch("#qqm平台"))

    def test_unknown_statistics_and_uncertain_results_are_not_claimed_as_credited(self):
        job = {"id": "fixture-job", "platform": "netease", "status": "partial", "metric": "unavailable", "submittedSeconds": 60,
               "requestedSeconds": 60, "confirmedDelta": 0, "reason": "statistics-unavailable"}
        text = L.format_job(job)
        self.assertIn("无法核对", text)
        self.assertNotIn("统计增量：0秒", text)
        task = L.format_task({"id": "fixture-task", "platform": "netease", "status": "partial", "actions": [{"id": "daily", "state": "uncertain"}]})
        self.assertIn("结果不确定", task)
        self.assertNotIn("刷歌成功", task)
        self.assertNotIn("private-secret", L.error_text(Exception("cookie=private-secret")))


class ClientTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.calls = []
        self.bound = ""
        self.shared = False
        self.own = True
        self.job = {"id": "fixture-job", "platform": "netease", "status": "queued", "requestedSeconds": 60, "submittedSeconds": 0, "confirmedDelta": 0}
        self.task = {"id": "fixture-task", "platform": "netease", "status": "queued", "actions": []}
        self.client = L.ListeningClient(self.call)

    async def call(self, route, data, method, user, **options):
        self.calls.append((route, data, method, user, options))
        if route == "/login/status":
            result = {"userKey": self.bound or user, "tokenKind": "guest" if self.bound else "master", "bound": bool(self.bound), "tokenShared": self.shared, "tokenId": self.bound}
        elif route in ("/netease/status", "/kugou/status"):
            result = {"loggedIn": True, "hasOwn": self.own, "source": "user" if self.own else "shared-file"}
        elif route == "/listening/target":
            result = [{"songmid": "12345", "title": "测试歌", "artist": "测试歌手"}]
        elif route in ("/listening/start", "/listening/stop", "/listening/job"):
            result = self.job
        elif route == "/listening/jobs":
            result = [self.job]
        elif route == "/listening/plans":
            result = []
        elif route == "/listening/tasks/jobs":
            result = [self.task]
        elif route in ("/listening/tasks/run", "/listening/tasks/job", "/listening/tasks/stop"):
            result = self.task
        elif route == "/listening/tasks/settings/save":
            result = {"enabled": data["enabled"], "scheduleTime": data["scheduleTime"]}
        else:
            raise AssertionError("unexpected fixture route: " + route)
        return {"result": 100, "data": result}

    async def run_command(self, command, **context):
        return await self.client.execute(L.parse_command(command), user_key="alice", message_id="one", self_id="fixture-bot", is_admin=True, **context)

    async def test_start_uses_personal_scope_and_stable_message_id(self):
        await self.run_command("#qqm刷歌 网易云 1 晴天 确认")
        await self.run_command("#qqm刷歌 网易云 1 晴天 确认")
        writes = [c for c in self.calls if c[0] == "/listening/start"]
        self.assertEqual(writes[0][1]["id"], "12345")
        self.assertEqual(writes[0][1]["requestId"], writes[1][1]["requestId"])
        for route, data, method, user, options in self.calls:
            self.assertEqual(user, "alice")
            self.assertEqual(options, {"timeout_s": 20, "shared": False})
            if method == "post":
                self.assertEqual(data["confirm"], 1)

    async def test_unconfirmed_or_nonadmin_calls_cannot_make_requests(self):
        command = L.parse_command("#qqm刷歌 酷狗 1 确认")
        with self.assertRaisesRegex(L.ListeningError, "admin-required"):
            await self.client.execute(command, user_key="alice")
        command["confirmed"] = False
        with self.assertRaisesRegex(L.ListeningError, "confirmation-required"):
            await self.client.execute(command, user_key="alice", is_admin=True)
        await self.run_command("#qqm平台任务 酷狗 自动")
        self.assertEqual(self.calls, [])

    async def test_independent_bound_slot_is_confirmed_but_shared_tokens_are_rejected(self):
        self.bound = "independent-slot"
        text = await self.run_command("#qqm刷歌 酷狗 1 确认")
        self.assertIn("绑定槽", text)
        self.assertTrue(all(c[3] == self.bound for c in self.calls[1:]))
        self.calls.clear()
        self.shared = True
        with self.assertRaisesRegex(L.ListeningError, "shared-token-readonly"):
            await self.run_command("#qqm平台任务 酷狗 自动 确认")
        self.assertEqual([c[0] for c in self.calls], ["/login/status"])

    async def test_platform_credentials_cannot_fall_back_to_public_account(self):
        self.own = False
        for command in ["#qqm刷歌 网易云 1 晴天 确认", "#qqm刷歌 酷狗 1 确认"]:
            with self.assertRaisesRegex(L.ListeningError, "login-required"):
                await self.run_command(command)
        self.assertFalse(any(c[2] == "post" for c in self.calls))

    async def test_foreign_ids_never_reach_stop_or_get_endpoints(self):
        for command in ["#qqm刷歌停止 foreign-id 确认", "#qqm刷歌刷新 foreign-id", "#qqm平台任务 停止 foreign-id 确认", "#qqm平台任务 状态 foreign-id"]:
            with self.assertRaisesRegex(L.ListeningError, "not-owned"):
                await self.run_command(command)
        self.assertFalse(any(c[2] == "post" or c[0].endswith("/job") for c in self.calls))

    async def test_daily_tasks_have_explicit_confirmed_mutations(self):
        await self.run_command("#qqm平台任务 网易云 每天 09:30 确认")
        write = self.calls[-1]
        self.assertEqual(write[0], "/listening/tasks/settings/save")
        self.assertEqual(write[1]["scheduleTime"], "09:30")
        self.assertTrue(write[1]["enabled"])
        await self.run_command("#qqm平台任务 网易云 关闭 确认")
        self.assertFalse(self.calls[-1][1]["enabled"])
        await self.run_command("#qqm平台任务 网易云 自动 确认")
        await self.run_command("#qqm平台任务 网易云 自动 确认")
        writes = [c for c in self.calls if c[0] == "/listening/tasks/run"]
        self.assertEqual(writes[0][1]["requestId"], writes[1][1]["requestId"])


class HandlerTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await fixture.AstrBotTests.asyncSetUp(self)
        self.config.update(forceMasterAccount=True, publicAccount="fixture-public-account")
        self.bound = ""

    async def api(self, req):
        if req.path not in ("/login/status", "/netease/status", "/listening/target", "/listening/start", "/listening/tasks/run"):
            return await fixture.AstrBotTests.api(self, req)
        body = await req.json() if req.method == "POST" else dict(req.query)
        self.calls.append((req.method, req.path, body, req.headers.get("x-qqmusic-user")))
        if req.path == "/login/status":
            payload = {"userKey": self.bound or body.get("userKey"), "tokenKind": "guest" if self.bound else "master", "tokenId": self.bound, "bound": bool(self.bound), "tokenShared": False}
        elif req.path == "/netease/status":
            payload = {"loggedIn": True, "hasOwn": True, "source": "user"}
        elif req.path == "/listening/target":
            payload = [{"songmid": "12345", "title": "测试歌", "artist": "测试歌手"}]
        elif req.path == "/listening/tasks/run":
            payload = {"id": "fixture-task", "platform": "netease", "status": "queued", "actions": []}
        else:
            payload = {"id": "fixture-job", "platform": "netease", "status": "queued", "requestedSeconds": 60, "submittedSeconds": 0, "confirmedDelta": 0}
        return web.json_response({"result": 100, "data": payload})

    async def test_handler_rejects_nonadmins_even_when_called_directly(self):
        event = fixture.FakeEvent("#qqm平台任务 网易云 自动 确认")
        await self.star.listening_commands(event)
        self.assertTrue(event.stopped)
        self.assertIn("仅限管理员", event.text)
        self.assertEqual(self.calls, [])

    async def test_native_handler_uses_personal_http_scope_and_no_shared_account(self):
        event = fixture.FakeEvent("#qqm刷歌 网易云 1 晴天 确认", admin=True)
        await self.star.listening_commands(event)
        self.assertTrue(event.stopped)
        self.assertIn("排队中", event.text)
        user = self.star._user_key(event)
        self.assertTrue(self.calls)
        self.assertTrue(all(c[2].get("userKey") == user and c[3] == user for c in self.calls))
        self.assertFalse(any("publicUserKey" in c[2] or c[3] == "fixture-public-account" for c in self.calls))
        write = self.calls[-1]
        self.assertEqual(write[:2], ("POST", "/listening/start"))
        self.assertEqual(write[2]["confirm"], 1)

    async def test_new_task_handler_and_old_platform_handler_cannot_both_execute(self):
        event = fixture.FakeEvent("#qqm平台任务 网易云 自动 确认", admin=True)
        await self.star.migrated_commands(event)
        self.assertEqual(self.calls, [])
        await self.star.listening_commands(event)
        self.assertIn("排队中", event.text)
        self.assertEqual([c[1] for c in self.calls], ["/login/status", "/listening/tasks/run"])

    async def test_bound_slot_is_supported_and_exception_payloads_are_never_echoed(self):
        self.bound = "independent-slot"
        event = fixture.FakeEvent("#qqm平台任务 网易云 自动 确认", admin=True)
        await self.star.listening_commands(event)
        self.assertIn("绑定槽", event.text)
        self.assertEqual(self.calls[-1][3], self.bound)
        self.star._listening.execute = AsyncMock(side_effect=Exception("Cookie: fixture-secret"))
        other = fixture.FakeEvent("#qqm平台任务 网易云 自动 确认", admin=True)
        await self.star.listening_commands(other)
        self.assertNotIn("fixture-secret", other.text)
        self.assertIn("请求未完成", other.text)


if __name__ == "__main__":
    unittest.main()
