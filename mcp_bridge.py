"""Loopback-only authenticated business bridge; not an ad-hoc MCP implementation."""
from __future__ import annotations

import asyncio
import hmac
import json
import secrets
import time
from pathlib import Path

from aiohttp import web
from jsonschema import Draft202012Validator

CATALOG = {t["name"]: t for t in json.loads(
    (Path(__file__).parent / "mcp_service" / "tools.json").read_text("utf-8"))}


class MCPBridge:
    def __init__(self, plugin):
        self.plugin = plugin
        self.contexts = {}
        self.runner = None
        self.port = None
        self.active = set()

    def issue_context(self, event, tool_name):
        cfg = self.plugin._cfg()
        if not cfg.get("mcpEnable", False) or tool_name not in CATALOG:
            raise ValueError("MCP_DISABLED")
        if not event.get_sender_id() or not event.unified_msg_origin:
            raise ValueError("CONTEXT_REQUIRED")
        now = time.monotonic()
        self.contexts = {k: v for k, v in self.contexts.items() if v[0] > now}
        if len(self.contexts) >= 128:
            self.contexts.pop(next(iter(self.contexts)))
        key = secrets.token_urlsafe(32)
        self.contexts[key] = (now + 120, tool_name, event)
        return key

    async def dispatch(self, payload):
        cfg = self.plugin._cfg()
        if not cfg.get("mcpEnable", False) or cfg.get("enable", True) is False:
            return {"ok": False, "code": "DISABLED"}
        if not isinstance(payload, dict) or set(payload) != {"name", "arguments", "context"}:
            return {"ok": False, "code": "INVALID_ARGUMENT"}
        name, args, key = (payload[k] for k in ("name", "arguments", "context"))
        if not isinstance(name, str) or name not in CATALOG or not isinstance(args, dict) or not isinstance(key, str):
            return {"ok": False, "code": "INVALID_ARGUMENT"}
        public = {**CATALOG[name]["inputSchema"], "properties": {
            k: v for k, v in CATALOG[name]["inputSchema"]["properties"].items() if k != "_context"}}
        if not Draft202012Validator(public).is_valid(args):
            return {"ok": False, "code": "INVALID_ARGUMENT"}
        ctx = self.contexts.pop(key, None)
        if not ctx or ctx[0] <= time.monotonic() or ctx[1] != name:
            return {"ok": False, "code": "CONTEXT_EXPIRED", "message": "上下文无效、过期或已使用。"}
        event = ctx[2]
        owner = self.plugin._scope(event), self.plugin._user_key(event)
        if owner in self.active:
            return {"ok": False, "code": "BUSY", "message": "当前用户会话有调用正在进行，请勿重复发送。"}
        self.active.add(owner)
        try:
            tool = CATALOG[name]
            if tool["operation"] == "action":
                raw = await self.plugin._tools.action(event, tool["action"], **args)
            elif tool["operation"] == "subsonic":
                raw = await self.plugin._tools.subsonic(event, tool["action"], **args)
            else:
                raw = await getattr(self.plugin._tools, tool["operation"])(event, **args)
            return json.loads(raw)
        except asyncio.CancelledError:
            raise
        except Exception:
            return {"ok": False, "code": "REQUEST_FAILED", "message": "执行失败，可能已发送部分消息，请勿自动重试。"}
        finally:
            self.active.discard(owner)

    async def handle(self, request):
        token = str(self.plugin._cfg().get("mcpToken", ""))
        if len(token) < 32 or not hmac.compare_digest(request.headers.get("Authorization", "").encode(), ("Bearer " + token).encode()):
            return web.json_response({"ok": False, "code": "UNAUTHORIZED"}, status=401)
        # Never accept browser-origin requests, even from localhost.
        if request.headers.get("Origin"):
            return web.json_response({"ok": False, "code": "ORIGIN_DENIED"}, status=403)
        try:
            payload = await request.json()
        except (ValueError, web.HTTPException):
            return web.json_response({"ok": False, "code": "INVALID_ARGUMENT"}, status=400)
        return web.json_response(await self.dispatch(payload))

    async def start(self):
        cfg = self.plugin._cfg()
        if not cfg.get("mcpEnable", False) or self.runner:
            return
        if len(str(cfg.get("mcpToken", ""))) < 32:
            raise ValueError("MCP Token 至少需要 32 字符")
        port = cfg.get("mcpPort", 37891)
        if isinstance(port, bool) or not isinstance(port, int) or not 0 <= port <= 65535:
            raise ValueError("MCP 端口无效")
        app = web.Application(client_max_size=65536)
        app.router.add_post("/call", self.handle)
        runner = web.AppRunner(app, access_log=None)
        await runner.setup()
        try:
            site = web.TCPSite(runner, "127.0.0.1", port)
            await site.start()
            self.port = site._server.sockets[0].getsockname()[1]
            self.runner = runner
        except BaseException:
            await runner.cleanup()
            raise

    async def close(self):
        self.contexts.clear()
        if self.runner:
            await self.runner.cleanup()
            self.runner = None

    def inject_context(self, event, tool, tool_args):
        """Recognize only this plugin's explicitly configured stdio MCP process."""
        client = getattr(tool, "mcp_client", None)
        cfg = getattr(client, "_mcp_server_config", None) or {}
        target = Path(__file__).parent / "mcp_service" / "server.py"
        args = cfg.get("args", [])
        # 4.30.4 dispatches the original MCP name, not the model-visible alias.
        wire = getattr(getattr(tool, "mcp_tool", None), "name", getattr(tool, "name", ""))
        if (getattr(tool, "mcp_server_name", "") != "qqmusic"
                or wire not in CATALOG or cfg.get("url")
                or not isinstance(args, list) or len(args) != 1
                or Path(str(args[0])).resolve() != target.resolve()):
            return
        if isinstance(tool_args, dict):
            tool_args["_context"] = self.issue_context(event, wire) if self.plugin._cfg().get("mcpEnable", False) else ""
