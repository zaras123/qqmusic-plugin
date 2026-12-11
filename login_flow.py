"""扫码登录域：任务注册、二维码轮询、登录成功处理。

这里只放**非装饰**的登录流程逻辑（AstrBot 的 handler 按定义模块绑定插件实例，
带 @filter 的命令入口必须留在 main.py）。方法通过 self 访问插件状态与工具，
由 QQMusicPlugin 以 mixin 方式继承 —— 拆分不改变任何运行行为。
"""
from __future__ import annotations

import asyncio
import os
import re
import time
from pathlib import Path
from uuid import uuid4

from astrbot.api.event import AstrMessageEvent
from astrbot.api.message_components import Image

from . import api as qqapi
from . import cards as cardlib
from .quality import QUALITY_LABEL

PLUGIN_DIR = str(Path(__file__).resolve().parent)


class LoginDomain:
    # ══════════════════ 扫码登录 ══════════════════

    # user_id -> {qrcodeID, timer, stopped}

    def _run_login_task(self, coro):
        task = asyncio.create_task(coro)
        self._login_tasks.add(task)
        task.add_done_callback(self._login_tasks.discard)
        return task

    def _stop_poll(self, user_id: str):
        t = self._active_logins.get(str(user_id))
        if t:
            t["stopped"] = True
            timer = t.get("timer") or t.get("task")
            if timer:
                timer.cancel()
            self._active_logins.pop(str(user_id), None)

    def _register_task(self, user_id: str, task: dict):
        # 并发注册防覆盖：同 user_id 若已有旧任务（两个通道先后发起时可能残留），
        # 先停旧任务再注册，避免旧任务 tick 把新任务条目 pop 掉导致轮询静默停止
        old = self._active_logins.get(user_id)
        if old is not None and old is not task:
            old["stopped"] = True
            t = old.get("timer") or old.get("task")
            if t is not None:
                try:
                    t.cancel()
                except Exception:
                    pass
        self._active_logins[user_id] = task

    def _pop_task_if_current(self, user_id: str, task: dict):
        # 仅当该任务仍是当前注册任务时才移除；旧任务（已被新任务覆盖）tick 不得误删
        if self._active_logins.get(user_id) is task:
            self._active_logins.pop(user_id, None)

    async def _save_qr_image(self, base64_str: str) -> str:
        import base64

        from .delivery import _write_bytes, get_temp_dir

        d = get_temp_dir(self._cfg(), PLUGIN_DIR)
        os.makedirs(d, exist_ok=True)
        file_path = os.path.join(d, f"qr_{uuid4().hex}.png")
        await asyncio.to_thread(_write_bytes, file_path, base64.b64decode(base64_str))
        return file_path

    async def _pick_login_success(self, body: dict) -> dict | None:
        data = qqapi.unwrap_data(body)
        uin = data.get("uin") or ""
        has_key = bool(data.get("hasKey", data.get("qm_keyst")))
        nick = data.get("nick") or ""
        channel = data.get("channel") or ""
        ok = (
            (data.get("status") == "success" and (uin or has_key))
            or (uin and has_key is True)
            or (data.get("login") is True and uin and has_key)
        )
        if not ok:
            return None
        if not channel:
            channel = "mqtt" if data.get("status") == "success" else "status"
        return {
            "ok": True,
            **data,
            "uin": uin,
            "nick": nick,
            "hasKey": has_key,
            "channel": channel,
        }

    async def _on_login_success(
        self, event: AstrMessageEvent, info: dict | None = None
    ):
        info = info or {}
        uin = info.get("uin") or ""
        nick = info.get("nick") or ""
        has_key = info.get("hasKey", True)
        user_key = self._user_key(event)
        if event.is_admin():
            self.config["lastLoginUserKey"] = user_key
            self.config.save_config()
        meta = None
        try:
            meta = await self._api.pull_login_meta(user_key)
        except Exception as e:
            self._log_warn(f"拉取登录态元信息失败: {e}")
        lines = ["✅ 登录成功"]
        if uin:
            lines.append(f"uin: {uin}")
        if nick:
            lines.append(f"昵称: {nick}")
        if has_key is False:
            lines.append("⚠️ 未拿到 key，付费曲可能仍无法播放")
        if meta and meta.get("hasRefresh"):
            lines.append("含 refresh 材料，过期可自动续期")
        else:
            lines.append("⚠️ 无 refresh，过期后需重新扫码")
        lines.append("正在生成状态卡片…")
        await self._reply(event, "\n".join(lines))
        await asyncio.sleep(0.4)
        try:
            data = await self._build_status_data(user_key)
            url = await self._render_card(event, data, "qqmusic-status")
            if url:
                await self._send_chain(event, Image.fromFileSystem(url))
            else:
                await self._reply(event, cardlib.format_status_text(data))
        except Exception as e:
            self._log_warn(f"登录后状态卡失败: {e}")
            await self._reply(
                event, "登录已成功，但状态卡渲染失败，可手动发送 #qqm状态"
            )

    def _safe_unlink(self, path: str):
        try:
            if os.path.exists(path):
                os.remove(path)
        except Exception:
            pass

    def _start_poll(
        self,
        event: AstrMessageEvent,
        qrcode_id: str,
        expires_in: int,
        poll_interval: float = 2.0,
    ):
        user_id = self._user_key(event)
        user_key = user_id
        started = time.time()
        max_sec = min(expires_in, 900)
        task = {
            "qrcodeID": qrcode_id,
            "stopped": False,
            "busy": False,
            "completeTried": 0,
            "statusBaseline": None,
            "notifiedScan": False,
            "failStreak": 0,
            "pollCount": 0,
            "pollInterval": poll_interval,
        }
        self._register_task(user_id, task)

        # 基线
        async def _baseline():
            try:
                st = await self._api.request("/login/status", {}, "get", user_key)
                d = (st or {}).get("data") or {}
                task["statusBaseline"] = {
                    "uin": str(d.get("uin") or ""),
                    "hasKey": bool(d.get("hasKey")),
                    "login": bool(d.get("login")),
                }
            except Exception:
                task["statusBaseline"] = {"uin": "", "hasKey": False, "login": False}

        self._run_login_task(_baseline())

        async def _finish_ok(info):
            if task["stopped"]:
                return
            task["stopped"] = True
            # 取消已调度的下一次轮询（对应原插件 finishOk 的 clearTimeout）
            timer = task.get("timer")
            if timer is not None:
                try:
                    timer.cancel()
                except Exception:
                    pass
            self._pop_task_if_current(user_id, task)
            await self._on_login_success(event, info)

        async def _tick():
            if task["stopped"]:
                return
            if task["busy"]:
                task["timer"] = loop.call_later(0.8, lambda: self._run_login_task(_tick()))
                return
            elapsed = time.time() - started
            if elapsed > max_sec:
                task["stopped"] = True
                self._pop_task_if_current(user_id, task)
                await self._reply(event, "二维码已过期，请重新 #qqm登录")
                return
            elapsed_ms = int(
                elapsed * 1000
            )  # API 要求毫秒（见开发指南 /login/qr/check）
            task["busy"] = True
            try:
                # isFirstScan 仅在第一次轮询为 true（后端据此建立扫码会话）；
                # 之后必须为 false，否则后端会误判为"二维码被另一个 APP 扫描"。
                is_first = task["pollCount"] == 0
                task["pollCount"] += 1
                body = await self._api.request(
                    "/login/qr/check",
                    {
                        "qrcodeID": qrcode_id,
                        "elapsed": elapsed_ms,
                        "isFirstScan": 1 if is_first else 0,
                        "completeTried": 1 if task["completeTried"] > 0 else 0,
                    },
                    "get",
                    user_key,
                )
                data = (body or {}).get("data") or {}
                status = data.get("status") or "wait"
                task["failStreak"] = 0
                # 占位伪扫码过滤：上游（腾讯 MQTT）可能在未扫码时推送无真实用户的
                # scanned 消息（scanUser.userID=0、仅 appName="QQ音乐"）。旧版 API
                # 无 hasUser 守卫会直接采纳，导致假"已扫码"并诱发后续 "scanned by
                # another APP"。真实扫码必带 userID（QQ 号）/openid/musicId。
                scan_user = data.get("scanUser") or {}
                try:
                    scan_uid = int(scan_user.get("userID") or 0)
                except (TypeError, ValueError):
                    scan_uid = 0
                real_scan = bool(
                    scan_uid > 0
                    or scan_user.get("openid")
                    or scan_user.get("musicId")
                    or scan_user.get("uin")
                )
                if status in ("scanned", "confirmed") and not real_scan:
                    # 伪扫码：忽略该状态，不提示、不触发 complete，继续等待真实扫码
                    self._log_info(
                        f"忽略伪扫码状态（scanUser 无真实用户: {str(scan_user)[:60]}）"
                    )
                    status = "wait"
                if status in ("scanned", "confirmed") and not task["notifiedScan"]:
                    task["notifiedScan"] = True
                if data.get("userMessage"):
                    msg = str(data["userMessage"])
                    # 同一条提示只转发一次，避免 API 缓存消息导致每 tick 刷屏
                    if task.get("lastUserMessage") != msg:
                        task["lastUserMessage"] = msg
                        await self._reply(event, msg)
                    # 致命消息：二维码已被其它 APP 扫描 / 已失效，轮询无法再完成
                    # （\binvalid\b 带词边界，避免 "token invalid" 类非致命提示误停）
                    if re.search(
                        r"scanned by another|已被其他|其他.*扫描|二维码.*失效|已失效|\binvalid\b",
                        msg,
                        re.IGNORECASE,
                    ):
                        task["stopped"] = True
                        self._pop_task_if_current(user_id, task)
                        await self._reply(
                            event,
                            "二维码已失效（可能被其它 APP 扫描），请重新发送 #qqm登录qq 获取新二维码",
                        )
                        return
                ok_info = await self._pick_login_success(body or {})
                if ok_info and ok_info.get("ok"):
                    # status=="success" 即登录完成（临时 key 稍后异步升级，hasKey 可能暂为
                    # False，见开发指南 FAQ"扫码成功但 hasKey=false"）——必须停止轮询
                    await _finish_ok(ok_info)
                    return
                if status in ("expired", "cancel", "loginFailed"):
                    task["stopped"] = True
                    self._pop_task_if_current(user_id, task)
                    await self._reply(
                        event,
                        "登录已取消或失败（二维码可能已过期），请重新 #qqm登录qq",
                    )
                    return
                if (
                    status in ("scanned", "confirmed")
                    and task["completeTried"] < 2
                    and elapsed > 10
                ):
                    task["completeTried"] += 1
                    try:
                        done = await self._api.request(
                            "/login/qr/complete",
                            {"qrcodeID": qrcode_id},
                            "post",
                            user_key,
                        )
                        info = await self._pick_login_success(done or {})
                        if info and info.get("ok") and info.get("hasKey"):
                            await _finish_ok(info)
                            return
                    except Exception:
                        pass
                if task["notifiedScan"] and elapsed > 12 and task["statusBaseline"]:
                    try:
                        st = await self._api.request("/login/status", {}, "get", user_key)
                        d = (st or {}).get("data") or {}
                        base = task["statusBaseline"]
                        changed = (
                            d.get("login")
                            and d.get("uin")
                            and d.get("hasKey")
                            and (
                                not base.get("login")
                                or not base.get("hasKey")
                                or str(d.get("uin")) != str(base.get("uin") or "")
                            )
                        )
                        if changed:
                            await _finish_ok(
                                {
                                    "uin": d.get("uin"),
                                    "nick": d.get("nick"),
                                    "hasKey": d.get("hasKey"),
                                    "channel": "status-poll",
                                }
                            )
                            return
                    except Exception:
                        pass
            except Exception as err:
                task["failStreak"] += 1
                if task["failStreak"] == 5:
                    await self._reply(event, f"轮询暂时失败：{err}（继续重试）")
                if task["failStreak"] >= 25:
                    task["stopped"] = True
                    self._pop_task_if_current(user_id, task)
                    await self._reply(event, "轮询失败过多，请检查 API 或自行获取ck")
                    return
            finally:
                task["busy"] = False
            if (
                not task["stopped"]
                and self._active_logins.get(user_id, {}).get("qrcodeID") == qrcode_id
            ):
                task["timer"] = loop.call_later(
                    task.get("pollInterval", 2), lambda: self._run_login_task(_tick())
                )

        loop = asyncio.get_event_loop()
        task["timer"] = loop.call_later(2, lambda: self._run_login_task(_tick()))

    async def _build_status_data(self, user_key: str = "") -> dict:

        cfg = self._cfg()
        status = {}
        cookie = {}
        api_ok = True
        api_error = ""
        try:
            st = await self._api.request("/login/status", {}, "get", user_key)
            status = (st or {}).get("data") or {}
        except Exception as e:
            api_ok = False
            api_error = str(e)
            status = {"login": False}
        try:
            c = await self._api.user_cookie(user_key)
            cookie = (
                (c or {}).get("server")
                if isinstance((c or {}).get("server"), dict)
                else (c or {}).get("data") or {}
            )
            if not isinstance(cookie, dict):
                cookie = {}
        except Exception:
            cookie = {}

        logged_in = bool(
            status.get("login") or (status.get("uin") and status.get("hasKey"))
        )
        uin = re.sub(
            r"\D",
            "",
            str(
                status.get("uin")
                or cookie.get("uin")
                or cookie.get("qqmusic_uin")
                or ""
            ),
        )
        key = cookie.get("qm_keyst") or cookie.get("qqmusic_key") or ""
        quality = cfg.get("quality") or "auto"
        quality_label = QUALITY_LABEL.get(quality, quality)

        # 资料
        nickname = "未登录"
        avatar_url = ""
        if logged_in and uin:
            try:
                body = await self._api.user_detail(uin, user_key)
                d = qqapi.unwrap_data(body)
                creator = d.get("creator") or d.get("base") or d
                nickname = (
                    (
                        creator.get("nick")
                        or creator.get("nickname")
                        or creator.get("name")
                        or d.get("nickname")
                        or d.get("nick")
                        or ""
                    )
                    if isinstance(creator, dict)
                    else ""
                )
                avatar_url = (
                    (
                        creator.get("headurl")
                        or creator.get("avatarUrl")
                        or creator.get("avatar")
                        or d.get("headurl")
                        or d.get("avatarUrl")
                        or ""
                    )
                    if isinstance(creator, dict)
                    else ""
                )
            except Exception:
                pass
            if not avatar_url and re.match(r"^\d{5,}$", str(uin)):
                avatar_url = f"https://q1.qlogo.cn/g?b=qq&nk={uin}&s=640"
            if not nickname:
                nickname = f"用户 {self._mask_uin(uin)}"
        else:
            avatar_url = cardlib.logo_url()

        vip_title = "普通用户"
        vip_state_text = "未开通 / 未检测"
        vip_expire_text = "登录后可解锁付费曲与更高音质解析"
        if not api_ok:
            vip_title = "API 异常"
            vip_state_text = "无法连接"
            vip_expire_text = api_error or "请检查 apiBase 与 API 是否启动"
        elif logged_in:
            vip_title = "已绑定账号"
            vip_state_text = "Key 可刷新" if status.get("hasRefresh") else "已登录"
            vip_expire_text = (
                f"Key 相关时效字段: {cookie.get('keyExpiresIn')}"
                if cookie.get("keyExpiresIn")
                else "建议定期 #qqm登录 保持高音质可用"
            )

        avatar_is_photo = bool(
            logged_in
            and avatar_url
            and "/resources/img/logo" not in str(avatar_url)
            and not str(avatar_url).startswith("file")
        )

        # 多账号 Token 绑定槽提示（对齐原版 status-card 四分支）
        bound = bool(status.get("bound"))
        user_key_slot = status.get("userKey") or ""
        if not api_ok:
            subtitle = "API 连接失败"
        elif logged_in and bound:
            subtitle = f"Token 绑定槽 {user_key_slot or 'default'} · 可扫码更新"
        elif logged_in:
            subtitle = "账号已绑定到 API"
        elif bound:
            subtitle = "本 Token 尚未扫码 · 发 #qqm登录 绑定 QQ 音乐"
        else:
            subtitle = "发送 #qqm登录 扫码绑定"

        return {
            "title": "QQ音乐状态",
            "loggedIn": logged_in,
            "nickname": cookie.get("nick") or nickname,
            "subtitle": subtitle,
            "uin": self._mask_uin(uin) if logged_in else "-",
            "loginTypeText": self._login_type_text(cookie, status),
            "apiBase": cardlib.mask_api_base(cfg.get("apiBase", "")),
            "keyStatus": f"API 保管 {self._mask_key(key)}{' · 可刷新' if status.get('hasRefresh') else ''}"
            if logged_in
            else "未配置",
            "vipTitle": vip_title,
            "vipStateText": vip_state_text,
            "musicQuality": quality_label,
            "vipExpireText": vip_expire_text,
            "stats": [
                {
                    "label": "点歌",
                    "value": "开"
                    if cfg.get("enableSongRequest") is not False
                    else "关",
                },
                {
                    "label": "解析",
                    "value": "开" if cfg.get("enableResolve") is not False else "关",
                },
                {
                    "label": "降级",
                    "value": "开" if cfg.get("qualityFallback") is not False else "关",
                },
            ],
            "footer": "QQMusic Plugin · 状态卡片",
            "avatarUrl": avatar_url,
            "avatarIsPhoto": avatar_is_photo,
        }

    def _login_type_text(self, cookie: dict, status: dict) -> str:
        t = 0
        try:
            t = int(
                status.get("login_type")
                or cookie.get("login_type")
                or cookie.get("tmeLoginType")
                or 0
            )
        except Exception:
            t = 0
        if str(cookie.get("tmeLoginType")) == "1" or (t == 2 and cookie.get("wxuin")):
            return "微信登录"
        if str(cookie.get("tmeLoginType")) == "2" or t == 1:
            return "QQ 登录"
        if t == 2:
            return "微信登录"
        if cookie.get("qm_keyst") or cookie.get("qqmusic_key") or status.get("hasKey"):
            return "扫码登录"
        return "未登录"

    def _mask_uin(self, uin: str = "") -> str:
        s = str(uin or "")
        if not s or s == "0":
            return "-"
        if len(s) <= 4:
            return s
        return f"{s[:3]}***{s[-2:]}"

    def _mask_key(self, key: str = "") -> str:
        s = str(key or "")
        if not s:
            return "无"
        if len(s) < 12:
            return "已配置"
        return f"{s[:6]}…{s[-4:]}"

    def _start_webqr_poll(
        self, event: AstrMessageEvent, session_id: str, expires_in: int
    ):


        user_id = self._user_key(event)
        user_key = user_id
        started = time.time()
        max_sec = min(expires_in, 180)
        task = {
            "sessionId": session_id,
            "stopped": False,
            "busy": False,
            "failStreak": 0,
        }
        self._register_task(user_id, task)

        async def _finish_ok(info):
            if task["stopped"]:
                return
            task["stopped"] = True
            timer = task.get("timer")
            if timer is not None:
                try:
                    timer.cancel()
                except Exception:
                    pass
            self._pop_task_if_current(user_id, task)
            await self._on_login_success(event, info)

        async def _tick():
            if task["stopped"]:
                return
            if task["busy"]:
                task["timer"] = loop.call_later(0.8, lambda: self._run_login_task(_tick()))
                return
            if time.time() - started > max_sec:
                task["stopped"] = True
                self._pop_task_if_current(user_id, task)
                await self._reply(event, "二维码已过期，请重新扫码")
                return
            task["busy"] = True
            try:
                body = await self._api.request(
                    "/login/webqr/check", {"sessionId": session_id}, "get", user_key
                )
                data = (body or {}).get("data") or {}
                status = data.get("status") or "wait"
                task["failStreak"] = 0
                if status == "success" and data.get("hasKey"):
                    await _finish_ok(
                        {
                            "uin": data.get("uin"),
                            "nick": data.get("nick"),
                            "hasKey": True,
                            "channel": "webqr",
                        }
                    )
                    return
                if status in ("expired", "error"):
                    task["stopped"] = True
                    self._pop_task_if_current(user_id, task)
                    await self._reply(
                        event,
                        data.get("error") or "二维码已过期或扫码失败，请重新扫码",
                    )
                    return
            except Exception as err:
                task["failStreak"] += 1
                if task["failStreak"] == 5:
                    await self._reply(event, f"轮询暂时失败：{err}（继续重试）")
                if task["failStreak"] >= 25:
                    task["stopped"] = True
                    self._pop_task_if_current(user_id, task)
                    await self._reply(event, "轮询失败过多，请检查 API 或自行获取ck")
                    return
            finally:
                task["busy"] = False
            if (
                not task["stopped"]
                and self._active_logins.get(user_id, {}).get("sessionId") == session_id
            ):
                task["timer"] = loop.call_later(
                    2.5, lambda: self._run_login_task(_tick())
                )

        loop = asyncio.get_event_loop()
        task["timer"] = loop.call_later(2, lambda: self._run_login_task(_tick()))
