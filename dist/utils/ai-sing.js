import { unlinkSync } from 'node:fs';
/** Only operator configuration can supply endpoints, models and executables. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getCfg } from './common.js';
import { deliverSong, downloadAudio, downloadUrlFor, getTempDir } from './send.js';
import { ffmpegBin } from './ffmpeg.js';
const run = promisify(execFile);
const labels = new Map([['gateway', 'AI 翻唱'], ['rvc', 'AI 翻唱'], ['mimo', 'AI 歌词演唱'], ['speech', 'AI 歌词朗读']]);
const cooldown = new Map();
let active = false;
const clamp = (v, low, high, fallback) => Number.isInteger(Number(v)) ? Math.min(high, Math.max(low, Number(v))) : fallback;
class Problem extends Error {
}
function endpoint(value) {
    const u = new URL(value);
    if (u.username || u.password || !(u.protocol === 'https:' ||
        (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))))
        throw new Problem('请使用 HTTPS 或本机 HTTP 服务');
    return u;
}
async function read(url, options, signal) {
    const res = await fetch(url, { ...options, signal, redirect: 'error' });
    if (!res.ok || !res.body) {
        await res.body?.cancel();
        throw new Problem('服务返回 HTTP ' + res.status);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body) {
        size += chunk.length;
        if (size > 32 * 1024 * 1024)
            throw new Problem('响应超过 32 MiB');
        chunks.push(chunk);
    }
    return Buffer.concat(chunks);
}
async function remote(cfg, song, lyrics, start, duration, signal) {
    const mode = cfg.aiSingProvider;
    const base = endpoint(cfg.aiSingBase);
    if (base.search || base.hash || !cfg.aiSingVoice)
        throw new Problem('请检查服务地址和音色');
    const voice = cfg.aiSingVoice;
    const key = cfg.aiSingKey;
    const headers = { 'content-type': 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) };
    const body = { model: cfg.aiSingModel };
    if (mode === 'gateway') {
        const params = { song: [song.songName, song.singerName].filter(Boolean).join(' '), voice, start, duration,
            pitch: 0, pitch_mode: 'no-change', instrumental_volume: 0 };
        Object.assign(body, { stream: false, messages: [{ role: 'user', content: JSON.stringify(params) }] });
    }
    else {
        const input = String((await lyrics())?.lyric || '').split(/\r?\n/)
            .map(line => line.replace(/\[[^\]]*\]/g, '').trim())
            .filter(line => line && !/^(词|曲|作词|作曲|编曲|制作人|发行|演唱)\s*[:：]/.test(line)).join('\n').slice(0, 600);
        if (!input)
            throw new Problem('没有可用歌词');
        if (mode === 'speech')
            Object.assign(body, { input, voice, response_format: 'mp3' });
        else {
            if (key)
                headers['api-key'] = key;
            Object.assign(body, { stream: false, audio: { voice, format: 'wav' }, messages: [
                    { role: 'user', content: cfg.aiSingStyle || '自然地演唱以下歌词' }, { role: 'assistant', content: '(唱歌)' + input }
                ] });
        }
    }
    const url = base.href.replace(/\/+$/, '') + (mode === 'speech' ? '/audio/speech' : '/chat/completions');
    const raw = await read(url, { method: 'POST', headers, body: JSON.stringify(body) }, signal);
    if (mode === 'speech')
        return raw;
    const msg = JSON.parse(raw.toString()).choices[0].message;
    if (mode === 'mimo')
        return Buffer.from(msg.audio.data, 'base64');
    const block = JSON.parse(msg.content);
    if (block.type !== 'audio' || !block.source?.url)
        throw new Problem('网关没有返回音频');
    const media = endpoint(new URL(block.source.url, base.href.replace(/\/+$/, '') + '/'));
    if (media.origin !== base.origin && !(cfg.aiSingMediaOrigin && media.origin === endpoint(cfg.aiSingMediaOrigin).origin))
        throw new Problem('网关音频来源未授权');
    return read(media, {}, signal);
}
async function generate(cfg, song, lyrics, resolve, dir, signal) {
    const start = clamp(cfg.aiSingStart, 0, 3600, 0);
    const duration = clamp(cfg.aiSingSeconds, 5, 600, 60);
    const output = path.join(dir, 'cover.mp3');
    const ff = async (src, dst, pos, backing = '') => {
        const args = ['-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file',
            '-format_whitelist', 'wav,mp3,flac,ogg,mov,mp4,m4a,3gp,3g2,mj2,aac,asf,matroska,webm',
            '-ss', String(pos), '-i', src];
        if (backing)
            args.push('-i', backing, '-filter_complex', '[0:a][1:a]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95');
        else
            args.push('-map', '0:a:0');
        args.push('-vn', '-t', String(duration), '-ar', '44100', '-ac', '2', '-map_metadata', '-1');
        if (dst === output)
            args.push('-b:a', '192k');
        await run(await ffmpegBin(), [...args, dst], { signal, windowsHide: true });
        if ((await fs.stat(dst)).size < 1024)
            throw new Problem('片段为空，请检查起点和音频');
    };
    if (cfg.aiSingProvider !== 'rvc') {
        const src = path.join(dir, 'response.audio');
        await fs.writeFile(src, await remote(cfg, song, lyrics, start, duration, signal));
        await ff(src, output, 0);
        return output;
    }
    const { aiSingRvcRoot: cwd, aiSingPython: python, aiSingModel: model, aiSingIndex: index = '' } = cfg;
    if (!path.isAbsolute(cwd) || !path.isAbsolute(python) || !/^[\p{L}\p{N}_. -]+\.pth$/u.test(model) ||
        (index && !path.isAbsolute(index)))
        throw new Problem('请检查 RVC 路径和模型');
    for (const file of [python, path.join(cwd, 'tools/infer_cli.py'), path.join(cwd, 'assets/weights', model), index].filter(Boolean)) {
        if (!(await fs.stat(file)).isFile())
            throw new Problem('缺少 RVC 文件');
    }
    const { play, userKey } = await resolve();
    if (!play?.url)
        throw new Problem('无法取得原曲音频');
    const dl = await downloadAudio(await downloadUrlFor(play, userKey), dir, 'source', cfg.downloadTimeout || 90000, play.quality, play.ext);
    const clip = path.join(dir, 'clip.wav');
    await ff(dl.filePath, clip, start);
    const opts = { cwd, signal, windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
    await run(python, ['-m', 'demucs.separate', '-n', 'htdemucs', '--two-stems', 'vocals', '-o', dir, clip], opts);
    const stems = path.join(dir, 'htdemucs', 'clip');
    const vocals = path.join(dir, 'voice.wav');
    await run(python, ['tools/infer_cli.py', '--input_path', path.join(stems, 'vocals.wav'), '--opt_path', vocals,
        '--model_name', model, '--index_path', index, '--index_rate', index ? '0.66' : '0', '--f0method', 'rmvpe',
        '--f0up_key', String(clamp(cfg.aiSingPitch, -12, 12, 0))], opts);
    await ff(vocals, output, 0, path.join(stems, 'no_vocals.wav'));
    return output;
}
function authorized(e, cfg, direct) {
    return cfg.enable !== false && cfg.enableSongRequest !== false && cfg.aiSingEnabled === true &&
        (cfg.aiSingAdminOnly === false || e.isMaster === true) &&
        (direct || (cfg.mcpEnable === true && cfg.mcpAllowPlay !== false));
}
export function sing(e, cfg, song, lyrics, resolve, direct) {
    const label = labels.get(cfg.aiSingProvider);
    const reject = message => ({ ok: false, code: 'SING_REJECTED', audioSent: false, message });
    if (!authorized(e, cfg, direct))
        return reject('翻唱未开启或无权限');
    if (!label || !cfg.aiSingModel)
        return reject('请配置翻唱模型');
    if (!(cfg.sendVocal || cfg.uploadFile))
        return reject('请开启语音或文件发送');
    if (['mimo', 'speech'].includes(cfg.aiSingProvider) && (!song.songmid || (song.source || 'qq') !== 'qq'))
        return reject('歌词模式需要 QQ 音乐曲目');
    const user = String(e.user_id || e.userId);
    const now = Date.now();
    for (const [k, v] of cooldown)
        if (v <= now)
            cooldown.delete(k);
    if (active || cooldown.has(user))
        return reject('正在制作或处于冷却期');
    active = true;
    cooldown.set(user, now + 1000 * clamp(cfg.aiSingCooldown, 5, 86400, 60));
    const job = async () => {
        await fs.mkdir(getTempDir(), { recursive: true });
        const dir = await fs.mkdtemp(path.join(path.resolve(getTempDir()), 'sing-'));
        try {
            const signal = AbortSignal.timeout(900000);
            const output = await generate(cfg, song, lyrics, resolve, dir, signal);
            const latest = getCfg();
            if (signal.aborted || !authorized(e, latest, direct) || !(latest.sendVocal || latest.uploadFile))
                throw new Problem('任务超时或投递已关闭');
            const file = path.join(path.dirname(dir), 'cover-' + randomUUID() + '.mp3');
            await fs.rename(output, file);
            try {
                const result = await deliverSong(e, { songName: label + ' · ' + song.songName, singerName: song.singerName, source: 'cover' }, { url: 'rendered', qualityLabel: 'AI' }, { renderedPath: file, skipNativeCard: true, skipCustomCard: true });
                if (!result?.audioSent)
                    throw new Problem('成品投递未确认，请检查适配器');
            }
            finally {
                setTimeout(() => { try {
                    unlinkSync(file);
                }
                catch { } }, 1000 * clamp(latest.keepFileSec, 0, 86400, 60)).unref();
            }
        }
        finally {
            await fs.rm(dir, { recursive: true, force: true });
        }
    };
    void job().catch(async (err) => {
        try {
            await e.reply(label + '失败：' + (err instanceof Problem ? err.message : '请检查服务、模型、音源和 FFmpeg'));
        }
        catch { }
    }).finally(() => { active = false; });
    return { ok: true, status: 'queued', audioSent: false, message: label + '《' + song.songName + '》已受理，尚未投递。' };
}
//# sourceMappingURL=ai-sing.js.map