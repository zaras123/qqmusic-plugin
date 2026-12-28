/**
 * Validate decoded audio before handing it to an adapter.
 * Container duration alone is insufficient: truncated FLAC retains its original duration.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ffmpegBin, ffprobeBin } from './ffmpeg.js';
const run = promisify(execFile);
const processOptions = { windowsHide: true, timeout: 180000, maxBuffer: 2 * 1024 * 1024 };
function positive(value) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
}
function failure(message, cause) {
    const error = new Error('vocal: ' + message);
    error.code = cause?.code === 'ENOENT' ? 'VOCAL_TOOL_MISSING' : 'VOCAL_INVALID_AUDIO';
    return error;
}
async function probeSeconds(file, expected = 0) {
    try {
        const { stdout } = await run(await ffprobeBin(), [
            '-v', 'error', '-select_streams', 'a:0', '-show_entries',
            'stream=duration:format=duration', '-of', 'json', file,
        ], processOptions);
        const data = JSON.parse(stdout);
        const seconds = positive(data.streams?.[0]?.duration) || positive(data.format?.duration);
        // Streaming FLAC may omit total samples. Require an independent reference
        // duration and still decode the entire audio with -xerror below.
        if (data.streams?.length && !seconds && expected > 0)
            return expected;
        if (!data.streams?.length || !seconds)
            throw new Error('音轨或时长无法识别');
        return seconds;
    }
    catch (error) {
        if (error.code === 'ENOENT')
            throw failure('未找到 ffprobe，请安装完整 FFmpeg 后重试', error);
        throw failure('无法读取音频时长，请重新下载音源');
    }
}
function assertComplete(actual, expected) {
    if (!(actual > 0))
        throw failure('未解码出有效音频');
    // MP3 padding / ordinary metadata rounding are allowed; missing song sections are not.
    if (expected > 0 && actual < expected - Math.max(2, expected * 0.05)) {
        throw failure('音频不完整：应约 ' + expected.toFixed(2) +
            ' 秒，实际仅 ' + actual.toFixed(2) + ' 秒，请重新下载音源');
    }
}
/**
 * QQ 音乐部分无损 FLAC 在最后一个合法帧（CRC16 校验通过）之后还带少量尾字节。
 * FFmpeg 6 会忽略它们，但 FFmpeg 8 的 FLAC parser 会把尾字节当成额外包，
 * 配合 -xerror 在完整解码后报 invalid sync code / invalid frame header / decode_frame() failed。
 * 只有确认是 FLAC、且 debug 日志里只有一次尾包 underread 时才截掉尾部重跑严格校验；
 * 中间损坏（多次 underread / residual / overread）仍按原错误拒绝。
 */
