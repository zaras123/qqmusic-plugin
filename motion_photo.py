"""JPEG Motion Photo 1.0: keep the original still and append an embedded clip."""
import asyncio
import base64
import json
import math
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

from astrbot.api import logger

MAX_LYRIC_SECONDS = 600.0
MIN_LYRIC_SECONDS = 3.0
LYRIC_FPS = 20

def _available_memory_mb():
    """Best-effort available physical memory in MB (None when unknown)."""
    try:
        if os.name == "nt":
            import ctypes

            class _MemoryStatus(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            status = _MemoryStatus()
            status.dwLength = ctypes.sizeof(status)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status)):
                return int(status.ullAvailPhys // (1024 * 1024))
        else:
            avail = None
            with open("/proc/meminfo", encoding="utf-8") as fh:
                for line in fh:
                    if line.startswith("MemAvailable:"):
                        avail = int(line.split()[1]) // 1024
                        break
            # 容器 cgroup 内存上限：防止大宿主机小容器误开多 worker
            try:
                max_raw = Path("/sys/fs/cgroup/memory.max").read_text(encoding="utf-8").strip()
                if max_raw != "max":
                    limit_mb = int(int(max_raw) // (1024 * 1024))
                    if 0 < limit_mb < 1048576:
                        try:
                            cur_mb = int(int(Path("/sys/fs/cgroup/memory.current").read_text(encoding="utf-8").strip()) // (1024 * 1024))
                        except Exception:  # noqa: BLE001
                            cur_mb = 0
                        budget = min(limit_mb - 180, limit_mb - min(cur_mb, limit_mb - 400) + 150)
                        avail = budget if avail is None else min(avail, budget)
            except Exception:  # noqa: BLE001
                pass
            try:
                lim = int(Path("/sys/fs/cgroup/memory/memory.limit_in_bytes").read_text(encoding="utf-8").strip())
                if 0 < lim < 10**15:
                    limit_mb = lim // (1024 * 1024)
                    if avail is None or limit_mb < avail:
                        avail = min(avail if avail is not None else limit_mb, limit_mb - 180)
            except Exception:  # noqa: BLE001
                pass
            return avail
    except Exception:  # noqa: BLE001
        return None
    return None


def _parse_cpu_list(raw: str) -> list[int]:
    ids: list[int] = []
    for part in str(raw or "").strip().split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            if not (a.isdigit() and b.isdigit()):
                return []
            lo, hi = int(a), int(b)
            if hi < lo:
                return []
            ids.extend(range(lo, hi + 1))
        elif part.isdigit():
            ids.append(int(part))
        else:
            return []
    return ids


def _format_cpu_list(ids) -> str:
    """把 CPU ID 列表压成 taskset 可识别的区间串，如 [4,5,6,7] -> "4-7"。"""
    sorted_ids = sorted({int(c) for c in ids if int(c) >= 0})
    if not sorted_ids:
        return ""
    parts = []
    start = end = sorted_ids[0]
    for i in range(1, len(sorted_ids) + 1):
        if i < len(sorted_ids) and sorted_ids[i] == end + 1:
            end = sorted_ids[i]
            continue
        parts.append(str(start) if start == end else f"{start}-{end}")
        if i < len(sorted_ids):
            start = end = sorted_ids[i]
    return ",".join(parts)


def _select_big_cores(ids, capacity_by_id) -> list[int]:
    """按 cpu_capacity 选大核簇（不写死 CPU 编号）：先取 >= max/1.5，不足 2 核放宽到 >= max/2。"""
    valid = [int(cid) for cid in ids if int(capacity_by_id.get(cid) or 0) > 0]
    if not valid:
        return []
    caps = [int(capacity_by_id[cid]) for cid in valid]
    max_cap, min_cap = max(caps), min(caps)
    if max_cap < min_cap * 1.5:
        return []
    big = [cid for cid in valid if int(capacity_by_id[cid]) >= max_cap / 1.5]
    if len(big) < 2:
        big = [cid for cid in valid if int(capacity_by_id[cid]) >= max_cap / 2]
    return sorted(big) if len(big) >= 2 else []


_CACHED_ANDROID = None


def _detect_android() -> tuple[bool, str]:
    """多重信号识别 Android（Termux/TMOE chroot 常不挂 /system/build.prop，单靠它会把手机误判成 PC）。"""
    global _CACHED_ANDROID
    if _CACHED_ANDROID is not None:
        return _CACHED_ANDROID
    if not sys.platform.startswith("linux"):
        return (False, "")
    import re
    def read(path):
        try:
            return Path(path).read_text(encoding="utf-8", errors="ignore")
        except Exception:  # noqa: BLE001
            return ""
    reasons = []
    if os.environ.get("ANDROID_ROOT") or Path("/system/build.prop").exists():
        reasons.append("build.prop")
    if os.environ.get("TERMUX_VERSION"):
        reasons.append("termux")
    osrelease = (read("/proc/sys/kernel/osrelease") + " " + platform.release()).lower()
    if re.search(r"android|nijika|k20|lineage|oneplus|miui|hyperos|coloros|realme|oppo|vivo|samsung|sm7|sm8|sm9|exynos|mediatk|mt6|mt7|dimensity|kirin|qualcomm|kryo|snapdragon", osrelease):
        reasons.append("kernel")
    if Path("/sys/class/power_supply/battery").exists() or Path("/sys/class/power_supply/BAT0").exists():
        reasons.append("battery")
    if re.search(r"android|qualcomm|kryo|snapdragon|sm7\d{3}|sm8\d{3}|dimensity|mediatek|helio|exynos|kirin|mt6\d{3}|mt7\d{3}|unisoc|sc9\d{3}", read("/proc/cpuinfo").lower()):
        reasons.append("cpuinfo")
    if any(Path(p).exists() for p in ("/storage/emulated/0", "/sdcard", "/data/local/tmp")):
        reasons.append("storage")
    _CACHED_ANDROID = (bool(reasons), ",".join(reasons))
    return _CACHED_ANDROID


def _cpu_topology() -> dict:
    """Linux CPU 拓扑：读取允许 CPU 与 cpu_capacity，识别 Android 真异构并推导大核簇。"""
    result = {
        "allowed": 0, "ids": [], "caps": {}, "big_ids": [], "big_list": "",
        "capacity_verified": False, "hetero": False, "android": False, "android_reason": "",
    }
    try:
        if not sys.platform.startswith("linux"):
            return result
        result["android"], result["android_reason"] = _detect_android()
        ids = sorted(os.sched_getaffinity(0))
        result["ids"] = ids
        result["allowed"] = len(ids)
        if not ids:
            return result
        caps = {}
        for cid in ids:
            try:
                v = int(Path(f"/sys/devices/system/cpu/cpu{cid}/cpu_capacity").read_text(encoding="utf-8").strip())
                if v > 0:
                    caps[cid] = v
            except Exception:  # noqa: BLE001
                pass
        result["caps"] = caps
        if len(caps) == len(ids):
            result["capacity_verified"] = True
            result["hetero"] = max(caps.values()) >= min(caps.values()) * 1.5
            if result["hetero"]:
                result["big_ids"] = _select_big_cores(ids, caps)
                result["big_list"] = _format_cpu_list(result["big_ids"])
    except Exception:  # noqa: BLE001
        pass
    return result


_CACHED_TASKSET_MODE = None


def _taskset_mode():
    """缓存 taskset 风格：util-linux 用 -c <list>，Termux toybox 只支持十六进制 mask。"""
    global _CACHED_TASKSET_MODE
    if _CACHED_TASKSET_MODE is not None:
        return _CACHED_TASKSET_MODE
    exe = shutil.which("taskset")
    if exe:
        try:
            probe = subprocess.run([exe, "--version"], capture_output=True, text=True, timeout=2, check=False)
            out = ((probe.stdout or "") + "\n" + (probe.stderr or "")).lower()
            if probe.returncode == 0 and "util-linux" in out:
                _CACHED_TASKSET_MODE = "c"
                return _CACHED_TASKSET_MODE
            help_out = subprocess.run([exe, "--help"], capture_output=True, text=True, timeout=2, check=False)
            text = ((help_out.stdout or "") + "\n" + (help_out.stderr or "")).lower()
            if "mask" in text or "hex" in text:
                _CACHED_TASKSET_MODE = "mask"
                return _CACHED_TASKSET_MODE
        except Exception:  # noqa: BLE001
            pass
    _CACHED_TASKSET_MODE = None
    return None


def _cpu_mask_hex(ids) -> str:
    mask = 0
    for cid in ids:
        mask |= 1 << int(cid)
    return format(mask, "x")


def _resolve_cpu_budget(cores: int, reserve: int) -> dict:
    """CPU 预算：默认留 1 核给系统/临时响应（≤2 核不预留）；QQM_VIDEO_CPU_RESERVE 可调。"""
    c = max(1, int(cores))
    r = 0 if c <= 2 else max(0, min(c - 1, int(reserve)))
    return {"cores": c, "reserve": r, "usable": c - r}


def _select_render_cores(ids, capacity_by_id, usable: int) -> list[int]:
    """按 cpu_capacity 从高到低选 usable 个核（优先大核，再中核/小核），不写死 CPU 编号。"""
    ordered = sorted(ids, key=lambda cid: (-(int(capacity_by_id.get(cid) or 0)), int(cid)))
    return sorted(ordered[: max(1, min(int(usable), len(ordered)))])


def _resolve_video_cpus() -> dict | None:
    """全核拉满 + 预留响应核：电脑与手机统一用「可用核 - 1」做亲和与线程预算。"""
    if not sys.platform.startswith("linux"):
        return None
    raw = str(os.environ.get("QQM_VIDEO_CPUS") or "").strip().lower()
    topo = _cpu_topology()
    explicit = bool(raw) and raw != "auto"
    disabled = raw in ("0", "off", "none", "false", "disable", "disabled")
    def fail(why: str):
        if explicit:
            logger.warning("QQM_VIDEO_CPUS=%s 未启用: %s", raw, why)
        return None
    if disabled:
        return None
    ids: list[int] = []
    if explicit:
        ids = _parse_cpu_list(raw)
        if not ids:
            return fail("CPU 列表格式无效")
        if not topo["capacity_verified"] or not topo["hetero"]:
            return fail("未检测到真实大小核 cpu_capacity")
        if topo["ids"] and any(cid not in topo["ids"] for cid in ids):
            return fail("包含当前进程不可用的 CPU")
    else:
        # 读不到 cpu_capacity 时按编号排序会漏掉大核（常见 cpu6-7），放弃亲和交给内核调度
        if not topo["capacity_verified"]:
            return fail("未读到 cpu_capacity，跳过亲和性")
        cores = _effective_cpu_count()
        reserve = _env_int("QQM_VIDEO_CPU_RESERVE", 1, 0, 16)
        usable = _resolve_cpu_budget(cores, reserve)["usable"]
        pool = topo["ids"] or list(range(cores))
        ids = _select_render_cores(pool, topo["caps"], usable)
    if not ids:
        return None
    mode = _taskset_mode()
    if not mode:
        return fail("未找到支持 -c 或十六进制 mask 的 taskset")
    return {"cpus": _format_cpu_list(ids), "mask": _cpu_mask_hex(ids), "mode": mode, "auto": not explicit}


def _effective_cpu_count() -> int:
    """有效 CPU 核数：优先取调度亲和性（sched_getaffinity / Windows 亲和掩码）与 cgroup CPU 配额。"""
    cores = None
    try:
        cores = len(os.sched_getaffinity(0))
    except Exception:  # noqa: BLE001
        pass
    if not cores and os.name == "nt":
        try:
            import ctypes

            k32 = ctypes.windll.kernel32
            pm = ctypes.c_size_t()
            sm = ctypes.c_size_t()
            if k32.GetProcessAffinityMask(ctypes.c_void_p(-1), ctypes.byref(pm), ctypes.byref(sm)):
                cnt = bin(pm.value).count("1")
                if cnt:
                    cores = cnt
        except Exception:  # noqa: BLE001
            pass
    if not cores:
        cores = os.cpu_count() or 4
    if os.name != "nt":
        try:
            parts = Path("/sys/fs/cgroup/cpu.max").read_text(encoding="utf-8").strip().split()
            if parts and parts[0] != "max":
                quota, period = int(parts[0]), int(parts[1])
                if quota > 0 and period > 0:
                    cores = min(cores, max(1, quota // period))
        except Exception:  # noqa: BLE001
            pass
        try:
            quota = int(Path("/sys/fs/cgroup/cpu/cpu.cfs_quota_us").read_text(encoding="utf-8").strip())
            period = int(Path("/sys/fs/cgroup/cpu/cpu.cfs_period_us").read_text(encoding="utf-8").strip())
            if quota > 0 and period > 0:
                cores = min(cores, max(1, quota // period))
        except Exception:  # noqa: BLE001
            pass
    return max(1, int(cores))


def _mobile_worker_cap(big_core_count: int) -> int:
    """手机并发上限（保留供显式调优与测试；默认已改为按可用核全拉）。"""
    return max(2, big_core_count // 2) if big_core_count >= 2 else 1


def _plan_fast_workers(frame_count: int, hardware: bool = False) -> dict:
    """全核拉满 + 预留 1 核给临时响应；每进程峰值 RSS 约 0.6~0.8GB，受内存上限兜底。"""
    cores = _effective_cpu_count()
    reserve = _env_int("QQM_VIDEO_CPU_RESERVE", 1, 0, 16)
    usable = _resolve_cpu_budget(cores, reserve)["usable"]
    mem_mb = _available_memory_mb()
    topo = _cpu_topology()
    mobile_hetero = topo["android"] and topo["hetero"] and len(topo["big_ids"]) >= 2
    try:
        env_w = float(os.environ.get("QQM_VIDEO_WORKERS") or 0)
    except ValueError:
        env_w = 0.0
    env_workers_set = env_w >= 1
    if env_workers_set:
        workers = max(1, int(math.floor(env_w + 0.5)))
    elif hardware:
        # 硬编（NVENC/QSV/AMF/VideoToolbox）滤镜只占 ~1 核、编码走独立硬件：worker 越接近可用核越快
        # （Win 8 核 NVENC W=7 比 W=4 快 32%，22 核 NVENC W=21 比 W=10 快 18%）。
        workers = min(12, max(2, usable))
    elif usable <= 4:
        # 小机实测每 worker 占用不到 1.5 核（4 核 libx264 W=3 比 W=2 快 10%，2 核 W=2 比 W=1 快 15%）：
        # 小机直接每核 1 个 worker；内存不足时由下方 mem_workers 压回 1。
        workers = min(12, max(2, usable))
    else:
        # 软编 x264 大机每 worker 约 2 核（8 核 W=4 最快、22 核 W=10 最快），封顶 12；内存由 mem_workers 兜底。
        workers = min(12, max(2, int(math.ceil(usable / 2))))
    frame_cap = max(1, max(1, int(frame_count)) // 60)
    workers = min(workers, frame_cap, max(1, int(frame_count)))
    reserve_mb = _env_int("QQM_VIDEO_MEM_RESERVE_MB", 450, 0, 65536)
    default_worker_mem = 650 if mobile_hetero and (mem_mb or 0) >= 1500 else 800
    worker_mem_mb = _env_int("QQM_VIDEO_WORKER_MEM_MB", default_worker_mem, 64, 65536)
    mem_workers = max(1, int(math.floor((mem_mb - reserve_mb) / worker_mem_mb))) if mem_mb else 1
    if env_workers_set:
        if workers > mem_workers:
            logger.warning(
                "QQM_VIDEO_WORKERS=%s 超出按可用内存估算的并发 %s（mem=%sMB），已按显式设置执行",
                workers, mem_workers, mem_mb if mem_mb is not None else "?",
            )
    else:
        workers = max(1, min(workers, mem_workers))
    try:
        ft_env = int(os.environ.get("QQM_VIDEO_FILTER_THREADS") or 0)
    except ValueError:
        ft_env = 0
    cores_per_worker = usable / max(1, workers)
    # 手机串行 overlay 链 ft=1/xt=1 实测 CPU 总耗时比 ft=3/xt=2 低约 24%
    ft_default = 1 if topo["android"] else (min(4, int(cores_per_worker)) if cores_per_worker >= 3 else 1)
    ft = ft_env if 1 <= ft_env <= 4 else ft_default
    x264_threads = _env_int("QQM_VIDEO_X264_THREADS", 1 if topo["android"] else 2, 1, 16)
    if not env_workers_set and not sys.platform.startswith("linux"):
        # Windows/macOS 无 taskset：每 worker 算 1 个主执行流（ffmpeg 滤镜线程与 x264 线程是流水交替
        # 而非相加并行，硬编更是零 x264 线程）；旧公式 usable/(ft+x264_threads) 在 4 核机只给 1 个 worker，
        # 实测 W=1 43.5s vs W=3 27.3s（慢 59%）。上限取 usable，预留 1 核由 usable 已扣除保证。
        thread_cap = max(1, usable)
        workers = max(1, min(workers, thread_cap))
    return {
        "workers": workers, "ft": ft, "x264Threads": x264_threads,
        "cores": cores, "reserve": _resolve_cpu_budget(cores, reserve)["reserve"],
        "usable": usable, "memMb": mem_mb,
    }


_closing_browsers: set = set()
_cleanup_tasks: set = set()


def _cleanup_dir_soon(path: Path) -> None:
    """后台删除临时分段目录：Windows 杀毒扫描新视频文件时删除可能耗时 1~2 秒。"""
    async def _clean():
        try:
            await asyncio.to_thread(shutil.rmtree, path, ignore_errors=True)
        except Exception:  # noqa: BLE001
            pass

    task = asyncio.create_task(_clean())
    _cleanup_tasks.add(task)
    task.add_done_callback(_cleanup_tasks.discard)


def _close_browser_soon(browser) -> None:
    """后台关闭 worker 浏览器：Chrome 优雅退出约需 1.5 秒，不再阻塞视频交付。"""
    async def _close():
        try:
            await asyncio.wait_for(browser.close(), timeout=10)
        except Exception:  # noqa: BLE001
            pass

    task = asyncio.create_task(_close())
    _closing_browsers.add(task)
    task.add_done_callback(_closing_browsers.discard)


def build_lyric_timeline(data, *, fps: int = LYRIC_FPS, max_seconds: float = MAX_LYRIC_SECONDS,
                         min_seconds: float = MIN_LYRIC_SECONDS) -> dict:
    """Build a bounded 1:1 real-time lyric/progress timeline from a rendered player page payload."""
    data = data if isinstance(data, dict) else {}
    groups = data.get("columns")
    if not isinstance(groups, (list, tuple)):
        groups = [data.get("left") or []]
        if data.get("right"):
            groups.append(data["right"])

    def number(value):
        try:
            result = float(value)
        except (TypeError, ValueError):
            return None
        return result if math.isfinite(result) else None

    lines = []
    for group in groups:
        if not isinstance(group, (list, tuple)):
            continue
        for row in group:
            if not isinstance(row, dict):
                continue
            text = str(row.get("text") or "")
            if not text.strip():
                continue
            at = number(row.get("time"))
            lines.append({"text": text, "time": at if at is not None and at >= 0 else None})
    if not lines:
        lines = [{"text": "暂无可用歌词", "time": None}]

    total = number(data.get("interval")) or 0.0
    if total <= 0:
        clock = str(data.get("duration") or "").strip()
        if ":" in clock and clock != "--:--":
            minutes, _, seconds = clock.partition(":")
            if minutes.isdigit() and seconds.isdigit():
                total = float(int(minutes) * 60 + int(seconds))
    timed = [line["time"] for line in lines if line["time"] is not None]
    start = number(data.get("videoStart"))
    if start is None:
        start = number(data.get("pageStart"))
    if start is None:
        start = timed[0] if timed else 0.0
    end = number(data.get("pageEnd"))
    if end is None or end <= start:
        if total > start:
            end = total
        elif timed:
            end = max(max(timed), start) + 3.0
        else:
            end = start + min_seconds
    if end <= start:
        end = start + max(1.0, min_seconds)
    if total <= 0:
        total = max(end, 1.0)

    span = min(max_seconds, max(min_seconds, end - start))
    end = start + span
    frames = max(1, round(span * fps))
    mood = data.get("videoMood") if isinstance(data.get("videoMood"), dict) else None
    words = data.get("videoWords") if isinstance(data.get("videoWords"), list) else None
    return {
        "lines": lines,
        "words": words,
        "mood": mood,
        "intensity": data.get("videoIntensity") if isinstance(data.get("videoIntensity"), list) else None,
        "highPoints": data.get("videoHighPoints") if isinstance(data.get("videoHighPoints"), list) else None,
        "chorus": data.get("videoChorus") if isinstance(data.get("videoChorus"), list) else None,
        "start": round(start, 3),
        "end": round(end, 3),
        "total": round(max(total, end), 3),
        "duration": frames / fps,
        "fps": fps,
        "frames": frames,
    }





def pack(jpg: bytes, mp4: bytes) -> bytes:
    if not (jpg.startswith(b"\xff\xd8") and jpg.endswith(b"\xff\xd9") and mp4[4:8] == b"ftyp"):
        raise ValueError("Invalid still or motion stream")
    xmp = f'''<x:xmpmeta xmlns:x="adobe:ns:meta/">
    <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:Camera="http://ns.google.com/photos/1.0/camera/"
     xmlns:Container="http://ns.google.com/photos/1.0/container/"
     xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
     Camera:MotionPhoto="1" Camera:MotionPhotoVersion="1" Camera:MotionPhotoPresentationTimestampUs="0">
    <Container:Directory><rdf:Seq>
    <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary"/></rdf:li>
    <rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="{len(mp4)}"/></rdf:li>
    </rdf:Seq></Container:Directory>
    </rdf:Description></rdf:RDF></x:xmpmeta>'''
    payload=b'http://ns.adobe.com/xap/1.0/\0'+xmp.encode()
    pos=4+int.from_bytes(jpg[4:6],'big') if jpg[2:4]==b'\xff\xe0' else 2
    app1 = b"\xff\xe1" + (len(payload) + 2).to_bytes(2, "big") + payload
    return jpg[:pos] + app1 + jpg[pos:] + mp4


_encoder = None
_encoder_listings: dict[str, bytes] = {}
_filter_script_options: dict[str, str] = {}
_video_encoder_cache: dict[tuple, dict] = {}


async def find_encoder():
    global _encoder
    if _encoder and os.access(_encoder, os.X_OK):
        return _encoder
    # A minimal FFmpeg build may shadow a complete build on PATH.
    for folder in os.get_exec_path():
        if not os.path.isabs(folder):
            continue
        exe = shutil.which("ffmpeg", path=folder)
        if not exe or Path(exe).parent.resolve() != Path(folder).resolve():
            continue
        proc = await asyncio.create_subprocess_exec(
            exe, "-hide_banner", "-encoders", stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            listing, _ = await proc.communicate()
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        _encoder_listings[exe] = listing or b""
        if b" libx264 " in listing:
            _encoder = exe
            return exe
    raise FileNotFoundError("FFmpeg with libx264")


def _find_vaapi_device() -> str:
    custom = os.environ.get("QQM_VAAPI_DEVICE")
    if custom:
        return custom
    if not sys.platform.startswith("linux"):
        return ""
    for index in range(128, 140):
        device = f"/dev/dri/renderD{index}"
        if os.path.exists(device):
            return device
    return ""


def _env_int(name: str, default: int, lo: int, hi: int) -> int:
    raw = os.environ.get(name)
    if raw is None or str(raw).strip() == "":
        return default
    try:
        value = int(round(float(str(raw).strip())))
    except (TypeError, ValueError):
        return default
    return value if lo <= value <= hi else default


def _effective_video_profile() -> str:
    """低配档：2C/2G 及手机端自动启用省资源参数，避免 CPU 被抢占时整首渲染失败。"""
    raw = str(os.environ.get("QQM_VIDEO_PROFILE") or "auto").strip().lower()
    if raw in ("quality", "balanced", "fast", "eco"):
        return raw
    cores = _effective_cpu_count()
    mem = _available_memory_mb()
    topo = _cpu_topology()
    # 手机异构不能沿用 PC 的 quality（20fps/veryfast）：轻档 + 大核亲和 + 2 并发收益远大于画质损失
    if topo["android"]:
        if cores <= 2 or (mem is not None and mem <= 2048) or not topo["hetero"] or len(topo["big_ids"]) <= 2:
            return "eco"
        return "fast"
    return "eco" if cores <= 2 or (mem is not None and mem <= 2048) else "quality"


PROFILE_PRESETS = {
    "quality": {"preset": "veryfast", "crf": 20, "fps": LYRIC_FPS},
    "balanced": {"preset": "superfast", "crf": 20, "fps": 16},
    # fast/eco 用 ultrafast：编码耗时约为 superfast 的 1/5，PSNR 50dB，体积 +12%
    "fast": {"preset": "ultrafast", "crf": 22, "fps": 15},
    "eco": {"preset": "ultrafast", "crf": 22, "fps": 12},
}


def _video_preset() -> str:
    raw = str(os.environ.get("QQM_VIDEO_PRESET") or "").strip().lower()
    allowed = {"ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow", "placebo"}
    if raw in allowed:
        return raw
    return PROFILE_PRESETS.get(_effective_video_profile(), PROFILE_PRESETS["quality"])["preset"]


def _video_crf() -> int:
    return _env_int("QQM_VIDEO_CRF", PROFILE_PRESETS.get(_effective_video_profile(), PROFILE_PRESETS["quality"])["crf"], 0, 51)


def _video_fps() -> int:
    try:
        env_fps = int(os.environ.get("QQM_VIDEO_FPS") or 0)
    except ValueError:
        env_fps = 0
    if 10 <= env_fps <= 30:
        return env_fps
    return PROFILE_PRESETS.get(_effective_video_profile(), PROFILE_PRESETS["quality"])["fps"]


def _video_scale() -> float:
    """输出分辨率缩放：Android 手机 4 大核及以上 0.75、2 大核/未知拓扑 0.7，PC 保持 1。"""
    raw = str(os.environ.get("QQM_VIDEO_SCALE") or "").strip().lower()
    if raw in ("", "auto"):
        topo = _cpu_topology()
        if not topo["android"]:
            return 1.0
        return 0.75 if topo["hetero"] and len(topo["big_ids"]) >= 4 else 0.7
    try:
        n = float(raw)
    except ValueError:
        return 1.0
    return n if 0.5 <= n <= 1.0 else 1.0


def _video_bg_static() -> bool:
    """弱手机自动预合成静态背景（省约 8% 滤镜 CPU）；QQM_VIDEO_BG_DRIFT=0/1 可显式覆盖。"""
    raw = str(os.environ.get("QQM_VIDEO_BG_DRIFT") or "").strip().lower()
    if raw in ("0", "off", "false", "none", "no"):
        return True
    if raw in ("1", "on", "true", "yes"):
        return False
    topo = _cpu_topology()
    return bool(topo["android"] and (not topo["hetero"] or len(topo["big_ids"]) <= 2))


async def _probe_optimal_scale(
    encoder: str, plan: dict, work: Path, tier: dict, active: int,
    filter_script_option: str, video_spec: dict, initial_scale: float,
    auto: bool = True, budget_sec: float = 85.0,
) -> dict:
    """10/40 帧斜率探针：扣掉 ffmpeg 启动开销，按实测吞吐自动降/升 scale，无需用户调 env。"""
    if not auto:
        return {"scale": initial_scale, "est_sec": None, "tested": []}
    total_frames = max(1, int(plan.get("frames") or 1))
    f0 = total_frames // 3
    short_n, long_n = 10, 40
    if total_frames - f0 < long_n:
        return {"scale": initial_scale, "est_sec": None, "tested": []}
    parallel_factor = 1.0 if active <= 1 else (0.7 if active <= 2 else 0.65)

    async def measure(scale, n, tag):
        args = _build_fast_segment_filter(
            plan, {"w": tag, "f0": f0, "f1": f0 + n}, work,
            int(tier["ft"]), int(tier["x264Threads"]), filter_script_option, video_spec,
            scale=scale,
        )
        args[-1] = "-f"
        args.extend(["null", "-"])
        t0 = time.monotonic()
        proc = await asyncio.create_subprocess_exec(
            *args, cwd=str(work), stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
        )
        try:
            await asyncio.wait_for(proc.communicate(), timeout=30)
        except asyncio.TimeoutError:
            proc.kill()
            raise RuntimeError("自适应探针超时")
        if proc.returncode != 0:
            raise RuntimeError("自适应探针失败")
        return (time.monotonic() - t0) * 1000.0

    try:
        base_ms = await measure(initial_scale, short_n, 97)
    except Exception:  # noqa: BLE001
        return {"scale": initial_scale, "est_sec": None, "tested": []}
    step_down = []
    for s in (initial_scale, 0.6, 0.5):
        v = round(float(s), 2)
        if 0.5 <= v <= 1.0 and v not in step_down:
            step_down.append(v)
    chosen, est_sec, tested = initial_scale, None, []
    for scale in step_down:
        try:
            long_ms = await measure(scale, long_n, 99)
        except Exception:  # noqa: BLE001
            break
        fps = 1000.0 / max(0.5, (long_ms - base_ms) / (long_n - short_n))
        est_sec = total_frames / (fps * parallel_factor)
        tested.append({"scale": scale, "fps": round(fps, 1), "est_sec": round(est_sec)})
        chosen = scale
        if est_sec <= budget_sec:
            break
    if chosen < 1 and est_sec is not None and est_sec < budget_sec * 0.4 and step_down[0] < 1:
        try:
            long_ms = await measure(1.0, long_n, 98)
            fps = 1000.0 / max(0.5, (long_ms - base_ms) / (long_n - short_n))
            up_est = total_frames / (fps * parallel_factor)
            tested.append({"scale": 1.0, "fps": round(fps, 1), "est_sec": round(up_est)})
            if up_est <= budget_sec:
                chosen, est_sec = 1.0, up_est
        except Exception:  # noqa: BLE001
            pass
    return {"scale": chosen, "est_sec": est_sec, "tested": tested}


def _plan_balanced_chunks(frames: int, segments: int = 4) -> list[tuple[int, int]]:
    """均分分段：把 [0, frames) 切成恰好 segments 段（每段帧数相差 ≤1）。

    段数 = worker 数时所有 worker 同轮起跑、同轮结束，不会因尾段只剩 1 个 worker 而白等一整段
    （实测 11 段分 10 worker 多等约 25%）。开场帧落在首段内由 ffmpeg 图自然处理。
    """
    total = max(1, int(round(frames)))
    n = max(1, min(total, int(round(segments))))
    base = total // n
    rem = total - base * n
    out: list[tuple[int, int]] = []
    f0 = 0
    for i in range(n):
        length = base + (1 if i < rem else 0)
        out.append((f0, f0 + length))
        f0 += length
    return out


def _plan_fast_chunks(frames: int, intro_frames: int = 0, chunk_frames: int = 600) -> list[tuple[int, int]]:
    """分段计划：开场段单独隔离，其余按固定步长切块，保证连续且完整覆盖 [0, frames)。"""
    total = max(1, int(round(frames)))
    step = max(60, int(round(chunk_frames)))
    intro = max(0, min(total, int(round(intro_frames))))
    cuts = {0, total}
    if 0 < intro < total:
        cuts.add(intro)
    for f in range(step, total, step):
        if abs(f - intro) >= min(60, step / 2):
            cuts.add(f)
    ordered = sorted(cuts)
    return [(ordered[i], ordered[i + 1]) for i in range(len(ordered) - 1)]


def _resolve_nice_level():
    """全核拉满默认不降 nice（电脑与手机同优先级）；QQM_VIDEO_NICE=10 可降优先级让前台更流畅。"""
    if sys.platform != "linux":
        return None
    raw = str(os.environ.get("QQM_VIDEO_NICE") or "").strip().lower()
    if raw in ("0", "off", "none", "false") or not raw.isdigit():
        return None
    level = int(raw)
    if level > 19:
        return None
    try:
        r = subprocess.run(["nice", "-n", str(level), "true"], capture_output=True, timeout=1.5, check=False)
        return str(level) if r.returncode == 0 else None
    except Exception:  # noqa: BLE001
        return None


def _cpu_under_pressure(cores: int) -> bool:
    """CPU 已被其他任务占满时主动收窄并发；Android 异构机 loadavg 常虚高，放宽阈值避免误降单并发。"""
    if sys.platform != "linux":
        return False
    try:
        topo = _cpu_topology()
        limit = cores * (2.5 if topo["android"] and topo["hetero"] else 1.5)
        return os.getloadavg()[0] > limit
    except Exception:  # noqa: BLE001
        return False


def _video_encoder_spec(name: str) -> dict | None:
    if name == "libx264":
        return {
            "id": name, "hardware": False, "pre_input": [], "filter_suffix": "",
            "base_args": ["-c:v", "libx264", "-preset", _video_preset(), "-pix_fmt", "yuv420p"],
            "rate": lambda crf: ["-crf", str(crf)],
        }
    if name == "h264_nvenc":
        return {
            "id": name, "hardware": True, "max_workers": 3, "pre_input": [], "filter_suffix": "",
            "base_args": ["-c:v", "h264_nvenc", "-preset", "p4", "-tune", "hq", "-rc", "vbr",
                          "-pix_fmt", "yuv420p", "-b:v", "0"],
            "rate": lambda crf: ["-cq", str(int(crf) + 2)],
        }
    if name == "h264_qsv":
        return {
            "id": name, "hardware": True, "max_workers": 2, "pre_input": [], "filter_suffix": "format=nv12",
            "base_args": ["-c:v", "h264_qsv", "-preset", "veryfast"],
            "rate": lambda crf: ["-global_quality", str(crf)],
        }
    if name == "h264_amf":
        return {
            "id": name, "hardware": True, "max_workers": 2, "pre_input": [], "filter_suffix": "",
            "base_args": ["-c:v", "h264_amf", "-quality", "balanced", "-rc", "cqp", "-pix_fmt", "yuv420p"],
            "rate": lambda crf: ["-qp_i", str(crf), "-qp_p", str(crf), "-qp_b", str(crf)],
        }
    if name == "h264_videotoolbox":
        return {
            "id": name, "hardware": True, "max_workers": 4, "pre_input": [], "filter_suffix": "",
            "base_args": ["-c:v", "h264_videotoolbox", "-allow_sw", "0", "-pix_fmt", "yuv420p"],
            "rate": lambda crf: ["-q:v", str(max(1, min(100, round(100 - float(crf) * 1.65))))],
        }
    if name == "h264_vaapi":
        device = _find_vaapi_device()
        if not device:
            return None
        return {
            "id": name, "hardware": True, "max_workers": 2, "pre_input": ["-vaapi_device", device],
            "filter_suffix": "format=nv12,hwupload",
            "base_args": ["-c:v", "h264_vaapi"],
            "rate": lambda crf: ["-qp", str(crf)],
        }
    if name == "h264_mediacodec":
        # Termux / Android：有 MediaCodec 时把编码卸载到手机硬编，避免纯 CPU 软编被系统抢占
        return {
            "id": name, "hardware": True, "max_workers": 2, "pre_input": [], "filter_suffix": "",
            "base_args": ["-c:v", "h264_mediacodec", "-pix_fmt", "yuv420p"],
            "rate": lambda crf: ["-b:v", f"{round(3600 * (22 / max(10, int(crf) or 22)) ** 1.6)}k"],
        }
    return None


def _video_encode_args(spec: dict, crf: int, *, threads: int = 0, lookahead: bool = False) -> list[str]:
    args = [*spec["base_args"], *spec["rate"](crf)]
    if not spec["hardware"]:
        if threads > 0:
            args += ["-threads", str(threads)]
        if lookahead:
            args += ["-x264-params", "rc-lookahead=10"]
    return args


async def _has_encoder(encoder: str, name: str) -> bool:
    listing = _encoder_listings.get(encoder)
    if listing is None:
        proc = await asyncio.create_subprocess_exec(
            encoder, "-hide_banner", "-encoders",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            listing, _ = await proc.communicate()
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        listing = listing or b""
        _encoder_listings[encoder] = listing
    return name.encode() in listing.split()


async def _probe_video_encoder(encoder: str, spec: dict) -> bool:
    if not await _has_encoder(encoder, spec["id"]):
        return False
    args = [
        encoder, "-hide_banner", "-nostdin", "-v", "error",
        *spec["pre_input"],
        "-f", "lavfi", "-i", "color=c=black:s=256x256:r=20:d=0.3",
        "-frames:v", "4",
    ]
    if spec["filter_suffix"]:
        args += ["-vf", spec["filter_suffix"]]
    args += [*_video_encode_args(spec, 20), "-f", "null", "-"]
    try:
        proc = await asyncio.create_subprocess_exec(
            *args, stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            code = await asyncio.wait_for(proc.wait(), timeout=10)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        return code == 0
    except Exception:  # noqa: BLE001
        return False


def _hardware_encoder_candidates() -> list[str]:
    if sys.platform.startswith("win"):
        return ["h264_nvenc", "h264_qsv", "h264_amf"]
    if sys.platform == "darwin":
        return ["h264_videotoolbox"]
    if sys.platform.startswith("linux"):
        android = bool(os.environ.get("ANDROID_ROOT")) or Path("/system/build.prop").exists()
        return (["h264_mediacodec"] if android else []) + ["h264_nvenc", "h264_qsv", "h264_vaapi"]
    return ["h264_nvenc", "h264_vaapi"]


async def _video_encoder(encoder: str, *, auto_hardware: bool = True) -> dict:
    """优先使用当前平台可用的硬件 H.264 编码器，探测失败则回退 libx264。"""
    raw = str(os.environ.get("QQM_VIDEO_ENCODER") or "auto").strip().lower()
    is_auto = raw in ("", "auto", "default")
    cache_key = (encoder, raw, auto_hardware if is_auto else True)
    cached = _video_encoder_cache.get(cache_key)
    if cached:
        return cached
    aliases = {
        "software": "libx264", "cpu": "libx264", "libx264": "libx264", "x264": "libx264",
        "off": "libx264", "none": "libx264", "0": "libx264", "false": "libx264",
        "nvenc": "h264_nvenc", "qsv": "h264_qsv", "amf": "h264_amf",
        "videotoolbox": "h264_videotoolbox", "vt": "h264_videotoolbox", "vaapi": "h264_vaapi",
        "mediacodec": "h264_mediacodec", "android": "h264_mediacodec",
    }
    requested = "" if is_auto else aliases.get(raw, raw)
    chosen = _video_encoder_spec("libx264")
    if requested:
        spec = _video_encoder_spec(requested)
        if spec and (requested == "libx264" or await _probe_video_encoder(encoder, spec)):
            chosen = spec
        else:
            logger.warning("视频编码器 %s 不可用，回退 libx264", requested)
    elif auto_hardware:
        for name in _hardware_encoder_candidates():
            spec = _video_encoder_spec(name)
            if spec and await _probe_video_encoder(encoder, spec):
                chosen = spec
                break
    _video_encoder_cache[cache_key] = chosen
    return chosen


async def _filter_script_option(encoder: str) -> str:
    """FFmpeg 9.0 移除了 -filter_complex_script，改用通用的 -/filter_complex 从文件读取。"""
    cached = _filter_script_options.get(encoder)
    if cached:
        return cached
    option = "-filter_complex_script"
    try:
        proc = await asyncio.create_subprocess_exec(
            encoder, "-hide_banner", "-h", "full",
            stdin=asyncio.subprocess.DEVNULL,
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
        )
        try:
            out, _ = await asyncio.wait_for(proc.communicate(), timeout=5)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        if proc.returncode == 0 and b"filter_complex_script" not in (out or b""):
            option = "-/filter_complex"
    except Exception:  # noqa: BLE001
        pass
    _filter_script_options[encoder] = option
    return option


async def animate(page, target: Path):
    encoder = await find_encoder()
    video_spec = await _video_encoder(encoder)
    session = await page.context.new_cdp_session(page)
    await session.send("Emulation.setDeviceMetricsOverride", {
        **page.viewport_size, "deviceScaleFactor": 1, "mobile": False,
    })
    script = Path(__file__).parent / "resources/shared/media-motion.js"
    region = await page.evaluate(script.read_text(encoding="utf-8-sig"))
    if not region:
        return
    cols, rows = region["cols"], region["rows"]
    batch = cols * rows
    area = {"x": 0, "y": 0, "width": region["w"] * cols,
            "height": region["h"] * rows, "scale": 1}

    async def snapshot(rect):
        shot = await session.send("Page.captureScreenshot", {
            "clip": rect, "format": "png", "captureBeyondViewport": rect is not area,
            "optimizeForSpeed": True,
        })
        return shot["data"]

    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        work = Path(tmp)
        clip = work / "motion.mp4"
        base = await snapshot(region["base"])
        (work / "base.png").write_bytes(base64.b64decode(base))
        await page.evaluate("s => window.qqmAtlas(s)", base)
        # Keep the whole atlas onscreen instead of resizing the surface on every capture.
        await session.send("Emulation.setDeviceMetricsOverride", {
            "width": area["width"], "height": area["height"], "deviceScaleFactor": 1, "mobile": False,
        })
        for i in range(60 // batch):
            await page.evaluate("offset => window.qqmBatch(offset)", i * batch)
            (work / f"{i}.png").write_bytes(base64.b64decode(await snapshot(area)))
        filter_suffix = f",{video_spec['filter_suffix']}" if video_spec["filter_suffix"] else ""
        graph = (
            "[0:v]format=yuv420p,loop=loop=-1:size=1:start=0[bg];"
            f"[1:v]untile={cols}x{rows}[motion];"
            f"[bg][motion]overlay={region['x']}:{region['y']}:shortest=1,"
            f"crop=trunc(iw/2)*2:trunc(ih/2)*2{filter_suffix}"
        )
        proc = await asyncio.create_subprocess_exec(
            encoder, *video_spec["pre_input"], "-nostdin", "-v", "error", "-filter_complex_threads", "2",
            "-framerate", "20", "-i", "base.png", "-framerate", f"20/{batch}", "-i", "%d.png",
            "-filter_complex", graph, "-frames:v", "60",
            *_video_encode_args(video_spec, 16, threads=2),
            "-movflags", "+faststart", "-an", clip.name,
            cwd=tmp, stderr=asyncio.subprocess.PIPE,
        )
        try:
            _, err = await proc.communicate()
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        if proc.returncode:
            raise RuntimeError(err.decode(errors="replace")[:180])
        result = work / target.name
        result.write_bytes(pack(target.read_bytes(), clip.read_bytes()))
        result.replace(target)


async def _decode_pcm(encoder: str, file: str, start: float, duration: float, sample_rate: int) -> bytes:
    """Decode a mono s16le PCM window from the audio file (used for analysis)."""
    proc = await asyncio.create_subprocess_exec(
        encoder, "-nostdin", "-v", "error",
        "-ss", str(max(0.0, start)), "-t", str(max(0.5, duration)),
        "-i", file, "-ac", "1", "-ar", str(sample_rate), "-f", "s16le", "pipe:1",
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        out, _ = await proc.communicate()
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
    return out or b""


async def _start_encoder(encoder: str, fps: int, target: Path, audio=None):
    """Start an FFmpeg process that reads JPEG frames from stdin and writes one MP4."""
    args = [
        encoder, "-nostdin", "-v", "error",
        "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", str(fps), "-i", "pipe:0",
    ]
    duration = None
    if audio:
        file, start, duration = audio
        fade_out = max(0.0, duration - 0.25)
        args += [
            "-ss", f"{max(0.0, start):.3f}", "-t", f"{duration:.3f}", "-i", str(file),
            "-map", "0:v:0", "-map", "1:a:0",
            "-c:a", "aac", "-b:a", "96k",
            "-af", f"apad,afade=t=in:st=0:d=0.12,afade=t=out:st={fade_out:.2f}:d=0.25",
        ]
    args += [
        "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
        *_video_encode_args(_video_encoder_spec("libx264"), _video_crf(), threads=2),
    ]
    if duration:
        args += ["-t", f"{duration:.3f}"]
    args += ["-movflags", "+faststart", str(target)]
    proc = await asyncio.create_subprocess_exec(
        *args, stdin=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    stderr_task = asyncio.create_task(proc.stderr.read())
    return proc, stderr_task, duration


async def _write_stdin(proc, data: bytes):
    if proc.stdin is None or proc.stdin.is_closing():
        raise RuntimeError("FFmpeg 输入已关闭")
    proc.stdin.write(data)
    await proc.stdin.drain()


async def _encode_audio(encoder: str, file, start: float, duration: float,
                         target: Path) -> Path:
    """Pre-encode the audio track in parallel with frame rendering."""
    fade_out = max(0.0, duration - 0.25)
    args = [
        encoder, "-y", "-nostdin", "-v", "error",
        "-ss", f"{max(0.0, start):.3f}", "-t", f"{duration:.3f}", "-i", str(file),
        "-vn", "-c:a", "aac", "-b:a", "96k",
        "-af", f"apad,afade=t=in:st=0:d=0.12,afade=t=out:st={fade_out:.2f}:d=0.25",
        "-t", f"{duration:.3f}", str(target),
    ]
    proc = await asyncio.create_subprocess_exec(
        *args, stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
    )
    try:
        _, err = await proc.communicate()
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
    if proc.returncode or not target.is_file():
        raise RuntimeError(err.decode(errors="replace")[:180] or "音频编码失败")
    return target


async def _finish_video(encoder: str, segments: list[Path], work: Path, target: Path,
                        duration: float, audio_path=None) -> None:
    """Concatenate per-worker segments (stream copy) and mux the audio track."""
    list_file = work / "segments.txt"
    list_file.write_text(
        "\n".join(f"file '{seg.name}'" for seg in segments) + "\n", encoding="utf-8"
    )
    args = [
        encoder, "-y", "-nostdin", "-v", "error",
        "-f", "concat", "-safe", "0", "-i", list_file.name,
    ]
    if audio_path and Path(audio_path).is_file():
        args += [
            "-i", Path(audio_path).name,
            "-map", "0:v:0", "-map", "1:a:0",
            "-c:v", "copy", "-c:a", "copy",
        ]
    else:
        args += ["-map", "0:v:0", "-c:v", "copy"]
    args += ["-t", f"{duration:.3f}", "-movflags", "+faststart", str(target)]
    proc = await asyncio.create_subprocess_exec(
        *args, cwd=str(work), stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
    )
    try:
        _, err = await proc.communicate()
    finally:
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
    if proc.returncode:
        raise RuntimeError(err.decode(errors="replace")[:180])
    if not target.is_file():
        raise RuntimeError("FFmpeg 未产出视频")


async def _clip(page, work: Path) -> Path | None:
    """Capture 60 atlas frames and encode the animated deck region into one MP4."""
    encoder = await find_encoder()
    video_spec = await _video_encoder(encoder)
    session = await page.context.new_cdp_session(page)
    try:
        await session.send("Emulation.setDeviceMetricsOverride", {
            **page.viewport_size, "deviceScaleFactor": 1, "mobile": False,
        })
        script = Path(__file__).parent / "resources/shared/media-motion.js"
        region = await page.evaluate(script.read_text(encoding="utf-8-sig"))
        if not region:
            return None
        cols, rows = region["cols"], region["rows"]
        batch = cols * rows
        area = {"x": 0, "y": 0, "width": region["w"] * cols,
                "height": region["h"] * rows, "scale": 1}

        async def snapshot(rect):
            shot = await session.send("Page.captureScreenshot", {
                "clip": rect, "format": "png", "captureBeyondViewport": rect is not area,
                "optimizeForSpeed": True,
            })
            return shot["data"]

        clip = work / "motion.mp4"
        base = await snapshot(region["base"])
        (work / "base.png").write_bytes(base64.b64decode(base))
        await page.evaluate("s => window.qqmAtlas(s)", base)
        # Keep the whole atlas onscreen instead of resizing the surface on every capture.
        await session.send("Emulation.setDeviceMetricsOverride", {
            "width": area["width"], "height": area["height"], "deviceScaleFactor": 1, "mobile": False,
        })
        for i in range(60 // batch):
            await page.evaluate("offset => window.qqmBatch(offset)", i * batch)
            (work / f"{i}.png").write_bytes(base64.b64decode(await snapshot(area)))
        filter_suffix = f",{video_spec['filter_suffix']}" if video_spec["filter_suffix"] else ""
        graph = (
            "[0:v]format=yuv420p,loop=loop=-1:size=1:start=0[bg];"
            f"[1:v]untile={cols}x{rows}[motion];"
            f"[bg][motion]overlay={region['x']}:{region['y']}:shortest=1,"
            f"crop=trunc(iw/2)*2:trunc(ih/2)*2{filter_suffix}"
        )
        proc = await asyncio.create_subprocess_exec(
            encoder, *video_spec["pre_input"], "-nostdin", "-v", "error", "-filter_complex_threads", "2",
            "-framerate", "20", "-i", "base.png", "-framerate", f"20/{batch}", "-i", "%d.png",
            "-filter_complex", graph, "-frames:v", "60",
            *_video_encode_args(video_spec, 16, threads=2),
            "-movflags", "+faststart", "-an", clip.name,
            cwd=work, stderr=asyncio.subprocess.PIPE,
        )
        try:
            _, err = await proc.communicate()
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        if proc.returncode:
            raise RuntimeError(err.decode(errors="replace")[:180])
        if not clip.is_file():
            raise RuntimeError("FFmpeg 未产出视频")
        return clip
    finally:
        try:
            await session.detach()
        except Exception:  # noqa: BLE001
            pass


async def _analyze(page, encoder: str, file: str, start: float, duration: float,
                   total: float, text: str) -> dict:
    """Audio-backed refinement: acoustic mood cues, intensity curve and full-song chorus spans."""
    full_seconds = min(max(float(total or 0.0), 1.0), 900.0)
    window_pcm, full_pcm = await asyncio.gather(
        _decode_pcm(encoder, file, start, duration, 16000),
        _decode_pcm(encoder, file, 0.0, full_seconds, 8000),
    )
    result: dict = {}
    if window_pcm:
        detected = await page.evaluate(
            "b64 => window.qqmLyricAlign.detectOnsets(b64, 16000)",
            base64.b64encode(window_pcm).decode("ascii"),
        )
        if isinstance(detected, dict):
            mood = await page.evaluate(
                "o => window.qqmLyricAlign.classifyMood(o)",
                {
                    "text": text,
                    "features": detected.get("features"),
                    "intensity": detected.get("intensity"),
                    "highPoints": detected.get("highPoints"),
                },
            )
            if isinstance(mood, dict):
                result["mood"] = mood
            result["intensity"] = detected.get("intensity")
            result["highPoints"] = detected.get("highPoints")
    if full_pcm:
        chorus = await page.evaluate(
            "b64 => window.qqmLyricAlign.detectChorus(b64, 8000)",
            base64.b64encode(full_pcm).decode("ascii"),
        )
        result["chorus"] = chorus if isinstance(chorus, list) else []
    return result


async def _install_baked_flow(wpage, data_url):
    """把烘焙好的流场背景图装进页面：替换 .flow 内的 3 张模糊封面，去掉重复的模糊合成。"""
    try:
        await wpage.evaluate("""async (url) => {
            const flow = document.querySelector('.flow');
            if (!flow || !url) return;
            const img = new Image();
            img.id = 'flow-baked';
            img.style.cssText = 'position:absolute!important;left:0!important;top:0!important;width:100%!important;height:100%!important;object-fit:fill!important;transform:none!important;mask-image:none!important;filter:none!important;display:block!important';
            img.src = url;
            flow.innerHTML = '';
            flow.append(img);
            flow.style.background = 'transparent';
            const pg = document.querySelector('.page');
            if (pg) pg.style.background = 'transparent';
            const deck = document.querySelector('.deck');
            if (deck) deck.style.backdropFilter = 'none';
            try { await img.decode() } catch (e) {}
        }""", data_url)
    except Exception:  # noqa: BLE001
        pass


async def _bake_flow(wpage, wsession, clip=None):
    """把流场背景的 3 层 blur(68px) 封面烘焙成一张静态图并安装回主页面。

    逐帧截图不再重复计算大半径模糊与 mask（60 秒片段渲染快约 5%，多 worker 争用 CPU 时更明显）；
    .flow 外层的漂移 transform 仍由 lyric-video.js 逐帧驱动，观感与原版一致（PSNR≈54dB）。
    烘焙结果返回 data URL，可直接注入其他 worker，避免每个 worker 重复烘焙。
    """
    try:
        ready = await wpage.evaluate("""() => {
            const flow = document.querySelector('.flow');
            if (!flow) return false;
            const imgs = Array.from(flow.querySelectorAll('img'));
            if (!imgs.length || imgs.some(im => !im.complete || !im.naturalWidth)) return false;
            const st = document.createElement('style');
            st.id = 'qqm-bake-style';
            st.textContent = 'html.qqm-baking .page > *:not(.flow), html.qqm-baking .page > *:not(.flow) * { visibility: hidden !important } html.qqm-baking .page:before { display: none !important } html.qqm-baking .flow { transform: none !important }';
            document.head.append(st);
            document.documentElement.classList.add('qqm-baking');
            return true;
        }""")
        if not ready:
            return None
        await wpage.evaluate(
            "() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))"
        )
        opts = {"format": "png", "fromSurface": True, "captureBeyondViewport": False}
        if clip:
            opts["clip"] = clip
        shot = await wsession.send("Page.captureScreenshot", opts)
        await wpage.evaluate("""() => {
            document.documentElement.classList.remove('qqm-baking');
            const st = document.getElementById('qqm-bake-style');
            if (st) st.remove();
        }""")
        data_url = "data:image/png;base64," + shot["data"]
        await _install_baked_flow(wpage, data_url)
        return data_url
    except Exception:  # noqa: BLE001
        try:
            await wpage.evaluate("""() => {
                document.documentElement.classList.remove('qqm-baking');
                const st = document.getElementById('qqm-bake-style');
                if (st) st.remove();
            }""")
        except Exception:  # noqa: BLE001
            pass
        return None


def _num(v) -> str:
    """Format numbers like JS String(v) (avoid 100.0 for integers)."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return "0"
    if f.is_integer():
        return str(int(f))
    return repr(f)


def _round6(v) -> str:
    f = float(v)
    if abs(f) < 1e-9:
        f = 0.0
    return f"{f:.6f}"


def _line_geq_fac_expr(plan: dict, seg_start: float, f0: int = 0, f1: int = 10**12) -> str:
    runs = plan["runs"]
    ox0 = plan["OX0"]
    fps = float(plan["fps"])
    tg = f"(T+{_round6(seg_start)})"
    dur_g = float(plan.get("duration") or 1)
    sg_g = f"(({_round6(plan['start'])})+{_round6(plan['end'] - plan['start'])}*min(1,max(0,{tg}/{_round6(dur_g)})))"
    px_expr = f"({ox0}+X+0.5)"
    end_song = float(plan["end"])
    lyrics = plan.get("lyrics") or []
    times_for = plan.get("timesFor") or []
    acc = "0"
    for ri in range(len(runs) - 1, -1, -1):
        a, b, act = runs[ri]
        if b <= f0 or a >= f1:
            continue
        cond = f"lt({tg},{_round6(b / fps)})"
        sub = "0"
        if act >= 0 and act < len(lyrics) and lyrics[act]:
            it = lyrics[act]
            spans = it.get("spans") or []
            times = it.get("times") or []
            if not it.get("worded") or not spans:
                ln_w = max(1.0, float(it.get("w") or 100))
                cx = float(it["x"]) + ln_w / 2
                from_t = float(times_for[act]) if act < len(times_for) else 0.0
                next_t = float(times_for[act + 1]) if act + 1 < len(times_for) else end_song
                span = max(0.15, next_t - from_t)
                fx = f"min({_round6(ln_w)},max(0,({sg_g}-{_round6(from_t)})/{_round6(span)}*{_round6(ln_w)}))"
                lx = f"(({px_expr}-{_round6(cx)})/1.032+{_round6(ln_w / 2)})"
                sub = f"(1-0.7*max(0,min(1,({lx}-{fx})/{_round6(0.01 * ln_w)})))"
            else:
                scale = 1.032
                cx = float(it["x"]) + float(it["w"]) / 2
                ranges = []
                for k in range(min(len(spans), len(times))):
                    sp = spans[k]
                    at = float(times[k])
                    until = max(at + 0.02, float((it.get("ends") or [])[k]))
                    lx0 = float(it["x"]) + float(sp["x"])
                    lx1 = lx0 + float(sp["w"])
                    ranges.append((cx + scale * (lx0 - cx), cx + scale * (lx1 - cx), at, until))
                wexpr = "0.3"
                for x0, x1, at, until in reversed(ranges):
                    wf = f"(0.3+0.62*min(1,max(0,({sg_g}-{_round6(at)})/{_round6(max(0.02, until - at))})))"
                    wexpr = f"if(lt({px_expr},{x1:.3f}),if(lt({px_expr},{x0:.3f}),0.3,{wf}),{wexpr})"
                sub = wexpr
        acc = f"if({cond},{sub},{acc})"
    return acc


def _build_fast_segment_filter(
    plan: dict, seg: dict, work: Path, ft: int, x264_threads: int,
    filter_script_option: str = "-filter_complex_script",
    video_encoder_spec: dict | None = None,
    preset_override: str | None = None,
    scale: float = 1.0,
) -> list[str]:
    """Build ffmpeg filter_complex for one segment from prebaked sprite assets (no Pillow)."""
    f0, f1 = seg["f0"], seg["f1"]
    w_idx = seg["w"]
    fps = int(plan["fps"])
    width, height = int(plan["width"]), int(plan["height"])
    seg_start = f0 / fps
    seg_dur = (f1 - f0) / fps
    n_frames = f1 - f0
    intro_d = plan["introDuration"]
    dur = float(plan.get("duration") or (seg_dur + seg_start))
    total = float(plan.get("total") or dur)
    tempo = float(plan.get("tempo") or 1)
    runs = plan["runs"]
    v2 = bool(plan.get("fastV2"))
    # 整张滤镜图按 S 缩放（背景、精灵、坐标、输出同步缩放）：手机档 0.7~0.75 让滤镜与编码工作量
    # 都按 S² 下降；S=1 时完全走原路径，旧版 geq 管线不缩放。
    try:
        raw_scale = float(scale or 1.0)
    except (TypeError, ValueError):
        raw_scale = 1.0
    s = raw_scale if (v2 and 0.5 <= raw_scale <= 1.0) else 1.0
    scaled = s < 0.999

    def scv(v):
        return _round6(float(v) * s)

    def js_round(v):
        return int(math.floor(float(v) + 0.5))

    def sc_r(v):
        return js_round(float(v) * s)

    def sc_even(v):
        return js_round(float(v) * s / 2) * 2

    def sc_i(v):
        return max(1, js_round(float(v) * s))

    def even_i(v):
        return max(2, int(math.floor(float(v) * s / 2)) * 2)

    scale_expr = f"scale=trunc(iw*{s}/2)*2:trunc(ih*{s}/2)*2:flags=fast_bilinear"

    def sprite_scale(w, h):
        return f"scale={sc_i(w)}:{sc_i(h)}:flags=fast_bilinear"

    def write_concat(name, items):
        lines = ["ffconcat version 1.0"]
        last_file = ""
        for aa, bb, fname in items:
            if bb <= aa:
                continue
            lines.append(f"file 'assets/{fname}'")
            lines.append(f"option framerate {fps}")
            lines.append(f"duration {_round6((bb - aa) / fps)}")
            last_file = fname
        if not last_file:
            raise RuntimeError("分段没有可用素材: " + name)
        lines.append(f"file 'assets/{last_file}'")
        (work / name).write_text("\n".join(lines) + "\n", encoding="utf-8")

    st_items, act_items = [], []
    for i, (a, b, act) in enumerate(runs):
        if b <= f0 or a >= f1:
            continue
        st_items.append((max(a, f0), min(b, f1), f"stband_{i:03d}.png" if v2 else f"st_{i:03d}.png"))
        act_items.append((max(a, f0), min(b, f1), f"la_{act}.png" if act >= 0 else "la_blank.png"))
    if not v2 or plan.get("stBand"):
        write_concat(f"states-{w_idx}.txt", st_items)
    write_concat(f"active-{w_idx}.txt", act_items)

    has_intro = f0 < int(plan["introFrames"])
    if has_intro:
        intro_items = []
        for f in range(int(plan["introFrames"])):
            aa, bb = max(f, f0), min(f + 1, f1)
            if bb > aa:
                intro_items.append((aa, bb, f"e_intro_{f:03d}.png"))
        if not intro_items:
            intro_items.append((f0, f0 + 1, "e_intro_000.png"))
        write_concat(f"intro-{w_idx}.txt", intro_items)

    bg_static = v2 and bool(plan.get("bgStatic"))
    input_args = [
        "-filter_threads", str(ft), "-filter_complex_threads", str(ft),
        "-framerate", str(fps), "-i", "assets/flow_static.png" if bg_static else "assets/flow_big.png",
    ]
    next_input = [1]
    if v2:
        # concat + tpad=clone 复用同一帧引用；loop 滤镜会每帧 memcpy 8MB RGBA，实测慢 ~70%
        static_list = f"static-{w_idx}.txt"
        (work / static_list).write_text(
            "ffconcat version 1.0\n"
            "file 'assets/static_base.png'\n"
            f"option framerate {fps}\n"
            f"duration {_round6(seg_dur)}\n"
            "file 'assets/static_base.png'\n",
            encoding="utf-8",
        )
        input_args.extend(["-f", "concat", "-safe", "0", "-i", static_list])
    else:
        input_args.extend(["-f", "concat", "-safe", "0", "-i", f"states-{w_idx}.txt"])
    next_input[0] += 1
    input_args.extend(["-f", "concat", "-safe", "0", "-i", f"active-{w_idx}.txt"])
    next_input[0] += 1
    if v2 and plan.get("stBand"):
        input_args.extend(["-f", "concat", "-safe", "0", "-i", f"states-{w_idx}.txt"])
        next_input[0] += 1
    intro_idx = -1
    if has_intro:
        intro_idx = next_input[0]
        next_input[0] += 1
        input_args.extend(["-f", "concat", "-safe", "0", "-i", f"intro-{w_idx}.txt"])

    def loop_in(file, scale_image=False):
        input_args.extend(["-framerate", str(fps), "-i", f"assets/{file}"])
        idx = next_input[0]
        next_input[0] += 1
        return f"[{idx}:v]{scale_expr}," if (scaled and scale_image) else f"[{idx}:v]"

    parts: list[str] = []
    nf = f"(n+{f0})"
    ta = f"((t)+{_round6(seg_start)})"
    tg = f"(T+{_round6(seg_start)})"
    sg = f"(({_round6(plan['start'])})+{_round6(plan['end'] - plan['start'])}*min(1,max(0,{ta}/{_round6(dur)})))"
    sg_t = f"(({_round6(plan['start'])})+{_round6(plan['end'] - plan['start'])}*min(1,max(0,{tg}/{_round6(dur)})))"

    def min_ease(ex):
        v = f"min(1,max(0,{ex}))"
        return f"({v}*{v}*(3-2*{v}))"

    def clamp01(ex):
        return f"min(1,max(0,{ex}))"

    fb = plan["flowBig"]
    if bg_static:
        parts.append(f"[0:v]{f'scale={even_i(width)}:{even_i(height)}:flags=fast_bilinear,' if scaled else ''}format=yuv420p,loop=loop=-1:size=1,fps={fps}[bg]")
    elif scaled:
        parts.append(
            f"[0:v]scale={even_i(fb['w'])}:{even_i(fb['h'])}:flags=fast_bilinear,format=yuv420p,"
            f"loop=loop=-1:size=1,fps={fps},crop={even_i(width)}:{even_i(height)}:"
            f"x='{scv(fb['mx'])}+{scv(fb['ax'])}*sin({ta}*{_round6(0.9 * tempo)})':"
            f"y='{scv(fb['my'])}+{scv(fb['ay'])}*cos({ta}*{_round6(0.7 * tempo)})'[bg]"
        )
    else:
        parts.append(
            f"[0:v]format=yuv420p,loop=loop=-1:size=1,fps={fps},crop={width}:{height}:"
            f"x='{_num(fb['mx'])}+{_round6(fb['ax'])}*sin({ta}*{_round6(0.9 * tempo)})':"
            f"y='{_num(fb['my'])}+{_round6(fb['ay'])}*cos({ta}*{_round6(0.7 * tempo)})'[bg]"
        )
    if v2:
        if not bg_static:
            # static_base 先转 yuva420p：逐帧 PSNR inf 且滤镜 CPU 降约 18%
            parts.append(f"[1:v]{f'{scale_expr},' if scaled else ''}format=yuva420p,tpad=stop_mode=clone:stop_duration={seg_dur + 5:.2f},setpts=PTS-STARTPTS[sb]")
            parts.append("[bg][sb]overlay=0:0[v0]")
            if plan.get("stBand"):
                parts.append(
                    f"[3:v]{f'{scale_expr},' if scaled else ''}tpad=stop_mode=clone:stop_duration={seg_dur + 5:.2f},fps={fps},"
                    f"setpts=N/({fps}*TB),format=yuva420p[sband]"
                )
                parts.append(
                    f"[v0][sband]overlay={sc_even(plan['stBand']['x']) if scaled else _num(plan['stBand']['x'])}:"
                    f"{sc_even(plan['stBand']['y']) if scaled else _num(plan['stBand']['y'])}[v0b]"
                )
                state = {"last": "v0b", "seq": 0}
            else:
                state = {"last": "v0", "seq": 0}
        else:
            state = {"last": "bg", "seq": 0}
    else:
        parts.append(f"[1:v]tpad=stop_mode=clone:stop_duration={seg_dur + 5:.2f},format=rgba,setpts=PTS-STARTPTS[ui]")
        parts.append("[bg][ui]overlay=0:0:format=yuv420[v0]")
        state = {"last": "v0", "seq": 0}

    def tag(prefix):
        val = f"{prefix}{state['seq']}"
        state["seq"] += 1
        return val

    def ov_static(file, pos, enable=""):
        lin = loop_in(file, scale_image=True)
        lbl, out = tag("l"), tag("v")
        px = (sc_even(pos[0]), sc_even(pos[1])) if scaled else (pos[0], pos[1])
        parts.append(f"{lin}loop=loop=-1:size=1,fps={fps}[{lbl}]")
        en = f":enable='{enable}'" if enable else ""
        parts.append(f"[{state['last']}][{lbl}]overlay={_num(px[0])}:{_num(px[1])}:format=yuv420{en}[{out}]")
        state["last"] = out

    def ov_sheet(file, sheet, idx_expr, crop_w, crop_h, enable=""):
        lin = loop_in(file)
        ev = sheet["ev"]
        c, out = tag("sc"), tag("v")
        crop_chain = (
            f"{lin}loop=loop=-1:size=1,fps={fps},crop={crop_w}:{crop_h}:"
            f"x='mod(({idx_expr}),{sheet['cols']})*{sheet['cw']}+{2 - ev[2]}':"
            f"y='floor(({idx_expr})/{sheet['cols']})*{sheet['ch']}+{2 - ev[3]}'"
        )
        if scaled:
            crop_chain += f",{sprite_scale(crop_w, crop_h)}"
        parts.append(f"{crop_chain}[{c}]")
        px = (sc_r(ev[0]), sc_r(ev[1])) if scaled else (ev[0], ev[1])
        en = f":enable='{enable}'" if enable else ""
        parts.append(f"[{state['last']}][{c}]overlay={_num(px[0])}:{_num(px[1])}:format=yuv420{en}[{out}]")
        state["last"] = out

    if plan.get("eq"):
        eq = plan["eq"]
        ov_sheet("p_eq.png", eq, f"mod({nf},{eq['n']})", eq["cw"] + 2, eq["ch"] + 2)
    if plan.get("chips"):
        ch = plan["chips"]
        ov_sheet("p_chips.png", ch, f"mod({nf},{ch['n']})", ch["cw"] + 2, ch["ch"] + 2)

    ev_map = plan["ev"]
    ratio_t = clamp01(f"({sg})/{_round6(total)}")
    ratio_tg = clamp01(f"({sg_t})/{_round6(total)}")
    tf_in = loop_in("e_tf.png", scale_image=True)
    tf_l, tf_out = tag("tf"), tag("v")
    tf_src, tf_mask, tf_a = tag("tfs"), tag("tfm"), tag("tfa")
    parts.append(f"{tf_in}loop=loop=-1:size=1,fps={fps},format=rgba,split[{tf_src}][{tf_a}]")
    if v2 and plan.get("tfLut"):
        # 1 行/帧的填充亮度表替代逐帧 geq，像素逐点一致且单段快约 18%
        tf_img = ev_map.get("tfImg") or [ev_map["tfW"], 5]
        tf_lut_in = loop_in("tf_lut.png")
        mw, mh = (even_i(tf_img[0]), even_i(tf_img[1])) if scaled else (tf_img[0], tf_img[1])
        parts.append(
            f"{tf_lut_in}loop=loop=-1:size=1,fps={fps},crop={tf_img[0]}:1:y='({nf})',"
            f"scale={mw}:{mh}:flags=neighbor,format=gray,setpts=N/({fps}*TB)[{tf_mask}]"
        )
        parts.append(f"[{tf_a}]alphaextract[tfAlpha]")
        parts.append(f"[tfAlpha][{tf_mask}]blend=all_mode=multiply[tfmA]")
        parts.append(f"[{tf_src}][tfmA]alphamerge[{tf_l}]")
    else:
        parts.append(
            f"[{tf_a}]alphaextract,geq=lum='if(lt(X-{_num(ev_map.get('tfDx') or 0)},"
            f"({ratio_tg})*{_num(ev_map['tfW'])}),lum(X,Y),0)'[{tf_mask}]"
        )
        parts.append(f"[{tf_src}][{tf_mask}]alphamerge[{tf_l}]")
    tf_x, tf_y = (sc_r(ev_map['tf'][0]), sc_r(ev_map['tf'][1])) if scaled else (ev_map['tf'][0], ev_map['tf'][1])
    parts.append(f"[{state['last']}][{tf_l}]overlay={_num(tf_x)}:{_num(tf_y)}:format=yuv420[{tf_out}]")
    state["last"] = tf_out
    th_in = loop_in("track_thumb.png", scale_image=True)
    th_l, th_out = tag("th"), tag("v")
    parts.append(f"{th_in}loop=loop=-1:size=1,fps={fps}[{th_l}]")
    trk = plan["track"]
    parts.append(
        f"[{state['last']}][{th_l}]overlay=x='{_round6(float(trk['thumbA']) * s)}+({ratio_t})*{_round6(float(trk['w']) * s)}':"
        f"y={_num(sc_r(trk['thumbY']) if scaled else trk['thumbY'])}:format=yuv420[{th_out}]"
    )
    state["last"] = th_out
    if ev_map.get("hp"):
        ov_static("e_hp.png", ev_map["hp"])

    ci = plan["clock"]
    sec_expr = f"min({ci['maxSec']},floor(({sg})+0.000001))"
    clk_in = loop_in("p_clock.png")
    clk_c, clk_out = tag("clk"), tag("v")
    clk_chain = (
        f"{clk_in}loop=loop=-1:size=1,fps={fps},crop={ci['cellW'] + 2}:{ci['cellH'] + 2}:"
        f"x='mod({sec_expr},{ci['cols']})*{ci['cellW']}+{2 - ci['ev'][2]}':"
        f"y='floor(({sec_expr})/{ci['cols']})*{ci['cellH']}+{2 - ci['ev'][3]}'"
    )
    if scaled:
        clk_chain += f",{sprite_scale(ci['cellW'] + 2, ci['cellH'] + 2)}"
    parts.append(f"{clk_chain}[{clk_c}]")
    clk_x, clk_y = (sc_r(ci['ev'][0]), sc_r(ci['ev'][1])) if scaled else (ci['ev'][0], ci['ev'][1])
    parts.append(
        f"[{state['last']}][{clk_c}]overlay={_num(clk_x)}:{_num(clk_y)}:format=yuv420[{clk_out}]"
    )
    state["last"] = clk_out

    if plan.get("play"):
        pl = plan["play"]
        settle_p = min_ease(f"({ta}-{_round6(intro_d)})/0.35")
        pulse = f"(1+0.028*{settle_p}*sin({ta}*{_round6(4.6 * tempo)}))"
        psi = f"min({pl['count'] - 1},max(0,floor(({pulse}-0.97)/0.001+0.5)))"
        ov_sheet("p_play.png", pl, psi, pl["cw"] + 2, pl["ch"] + 2)

    wf_in = loop_in("white_fill.png", scale_image=True)
    act_scale = f"scale={even_i(plan['MW'])}:{even_i(plan['MH'])}:flags=fast_bilinear," if scaled else ""
    parts.append(f"[2:v]{act_scale}tpad=stop_mode=clone:stop_duration={seg_dur + 5:.2f},fps={fps},setpts=N/({fps}*TB),format=rgba,alphaextract[act_a]")
    band_w = even_i(plan["MW"]) if scaled else plan["MW"]
    band_h = even_i(plan["MH"]) if scaled else plan["MH"]
    if v2:
        # 查表亮度 × 活动行字形 alpha：crop 取当前全局帧对应的 LUT 行，maskedmerge 整数混合替代 geq + float blend
        lut_in = loop_in("mask_lut.png")
        parts.append(
            f"{lut_in}loop=loop=-1:size=1,fps={fps},crop={plan['MW']}:1:y='({nf})',"
            f"scale={band_w}:{band_h}:flags=neighbor,format=gray,setpts=N/({fps}*TB)[facm]"
        )
        # color=c=black 经 limited-range 转换后 Y=16，会整行透出 16/255 的浅灰白框；lut=y=0 强制全范围纯黑
        parts.append(f"color=c=black:s={band_w}x{band_h}:r={fps},format=gray,lut=y=0[fz]")
        parts.append("[fz][facm][act_a]maskedmerge[amix]")
    else:
        alpha_expr = _line_geq_fac_expr(plan, seg_start, f0, f1)
        or_in = loop_in("one_row.png")
        parts.append(f"{or_in}loop=loop=-1:size=1,fps={fps},format=gray,geq=lum='255*({alpha_expr})'[fac1]")
        parts.append(f"[fac1]scale={plan['MW']}:{plan['MH']}:flags=neighbor,format=gray,setpts=N/({fps}*TB)[facm]")
        parts.append("[act_a][facm]blend=all_mode=multiply[amix]")
    parts.append(f"{wf_in}loop=loop=-1:size=1,fps={fps},format=rgb24,setpts=N/({fps}*TB)[wsrc]")
    parts.append("[wsrc][amix]alphamerge,format=rgba[actl]")
    oy_expr = "0"
    seg_runs = [r for r in runs if r[1] > f0 and r[0] < f1]
    lyrics = plan.get("lyrics") or []
    for a, b, act in reversed(seg_runs):
        val = (int(lyrics[act].get("oyS") or 0) & ~1) if (act >= 0 and act < len(lyrics) and lyrics[act]) else 0
        oy_expr = f"if(lt({ta},{_round6(b / fps)}),{sc_even(val) if scaled else val},{oy_expr})"
    parts.append(f"[{state['last']}][actl]overlay=x={_num(sc_even(plan['OX0']) if scaled else plan['OX0'])}:y='{oy_expr}':format=yuv420[vact]")
    state["last"] = "vact"

    if has_intro:
        intro_scale = f"{scale_expr}," if scaled else ""
        parts.append(f"[{intro_idx}:v]{intro_scale}tpad=stop_mode=clone:stop_duration={seg_dur + 2:.2f},fps={fps}[introl]")
        ix, iy = (sc_even(ev_map['intro'][0]), sc_even(ev_map['intro'][1])) if scaled else (ev_map['intro'][0], ev_map['intro'][1])
        parts.append(
            f"[{state['last']}][introl]overlay={_num(ix)}:{_num(iy)}:"
            f"enable='lt({ta},{_round6(intro_d)})':format=yuv420[d0]"
        )
        state["last"] = "d0"
    gte = f"gte({ta},{_round6(intro_d)})"

    style = plan.get("style")
    if style == "vinyl" and plan.get("vinyl"):
        mt = f"(0.999+({ta}-{_round6(intro_d)})*0.26)"
        el = f"max(0,{mt}-0.47)"
        turn = f"(if(lt({el},0.12),{el}*{el}/0.24,{el}-0.06)/0.47)"
        spin = f"(360*{turn})"
        groove = f"(12+9*sin(2*PI*{turn}))"
        sc = plan["vinyl"]["conic"]
        ov_sheet("p_conic.png", sc, f"min({sc['count'] - 1},max(0,floor(({groove}-3)/0.25+0.5)))", sc["cw"] + 2, sc["ch"] + 2, gte)
        sa = plan["vinyl"]["art"]
        ov_sheet("p_art.png", sa, f"mod(floor(({spin})/{_num(sa.get('step') or 0.5)}+0.5),{sa['count']})", sa["cw"] + 2, sa["ch"] + 2, gte)
        sa2 = plan["vinyl"]["arm"]
        settle_a = min_ease(f"({ta}-{_round6(intro_d)})/0.35")
        uu = f"({ta}/{_round6(dur)})"
        tracking = f"({settle_a}*(0.9*{uu}+0.35*sin({ta}*{_round6(4.6 * tempo)})))"
        ang = f"(13+{tracking})"
        ov_sheet("p_arm.png", sa2, f"min({sa2['count'] - 1},max(0,floor(({ang}-12.5)/0.05+0.5)))", sa2["cw"] + 2, sa2["ch"] + 2, gte)
    elif style == "cd" and plan.get("cd"):
        ov_static("e_cdcase.png", ev_map["cdcase"], gte)
        d = plan["cd"]["disc"]
        ov_sheet("p_cd_disc.png", d, f"mod(max(0,{nf}-{plan['introFrames']}),{d['count']})", d["cw"] + 2, d["ch"] + 2, gte)
        ov_static("e_cdjacket.png", ev_map["cdjacket"], gte)
    elif style == "cassette" and plan.get("cas"):
        mt = f"(0.999+({ta}-{_round6(intro_d)})*0.26)"
        ph = f"mod({mt},1)"
        bk = plan["cas"]["bank"]
        ov_sheet("p_cas_bank.png", bk, f"mod(floor(({ph})*{bk['n']}+0.5),{bk['n']})", bk["cw"] + 2, bk["ch"] + 2, gte)
        hub = plan["cas"]["hub"]
        bank_expr = f"(-3*sin(2*PI*({mt})))"
        rad = f"(({bank_expr})*PI/180)"
        cb, sb = f"(cos({rad}))", f"(sin({rad}))"
        for key, feed_rate in (("left", 720), ("right", 1080)):
            h = hub[key]
            lin = loop_in("p_cas_hub.png")
            c, out = tag("hubc"), tag("vh")
            hidx = f"mod(floor(mod({feed_rate}*({mt}),60)/0.5+0.5),{hub['count']})"
            hub_chain = (
                f"{lin}loop=loop=-1:size=1,fps={fps},crop={hub['hcw']}:{hub['hch']}:"
                f"x='mod(({hidx}),{hub['cols']})*{hub['hcw']}+2':"
                f"y='floor(({hidx})/{hub['cols']})*{hub['hch']}+2'"
            )
            if scaled:
                hub_chain += f",{sprite_scale(hub['hcw'], hub['hch'])}"
            parts.append(f"{hub_chain}[{c}]")
            hcw_s = sc_i(hub["hcw"]) if scaled else hub["hcw"]
            hch_s = sc_i(hub["hch"]) if scaled else hub["hch"]
            hx = f"({scv(hub['scx'])}+{scv(h['dx'])}*{cb}-{scv(h['dy'])}*{sb})"
            hy = f"({scv(hub['scy'])}+{scv(h['dx'])}*{sb}+{scv(h['dy'])}*{cb})"
            parts.append(
                f"[{state['last']}][{c}]overlay=x='{hx}-{_round6(hcw_s / 2)}':y='{hy}-{_round6(hch_s / 2)}':"
                f"enable='{gte}':format=yuv420[{out}]"
            )
            state["last"] = out

    spec = video_encoder_spec or _video_encoder_spec("libx264")
    if preset_override and not spec.get("hardware"):
        base_args = list(spec["base_args"])
        for i in range(1, len(base_args)):
            if base_args[i - 1] == "-preset":
                base_args[i] = preset_override
        spec = {**spec, "base_args": base_args}
    filter_suffix = f",{spec['filter_suffix']}" if spec["filter_suffix"] else ""
    parts.append(f"[{state['last']}]format=yuv420p,setpts=N/({fps}*TB){filter_suffix}[vout]")
    filter_file = f"fc-{w_idx}.txt"
    (work / filter_file).write_text(";".join(parts), encoding="utf-8")
    return [
        "-hide_banner", "-nostdin", "-y",
        *spec["pre_input"],
        *input_args,
        # 滤镜链内的像素格式转换用 fast_bilinear：与默认 swscale 输出一致（交错基准 PSNR inf），整段合成快约 6%
        "-sws_flags", "fast_bilinear",
        filter_script_option, filter_file,
        "-map", "[vout]", "-r", str(fps), "-frames:v", str(n_frames),
        *_video_encode_args(spec, _video_crf(), threads=x264_threads, lookahead=True),
        f"seg-{w_idx:02d}.mp4",
    ]


async def _record_lyric_fast(page, target: Path, data: dict, extra: dict | None = None):
    """纯 ffmpeg 快速歌词视频：预烘焙精灵素材 -> 空白页释放 DOM -> ffmpeg 合成编码 + AAC 混流。"""
    extra = extra or {}
    # 默认 fast v2：静态底图 + 中值固定透明度 + mask_lut + 1° 封面
    # QQM_FAST_LEGACY=1 回退旧 st_/geq 路径；QQM_FAST_EXACT_STATE=1 恢复逐 run 精确透明度
    fast_v2 = os.environ.get("QQM_FAST_LEGACY") != "1"
    fast_v2_fixed = fast_v2 and os.environ.get("QQM_FAST_EXACT_STATE") != "1"
    timeline = build_lyric_timeline(data, fps=_video_fps())
    encoder = await find_encoder()
    audio_info = extra.get("_videoAudio") if isinstance(extra.get("_videoAudio"), dict) else {}
    audio_task = audio_info.get("task")
    audio_start = float(audio_info.get("start") or 0.0)
    analysis_start = float(audio_info.get("analysisStart") or audio_start)
    words = extra.get("_videoWords") if isinstance(extra.get("_videoWords"), list) else None
    text = str(extra.get("_videoText") or "")
    audio_file = None
    if audio_task is not None:
        try:
            audio_file = await asyncio.wait_for(asyncio.shield(audio_task), timeout=_env_int("QQM_VIDEO_ANALYSIS_WAIT_MS", 12000, 500, 60000) / 1000.0)
        except Exception:  # noqa: BLE001
            audio_file = None

    shared = Path(__file__).parent / "resources/shared"
    motion_js = (shared / "media-motion.js").read_text(encoding="utf-8-sig")
    lyric_js = (shared / "lyric-video.js").read_text(encoding="utf-8-sig")
    analysis_js = (shared / "lyric-analysis.js").read_text(encoding="utf-8-sig")
    prebake_js = (shared / "lyric-prebake.js").read_text(encoding="utf-8-sig")
    reveal_js = (
        "() => { document.querySelectorAll('.deck, .qm-tape-shadow, "
        ".qm-sleeve:not([data-media=\"cassette\"])').forEach(el => { el.style.visibility = 'visible' }) }"
    )
    rendered_html = await page.content()
    orig_viewport = dict(page.viewport_size)
    orig_dpr = await page.evaluate("() => window.devicePixelRatio || 1")

    work = Path(tempfile.mkdtemp(prefix="qqm-ff-", dir=str(target.parent)))
    asset_dir = work / "assets"
    asset_dir.mkdir(parents=True, exist_ok=True)
    session = None
    seg_procs: set = set()
    audio_job = None
    deadline = time.monotonic() + 880.0
    t_video_start = time.monotonic()
    t_prebake_end = 0.0

    def save_asset(name, b64):
        safe = os.path.basename(str(name))
        (asset_dir / safe).write_bytes(base64.b64decode(b64))
        return True

    try:
        session = await page.context.new_cdp_session(page)
        await session.send("Emulation.setDeviceMetricsOverride", {
            **page.viewport_size, "deviceScaleFactor": 1, "mobile": False,
        })
        await page.evaluate(motion_js)
        await page.evaluate(reveal_js)
        await page.evaluate(analysis_js)
        if audio_file and Path(audio_file).is_file():
            try:
                analyzed = await _analyze(
                    page, encoder, str(audio_file), analysis_start,
                    min(8.0, max(3.0, float(timeline["end"]) - analysis_start)),
                    float(timeline["total"]), text,
                )
                if analyzed.get("mood"):
                    timeline["mood"] = analyzed["mood"]
                if analyzed.get("intensity"):
                    timeline["intensity"] = analyzed["intensity"]
                if analyzed.get("highPoints"):
                    timeline["highPoints"] = analyzed["highPoints"]
                if analyzed.get("chorus") is not None:
                    timeline["chorus"] = analyzed["chorus"]
            except Exception:  # noqa: BLE001
                pass
        if words:
            timeline["words"] = words
        if not (timeline.get("chorus") or timeline.get("highPoints")):
            total = float(timeline.get("total") or 0)
            start = round(total * 0.4) if total > 0 else 60
            end = min(total or start + 30, start + 30)
            timeline["chorus"] = [{"start": start, "end": end, "peak": (start + end) / 2, "strength": 0.5, "fallback": True}]
            logger.info("[qqmusic] 高潮带: source=lyric-fallback ranges=%d:%02d-%d:%02d", int(start // 60), int(start % 60), int(end // 60), int(end % 60))
        else:
            rng = ",".join(f"{int(float(h.get('start', h.get('peak', 0))) // 60)}:{int(float(h.get('start', h.get('peak', 0))) % 60):02d}-{int(float(h.get('end', h.get('peak', 0))) // 60)}:{int(float(h.get('end', h.get('peak', 0))) % 60):02d}" for h in (timeline.get("chorus") or [])[:3])
            logger.info("[qqmusic] 高潮带: source=detectChorus ranges=%s", rng or "-")
        await page.evaluate(lyric_js)
        meta = await page.evaluate("opts => window.qqmCardVideo(opts)", timeline)
        frames = int(meta.get("frames") or timeline["frames"])
        fps = int(meta.get("fps") or timeline["fps"])
        duration = frames / fps
        geo = await page.evaluate(
            "() => { document.documentElement.style.margin='0'; document.body.style.margin='0';"
            " const el=document.querySelector('.page')||document.querySelector('.card')||document.body;"
            " const r=el.getBoundingClientRect(); return {x:r.left+scrollX,y:r.top+scrollY,w:r.width,h:r.height}; }"
        )
        view = {"width": max(2, math.ceil(geo["w"])), "height": max(2, math.ceil(geo["h"]))}
        await session.send("Emulation.setDeviceMetricsOverride", {
            **view, "deviceScaleFactor": 1, "mobile": False,
        })
        await page.evaluate("() => new Promise(r => setTimeout(r, 40))")
        await session.send("Emulation.setDefaultBackgroundColorOverride", {
            "color": {"r": 0, "g": 0, "b": 0, "a": 0},
        })

        try:
            await page.expose_function("qqmSaveAsset", save_asset)
        except Exception:  # noqa: BLE001
            pass
        await page.evaluate(prebake_js)
        # 可用内存充足时一次性整表预烘焙（无分批/拼表开销）；低内存才分批以压低 Chromium 峰值内存。
        # QQM_PREBAKE_HIGH_MEMORY=1/0 可强制覆盖（容器/宿主内存读数不准确时使用）。
        hm_forced = str(os.environ.get("QQM_PREBAKE_HIGH_MEMORY") or "").strip().lower()
        if hm_forced in ("1", "true"):
            high_memory = True
        elif hm_forced in ("0", "false"):
            high_memory = False
        else:
            high_memory = (_available_memory_mb() or 0) >= 6144
        begin_info = await page.evaluate("(opts) => window.qqmPrebakeBegin(opts)", {
            **timeline, "duration": duration, "frames": frames, "fps": fps,
            "highMemory": high_memory, "fastV2": fast_v2, "fastV2Fixed": fast_v2_fixed,
        })
        for job in (begin_info.get("jobs") or []):
            chunk = 0
            chunks = 1
            while chunk < chunks:
                if time.monotonic() > deadline:
                    raise RuntimeError("预烘焙超时")
                spec = await page.evaluate(
                    "([id, index]) => window.qqmPrebakePrepareJob(id, index)", [job["id"], chunk]
                )
                chunks = max(1, int(spec.get("chunks") or 1))
                nv = spec["needViewport"]
                vw = max(2, int(math.floor(float(nv["width"]) + 0.5)))
                vh = max(2, int(math.floor(float(nv["height"]) + 0.5)))
                await session.send("Emulation.setDeviceMetricsOverride", {
                    "width": vw, "height": vh, "deviceScaleFactor": 1, "mobile": False,
                })
                cl = spec["clip"]
                shot = await session.send("Page.captureScreenshot", {
                    "format": "png", "fromSurface": True, "captureBeyondViewport": False,
                    # 预烘焙截图只是中间素材（后续仍经 canvas 合成 PNG），开启快速编码省约 1.3s，像素无损
                    "optimizeForSpeed": True,
                    "clip": {
                        "x": math.floor(float(cl["x"])), "y": math.floor(float(cl["y"])),
                        "width": math.ceil(float(cl["width"])), "height": math.ceil(float(cl["height"])),
                        "scale": 1,
                    },
                })
                file_name = (
                    f"chunk_{chunk:02d}__{job['file']}" if chunks > 1 else job["file"]
                )
                (asset_dir / file_name).write_bytes(base64.b64decode(shot["data"]))
                chunk += 1

        canvas_inputs = {}
        for f in asset_dir.iterdir():
            if f.name.startswith("raw_") or f.name in (
                "bg_base.png", "lyric_sheet.png", "overlay.png", "p_conic.png", "p_arm.png", "tf_lut.png"
            ) or f.name.startswith("chunk_"):
                canvas_inputs[f.name] = base64.b64encode(f.read_bytes()).decode("ascii")
        bg_static = _video_bg_static()
        plan = await page.evaluate(
            "([m, opts]) => window.qqmPrebakePhase2(m, opts)",
            [canvas_inputs, {"fastV2": fast_v2, "fastV2Fixed": fast_v2_fixed, "bgStatic": bg_static}],
        )
        if not isinstance(plan, dict) or not plan.get("ok"):
            raise RuntimeError("预烘焙未生成合成计划")
        # 一次性落盘 phase2 合成的素材：避免逐张 expose_function 回传被 headless 节流
        for name, b64 in (plan.pop("assets", None) or {}).items():
            (asset_dir / os.path.basename(str(name))).write_bytes(base64.b64decode(b64))
        plan.pop("debugTimings", None)
        (work / "plan.json").write_text(json.dumps(plan), encoding="utf-8")
        t_prebake_end = time.monotonic()
        logger.info("[qqmusic] 歌词视频阶段耗时: prebake=%.1fs", t_prebake_end - t_video_start)

        # 素材已全部落盘：恢复背景设置并切到空白页释放预烘焙 DOM / canvas，给 ffmpeg 留出内存
        try:
            await session.send("Emulation.setDefaultBackgroundColorOverride", {})
            await session.send("Emulation.clearDeviceMetricsOverride")
            await session.detach()
        except Exception:  # noqa: BLE001
            pass
        session = None
        try:
            await page.goto("about:blank", wait_until="load", timeout=15000)
        except Exception:  # noqa: BLE001
            pass

        video_spec = await _video_encoder(encoder, auto_hardware=_effective_cpu_count() <= 4 or sys.platform == "win32" or _cpu_topology()["android"])
        render_scale = _video_scale()
        tier = _plan_fast_workers(frames, hardware=bool(video_spec.get("hardware")))
        tier["scale"] = render_scale

        async def prepare_audio():
            af = audio_file
            if (not af or not Path(str(af)).is_file()) and audio_task is not None:
                try:
                    late = await asyncio.wait_for(asyncio.shield(audio_task), timeout=20)
                    if late and Path(str(late)).is_file():
                        af = late
                except Exception:  # noqa: BLE001
                    pass
            if not af or not Path(str(af)).is_file():
                return None
            try:
                return await _encode_audio(encoder, str(af), audio_start, duration, work / "audio.m4a")
            except Exception:  # noqa: BLE001
                return None

        audio_job = asyncio.create_task(prepare_audio())
        filter_script_option = await _filter_script_option(encoder)
        try:
            env_w = float(os.environ.get("QQM_VIDEO_WORKERS") or 0)
        except ValueError:
            env_w = 0.0
        hw_cap = int(tier["workers"]) if env_w >= 1 else int(video_spec.get("max_workers") or tier["workers"])
        active = min(int(tier["workers"]), hw_cap, frames)
        profile = _effective_video_profile()
        if active > 1 and _cpu_under_pressure(int(tier["cores"])) and env_w < 1:
            active = 1
        topo = _cpu_topology()
        scale_env_raw = str(os.environ.get("QQM_VIDEO_SCALE") or "").strip().lower()
        scale_explicit = scale_env_raw not in ("", "auto")
        probe = await _probe_optimal_scale(
            encoder, plan, work, tier, active, filter_script_option, video_spec,
            initial_scale=render_scale, auto=(not scale_explicit and (topo["android"] or profile == "eco")),
        )
        tier["scale"] = probe["scale"]
        if probe["tested"]:
            logger.info(
                "[qqmusic] 自适应分辨率探针: %s；选定 scale=%s",
                " ".join(f"{t['scale']}→{t['est_sec']}s" for t in probe["tested"]), probe["scale"],
            )
        video_cpus = _resolve_video_cpus()
        nice_level = _resolve_nice_level()
        cpus_label = f"{video_cpus['cpus']}{'(auto)' if video_cpus['auto'] else ''}" if video_cpus else "-"
        # 段数按 worker 数均分：每 worker 恰好 1 段、整轮并行，没有尾段空转
        # （11 段分 10 worker 要跑 2 轮、第二轮只有 1 段，实测白等约 25%）。
        # 均分模式下不再额外插 120 帧探针：探针只在还有后续任务可供降档时才有意义，
        # 每 worker 仅 1 段时它纯亏一次启动（实测 4 核多 4s、22 核多 1.2s）。
        env_chunk_frames = os.environ.get("QQM_VIDEO_CHUNK_FRAMES")
        if env_chunk_frames not in (None, ""):
            # 显式指定段长：沿用原行为（调优/回归用）
            chunk_frames = _env_int("QQM_VIDEO_CHUNK_FRAMES", 600, 60, 3000)
            chunks = _plan_fast_chunks(frames, int(plan.get("introFrames") or 0), chunk_frames)
        elif active >= 2 and frames >= 60 * active:
            chunks = _plan_balanced_chunks(frames, active)
            chunk_frames = int(round(frames / active))
        else:
            chunk_frames = max(120, math.ceil(frames / (active if active > 2 else 4)))
            chunks = _plan_fast_chunks(frames, int(plan.get("introFrames") or 0), chunk_frames)
        logger.info(
            "[qqmusic] 视频渲染参数: profile=%s android=%s cores=%s reserve=%s usable=%s affinity=%s workers=%s chunks=%s(%sf) ft=%s x264Threads=%s memMb=%s encoder=%s preset=%s crf=%s fps=%s scale=%s bg=%s cpus=%s nice=%s",
            profile, topo["android_reason"] or "-", tier["cores"], tier.get("reserve", 0), tier.get("usable", tier["cores"]), _effective_cpu_count(), active, len(chunks), chunk_frames, tier["ft"], tier["x264Threads"],
            tier.get("memMb") if tier.get("memMb") is not None else "?",
            video_spec["id"], "-" if video_spec.get("hardware") else _video_preset(), _video_crf(),
            int(plan["fps"]), tier["scale"], "static" if plan.get("bgStatic") else "drift", cpus_label, nice_level or "-",
        )
        seg_paths: list[Path] = []
        seg_tasks: list[asyncio.Task] = []

        async def render_segment(seg_args, seg_path: Path, f0: int, f1: int):
            if video_cpus:
                ts_arg = [video_cpus["mask"]] if video_cpus["mode"] == "mask" else ["-c", video_cpus["cpus"]]
                spawn_args = ["taskset", *ts_arg, encoder, *seg_args]
            else:
                spawn_args = [encoder, *seg_args]
            if nice_level:
                spawn_args = ["nice", "-n", str(nice_level), *spawn_args]
            proc = await asyncio.create_subprocess_exec(
                *spawn_args, cwd=str(work),
                stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.DEVNULL,
                stderr=asyncio.subprocess.PIPE,
            )
            seg_procs.add(proc)
            stderr_task = asyncio.create_task(proc.stderr.read())
            chunk_limit = min(deadline, time.monotonic() + max(30.0, ((f1 - f0) / float(plan["fps"])) * 6.0))
            try:
                code = await asyncio.wait_for(
                    proc.wait(), timeout=max(5.0, chunk_limit - time.monotonic())
                )
            except BaseException:
                if proc.returncode is None:
                    proc.kill()
                try:
                    await asyncio.wait_for(proc.wait(), timeout=10)
                except Exception:  # noqa: BLE001
                    pass
                stderr_task.cancel()
                raise
            finally:
                seg_procs.discard(proc)
            stderr = (await stderr_task).decode(errors="replace")
            if code != 0 or not seg_path.is_file():
                raise RuntimeError(f"分段编码失败 ({code}): {stderr[-400:]}")

        # 多于一轮的段池（显式段长或分段碎）才值得先跑 120 帧单进程探针：
        # 它用于识别「看不见的 CPU 限制」（亲和性/配额/杀软），并在有多余任务时降并发。
        tasks = list(chunks)
        probe_idx = -1
        if active > 1 and env_w < 1 and len(tasks) > active:
            pi = next((k for k, c in enumerate(tasks) if c[1] - c[0] >= 360), -1)
            if pi >= 0:
                f0, f1 = tasks[pi]
                cut = f0 + 120
                tasks[pi] = (cut, f1)
                probe_idx = len(tasks)
                tasks.append((f0, cut))
        seg_paths = [work / f"seg-{i:02d}.mp4" for i in range(len(tasks))]
        ordered_segs = [seg_paths[i] for i, _ in sorted(enumerate(tasks), key=lambda kv: kv[1][0])]
        pool_tasks = [(i, c) for i, c in enumerate(tasks) if i != probe_idx]
        next_chunk = 0
        pool_size = active - 1 if probe_idx >= 0 else active
        retries = 0
        in_flight = 0
        parallel_agg_sum = 0.0
        parallel_samples = 0
        throttled = False

        async def run_chunk_with_retry(i: int, f0: int, f1: int) -> float:
            nonlocal retries, in_flight, pool_size, parallel_agg_sum, parallel_samples
            last_err = None
            speed = 0.0
            for attempt in range(3):
                if attempt == 0:
                    opts = {}
                elif attempt == 1:
                    opts = {
                        "ft": 1, "x264_threads": max(1, int(tier["x264Threads"]) // 2),
                        "preset_override": "superfast",
                    }
                else:
                    opts = {"ft": 1, "x264_threads": 1, "preset_override": "ultrafast"}
                args = _build_fast_segment_filter(
                    plan, {"w": i, "f0": f0, "f1": f1}, work,
                    int(opts.get("ft", tier["ft"])), int(opts.get("x264_threads", tier["x264Threads"])),
                    filter_script_option, video_spec, preset_override=opts.get("preset_override"),
                    scale=render_scale,
                )
                t_chunk = time.monotonic()
                in_flight += 1
                try:
                    await render_segment(args, seg_paths[i], f0, f1)
                    last_err = None
                    speed = (f1 - f0) / max(0.05, time.monotonic() - t_chunk)
                    if in_flight > 1 and probe_idx >= 0:
                        parallel_agg_sum += speed * in_flight
                        parallel_samples += 1
                    break
                except BaseException as exc:  # noqa: BLE001
                    last_err = exc
                    retries += 1
                    if time.monotonic() > deadline:
                        break
                    if pool_size > 1:
                        pool_size -= 1
                    logger.warning("分段 %s（%s-%s）第 %s 次失败：%s；降档重试", i, f0, f1, attempt + 1, exc)
                finally:
                    in_flight -= 1
            if last_err is not None:
                raise last_err
            return speed

        solo_speed = 0.0
        if probe_idx >= 0:
            f0, f1 = tasks[probe_idx]
            solo_speed = await run_chunk_with_retry(probe_idx, f0, f1)
            logger.info("[qqmusic] 单进程吞吐探针: %.1f fps", solo_speed)

        async def worker_loop(worker_id: int):
            nonlocal next_chunk, pool_size, throttled
            while worker_id < pool_size and next_chunk < len(pool_tasks):
                i, (f0, f1) = pool_tasks[next_chunk]
                next_chunk += 1
                await run_chunk_with_retry(i, f0, f1)
                if not throttled and probe_idx >= 0 and pool_size > 1 and parallel_samples >= 3:
                    parallel = parallel_agg_sum / parallel_samples
                    if parallel < solo_speed * 1.3:
                        throttled = True
                        pool_size = 1
                        logger.warning(
                            "[qqmusic] 并行吞吐收益不足（并行 %.1ffps vs 单进程 %.1ffps），自动降为单进程",
                            parallel, solo_speed,
                        )

        seg_tasks = [asyncio.create_task(worker_loop(w)) for w in range(active)]
        try:
            await asyncio.gather(*seg_tasks)
            if throttled:
                logger.warning("[qqmusic] 本次视频渲染已按实测吞吐自动降并发（可在进程亲和性/电源计划中排查 CPU 限制）")
            if retries:
                logger.warning("分段降档重试 %s 次", retries)
        except BaseException:
            for task in seg_tasks:
                task.cancel()
            for proc in list(seg_procs):
                try:
                    proc.kill()
                except Exception:  # noqa: BLE001
                    pass
            await asyncio.gather(*seg_tasks, return_exceptions=True)
            raise

        audio_path = None
        if audio_job is not None:
            try:
                audio_path = await audio_job
            except Exception:  # noqa: BLE001
                audio_path = None
        await _finish_video(encoder, ordered_segs, work, target, duration, audio_path)
        logger.info(
            "[qqmusic] 歌词视频阶段耗时: prebake=%.1fs synth=%.1fs total=%.1fs",
            t_prebake_end - t_video_start, time.monotonic() - t_prebake_end, time.monotonic() - t_video_start,
        )
        if not target.is_file() or target.stat().st_size == 0:
            raise RuntimeError("FFmpeg 未产出视频")
        return target
    except BaseException:
        for proc in list(seg_procs):
            try:
                proc.kill()
            except Exception:  # noqa: BLE001
                pass
        try:
            target.unlink(missing_ok=True)
        except Exception:  # noqa: BLE001
            pass
        # 预烘焙 / about:blank 已改动页面：重新加载开始时保存的干净 HTML，保证回退管线可用
        try:
            if session is not None:
                try:
                    await session.send("Emulation.setDefaultBackgroundColorOverride", {})
                    await session.detach()
                except Exception:  # noqa: BLE001
                    pass
                session = None
            clean_path = work / "clean-page.html"
            clean_path.write_text(rendered_html, encoding="utf-8")
            await page.goto(clean_path.as_uri(), wait_until="load", timeout=60000)
            await page.set_viewport_size(orig_viewport)
            session = await page.context.new_cdp_session(page)
            await session.send("Emulation.setDeviceMetricsOverride", {
                **orig_viewport, "deviceScaleFactor": orig_dpr, "mobile": False,
            })
            await page.evaluate(
                "() => { document.documentElement.style.margin='0'; document.body.style.margin='0';"
                " return document.fonts ? document.fonts.ready : Promise.resolve(); }"
            )
        except Exception:  # noqa: BLE001
            pass
        raise
    finally:
        if session is not None:
            try:
                await session.detach()
            except Exception:  # noqa: BLE001
                pass
        if audio_job is not None and not audio_job.done():
            audio_job.cancel()
        for proc in list(seg_procs):
            try:
                proc.kill()
            except Exception:  # noqa: BLE001
                pass
        if os.environ.get("QQM_VIDEO_KEEP_WORK"):
            logger.info("[qqmusic] keep fast work dir: %s", work)
        else:
            _cleanup_dir_soon(work)


async def _record_lyric(page, target: Path, data: dict, extra: dict | None = None):
    """Default to the prebaked pure-ffmpeg compositor; fall back to browser frame capture on failure."""
    engine = str(os.environ.get("QQM_VIDEO_ENGINE") or "auto").strip().lower()
    if engine != "browser":
        try:
            return await _record_lyric_fast(page, target, data, extra)
        except Exception as exc:  # noqa: BLE001
            logger.warning("[qqmusic] 纯 ffmpeg 歌词视频失败，回退浏览器逐帧管线: %s", exc)
            try:
                target.unlink(missing_ok=True)
            except Exception:  # noqa: BLE001
                pass
    return await _record_lyric_browser(page, target, data, extra)


async def _record_lyric_browser(page, target: Path, data: dict, extra: dict | None = None):
    """Render a lyric player card with synced progress, clock, deck motion, word fill and audio."""
    extra = extra or {}
    try:
        env_fps = int(os.environ.get("QQM_VIDEO_FPS") or 0)
    except ValueError:
        env_fps = 0
    timeline = (
        build_lyric_timeline(data, fps=env_fps) if 10 <= env_fps <= 30
        else build_lyric_timeline(data)
    )
    encoder = await find_encoder()
    audio_info = extra.get("_videoAudio") if isinstance(extra.get("_videoAudio"), dict) else {}
    audio_task = audio_info.get("task")
    audio_start = float(audio_info.get("start") or 0.0)
    analysis_start = float(audio_info.get("analysisStart") or audio_start)
    words = extra.get("_videoWords") if isinstance(extra.get("_videoWords"), list) else None
    text = str(extra.get("_videoText") or "")
    audio_file = None
    # 音频后台下载与页面渲染并行；有界等待后先做声学分析，超时按纯歌词情绪继续
    if audio_task is not None:
        try:
            audio_file = await asyncio.wait_for(asyncio.shield(audio_task), timeout=_env_int("QQM_VIDEO_ANALYSIS_WAIT_MS", 12000, 500, 60000) / 1000.0)
        except Exception:  # noqa: BLE001
            audio_file = None

    shared = Path(__file__).parent / "resources/shared"
    motion_js = (shared / "media-motion.js").read_text(encoding="utf-8-sig")
    lyric_js = (shared / "lyric-video.js").read_text(encoding="utf-8-sig")
    analysis_js = (shared / "lyric-analysis.js").read_text(encoding="utf-8-sig")
    reveal_js = (
        "() => { document.querySelectorAll('.deck, .qm-tape-shadow, "
        ".qm-sleeve:not([data-media=\"cassette\"])').forEach(el => { el.style.visibility = 'visible' }) }"
    )
    session = await page.context.new_cdp_session(page)
    workers: list[tuple] = []
    created: list[tuple] = []
    browsers: list = []
    work: Path | None = None
    audio_job = None
    rendered_html = await page.content()
    # 额外 worker 必须以 file:// 页面作为文档源：about:blank 下 Chrome 会拦截本地样式表
    # （pick-deck.css 等），导致 CD/磁带部件样式丢失、画面错乱。
    work = Path(tempfile.mkdtemp(prefix="qqm-video-", dir=str(target.parent)))
    render_file = work / "page.html"
    render_file.write_text(rendered_html, encoding="utf-8")
    render_url = render_file.as_uri()
    # 提前启动 worker 浏览器：与声学分析、主页面准备并行，省去 3~5 秒等待
    cores = os.cpu_count() or 4
    try:
        requested = int(os.environ.get("QQM_VIDEO_WORKERS") or 8)
    except ValueError:
        requested = 8
    frames_guess = int(timeline.get("frames") or 1)
    # 截图以延迟为主、CPU 占用不高，实测 8 worker 比 4 worker 快 16%~25%；
    # 每个 worker 至少分到约 75 帧（3.75 秒）才划算，并按可用内存（每浏览器约 0.7GB）限流。
    caps = [requested, max(1, (cores + 1) // 2), max(1, frames_guess // 75)]
    available_mb = _available_memory_mb()
    if available_mb:
        caps.append(max(1, available_mb // 700))
    count = max(1, min(caps))
    if frames_guess < 40:
        count = 1
    launch_worker = extra.get("_launchWorker")
    prelaunched: list[asyncio.Task] = []
    if count > 1 and callable(launch_worker):
        prelaunched = [asyncio.create_task(launch_worker()) for _ in range(count - 1)]
    try:
        await session.send("Emulation.setDeviceMetricsOverride", {
            **page.viewport_size, "deviceScaleFactor": 1, "mobile": False,
        })
        await page.evaluate(motion_js)
        # media-motion.js 为图集隐藏了原始媒体部件；实时视频页需要它们保持可见
        await page.evaluate(reveal_js)
        await page.evaluate(analysis_js)
        if audio_file and Path(audio_file).is_file():
            try:
                analyzed = await _analyze(
                    page, encoder, str(audio_file), analysis_start,
                    min(8.0, max(3.0, float(timeline["end"]) - analysis_start)),
                    float(timeline["total"]), text,
                )
                if analyzed.get("mood"):
                    timeline["mood"] = analyzed["mood"]
                if analyzed.get("intensity"):
                    timeline["intensity"] = analyzed["intensity"]
                if analyzed.get("highPoints"):
                    timeline["highPoints"] = analyzed["highPoints"]
                if analyzed.get("chorus") is not None:
                    timeline["chorus"] = analyzed["chorus"]
            except Exception:  # noqa: BLE001
                pass  # 声学分析失败时仍用纯歌词情绪与无声兜底
        if words:
            timeline["words"] = words
        if not (timeline.get("chorus") or timeline.get("highPoints")):
            total = float(timeline.get("total") or 0)
            start = round(total * 0.4) if total > 0 else 60
            end = min(total or start + 30, start + 30)
            timeline["chorus"] = [{"start": start, "end": end, "peak": (start + end) / 2, "strength": 0.5, "fallback": True}]
            logger.info("[qqmusic] 高潮带: source=lyric-fallback ranges=%d:%02d-%d:%02d", int(start // 60), int(start % 60), int(end // 60), int(end % 60))
        else:
            rng = ",".join(f"{int(float(h.get('start', h.get('peak', 0))) // 60)}:{int(float(h.get('start', h.get('peak', 0))) % 60):02d}-{int(float(h.get('end', h.get('peak', 0))) // 60)}:{int(float(h.get('end', h.get('peak', 0))) % 60):02d}" for h in (timeline.get("chorus") or [])[:3])
            logger.info("[qqmusic] 高潮带: source=detectChorus ranges=%s", rng or "-")
        await page.evaluate(lyric_js)
        meta = await page.evaluate("opts => window.qqmCardVideo(opts)", timeline)
        frames = int(meta.get("frames") or timeline["frames"])
        fps = int(meta.get("fps") or timeline["fps"])
        duration = frames / fps
        geo = await page.evaluate(
            "() => { document.documentElement.style.margin='0'; document.body.style.margin='0';"
            " const el=document.querySelector('.page')||document.querySelector('.card')||document.body;"
            " const r=el.getBoundingClientRect(); return {x:r.left+scrollX,y:r.top+scrollY,w:r.width,h:r.height}; }"
        )
        clip = {
            "x": max(0, math.floor(geo["x"])),
            "y": max(0, math.floor(geo["y"])),
            "width": max(2, math.ceil(geo["w"])),
            "height": max(2, math.ceil(geo["h"])),
            "scale": 1,
        }
        audio = None
        if audio_file and Path(audio_file).is_file():
            audio = (audio_file, audio_start, duration)

        # 整首歌有数千帧：多 worker 各自连续渲染一段并直接编码成独立分段，
        # 渲染完成后流拷贝拼接并混流音频，避免分块等待和单管道写入瓶颈。
        viewport = dict(page.viewport_size)
        color_scheme = str(extra.get("_colorScheme") or "dark")
        # 卡片贴左上角时把视口缩到卡片尺寸，逐帧截图不再需要 clip/beyondViewport
        use_clip = clip["x"] > 0 or clip["y"] > 0
        view = viewport if use_clip else {"width": clip["width"], "height": clip["height"]}
        if audio:
            audio_job = asyncio.create_task(
                _encode_audio(encoder, audio[0], audio[1], audio[2], work / "audio.m4a")
            )

        bake_task = asyncio.create_task(_bake_flow(page, session, clip))

        async def prepare_extra(worker_page, worker_session):
            # 加载预先写好的渲染结果（file:// 文档源，样式/字体按同源加载）
            await worker_page.goto(render_url, wait_until="load", timeout=60000)
            await worker_page.evaluate("""async () => {
                try { if (document.fonts && document.fonts.ready) await document.fonts.ready } catch (e) {}
                const imgs = Array.from(document.images || []);
                await Promise.race([
                    Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(r => {
                        img.addEventListener('load', r, {once: true});
                        img.addEventListener('error', r, {once: true});
                    }))),
                    new Promise(r => setTimeout(r, 3000)),
                ]);
            }""")
            await worker_session.send("Emulation.setDeviceMetricsOverride", {
                **viewport, "deviceScaleFactor": 1, "mobile": False,
            })
            await worker_page.evaluate(motion_js)
            await worker_page.evaluate(reveal_js)
            await worker_page.evaluate(lyric_js)
            await worker_page.evaluate("opts => window.qqmCardVideo(opts)", timeline)
            await worker_page.evaluate(
                "() => { document.documentElement.style.margin='0'; document.body.style.margin='0'; }"
            )
            if view != viewport:
                await worker_page.set_viewport_size(view)
                await worker_session.send("Emulation.setDeviceMetricsOverride", {
                    **view, "deviceScaleFactor": 1, "mobile": False,
                })
                await worker_page.evaluate("() => new Promise(r => setTimeout(r, 40))")
            baked = await bake_task
            if baked:
                await _install_baked_flow(worker_page, baked)

        async def spawn_worker():
            # 每个 worker 用独立 Chromium：同一浏览器的后台标签页会被 Chrome 节流/冻结
            browser = None
            if prelaunched:
                try:
                    browser = await prelaunched.pop(0)
                except Exception:  # noqa: BLE001
                    browser = None
            elif callable(launch_worker):
                try:
                    browser = await launch_worker()
                except Exception:  # noqa: BLE001
                    browser = None
            if browser is not None:
                browsers.append(browser)
                context = await browser.new_context(
                    viewport=viewport, device_scale_factor=1, color_scheme=color_scheme,
                )
                worker_page = await context.new_page()
                worker_session = await context.new_cdp_session(worker_page)
                item = (worker_page, worker_session, browser)
                created.append(item)
                await prepare_extra(worker_page, worker_session)
                return item
            worker_page = await page.context.new_page()
            await worker_page.set_viewport_size(viewport)
            worker_session = await worker_page.context.new_cdp_session(worker_page)
            item = (worker_page, worker_session, None)
            created.append(item)
            try:
                await worker_session.send("Emulation.setFocusEmulationEnabled", {"enabled": True})
                await worker_session.send("Page.setWebLifecycleState", {"state": "active"})
            except Exception:  # noqa: BLE001
                pass
            await prepare_extra(worker_page, worker_session)
            return item

        if count > 1:
            spawned = await asyncio.gather(
                *(spawn_worker() for _ in range(count - 1)), return_exceptions=True
            )
            workers.extend(item for item in spawned if not isinstance(item, BaseException))
        # 主页面同样切到卡片视口，并保证 1x 像素比
        if view != viewport:
            await page.set_viewport_size(view)
            await session.send("Emulation.setDeviceMetricsOverride", {
                **view, "deviceScaleFactor": 1, "mobile": False,
            })
            await page.evaluate("() => new Promise(r => setTimeout(r, 40))")
        await bake_task
        workers.insert(0, (page, session, None))
        active = min(len(workers), frames)

        capture_opts = {
            "format": "jpeg", "quality": 82, "fromSurface": True,
            "captureBeyondViewport": False,
            # 快速 JPEG 编码：输出体积与 PSNR 与默认编码一致，仅编码更快
            "optimizeForSpeed": True,
        }
        if use_clip:
            capture_opts["clip"] = clip

        segments: list[Path] = []

        async def render_segment(worker, start_frame: int, end_frame: int, seg_path: Path):
            wpage, wsession, _browser = worker
            proc, stderr_task, _ = await _start_encoder(encoder, fps, seg_path, None)
            try:
                for frame_index in range(start_frame, end_frame):
                    await wpage.evaluate("i => window.qqmCardVideoFrame(i)", frame_index)
                    shot = await wsession.send("Page.captureScreenshot", capture_opts)
                    await _write_stdin(proc, base64.b64decode(shot["data"]))
                if proc.stdin is not None:
                    proc.stdin.close()
                code = await proc.wait()
                stderr = (await stderr_task).decode(errors="replace")
                if code:
                    raise RuntimeError(stderr[:180])
            except BaseException:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
                stderr_task.cancel()
                raise

        tasks = []
        for w in range(active):
            start_frame = frames * w // active
            end_frame = frames * (w + 1) // active
            if end_frame <= start_frame:
                continue
            seg_path = work / f"segment-{w:02d}.mp4"
            segments.append(seg_path)
            tasks.append(asyncio.create_task(
                render_segment(workers[w], start_frame, end_frame, seg_path)
            ))
        try:
            await asyncio.gather(*tasks)
        except BaseException:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise

        # 音频若在渲染期间才下载完成，此时再混流，不阻塞画面渲染
        if audio is None and audio_task is not None:
            try:
                late = await asyncio.wait_for(asyncio.shield(audio_task), timeout=20)
            except Exception:  # noqa: BLE001
                late = None
            if late and Path(late).is_file():
                audio = (late, audio_start, duration)
                audio_job = asyncio.create_task(
                    _encode_audio(encoder, audio[0], audio[1], audio[2], work / "audio.m4a")
                )

        audio_path = None
        if audio_job is not None:
            try:
                audio_path = await audio_job
            except Exception:  # noqa: BLE001
                audio_path = None
        await _finish_video(encoder, segments, work, target, duration, audio_path)
        return target
    finally:
        if audio_job is not None and not audio_job.done():
            audio_job.cancel()
        for task in prelaunched:
            if not task.done():
                task.cancel()
                continue
            try:
                pending_browser = task.result()
            except Exception:  # noqa: BLE001
                pending_browser = None
            if pending_browser is not None and not any(
                item[2] is pending_browser for item in created
            ):
                browsers.append(pending_browser)

        async def close_worker(item):
            wpage, wsession, browser = item
            if wpage is page:
                return
            if browser is not None:
                # Chrome 优雅退出约需 1.5 秒，后台关闭，不阻塞视频交付
                _close_browser_soon(browser)
            else:
                try:
                    await wpage.close()
                except Exception:  # noqa: BLE001
                    pass

        await asyncio.gather(*(close_worker(item) for item in created), return_exceptions=True)
        for browser in browsers:
            if not any(item[2] is browser for item in created):
                _close_browser_soon(browser)
        if work is not None:
            _cleanup_dir_soon(work)


async def record(page, target: Path, data: dict | None = None, extra: dict | None = None):
    """Render a card as an MP4. Player pages get the synced lyric timeline and audio."""
    target = Path(target).resolve()
    if data is not None:
        return await _record_lyric(page, target, data, extra)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        work = Path(tmp)
        clip = await _clip(page, work)
        if clip is None:
            raise RuntimeError("卡片没有可动画的媒体部件")
        clip.replace(target)
    return target
