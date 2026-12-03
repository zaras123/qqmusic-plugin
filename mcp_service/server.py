"""Official SDK stdio MCP server. No bot credentials or destinations in tool input."""
from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
from urllib.parse import urlsplit

import httpx
from mcp.server import Server
from mcp.server.stdio import stdio_server
from mcp.types import CallToolResult, TextContent, Tool

CATALOG = json.loads(Path(__file__).with_name("tools.json").read_text("utf-8"))
server = Server("qqmusic", version="1.0.0")


@server.list_tools()
async def list_tools():
    return [Tool(**{k: v for k, v in t.items() if k in {
        "name", "description", "inputSchema", "annotations"
    }}) for t in CATALOG]


@server.call_tool()
async def call_tool(name: str, arguments: dict):
    args = dict(arguments)
    context = args.pop("_context", "")
    url = os.environ.get("QQMUSIC_BRIDGE_URL", "http://127.0.0.1:37891")
    parsed = urlsplit(url)
    token = os.environ.get("QQMUSIC_MCP_TOKEN", "")
    # Prevent accidental credential forwarding to non-local services/redirects.
    if (parsed.scheme != "http" or parsed.hostname != "127.0.0.1"
            or parsed.username or parsed.password or parsed.path not in ("", "/")
            or parsed.query or parsed.fragment or len(token) < 32):
        result = {"ok": False, "code": "CONFIG_INVALID", "message": "请配置回环桥地址与独立的至少 32 字符 MCP Token。"}
    elif not context:
        result = {"ok": False, "code": "CONTEXT_REQUIRED", "message": "需要宿主从真实私聊/群聊事件注入上下文，不能指定发送目标。"}
    else:
        try:
            async with httpx.AsyncClient(timeout=125, follow_redirects=False, trust_env=False) as client:
                response = await client.post(url.rstrip("/") + "/call", headers={
                    "Authorization": "Bearer " + token,
                }, json={"name": name, "arguments": args, "context": context})
                response.raise_for_status()
                result = response.json()
        except httpx.TimeoutException:
            result = {"ok": False, "code": "TIMEOUT", "message": "调用超时，可能已有部分消息投递，请勿自动重试。"}
        except Exception:
            result = {"ok": False, "code": "BRIDGE_UNAVAILABLE", "message": "无法调用插件桥，请检查插件开关、端口与 MCP Token；请勿盲目重试。"}
    return CallToolResult(content=[TextContent(type="text", text=json.dumps(result, ensure_ascii=False))],
                          structuredContent=result, isError=result.get("ok") is False)


async def main():
    async with stdio_server() as (read, write):
        await server.run(read, write, server.create_initialization_options())


if __name__ == "__main__":
    asyncio.run(main())
