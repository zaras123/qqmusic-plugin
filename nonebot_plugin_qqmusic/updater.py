"""Read-only release information; installation is managed by NoneBot / pip."""

from __future__ import annotations

import asyncio
import re
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

_VERSION = r"\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?"
_HEADER = re.compile(rf"^##[ \t]+v?({_VERSION})(?:[ \t]+-.*)?$")
_MAX_NOTES = 1500


def _roots(plugin_dir=None):
    base = Path(plugin_dir).resolve() if plugin_dir else Path(__file__).resolve().parent
    return (base, base.parent, Path(__file__).resolve().parent, Path(__file__).resolve().parent.parent)


def _version_from_pyproject(root: Path):
    path = root / "pyproject.toml"
    if not path.is_file():
        return ""
    try:
        text = path.read_text(encoding="utf8")
    except OSError:
        return ""
    section = re.search(r"(?ms)^\[project\]\s*(.*?)(?:^\[|\Z)", text)
    if not section:
        return ""
    match = re.search(r"""(?m)^version\s*=\s*["']([^"']+)["']""", section[1])
    if not match or not re.fullmatch(_VERSION, match[1].strip()):
        return ""
    return match[1].strip()


def get_local_version(plugin_dir=None):
    try:
        return version("nonebot-plugin-qqmusic")
    except PackageNotFoundError:
        pass
    for root in _roots(plugin_dir):
        found = _version_from_pyproject(root)
        if found:
            return found
    return "unknown"


def read_release_sections(plugin_dir=None):
    for root in _roots(plugin_dir):
        path = root / "CHANGELOG.md"
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf8")
        except OSError:
            continue
        headers = list(re.finditer(r"(?m)^##[ \t]+(.+)$", text))
        sections = {}
        for index, header in enumerate(headers):
            match = _HEADER.fullmatch("## " + header[1].strip())
            if not match:
                continue
            end = headers[index + 1].start() if index + 1 < len(headers) else len(text)
            notes = text[header.end():end].strip()
            if notes and match[1] not in sections:
                sections[match[1]] = notes
        return sections
    return {}


def _current_update_log(plugin_dir=None):
    current = get_local_version(plugin_dir)
    notes = read_release_sections(plugin_dir).get(current)
    if notes:
        if len(notes) > _MAX_NOTES:
            notes = notes[:_MAX_NOTES].rsplit("\n", 1)[0] + "\n…（完整记录见仓库 CHANGELOG.md）"
        return {
            "message": (
                f"QQ 音乐 · v{current} 更新日志\n\n{notes}\n\n"
                "更新方式：在宿主环境更新本插件并重启 NoneBot；不会在聊天内自动覆盖文件。"
            )
        }
    return {
        "message": (
            f"QQ 音乐 · v{current} · NoneBot 2.5 / OneBot V11\n"
            "未找到当前版本的更新日志，请检查插件源码目录中的 CHANGELOG.md。"
        )
    }


async def get_update_log(plugin_dir=None):
    return await asyncio.to_thread(_current_update_log, plugin_dir)