function isFlacTailError(filePath, error) {
    if (path.extname(String(filePath || '')).slice(1).toLowerCase() !== 'flac')
        return false;
    const text = String(error?.stderr || error?.message || '');
    if (!/invalid sync code/i.test(text) || !/invalid frame header/i.test(text) ||
        !/decode_frame\(\) failed/i.test(text))
        return false;
    return !/overread|invalid residual|header crc mismatch|illegal sample rate|invalid channel|reserved blocksize|broken stream|invalid padding/i.test(text);
}
async function runFfmpegStrict(abs, args) {
    const ffmpeg = await ffmpegBin();
    try {
        return await run(ffmpeg, args, processOptions);
    }
    catch (firstError) {
        if (!isFlacTailError(abs, firstError))
            throw firstError;
        const debugArgs = ['-nostdin', '-hide_banner', '-v', 'debug', '-xerror', '-i', abs,
            '-map', '0:a:0', '-vn', '-f', 'null', '-'];
        let debugStderr = '';
        try {
            await run(ffmpeg, debugArgs, processOptions);
        }
        catch (debugError) {
            debugStderr = String(debugError?.stderr || '');
        }
        if (!debugStderr || /overread|invalid residual|header crc mismatch/i.test(debugStderr))
            throw firstError;
        const underreads = [...debugStderr.matchAll(/underread: (\d+) orig size: (\d+)/g)];
        const decodeFails = (debugStderr.match(/decode_frame\(\) failed/g) || []).length;
        if (underreads.length !== 1 || decodeFails !== 1)
            throw firstError;
        const trim = Number(underreads[0][1]);
        const fileSize = fs.statSync(abs).size;
        if (!(trim > 0 && trim <= 65536 && trim < fileSize))
            throw firstError;
        const tmp = path.join(path.dirname(abs), '.' + path.basename(abs) + '.tail-' + randomUUID().slice(0, 8) + '.flac');
        try {
            const buf = fs.readFileSync(abs);
            fs.writeFileSync(tmp, buf.subarray(0, buf.length - trim));
            return await run(ffmpeg, args.map((arg) => (arg === abs ? tmp : arg)), processOptions);
        }
        finally {
            try {
                fs.unlinkSync(tmp);
            }
            catch { }
        }
    }
}
export async function validateAndPrepareVocal(filePath, { directExt, maxBytes, lowQuality = false, expectedSeconds = 0, } = {}) {
    if (!filePath || typeof filePath !== 'string' || !fs.existsSync(filePath)) {
        throw failure('本地音频文件不存在');
    }
    const abs = path.resolve(filePath);
    const ext = path.extname(abs).slice(1).toLowerCase();
    const size = fs.statSync(abs).size;
    // Native SILK is handled by the protocol library; FFmpeg cannot decode it.
    if (ext === 'silk' && directExt?.has(ext) && size > 0) {
        return { filePath: abs, converted: false, nativeSilk: true };
    }
    const expected = positive(expectedSeconds);
    const sourceSeconds = await probeSeconds(abs, expected);
    const direct = !lowQuality && directExt?.has(ext) && size <= maxBytes;
    // A unique target prevents stale/partial cache reuse and concurrent writes to one file.
    const out = direct ? '' : path.join(path.dirname(abs), path.basename(abs, path.extname(abs)) + '_' +
        (lowQuality ? 'vocal_low_' : 'vocal_') + randomUUID() + '.mp3');
    const bitrate = lowQuality ? '32k' : size > 16 * 1024 * 1024 ? '64k'
        : size > 8 * 1024 * 1024 ? '96k' : '128k';
    const args = [
        '-nostdin', '-hide_banner', '-v', 'error', '-xerror', '-y', '-i', abs,
        '-map', '0:a:0', '-vn', '-progress', 'pipe:1', '-nostats',
        ...(direct ? ['-f', 'null', '-'] : [
            '-acodec', 'libmp3lame', '-ar', lowQuality ? '16000' : '44100',
            '-ac', lowQuality ? '1' : '2', '-b:a', bitrate, out,
        ]),
    ];
    try {
        const { stdout } = await runFfmpegStrict(abs, args);
        const times = [...String(stdout).matchAll(/^out_time_us=(\d+)$/gm)];
        const decodedSeconds = times.length ? Number(times.at(-1)[1]) / 1000000 : 0;
        assertComplete(decodedSeconds, sourceSeconds);
        assertComplete(decodedSeconds, expected);
        const outputSeconds = direct ? decodedSeconds : await probeSeconds(out);
        assertComplete(outputSeconds, sourceSeconds);
        assertComplete(outputSeconds, expected);
        if (!direct && fs.statSync(out).size <= 256)
            throw failure('转码产物为空');
        return { filePath: out || abs, converted: !direct, sourceSeconds, outputSeconds, bitrate };
    }
    catch (error) {
        if (out) {
            try {
                fs.unlinkSync(out);
            }
            catch { }
        }
        if (String(error.code || '').startsWith('VOCAL_'))
            throw error;
        if (error.code === 'ENOENT')
            throw failure('未找到 ffmpeg，请安装完整 FFmpeg 后重试', error);
        const lines = String(error.stderr || '').trim().split(/\r?\n/).filter(Boolean);
        const causes = lines.filter(line => !/Terminating thread|Nothing was written|Task finished|Error opening output/i.test(line));
        const detail = (causes.length ? causes : lines).slice(0, 3).join(' | ').slice(0, 900);
        throw failure('音频解码/转码失败' + (detail ? '：' + detail : '，请重新下载音源'));
    }
}
//# sourceMappingURL=vocal-audio.js.map