"""Personal listening and daily task commands; execution and scheduling live in the API."""
from __future__ import annotations

import hashlib
import json
import re
from uuid import uuid4
from typing import Any, Awaitable, Callable

from . import api

COMMAND_RE = re.compile(r"^#?(?:qqm|qq音乐)(?:刷歌|平台任务)[\s\S]*$", re.I)
PLATFORMS = {"qq": "qq", "qq音乐": "qq", "网易云": "netease", "网易": "netease", "ne": "netease", "netease": "netease", "酷狗": "kugou", "kg": "kugou", "kugou": "kugou"}
LABELS = {"qq": "QQ音乐", "netease": "网易云", "kugou": "酷狗"}
ACTIVE = {"queued", "running", "verifying", "stopping"}
ID_RE = re.compile(r"[A-Za-z0-9_.-]{1,80}")
HELP = """平台听歌与每日任务（管理员）
#qqm刷歌 网易云 10 晴天 确认
#qqm刷歌 酷狗 10 确认
#qqm刷歌 QQ 10 晴天 确认
#qqm刷歌状态 网易云
#qqm刷歌统计 网易云
#qqm刷歌刷新 网易云
#qqm刷歌停止 网易云 确认
#qqm刷歌记录
#qqm刷歌每天 网易云 周杰伦 确认
#qqm刷歌每天 网易云 专辑 叶惠美 30分 20次 08:30 确认
#qqm刷歌每天 酷狗 确认
#qqm刷歌计划列表
#qqm刷歌暂停 确认 / #qqm刷歌继续 确认
#qqm平台任务 网易云
#qqm平台任务 网易云 自动 确认
#qqm平台任务 酷狗 自动 确认
#qqm平台任务 网易云 每天 08:00 确认
#qqm平台任务 网易云 关闭 确认
#qqm平台任务 网易云 设置
#qqm平台任务 状态 酷狗
#qqm平台任务 停止 酷狗 确认
#qqm平台任务 记录

只使用本人账号或独立 Token 绑定槽；不借用公共账号。
后台不播放音频；已接收不代表已计入。统计缺失或单位不明确时显示无法核对。
自动任务包含签到和已达标奖励领取；广告、评论、分享、邀请和付费任务需在平台实际完成。
每日任务默认关闭，按北京时间触发，旧请求超时或中断后不自动重放。"""


