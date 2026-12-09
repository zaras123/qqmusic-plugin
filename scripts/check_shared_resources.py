"""跨分支共享资源同步校验。

主题、渲染模板、帮助目录、MCP 工具定义这些"三分支同源"的文件，本应一处改动、
三处同步；此前没有机器校验，容易漂移。本脚本对每个共享路径计算 SHA-256，
在 astrbot / main / karin 三个工作树之间比对，输出 完全一致 / 漂移 / 缺失。

用法（在 astrbot 工作树运行）：
    python scripts/check_shared_resources.py
退出码：0 = 全部一致；1 = 存在漂移或缺失；2 = 脚本自身错误。
"""
from __future__ import annotations

import hashlib
import sys
from pathlib import Path

PLUGIN_ROOT = Path(__file__).resolve().parents[1]
SIBLINGS = [
    PLUGIN_ROOT,  # astrbot（当前工作树）
    PLUGIN_ROOT.parent / "qqmusic-plugin-main",
    PLUGIN_ROOT.parent / "qqmusic-plugin-karin",
]
LABELS = ["astrbot", "main", "karin"]

# 应当逐字节同源的相对路径；目录会整体递归。
# 注意：resources/vendor 是 astrbot 渲染器专属运行时资产（JS 分支不加载），
# 不属于"共享资源"，不要加进来。
SHARED_PATHS = [
    "resources/themes",
    "help_catalog.json",
]


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def collect(relative: str) -> list[Path]:
    base = PLUGIN_ROOT / relative
    if base.is_file():
        return [base]
    if base.is_dir():
        return sorted(p for p in base.rglob("*") if p.is_file())
    return []


def main() -> int:
    identical = drifted = missing = 0
    for relative in SHARED_PATHS:
        files = collect(relative)
        if not files:
            print(f"[warn] {relative}: astrbot 侧不存在，跳过")
            continue
        for f in files:
            rel = f.relative_to(PLUGIN_ROOT)
            hashes = {}
            for label, root in zip(LABELS, SIBLINGS):
                target = root / rel
                if target.is_file():
                    hashes[label] = sha256(target)
                else:
                    hashes[label] = None
            present = {k: v for k, v in hashes.items() if v is not None}
            if len(present) < len(hashes):
                missing += 1
                absent = ", ".join(k for k, v in hashes.items() if v is None)
                print(f"[missing] {rel}: 缺失于 {absent}")
            unique = set(present.values())
            if len(unique) > 1:
                drifted += 1
                print(f"[drift]   {rel}: " + " | ".join(f"{k}={v[:8]}" for k, v in hashes.items() if v))
            elif len(present) == len(hashes):
                identical += 1
    print(f"\n汇总：一致 {identical} · 漂移 {drifted} · 缺失 {missing}")
    return 1 if (drifted or missing) else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:  # noqa: BLE001
        print(f"[error] {exc}", file=sys.stderr)
        sys.exit(2)
