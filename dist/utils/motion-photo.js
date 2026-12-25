import { pluginPath } from './path.js';
import { selectVideoEncoder, videoEncoderOutputArgs } from './motion-video.js';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
const run = promisify(execFile);
let cachedEncoder;
async function findEncoder() {
    if (cachedEncoder)
        return cachedEncoder;
    // Some environments put a minimal FFmpeg without H.264 first on PATH.
    for (const dir of new Set((process.env.PATH || '').split(path.delimiter))) {
        if (!path.isAbsolute(dir))
            continue;
        const exe = path.join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
        try {
            const { stdout } = await run(exe, ['-hide_banner', '-encoders'], { windowsHide: true, timeout: 2000 });
            if (stdout.includes(' libx264 ')) {
                cachedEncoder = exe;
                return exe;
            }
        }
        catch { /* try next PATH entry */ }
    }
    throw new Error('需要支持 libx264 的 FFmpeg');
}
// Motion Photo 1.0: APP1 describes the video appended after the JPEG EOI.
export function packMotionPhoto(jpg, video) {
    if (jpg.readUInt16BE(0) !== 0xffd8 || jpg.readUInt16BE(jpg.length - 2) !== 0xffd9 ||
        video.toString('ascii', 4, 8) !== 'ftyp')
        throw new Error('无效的实况素材');
    const xml = `<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:Camera="http://ns.google.com/photos/1.0/camera/"
 xmlns:Container="http://ns.google.com/photos/1.0/container/"
 xmlns:Item="http://ns.google.com/photos/1.0/container/item/"
 Camera:MotionPhoto="1" Camera:MotionPhotoVersion="1" Camera:MotionPhotoPresentationTimestampUs="0">
<Container:Directory><rdf:Seq>
<rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="image/jpeg" Item:Semantic="Primary"/></rdf:li>
<rdf:li rdf:parseType="Resource"><Container:Item Item:Mime="video/mp4" Item:Semantic="MotionPhoto" Item:Length="${video.length}"/></rdf:li>
</rdf:Seq></Container:Directory></rdf:Description></rdf:RDF></x:xmpmeta>`;
    const payload = Buffer.from('http://ns.adobe.com/xap/1.0/\0' + xml);
    const header = Buffer.alloc(4);
    header.writeUInt16BE(0xffe1);
    header.writeUInt16BE(payload.length + 2, 2);
    const pos = jpg.readUInt16BE(2) === 0xffe0 ? 4 + jpg.readUInt16BE(4) : 2;
    return Buffer.concat([jpg.subarray(0, pos), header, payload, jpg.subarray(pos), video]);
}
export async function animatePhoto(page, el, still) {
    if (!await page.$('.vinyl, .qm-record'))
        return still;
    const deadline = Date.now() + 20000;
    const exe = await findEncoder();
    const cwd = await mkdtemp(path.join(tmpdir(), 'qqm-motion-'));
    const videoEncoder = await selectVideoEncoder(exe);
    try {
        await page.setViewport({ ...page.viewport(), deviceScaleFactor: 1 });
        const script = await readFile(path.join(pluginPath, 'resources/shared/media-motion.js'), 'utf8');
        const region = await page.evaluate(script);
        if (!region)
            return still;
        const { x, y, w, h, cols, rows, base } = region;
        const batch = cols * rows;
        const client = page.createCDPSession ? await page.createCDPSession() : await page.target().createCDPSession();
        const capture = async (clip, file) => {
            const { data } = await client.send('Page.captureScreenshot', {
                clip, format: 'png', captureBeyondViewport: file === 'base.png', optimizeForSpeed: true,
            });
            await writeFile(path.join(cwd, file), Buffer.from(data, 'base64'));
            return data;
        };
        try {
            const png = await capture(base, 'base.png');
            await page.evaluate(data => window.qqmAtlas(data), png);
            const area = { x: 0, y: 0, width: w * cols, height: h * rows, scale: 1 };
            await client.send('Emulation.setDeviceMetricsOverride', {
                width: area.width, height: area.height, deviceScaleFactor: 1, mobile: false,
            });
            for (let i = 0; i < 60 / batch; i++) {
                if (Date.now() >= deadline)
                    throw new Error('实况截图超时');
                await page.evaluate(offset => window.qqmBatch(offset), i * batch);
                await capture(area, i + '.png');
            }
        }
        finally {
            await client.detach();
        }
        const filterSuffix = videoEncoder.filterSuffix ? `,${videoEncoder.filterSuffix}` : '';
        const graph = '[0:v]format=yuv420p,loop=loop=-1:size=1:start=0[bg];' +
            `[1:v]untile=${cols}x${rows}[motion];[bg][motion]overlay=${x}:${y}:shortest=1,` +
            `crop=trunc(iw/2)*2:trunc(ih/2)*2${filterSuffix}`;
        await run(exe, [
            ...videoEncoder.preInputArgs,
            '-nostdin', '-v', 'error', '-filter_complex_threads', '2',
            '-framerate', '20', '-i', 'base.png', '-framerate', '20/' + batch, '-i', '%d.png',
            '-filter_complex', graph, '-frames:v', '60',
            ...videoEncoderOutputArgs(videoEncoder, 16, { threads: 2 }), '-movflags', '+faststart', '-an', 'motion.mp4',
        ], { cwd, windowsHide: true, timeout: Math.max(1, deadline - Date.now()) });
        return packMotionPhoto(still, await readFile(path.join(cwd, 'motion.mp4')));
    }
    finally {
        await rm(cwd, { recursive: true, force: true });
    }
}
//# sourceMappingURL=motion-photo.js.map