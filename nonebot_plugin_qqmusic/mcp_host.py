"""Official MCP client. Only this host can mint a single-event tool context."""

import asyncio
import json
import sys
import time
from pathlib import Path

from jsonschema import Draft202012Validator
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from .ai_sing import available
from .mcp_bridge import CATALOG, MCPBridge
from .mcp_tasks import public_schema, parse_plan, PROMPT


class MusicHost:
    def __init__(self, plugin):
        self.plugin = plugin
        self.bridge = MCPBridge(plugin)
        self.lock = asyncio.Lock()
        self.worker = self.client = None
        self.tools = {}
        self.planner = plugin.config.planner
        self.requests = {}
        self.calls = 0

    async def _serve(self, ready, stop):
        # Enter and exit the SDK's AnyIO context on the same task.
        try:
            await self.bridge.start()
            params = StdioServerParameters(
                command=sys.executable,
                args=["-I", str(Path(__file__).parent / "mcp_service" / "server.py")],
                env={
                    "QQMUSIC_BRIDGE_URL": f"http://127.0.0.1:{self.bridge.port}",
                    "QQMUSIC_MCP_TOKEN": self.bridge.token,
                },
            )
            async with stdio_client(params) as streams:
                async with ClientSession(*streams) as client:
                    await client.initialize()
                    tools = (await client.list_tools()).tools
                    if {t.name for t in tools} != set(CATALOG):
                        raise RuntimeError("MCP catalog mismatch")
                    self.tools = {t.name: t for t in tools}
                    self.client = client
                    ready.set()
                    await stop.wait()
        except Exception as exc:
            self.plugin._log_warn(f"MCP 启动或连接失败：{type(exc).__name__}")
        finally:
            self.client = None
            self.tools.clear()
            ready.set()
            await self.bridge.close()

    async def _start(self):
        if self.worker and not self.worker.done():
            return
        ready = asyncio.Event()
        self.stop = asyncio.Event()
        self.worker = asyncio.create_task(self._serve(ready, self.stop))
        try:
            await asyncio.wait_for(ready.wait(), 20)
        except asyncio.TimeoutError:
            await self._close()

    async def start(self):
        async with self.lock:
            if self.plugin.config.get("mcpEnable"):
                await self._start()

    async def _close(self):
        if self.worker:
            self.stop.set()
            try:
                await asyncio.wait_for(self.worker, 10)
            except asyncio.TimeoutError:
                self.plugin._log_warn("MCP 关闭超时")
            self.worker = None

    async def close(self):
        async with self.lock:
            await self._close()

    async def configure(self, enabled):
        async with self.lock:
            cfg = self.plugin.config
            old = cfg.get("mcpEnable", False)
            cfg["mcpEnable"] = enabled
            try:
                cfg.save_config()
            except Exception:
                cfg["mcpEnable"] = old
                raise
            await self._close()
            if enabled:
                await self._start()

    def status(self):
        enabled = self.plugin.config.get("mcpEnable", False)
        return f"MCP：{'开启' if enabled else '关闭'} · {'就绪' if self.client else '未连接'} · 工具 {len(self.tools)} · 已调用 {self.calls} 次"

    def visible(self, event):
        cfg = self.plugin._cfg()
        can_sing = (
            cfg.get("enable", True) is not False
            and cfg.get("enableSongRequest", True) is not False
            and cfg.get("mcpAllowPlay", True) is not False
            and cfg.get("aiAllowPlay", True) is not False
            and available(cfg, event)
        )
        return {
            n: t
            for n, t in self.tools.items()
            if n != "qqmusic_sing" or can_sing
        }

    @staticmethod
    def _receipt(result):
        data = getattr(result, "structuredContent", None)
        if isinstance(data, dict):
            return data
        for part in getattr(result, "content", None) or []:
            if getattr(part, "type", "") == "text":
                try:
                    parsed = json.loads(part.text)
                except (TypeError, ValueError):
                    continue
                if isinstance(parsed, dict):
                    return parsed
        return None

    async def call(self, event, name, args):
        client = self.client
        if not client or not self.plugin.config.get("mcpEnable"):
            return {"ok": False, "code": "MCP_NOT_READY"}
        tool = self.visible(event).get(name)
        if (
            not tool
            or not isinstance(args, dict)
            or "_context" in args
            or not Draft202012Validator(public_schema(tool)).is_valid(args)
        ):
            return {"ok": False, "code": "INVALID_ARGUMENT"}
        if name == "qqmusic_source" and (args.get("provider") or args.get("confirm")):
            return {"ok": False, "code": "USE_NATIVE_SOURCE_COMMAND"}
        key = self.bridge.issue_context(event, name)
        try:
            self.calls += 1
            result = await asyncio.wait_for(
                client.call_tool(name, {**args, "_context": key}), 130
            )
            data = self._receipt(result)
            if not isinstance(data, dict) or type(data.get("ok")) is not bool:
                return {"ok": False, "code": "INVALID_RECEIPT"}
            if result.isError and data.get("ok") is not False:
                return {"ok": False, "code": "MCP_TOOL_ERROR"}
            if name == "qqmusic_play" and data["ok"] and data.get("audioSent") is not True:
                return {
                    "ok": False,
                    "code": "UNCONFIRMED_NO_RETRY",
                    "message": "未确认音频已投递，请勿自动重试。",
                }
            return data
        except Exception:
            return {
                "ok": False,
                "code": "DELIVERY_UNKNOWN",
                "message": "投递状态未知，请勿自动重试。",
            }
        finally:
            self.bridge.contexts.pop(key, None)

    async def plan(self, event, text):
        if not self.client or not self.planner:
            return [
                {
                    "ok": False,
                    "message": "请先开启 MCP 并配置 QQMUSIC_AI_ENDPOINT 和 QQMUSIC_AI_MODEL，或注册规划器。",
                }
            ]
        if not self.plugin.config.get("enable", True) or not self.plugin.config.get(
            "mcpEnable"
        ):
            return [{"ok": False, "code": "DISABLED"}]
        if not isinstance(text, str) or not 0 < len(text.strip()) <= 1500:
            return [{"ok": False, "code": "INVALID_ARGUMENT"}]
        identity = (
            event.unified_msg_origin,
            event.get_sender_id(),
            str(event.message_obj.message_id),
        )
        now = time.monotonic()
        self.requests = {k: v for k, v in self.requests.items() if v > now}
        if identity in self.requests:
            return [
                {
                    "ok": False,
                    "code": "DUPLICATE",
                    "message": "本条音乐任务已处理或正在执行，不重复投递。",
                }
            ]
        if len(self.requests) >= 2048:
            return [{"ok": False, "code": "BUSY"}]
        self.requests[identity] = now + 600
        client = self.client
        tools = self.visible(event)
        schemas = [
            {"name": n, "description": t.description, "inputSchema": public_schema(t)}
            for n, t in tools.items()
        ]
        try:
            raw = await asyncio.wait_for(
                self.planner(PROMPT + json.dumps(schemas, ensure_ascii=False), text), 30
            )
            calls = parse_plan(raw, tools)
        except Exception:
            return [{"ok": False, "message": "音乐任务规划失败，未执行。"}]
        results = []
        for call in calls:
            if self.client is not client or not self.plugin.config.get("mcpEnable"):
                results.append({"ok": False, "code": "MCP_NOT_READY"})
                break
            result = await self.call(event, call["name"], call["arguments"])
            results.append(result)
            if not result.get("ok"):
                break
        return results
