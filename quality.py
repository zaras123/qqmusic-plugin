from __future__ import annotations

import math
from typing import Any

QQMUSIC_QUALITY_LIST = [
    {"label": "自动（自适配最高可用）", "value": "auto"},
    {"label": "标准 128K", "value": "128"},
    {"label": "较高 M4A", "value": "m4a"},
    {"label": "极高 320K", "value": "320"},
    {"label": "无损 FLAC", "value": "flac"},
    {"label": "无损 APE", "value": "ape"},
    {"label": "Hi-Res", "value": "hires"},
    {"label": "臻品全景声", "value": "atmos"},
    {"label": "臻品母带", "value": "master"},
    # 显示名随 QQ 官方改（2026-09-26）：原来叫「臻品母带2.0」，官方现称「臻品母带4.0」；
    # atmos_master 仍是 API 的档位标识，实际文件由 API 按体积认档。
    {"label": "臻品母带4.0", "value": "atmos_master"},
]

# 从高到低完整阶梯
QUALITY_LADDER = [
    "atmos_master",
    "master",
    "atmos",
    "hires",
    "flac",
    "ape",
    "320",
    "m4a",
    "128",
]

QUALITY_LABEL = {"auto": "自动适配"}
QUALITY_LABEL.update(
    {
        item["value"]: item["label"]
        for item in QQMUSIC_QUALITY_LIST
        if item["value"] != "auto"
    }
)


def platform_quality_label(play: dict) -> str:
    """按**这个平台自己的口径**取音质名。

    优先级：
    1. API 回的 `qualityLabel`（外部平台 `/song/url` 外部分支本来就带，
       形如「网易云 lossless」；QQ 曲由 API 按官方档位名给）
    2. API 回的 `qualityOptions` 里按 value 匹配出的 label（QQ 曲全档位都带中文名）
    3. `QUALITY_LABEL`（QQ 官方表，只在老版本 API 两者都缺时兜底）
    4. 原样回显（别硬翻成别的平台叫法）

    ⚠️ 背景：QQ 的档位名（臻品母带4.0/无损 FLAC…）只是**结构参考**。
    外部平台各有自己的档位名（网易云 lossless、酷狗 flac、咪咕 SQ、B站 192K…），
    拿 QQ 表去套会把「lossless」显示成英文、把酷狗 flac 显示成「无损 FLAC」。
    """
    if not isinstance(play, dict):
        return ""
    label = str(play.get("qualityLabel") or "").strip()
    if label:
        return label
    q = str(play.get("quality") or "").strip()
    if not q:
        return ""
    for opt in play.get("qualityOptions") or []:
        if isinstance(opt, dict) and str(opt.get("value") or "").strip().lower() == q.lower():
            return str(opt.get("label") or q)
    return QUALITY_LABEL.get(q, q)


def requested_quality_label(quality: str, payload=None) -> str:
    """失败/异常回显用的音质名 —— 一样按**平台自己的口径**。

    取链失败时没有"实际档位"可报，但要报"用户点了哪一档"。这个名字从哪来：
    API 的失败回包也带 `qualityOptions`（各平台原生档位名，QQ 曲与外部曲都有），
    按请求档位从里面取 label；兼容 ApiError.payload 的 `{raw: 回包}` 形状。
    取不到才回落 QQ 表 / 原值。

    ⚠️ 这就是"不抄第二份档位表"的解法：名字始终来自 API 回的清单，
    插件只负责按 value 查表（和 platform_quality_label 同一个优先级思路）。
    """
    src = payload if isinstance(payload, dict) else {}
    inner = src.get("raw") if isinstance(src.get("raw"), dict) else src
    options = inner.get("qualityOptions")
    if not options:
        options = src.get("qualityOptions")
    return platform_quality_label({"quality": quality, "qualityOptions": options})


def _num(v: Any) -> float:

    if v is None or isinstance(v, (list, dict)):
        return 0
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0
    return f if math.isfinite(f) else 0  # NaN/±inf guard


def size_new_at(file: dict, idx: int = 0) -> float:
    arr = file.get("size_new") if isinstance(file, dict) else None
    if not isinstance(arr, list):
        return 0
    if idx < 0 or idx >= len(arr):
        return 0
    v = _num(arr[idx])
    return max(0, v)


def quality_candidates(preferred: str = "flac", fallback: bool = True) -> list[str]:
    q = (preferred or "flac").lower()
    if q in ("auto", "adaptive", "best"):
        return list(QUALITY_LADDER) if fallback else ["flac", "320", "128"]
    idx = (
        QUALITY_LADDER.index(q) if q in QUALITY_LADDER else QUALITY_LADDER.index("flac")
    )
    if not fallback:
        return [QUALITY_LADDER[idx]]
    return QUALITY_LADDER[idx:]


def is_quality_size_ok(type_: str, file: dict | None = None) -> bool:
    if not isinstance(file, dict):
        return True
    t = (type_ or "").lower()
    n = lambda k: _num(file.get(k))

    if t == "128":
        return n("size_128mp3") > 0 or n("size_96aac") > 0 or n("size_48aac") > 0
    if t == "m4a":
        return n("size_48aac") > 0 or n("size_96aac") > 0 or n("size_192aac") > 0
    if t == "320":
        return n("size_320mp3") > 0 or size_new_at(file, 3) > 0
    if t == "flac":
        return n("size_flac") > 0 or size_new_at(file, 1) > 0
    if t == "ape":
        return n("size_ape") > 0
    if t == "hires":
        return n("size_hires") > 0 or size_new_at(file, 2) > 0
    if t in ("atmos", "dolby"):
        return n("size_dolby") > 0 or size_new_at(file, 10) > 0
    if t in ("master", "atmos_master"):
        return n("size_master") > 0 or size_new_at(file, 0) > 0
    return True


def pick_best_available_quality(file: dict, preferred: str = "auto") -> str:
    for type_ in quality_candidates(preferred, True):
        if is_quality_size_ok(type_, file):
            return type_
    return "128"
