"""Opt-in music synthesis. Model, server and executable paths are operator-only."""
from __future__ import annotations

import asyncio
import base64
import json
import os
import re
import shutil
import tempfile
import time
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from uuid import uuid4

import aiohttp

from . import delivery

LABEL = {"gateway": "AI 翻唱", "rvc": "AI 翻唱", "mimo": "AI 歌词演唱", "speech": "AI 歌词朗读"}
LIMIT = 32 * 1024 * 1024


def available(cfg, event):
    return cfg.get("aiSingEnabled", False) and (
        not cfg.get("aiSingAdminOnly", True) or event.is_admin()
    )


def origin(url):
    p = urlsplit(url)
    if not p.hostname or p.username is not None or p.password is not None or "\\" in url:
        raise ValueError("url")
    if p.scheme != "https" and not (
        p.scheme == "http" and p.hostname in {"127.0.0.1", "::1", "localhost"}
    ):
        raise ValueError("https")
    return p.scheme, p.hostname, p.port or (443 if p.scheme == "https" else 80)


async def read_body(response):
    if not 200 <= response.status < 300:
        raise SingError(f"服务返回 HTTP {response.status}")
    data = bytearray()
    async for chunk in response.content.iter_chunked(65536):
        if len(data) + len(chunk) > LIMIT:
            raise SingError("响应超过 32 MiB，请缩短片段")
        data.extend(chunk)
    return data


class SingError(Exception):
    """Only static, user-safe diagnostics."""


async def command(*args, cwd=None):
    proc = await asyncio.create_subprocess_exec(
        *map(str, args), cwd=cwd, stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL,
        env={k: v for k, v in os.environ.items() if k not in ("PYTHONPATH", "PYTHONHOME")},
    )
    try:
        if await proc.wait():
            stage = "FFmpeg" if cwd is None else ("Demucs 分离" if "-m" in args else "RVC 换声")
            raise SingError(stage + "失败，请检查本地依赖、模型及音频格式")
    finally:
        if proc.returncode is None:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            await proc.wait()


async def convert(src, dst, seconds, *, start=0, backing=None):
    # Never open network playlists or use a provider response as a command.
    args = ["ffmpeg", "-nostdin", "-v", "error", "-xerror", "-protocol_whitelist", "file",
            "-format_whitelist", "wav,mp3,flac,ogg,mov,mp4,m4a,3gp,3g2,mj2,aac,asf,matroska,webm",
            "-ss", start, "-i", src]
    if backing:
        args += ["-i", backing, "-filter_complex",
                 "[0:a][1:a]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95"]
    else:
        args += ["-map", "0:a:0"]
    args += ["-vn", "-t", seconds, "-ar", 44100, "-ac", 2, "-map_metadata", "-1"]
    if dst.suffix == ".mp3":
        args += ["-b:a", "192k"]
    await command(*args, dst)
    if dst.stat().st_size < 1024:
        raise SingError("音频为空或片段超出歌曲长度")


def local_settings(cfg):
    root = Path(cfg["aiSingRvcRoot"])
    python = Path(cfg["aiSingPython"])
    model = cfg["aiSingModel"]
    index = cfg.get("aiSingIndex", "")
    if (not root.is_absolute() or not (root / "tools/infer_cli.py").is_file()
            or not python.is_absolute() or not python.is_file()
            or not re.fullmatch(r"[\w. -]+\.pth", model)
            or not (root / "assets/weights" / model).is_file()
            or (index and not (Path(index).is_absolute() and Path(index).is_file()))):
        raise SingError("请检查 RVC 目录、Python、权重文件名与索引路径")
    return root, python, model, index


