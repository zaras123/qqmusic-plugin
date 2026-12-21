import { lyric } from './api.js';
import { renderCard } from './render.js';
import { logWarn } from './log.js';
const clock = seconds => Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
// Expand repeated timestamps, then budget pages by approximate wrapped lines.
export function playerPages(song, raw) {
    const records = [];
    for (let line of String(raw || '').split(/\r\n?|\n/)) {
        line = line.trim();
        if (/^\[(?:ar|al|ti|by|offset|length|re|ve|id|language):[^\]]*\]$/i.test(line))
            continue;
        const times = [];
        let m;
        while ((m = line.match(/^\[(\d{1,4}):(\d{2})(?:[.:](\d{1,3}))?\]/))) {
            times.push(+m[1] * 60 + +m[2] + Number('0.' + (m[3] || '0')));
            line = line.slice(m[0].length).trimStart();
        }
        const text = line.replace(/<\d+,\d+(?:,\d+)?>/g, '').trim();
        if (text)
            for (const time of times.length ? times : [null])
                records.push({ text, time });
    }
    if (records.every(row => row.time != null))
        records.sort((a, b) => a.time - b.time);
    const parts = String(song.duration || '').match(/^(\d+):(\d{2})$/);
    const total = Math.floor(Number(song.interval) || (parts ? +parts[1] * 60 + +parts[2] : 0));
    const pages = [[]];
    let units = 0;
    for (const { time, text } of records) {
        const chars = Array.from(text);
        const credit = /^(?:作词|作曲|编曲|制作人|混音|录音|词|曲)\s*[:：]/.test(text);
        for (let pos = 0; pos < chars.length; pos += 360) {
            const part = chars.slice(pos, pos + 360);
            const cost = Math.ceil(part.length / 13);
            if (units + cost > 112) {
                pages.push([]);
                units = 0;
            }
            pages[pages.length - 1].push({ text: part.join(''), time, cost, credit });
            units += cost;
        }
    }
    return pages.map((rows, number) => {
        const weight = rows.reduce((sum, row) => sum + row.cost, 0);
        let split = rows.length;
        if (weight > 24 && rows.length > 1) {
            let used = 0;
            for (split = 1; split < rows.length; split++) {
                used += rows[split - 1].cost;
                if (used * 2 >= weight || split === rows.length - 1)
                    break;
            }
        }
        const left = rows.slice(0, split), right = rows.slice(split);
        for (const column of [left, right]) {
            let last = 0;
            column.forEach((row, i) => {
                const prev = column[i - 1];
                const gap = row.time != null && prev?.time != null && row.time - prev.time >= 7;
                if (!row.credit && (!prev || prev.credit || gap || i - last >= 6)) {
                    row.lead = true;
                    row.mark = row.time == null ? '' : clock(Math.floor(row.time));
                    last = i;
                }
            });
        }
        return {
            songName: song.songName || '未知歌曲', singerName: song.singerName || '未知歌手',
            albumName: song.albumName || '', cover: /^https?:\/\//i.test(song.cover) ? song.cover : '',
            duration: total ? clock(total) : '--:--',
            left: left.length ? left : [{ text: '暂无可用歌词' }], right,
            countLabel: records.length ? '共 ' + records.length + ' 行' : '',
            footer: pages.length > 1 ? String(number + 1).padStart(2, '0') + ' / ' + String(pages.length).padStart(2, '0') : ''
        };
    });
}
export async function sendLyricPlayer(e, song, cfg) {
    if (cfg.renderPlayerCard === false || e.qqmusicMcpCapture || e.qqmusicMcpFallback)
        return;
    let raw = song.lyric || '';
    if (!raw && song.songmid && !song.local) {
        let timer;
        try {
            const result = await Promise.race([
                lyric(song.songmid, String(e.user_id || '')),
                new Promise(resolve => { timer = setTimeout(() => resolve(null), 2500); })
            ]);
            raw = result?.lyric || '';
        }
        catch { /* 无歌词时仍展示封面和播放信息 */ }
        finally {
            clearTimeout(timer);
        }
    }
    try {
        for (const page of playerPages(song, raw)) {
            const image = await renderCard(e, page, 'qqmusic-player');
            if (image)
                await e.reply(image);
        }
    }
    catch {
        logWarn('歌词播放器卡片发送失败，继续音频投递');
    }
}
//# sourceMappingURL=lyric-player.js.map