class ListeningError(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.listening_code = code


def _bad(message: str) -> dict:
    return {"action": "invalid", "message": message}


def _confirmed(args: list[str]) -> bool:
    if args and args[-1].lower() in ("确认", "confirm"):
        args.pop()
        return True
    return False


def _number(raw: str, maximum: int = 1440) -> bool:
    return bool(re.fullmatch(r"[1-9][0-9]{0,15}", raw)) and int(raw) <= maximum


def parse_command(text: str) -> dict | None:
    raw = str(text or "").strip()
    if not COMMAND_RE.fullmatch(raw):
        return None
    if len(raw) > 2048:
        return _bad("命令过长，请缩短歌曲或目标名称")
    match = re.match(r"^#?(?:qqm|qq音乐)(刷歌|平台任务)([\s\S]*)$", raw, re.I)
    family, tail = match.groups()
    tail = tail.strip()
    if not tail or tail == "帮助":
        return {"action": "help"}
    args = tail.split()
    if family == "平台任务":
        return _parse_tasks(args)
    control = re.fullmatch(r"(状态|记录|刷新|停止|统计)(?:\s+(.*))?", tail)
    if control:
        action = {"状态": "status", "记录": "list", "刷新": "refresh", "停止": "stop", "统计": "profile"}[control[1]]
        rest = (control[2] or "").split()
        confirmed = _confirmed(rest) if action == "stop" else False
        if len(rest) > 1 or action == "stop" and not confirmed or action == "list" and rest:
            return _bad("请使用完整任务编号或平台名；停止任务需在末尾加「确认」")
        selector = rest[0] if rest else ""
        platform = PLATFORMS.get(selector.lower())
        if action == "profile":
            return {"action": action, "platform": platform or "qq"} if not selector or platform else _bad("请选择 QQ、网易云或酷狗")
        if selector and not platform and not ID_RE.fullmatch(selector):
            return _bad("请选择 QQ、网易云、酷狗或完整任务编号")
        return {"action": action, **({"platform": platform} if platform else {"id": selector} if selector else {}), "confirmed": confirmed}
    if tail in ("计划", "计划列表"):
        return {"action": "plan-list"}
    operation = re.fullmatch(r"(?:计划)?(暂停|继续|立即|删除)(?:\s+(.+?))?\s+(确认|confirm)", tail, re.I)
    if operation:
        return {"action": "plan-action", "operation": {"暂停": "pause", "继续": "resume", "立即": "run", "删除": "remove"}[operation[1]], "selector": operation[2] or "", "confirmed": True}
    if tail.startswith("每天"):
        if not _confirmed(args):
            return _bad("每日计划需在末尾加「确认」")
        args[0] = args[0][2:]
        args = [s for s in args if s]
        time, rounds, minutes = "00:05", "一直", ""
        if args and re.fullmatch(r"\d{1,2}:\d{2}", args[-1]):
            time = args.pop().zfill(5)
        if args and re.fullmatch(r"\d+次|一直|每天", args[-1]):
            rounds = args.pop()
        if args and (duration := re.fullmatch(r"(\d+)(分|分钟|小时|h)", args[-1], re.I)):
            args.pop()
            minutes = str(int(duration[1]) * (60 if duration[2].lower() in ("小时", "h") else 1))
        if not args:
            return _bad("每日计划需填写平台和歌名、歌手或专辑")
        platform = PLATFORMS.get(args[0].lower(), "qq")
        if args[0].lower() in PLATFORMS:
            args.pop(0)
        if platform == "kugou" and not args:
            args = ["歌曲", "累计时长"]
        target_type = args.pop(0) if args and args[0] in ("歌曲", "专辑", "歌手") else "歌手"
        return parse_command(f"#qqm刷歌计划 {LABELS[platform]} {target_type} {' '.join(args)} {minutes or ('1440' if platform == 'kugou' else '60')} {rounds} {time} 确认")
    if tail.startswith("计划"):
        full = re.fullmatch(r"计划\s+(?:(QQ(?:音乐)?|网易云|网易|netease|ne|酷狗|kg)\s+)?(歌曲|专辑|歌手)\s+(.+?)\s+(\d+)\s+(一直|每天|\d+次)(?:\s+(\d{2}:\d{2}))?\s+(确认|confirm)", tail, re.I)
        if not full:
            return _bad("计划格式：#qqm刷歌计划 网易云 歌手 周杰伦 60 一直 00:05 确认")
        platform = PLATFORMS.get((full[1] or "qq").lower())
        minutes, time = full[4], full[6] or "00:05"
        rounds = full[5]
        if not _number(minutes) or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", time) or rounds.endswith("次") and not _number(rounds[:-1], 3650):
            return _bad("请核对分钟数、轮数和每天时间")
        if platform == "kugou" and full[2] != "歌曲":
            return _bad("酷狗只同步累计时长，不支持歌手或专辑轮换")
        return {"action": "plan-add", "platform": platform, "targetType": {"歌曲": "song", "专辑": "album", "歌手": "singer"}[full[2]], "target": full[3], "roundSeconds": int(minutes) * 60,
                "repeat": "rounds" if rounds.endswith("次") else "continuous", "totalRounds": int(rounds[:-1]) if rounds.endswith("次") else 3650, "scheduleTime": time, "confirmed": True}
    if not _confirmed(args):
        return _bad("启动任务需在末尾加「确认」，例如 #qqm刷歌 网易云 10 晴天 确认")
    platform = PLATFORMS.get(args[0].lower()) if args else None
    if platform:
        args.pop(0)
    platform = platform or "qq"
    minutes = args.pop(0) if args else ""
    target = " ".join(args)
    if not _number(minutes) or platform != "kugou" and (not target or len(target) > 200) or platform == "kugou" and target:
        return _bad("分钟数应为 1～1440；QQ 和网易云需要歌曲，酷狗只需分钟数")
    return {"action": "start", "platform": platform, "minutes": int(minutes), "target": target, "confirmed": True}


def _parse_tasks(args: list[str]) -> dict:
    if args[0] in ("状态", "记录", "停止"):
        operation = {"状态": "status", "记录": "records", "停止": "stop"}[args.pop(0)]
        confirmed = _confirmed(args)
        if len(args) > 1 or operation == "stop" and not confirmed or operation == "records" and args:
            return _bad("请用「状态」「记录」或「停止 平台 确认」")
        selector = args[0] if args else ""
        platform = PLATFORMS.get(selector.lower())
        if platform == "qq" or selector and not platform and not ID_RE.fullmatch(selector):
            return _bad("平台任务支持网易云、酷狗或完整任务编号")
        return {"action": "platform-tasks", "operation": operation, **({"platform": platform} if platform else {"id": selector} if selector else {}), "confirmed": confirmed}
    platform = PLATFORMS.get(args.pop(0).lower())
    if platform not in ("netease", "kugou"):
        return _bad("平台任务只支持网易云、酷狗")
    if not args:
        return {"action": "platform-tasks", "operation": "inspect", "platform": platform}
    op = args.pop(0)
    if op == "设置" and not args:
        return {"action": "platform-tasks", "operation": "settings", "platform": platform}
    if not _confirmed(args):
        return _bad("执行或修改平台任务需在末尾加「确认」")
    if op == "关闭" and not args:
        return {"action": "platform-tasks", "operation": "disable", "platform": platform, "confirmed": True}
    time = args.pop(0) if op == "每天" and args and ":" in args[0] else "08:00"
    if op not in ("自动", "每天") or not re.fullmatch(r"(?:[01]\d|2[0-3]):[0-5]\d", time):
        return _bad("支持：自动、每天、关闭、设置；时间按 HH:MM 填写")
    mixsongid = args[0] if len(args) == 1 else ""
    if args and (platform != "kugou" or len(args) != 1 or not _number(mixsongid, 9007199254740991)):
        return _bad("酷狗可选歌曲编号必须为正整数；网易云无需额外参数")
    return {"action": "platform-tasks", "operation": "enable" if op == "每天" else "run", "platform": platform, "scheduleTime": time, "mixsongid": mixsongid, "confirmed": True}


def duration(value: Any) -> str:
    if type(value) is not int or value < 0:
        return "未取得"
    hours, rest = divmod(value, 3600)
    minutes, seconds = divmod(rest, 60)
    return (f"{hours}小时" if hours else "") + (f"{minutes}分" if minutes else "") + (f"{seconds}秒" if seconds or not value else "")


def format_job(job: dict) -> str:
    if not isinstance(job, dict) or not ID_RE.fullmatch(str(job.get("id", ""))):
        raise ListeningError("invalid-response")
    status = {"queued": "排队中", "running": "提交中", "verifying": "核对统计", "stopping": "停止中", "completed": "平台增量已确认", "partial": "增量未完全确认", "failed": "失败", "stopped": "已停止", "interrupted": "已中断"}.get(job.get("status"), "待核对")
    confirmed = "无法核对" if job.get("metric") == "unavailable" else duration(job.get("confirmedDelta"))
    return "\n".join([f"{LABELS.get(job.get('platform'), '平台')} · {status}", f"任务：{job['id']}", f"歌曲：{job.get('songTitle') or job.get('songmid') or '累计时长'}",
                      f"请求新增：{duration(job.get('requestedSeconds'))}", f"平台已确认接收：{duration(job.get('submittedSeconds'))}", f"平台统计增量：{confirmed}",
                      *( ["说明：统计暂不可核对，或平台响应未确认；可稍后刷新，不会重发旧批次"] if job.get("reason") else [] ), "已接收不等于已计入；增量可能包含其他客户端播放。"])


def format_plan(plan: dict) -> str:
    return f"{LABELS.get(plan.get('platform'), '平台')} · {plan.get('statusLabel', '待核对')}\n计划：{plan['id']}\n目标：{plan.get('target', '')}\n每轮：{duration(plan.get('roundSeconds'))}\n每天：{plan.get('scheduleTime')}（北京时间）\n轮次：{plan.get('roundDisplay', '')}"


def format_task(run: dict) -> str:
    if not isinstance(run, dict) or not ID_RE.fullmatch(str(run.get("id", ""))) or not isinstance(run.get("actions"), list):
        raise ListeningError("invalid-response")
    status = {"queued": "排队中", "running": "执行中", "stopping": "停止中", "completed": "本轮处理结束", "partial": "部分项目未确认", "failed": "执行失败", "stopped": "已停止", "interrupted": "已中断"}.get(run.get("status"), "待核对")
    states = {"pending": "正在等待回执", "accepted": "平台确认成功", "already": "平台确认已完成", "skipped": "暂无可领取项或前置未确认", "rejected": "平台拒绝或不具备资格", "uncertain": "结果不确定，不会重试"}
    lines = [f"{LABELS.get(run.get('platform'), '平台')}平台任务 · {status}", f"任务：{run['id']}"]
    lines += [f"{a.get('title') or a.get('id')}：{states.get(a.get('state'), '待核对')}" + ("（今日已有记录，未重复提交）" if a.get("code") == "daily-no-replay" else "") for a in run["actions"]]
    if run.get("reason"):
        lines.append("本轮未全部确认，请检查登录状态或稍后核对；旧请求不会重放。")
    return "\n".join(lines + ["查看：#qqm平台任务 状态；平台资格和最终发放以平台回执为准。"])


def error_text(error: Exception) -> str:
    payload = getattr(error, "payload", None)
    code = getattr(error, "listening_code", "") or (payload.get("code") if isinstance(payload, dict) else "")
    return {"admin-required": "平台听歌和每日任务仅限管理员使用。", "confirmation-required": "执行或修改任务需在命令末尾加「确认」。", "login-required": "请先登录本人对应平台账号，再启动任务。", "account-busy": "该平台账号已有执行中的任务，请先查看状态。", "shared-token-readonly": "共享 Token 不能执行账号任务，请使用绑定本人账号的独立 Token。",
            "bound-account-mismatch": "API 返回的账号槽未确认独立绑定关系，请核对 API Token。", "not-owned": "当前账号没有这条任务。", "no-task": "当前账号没有可查询的任务。", "no-plan": "当前账号没有匹配的每日计划。", "plan-ambiguous": "有多个匹配计划，请填写完整计划编号或目标名。",
            "statistics-unavailable": "平台未提供可核对的时长，未宣称时长已计入。", "invalid-response": "API 返回的数据不完整，请更新 API 并核对任务状态。", "target-not-found": "没有找到目标歌曲、专辑或歌手，请补充完整名称。",
            "token-scope-changed": "Token 已停用或改绑，自动计划已暂停。", "master-required": "需要管理 Token 或绑定本人账号的独立 Token。", "account-changed": "登录账号已更换，任务已停止。"}.get(code, "任务请求未完成，请检查 API 和登录状态，先查询进度，不要反复启动同一任务。")


class ListeningClient:
    def __init__(self, call: Callable[..., Awaitable] | None = None):
        self.call = call
        self.starting: set[str] = set()

    async def invoke(self, route: str, data: dict, method: str, user_key: str) -> Any:
        result = await (self.call or api.request)(route, data, method, user_key, timeout_s=20, shared=False)
        if not isinstance(result, dict) or result.get("result") != 100:
            raise ListeningError("invalid-response")
        return result.get("data")

    async def execute(self, command: dict, *, user_key: str, message_id: str = "", self_id: str = "", is_admin: bool = False) -> str:
        if command["action"] == "help":
            return HELP
        if command["action"] == "invalid":
            return command["message"]
        if not user_key:
            raise ListeningError("missing-user")
        if not is_admin:
            raise ListeningError("admin-required")
        mutation = command["action"] in ("start", "stop", "plan-add", "plan-action") or command["action"] == "platform-tasks" and command.get("operation") in ("run", "stop", "enable", "disable")
        if mutation and command.get("confirmed") is not True:
            raise ListeningError("confirmation-required")
        scope = await self.invoke("/login/status", {}, "get", user_key)
        actual = scope.get("userKey") if isinstance(scope, dict) else None
        if not isinstance(actual, str) or not actual or len(actual) > 128:
            raise ListeningError("invalid-response")
        bound = scope.get("tokenKind") == "guest" and scope.get("bound") is True
        if bound and (scope.get("tokenShared") is True or scope.get("tokenId") != actual):
            raise ListeningError("shared-token-readonly")
        if actual != user_key and not (is_admin and bound and scope.get("tokenShared") is not True and scope.get("tokenId") == actual):
            raise ListeningError("bound-account-mismatch")
        note = "执行账号：当前独立 API Token 的绑定槽\n" if actual != user_key else ""
        return note + await self._execute(command, actual, message_id, self_id)

    async def _execute(self, command: dict, user: str, message: str, self_id: str) -> str:
        action, platform = command["action"], command.get("platform", "qq")
        invoke = lambda route, data=None, method="get": self.invoke(route, data or {}, method, user)
        if action in ("start", "profile", "plan-add") and platform in ("netease", "kugou"):
            account = await invoke(f"/{platform}/status")
            if not isinstance(account, dict) or account.get("loggedIn") is not True or account.get("hasOwn") is not True or account.get("source") != "user":
                raise ListeningError("login-required")
        if action == "platform-tasks":
            return await self._tasks(command, user, message, self_id)
        if action == "start":
            if user in self.starting:
                raise ListeningError("account-busy")
            self.starting.add(user)
            try:
                data = {"platform": platform, "minutes": command["minutes"], "confirm": 1}
                if platform != "kugou":
                    tracks = await invoke("/listening/target", {"platform": platform, "targetType": "song", "target": command["target"]})
                    if not isinstance(tracks, list) or not tracks:
                        raise ListeningError("target-not-found")
                    track = tracks[0]
                    track_id = str(track.get("songmid", "")) if isinstance(track, dict) else ""
                    valid_id = bool(re.fullmatch(r"[1-9]\d{0,15}", track_id)) and int(track_id) <= 9007199254740991 if platform == "netease" else bool(re.fullmatch(r"[A-Za-z0-9]{10,32}", track_id))
                    if not valid_id:
                        raise ListeningError("invalid-response")
                    data.update(id=track_id, title=str(track.get("title", ""))[:300], artist=str(track.get("artist", ""))[:500])
                data["requestId"] = self._request_id("listen", [self_id, user, message or str(uuid4()), platform, command["minutes"], command["target"]])
                return format_job(await invoke("/listening/start", data, "post"))
            finally:
                self.starting.discard(user)
        if action == "profile":
            profile = await invoke("/listening/profile", {"platform": platform})
            if not isinstance(profile, dict):
                raise ListeningError("invalid-response")
            if profile.get("metric") == "unavailable" and profile.get("seconds") is None:
                return "网易云未返回单位明确的收听统计，当前无法核对；不会显示为零或宣称已计入。"
            if profile.get("metric") not in ("today", "total") or type(profile.get("seconds")) is not int or not 0 <= profile["seconds"] <= 9007199254740991:
                raise ListeningError("invalid-response")
            return f"{LABELS[platform]} · {'今日' if profile['metric'] == 'today' else '累计'}听歌时长：{duration(profile['seconds'])}"
        if action.startswith("plan-"):
            if action == "plan-add":
                return "刷歌计划已创建\n" + format_plan(await invoke("/listening/plan/add", {**command, "confirm": 1}, "post"))
            plans = await invoke("/listening/plans", {"all": 0})
            if not isinstance(plans, list):
                raise ListeningError("invalid-response")
            if action == "plan-list":
                return "\n\n".join(map(format_plan, plans)) or "当前账号还没有刷歌计划"
            matching = [p for p in plans if not command["selector"] or command["selector"] in (p.get("id"), p.get("target"))]
            if len(matching) != 1:
                raise ListeningError("plan-ambiguous" if matching else "no-plan")
            result = await invoke("/listening/plan/action", {"id": matching[0]["id"], "action": command["operation"], "confirm": 1}, "post")
            return "计划已删除" if result.get("removed") else format_plan(result)
        jobs = await invoke("/listening/jobs")
        if not isinstance(jobs, list):
            raise ListeningError("invalid-response")
        if action == "list":
            return "\n\n".join(format_job(j) for j in jobs[:5]) or "当前账号还没有听歌任务"
        candidates = [j for j in jobs if j["id"] == command["id"]] if command.get("id") else [j for j in jobs if not command.get("platform") or j.get("platform") == platform]
        job = next((j for j in candidates if (j.get("status") not in ACTIVE if action == "refresh" else j.get("status") in ACTIVE)), candidates[0] if candidates else None)
        if not job:
            raise ListeningError("not-owned" if command.get("id") else "no-task")
        if action == "stop":
            return format_job(await invoke("/listening/stop", {"id": job["id"], "confirm": 1}, "post"))
        if action == "refresh" and job.get("status") in ACTIVE:
            return "任务仍在执行，请先查看状态；结束后再刷新统计。"
        return format_job(await invoke("/listening/job", {"id": job["id"], **({"refresh": 1} if action == "refresh" else {})}))

    @staticmethod
    def _request_id(kind: str, parts: list) -> str:
        return "bot-" + kind + "-" + hashlib.sha256(json.dumps(parts, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()

    async def _tasks(self, command: dict, user: str, message: str, self_id: str) -> str:
        op, platform = command["operation"], command.get("platform", "netease")
        invoke = lambda route, data=None, method="get": self.invoke(route, data or {}, method, user)
        if op == "inspect":
            data = await invoke("/listening/tasks", {"platform": platform})
            if not isinstance(data, dict) or not isinstance(data.get("tasks"), list):
                raise ListeningError("invalid-response")
            return "\n".join([f"{LABELS[platform]}平台任务中心", *[f"{t['title']}：{'需在平台内实际完成' if not t.get('automatic') else '暂无待领取项' if t.get('ready') is False else '可尝试自动执行'}" + ("；" + t["hint"] if t.get("hint") else "") for t in data["tasks"]], *(data.get("warnings") or [])])
        if op in ("settings", "enable", "disable"):
            data = await invoke("/listening/tasks/settings", {"platform": platform}) if op == "settings" else await invoke("/listening/tasks/settings/save", {"platform": platform, "enabled": op == "enable", "scheduleTime": command.get("scheduleTime", "08:00"), **({"mixsongid": command["mixsongid"]} if command.get("mixsongid") else {}), "confirm": 1}, "post")
            if type(data.get("enabled")) is not bool or not isinstance(data.get("scheduleTime"), str):
                raise ListeningError("invalid-response")
            return f"{LABELS[platform]}每日平台任务：{'已开启' if data['enabled'] else '已关闭'}\n每天 {data['scheduleTime']}（北京时间）\n最近任务：{data.get('lastRun') or '尚未触发'}"
        if op == "run":
            data = {"platform": platform, "confirm": 1, "requestId": self._request_id("task", [self_id, user, message or str(uuid4()), platform, command.get("mixsongid", "")])}
            if command.get("mixsongid"):
                data["mixsongid"] = command["mixsongid"]
            return format_task(await invoke("/listening/tasks/run", data, "post"))
        jobs = await invoke("/listening/tasks/jobs")
        if not isinstance(jobs, list):
            raise ListeningError("invalid-response")
        if op == "records":
            return "\n\n".join(format_task(j) for j in jobs[:5]) or "当前账号没有平台任务记录"
        candidates = [j for j in jobs if j["id"] == command["id"]] if command.get("id") else [j for j in jobs if not command.get("platform") or j.get("platform") == platform]
        job = next((j for j in candidates if j.get("status") in ACTIVE), candidates[0] if candidates else None)
        if not job:
            raise ListeningError("not-owned" if command.get("id") else "no-task")
        return format_task(await invoke("/listening/tasks/stop", {"id": job["id"], "confirm": 1}, "post") if op == "stop" else await invoke("/listening/tasks/job", {"id": job["id"]}))