class Singer:
    def __init__(self, plugin):
        self.plugin = plugin
        self.tasks = set()
        self.recent = {}
        self.closed = False

    async def close(self):
        self.closed = True
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)

    def submit(self, event, song, cfg, *, direct):
        mode = cfg.get("aiSingProvider")
        try:
            if not (available(cfg, event) and cfg.get("enable", True)
                    and cfg.get("enableSongRequest", True)) or self.closed:
                raise SingError("翻唱未开启或无权限")
            if mode not in LABEL or not cfg.get("aiSingModel", "").strip():
                raise SingError("请先配置演唱服务和模型")
            if not shutil.which("ffmpeg"):
                raise SingError("缺少 ffmpeg")
            if mode == "rvc":
                local_settings(cfg)
            else:
                url = cfg["aiSingBase"]
                origin(url)
                if urlsplit(url).query or urlsplit(url).fragment or not cfg.get("aiSingVoice"):
                    raise SingError("请检查服务地址及音色")
            if mode in ("speech", "mimo") and (
                (song.get("source") or "qq") != "qq" or not song.get("songmid")
            ):
                raise SingError("歌词模式需要带歌词的 QQ 音乐曲目")
            now = time.monotonic()
            user = self.plugin._user_key(event)
            self.recent = {k: v for k, v in self.recent.items() if v > now}
            if self.tasks or user in self.recent:
                raise SingError("正在制作或处于冷却期，请稍后再试")
            title = song.get("songName")
            if not isinstance(title, str) or not title.strip():
                raise SingError("歌曲名称无效")
            self.recent[user] = now + max(5, int(cfg.get("aiSingCooldown", 60)))
            task = asyncio.create_task(self._run(event, dict(song), cfg, mode, direct))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)
            return {"ok": True, "status": "queued", "audioSent": False,
                    "message": f"{LABEL[mode]}《{song['songName']}》已受理，尚未投递。"}
        except (KeyError, ValueError, SingError) as exc:
            return {"ok": False, "code": "SING_REJECTED", "audioSent": False,
                    "message": str(exc) if isinstance(exc, SingError) else "请检查演唱配置"}

    async def _lyrics(self, event, song):
        data = await self.plugin._api.lyric(song["songmid"], self.plugin._user_key(event))
        lines = []
        for line in (data.get("lyric") or "").splitlines():
            if re.match(r"^\[(ar|ti|al|by|offset):", line, re.I):
                continue
            line = re.sub(r"\[[^\]]*\]", "", line).strip()
            if line and not re.match(r"^(词|曲|作词|作曲|编曲|制作人|发行|演唱)\s*[:：]", line):
                lines.append(line)
        if not lines:
            raise SingError("没有可用歌词")
        return "\n".join(lines)[:600]

    async def _remote(self, event, song, cfg, mode, seconds):
        base = cfg["aiSingBase"].rstrip("/")
        voice = cfg["aiSingVoice"]
        key = cfg.get("aiSingKey")
        headers = {"Authorization": "Bearer " + key} if key else {}
        body = {"model": cfg["aiSingModel"]}
        endpoint = "/chat/completions"
        if mode == "gateway":
            params = {"song": (song["songName"] + " " + song.get("singerName", "")).strip(),
                      "voice": voice, "duration": seconds, "start": self._start(cfg),
                      "pitch": 0, "pitch_mode": "no-change", "instrumental_volume": 0}
            body.update(stream=False, messages=[
                {"role": "user", "content": json.dumps(params, ensure_ascii=False)}])
        else:
            lyrics = await self._lyrics(event, song)
            if mode == "speech":
                endpoint = "/audio/speech"
                body.update(input=lyrics, voice=voice, response_format="mp3")
            else:
                if key:
                    headers["api-key"] = key
                body.update(stream=False, audio={"voice": voice, "format": "wav"}, messages=[
                    {"role": "user", "content": cfg.get("aiSingStyle") or "自然地演唱以下歌词"},
                    {"role": "assistant", "content": "(唱歌)" + lyrics}])
        timeout = aiohttp.ClientTimeout(total=600, sock_connect=15)
        async with aiohttp.ClientSession(timeout=timeout, cookie_jar=aiohttp.DummyCookieJar()) as client:
            async with client.post(base + endpoint, headers=headers, json=body, allow_redirects=False) as response:
                raw = await read_body(response)
            if mode == "speech":
                return raw
            message = json.loads(raw)["choices"][0]["message"]
            if mode == "mimo":
                return base64.b64decode(message["audio"]["data"], validate=True)
            block = json.loads(message["content"])
            url = urljoin(base + "/", block["source"]["url"])
            allowed = {origin(base)}
            if cfg.get("aiSingMediaOrigin"):
                allowed.add(origin(cfg["aiSingMediaOrigin"]))
            if block["type"] != "audio" or origin(url) not in allowed:
                raise SingError("网关音频来源未授权，请检查媒体域名")
            async with client.get(url, allow_redirects=False) as response:
                return await read_body(response)

    @staticmethod
    def _start(cfg):
        return min(3600, max(0, int(cfg.get("aiSingStart", 0))))

    async def _rvc(self, event, song, cfg, folder, seconds, output):
        root, python, model, index = local_settings(cfg)
        user = self.plugin._user_key(event)
        play = await self.plugin._resolve_play(song, cfg, user)
        if not play.get("url"):
            raise SingError("无法取得所选歌曲的音频")
        dl = await delivery.download_audio(
            play["url"], str(folder), "original", int(cfg.get("downloadTimeout") or 90000),
            str(play.get("quality") or ""), play.get("userKey") or user, client=self.plugin._api)
        clip = folder / "clip.wav"
        await convert(dl["filePath"], clip, seconds, start=self._start(cfg))
        await command(python, "-m", "demucs.separate", "-n", "htdemucs", "--two-stems",
                      "vocals", "-o", folder, clip, cwd=root)
        stems = folder / "htdemucs/clip"
        converted = folder / "voice.wav"
        await command(python, "tools/infer_cli.py", "--input_path", stems / "vocals.wav",
                      "--opt_path", converted, "--model_name", model, "--index_path", index,
                      "--index_rate", "0.66" if index else "0", "--f0method", "rmvpe",
                      "--f0up_key", max(-12, min(12, int(cfg.get("aiSingPitch", 0)))), cwd=root)
        await convert(converted, output, seconds, backing=stems / "no_vocals.wav")

    async def _run(self, event, song, cfg, mode, direct):
        stage = LABEL[mode]
        try:
            seconds = min(600, max(5, int(cfg.get("aiSingSeconds", 60))))
            temp = Path(delivery.get_temp_dir(cfg, str(Path(__file__).parent))).resolve()
            latest = cfg
            final = temp / ("sing_" + uuid4().hex + ".mp3")

            async def generate():
                nonlocal latest
                with tempfile.TemporaryDirectory(dir=temp) as tmp:
                    folder = Path(tmp)
                    output = folder / "cover.mp3"
                    if mode == "rvc":
                        await self._rvc(event, song, cfg, folder, seconds, output)
                    else:
                        src = folder / "response.audio"
                        src.write_bytes(await self._remote(event, song, cfg, mode, seconds))
                        await convert(src, output, seconds)
                    latest = self.plugin._cfg()
                    if not (available(latest, event) and latest.get("enable", True)
                            and latest.get("enableSongRequest", True)):
                        raise SingError("功能已关闭，已取消投递")
                    if not direct and not (latest.get("mcpEnable") and latest.get("mcpAllowPlay", True)
                                           and latest.get("aiAllowPlay", True)):
                        raise SingError("AI 媒体发送已关闭，已取消投递")
                    if not ((latest.get("sendVocal", True) and delivery.supports(event, "record"))
                            or (latest.get("uploadFile", True) and delivery.supports(event, "file"))):
                        raise SingError("当前会话已关闭语音和文件发送")
                    output.replace(final)

            await asyncio.wait_for(generate(), 900)
            stage = "成品投递"
            await delivery.deliver_song(
                self.plugin, event, {"songName": LABEL[mode] + " · " + song["songName"],
                                     "singerName": song.get("singerName"), "source": "cover"},
                {"url": "rendered", "raw": {"local": True}}, cfg=latest,
                plugin_dir=str(temp), rendered_path=str(final))
        except Exception as exc:
            self.plugin._log_warn(f"{stage}失败：{type(exc).__name__}")
            detail = str(exc) if isinstance(exc, SingError) else (
                "处理超时" if isinstance(exc, (TimeoutError, asyncio.TimeoutError)) else "请检查服务、模型和音频格式")
            await self.plugin._reply(event, f"{stage}失败：{detail}。")
