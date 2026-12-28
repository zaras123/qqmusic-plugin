/**
 * External music links -> API resolver -> local-first playable song.
 * Types stay local because this boundary only receives untrusted API JSON.
 */
import { request } from './api.js';
export const EXTERNAL_LIMIT = 30;
const LABELS = {
    spotify: 'Spotify',
    apple: 'Apple Music',
    bilibili: 'B站',
    qishui: '汽水音乐',
};
const SPOTIFY_KINDS = new Set(['track', 'album', 'playlist']);
const SAFE_APPLE_HOSTS = new Set(['music.apple.com', 'itunes.apple.com']);
const SAFE_BILI_HOSTS = new Set([
    'bilibili.com',
    'www.bilibili.com',
    'm.bilibili.com',
    'b23.tv',
    'www.b23.tv',
]);
function cleanUrl(value = '') {
    return String(value)
        .trim()
        .replace(/[)\]}>，。；：！？、》」』"“”'`]+$/u, '');
}
function spotifyRefFromUrl(raw) {
    const uri = /spotify:(track|album|playlist):([A-Za-z0-9]{22})/i.exec(raw);
    if (uri) {
        return { platform: 'spotify', kind: uri[1].toLowerCase(), id: uri[2], url: raw };
    }
    let url;
    try {
        url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
    }
    catch {
        return null;
    }
    if (url.hostname.toLowerCase() !== 'open.spotify.com')
        return null;
    const parts = url.pathname
        .split('/')
        .filter(Boolean)
        .filter((part) => !/^intl-[a-z]{2}$/i.test(part));
    const kind = String(parts[0] || '').toLowerCase();
    const id = String(parts[1] || '');
    if (!SPOTIFY_KINDS.has(kind) || !/^[A-Za-z0-9]{22}$/.test(id))
        return null;
    return { platform: 'spotify', kind, id, url: url.toString() };
}
function appleRefFromUrl(raw) {
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        return null;
    }
    if (!SAFE_APPLE_HOSTS.has(url.hostname.toLowerCase()))
        return null;
    const parts = url.pathname.split('/').filter(Boolean);
    const albumAt = parts.findIndex((part) => part.toLowerCase() === 'album');
    const songAt = parts.findIndex((part) => part.toLowerCase() === 'song');
    const trackId = String(url.searchParams.get('i') || '').trim();
    if (trackId) {
        if (!/^\d+$/.test(trackId))
            return null;
        return { platform: 'apple', kind: 'track', id: trackId, url: url.toString() };
    }
    if (songAt >= 0) {
        const id = String(parts[songAt + 2] || '').replace(/\D/g, '');
        if (!id)
            return null;
        return { platform: 'apple', kind: 'track', id, url: url.toString() };
    }
    if (albumAt >= 0) {
        const id = String(parts[albumAt + 2] || '').replace(/\D/g, '');
        if (!id)
            return null;
        return { platform: 'apple', kind: 'album', id, url: url.toString() };
    }
    return null;
}
function bilibiliRefFromUrl(raw) {
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        return null;
    }
    if (!SAFE_BILI_HOSTS.has(url.hostname.toLowerCase()))
        return null;
    return {
        platform: 'bilibili',
        kind: 'video',
        id: (url.pathname.match(/\/(?:video\/)?(BV[A-Za-z0-9]+|av\d+)/i) || [])[1] || '',
        url: url.toString(),
    };
}
/** 汽水音乐链接识别（长链/分享页/短链均交给 API /qishui/resolve 做官方域名内跳转与提取） */
function qishuiRefFromUrl(raw) {
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        return null;
    }
    const host = url.hostname.toLowerCase();
    const isQishuiHost = host === 'qishui.com' || host.endsWith('.qishui.com') || host === 'qishui.douyin.com';
    const isMusicDouyin = (host === 'music.douyin.com' || host === 'www.douyin.com') && /\/qishui\//i.test(url.pathname);
    if (!isQishuiHost && !isMusicDouyin)
        return null;
    // 汽水短链常以 qishui.com / qishui.douyin.com / music.douyin.com/qishui/share 开头
    const trackId = String(url.searchParams.get('track_id') || '').trim();
    const plId = String(url.searchParams.get('playlist_id') || '').trim();
    if (trackId && /^\d+$/.test(trackId)) {
        return { platform: 'qishui', kind: 'track', id: trackId, url: url.toString() };
    }
    if (plId && /^\d+$/.test(plId)) {
        return { platform: 'qishui', kind: 'playlist', id: plId, url: url.toString() };
    }
    return { platform: 'qishui', kind: 'link', id: '', url: url.toString() };
}
export function detectExternalRef(text = '') {
    const source = String(text || '');
    const uri = source.match(/spotify:(?:track|album|playlist):[A-Za-z0-9]{22}/i);
    if (uri) {
        const found = spotifyRefFromUrl(uri[0]);
        if (found)
            return found;
    }
    const urls = source.match(/https?:\/\/[^\s<>"'`，。；：！？、（）【】《》]+/gi) || [];
    for (const raw of urls) {
        const url = cleanUrl(raw);
        const found = spotifyRefFromUrl(url) || appleRefFromUrl(url) || bilibiliRefFromUrl(url) || qishuiRefFromUrl(url);
        if (found)
            return found;
    }
    const video = source.match(/\b(BV[1-9A-Za-z]{9,11}|av\d{5,})\b/);
    if (video) {
        return {
            platform: 'bilibili',
            kind: 'video',
            id: video[1],
            url: `https://www.bilibili.com/video/${video[1]}`,
        };
    }
    return null;
}
export function isExternalMusicMessage(text = '') {
    const ref = detectExternalRef(text);
    return Boolean(ref && ref.platform !== 'bilibili');
}
export function platformLabelOf(platform = '') {
    return LABELS[String(platform).toLowerCase()] || String(platform || '外部平台');
}
function durationSeconds(value) {
    const n = Number(value || 0);
    if (!Number.isFinite(n) || n <= 0)
        return 0;
    return n > 86_400 ? Math.round(n / 1000) : Math.round(n);
}
export function externalCandidateToSong(candidate = {}, metadata = {}, ref = {}) {
    const match = candidate?.match && candidate.match.songmid ? candidate.match : candidate;
    if (!match || typeof match !== 'object' || !match.songmid)
        return null;
    const meta = metadata && typeof metadata === 'object' ? metadata : {};
    const title = match.songName ||
        match.songname ||
        match.name ||
        match.title ||
        meta.songName ||
        meta.songname ||
        meta.name ||
        meta.title ||
        '';
    const singer = match.singerName ||
        match.singername ||
        match.artist ||
        meta.singerName ||
        meta.singername ||
        meta.artist ||
        '';
    const duration = durationSeconds(match.interval || match.duration || meta.interval || meta.duration);
    const songmid = String(match.songmid || '');
    const local = match.local === true || match.playChannel === 'library';
    const channelKind = match.channelKind || (local ? 'local' : match.source && match.source !== 'qq' ? 'fill' : 'official');
    return {
        songmid,
        songid: match.songid || songmid,
        media_mid: match.media_mid || match.mediaId || songmid,
        songName: title || songmid,
        singerName: singer || '未知歌手',
        albumName: match.albumName || match.albumname || meta.albumName || meta.albumname || meta.album || '',
        cover: match.cover || meta.cover || '',
        interval: duration,
        duration: duration * 1000,
        source: match.source || '',
        sourceLabel: match.sourceLabel || '',
        quality: match.quality || '',
        qualityLabel: match.qualityLabel || '',
        local,
        channelKind,
        channelLabel: match.channelLabel || (channelKind === 'local' ? '本地音乐库' : channelKind === 'fill' ? '补全音源' : 'QQ音乐官方'),
        libraryId: match.libraryId || '',
        version: match.version || '',
        versionLabel: match.versionLabel || '',
        payplay: Number(match.payplay ?? meta.payplay ?? (match.vip || meta.vip ? 1 : 0)) || 0,
        external: match.external === true || Boolean(match.source && match.source !== 'qq'),
        matchedBy: match.matchedBy || match.matchTried?.[0] || '',
        _detailFetched: true,
        _externalResolve: {
            platform: ref.platform || '',
            kind: ref.kind || '',
            url: ref.url || '',
            externalId: ref.id || '',
            matchedSource: match.source || '',
            local: match.local === true || match.playChannel === 'library',
        },
    };
}
function mappedTracks(rows, ref) {
    return (Array.isArray(rows) ? rows : [])
        .map((row) => externalCandidateToSong(row, row, ref))
        .filter(Boolean);
}
function commonResult(ref, extra = {}) {
    return {
        platform: ref.platform,
        label: platformLabelOf(ref.platform),
        kind: ref.kind,
        url: ref.url,
        id: ref.id,
        songs: [],
        matched: 0,
        total: 0,
        note: '',
        ...extra,
    };
}
export async function resolveExternalRef(ref, { userKey = '', limit = EXTERNAL_LIMIT, local = true } = {}) {
    if (!ref?.platform || !ref?.url)
        throw new Error('外部音乐链接无效');
    const safeLimit = Math.min(100, Math.max(1, Math.trunc(Number(limit) || EXTERNAL_LIMIT)));
    if (ref.platform === 'qishui') {
        // 1) API 侧做短链跳转与分享文案提取（只跟随官方域名，防 SSRF）
        const rBody = await request('/qishui/resolve', { url: ref.url }, 'get', userKey);
        const r = rBody?.data || rBody || {};
        if (r.type === 'playlist' || (ref.kind === 'playlist' && r.id)) {
            const pid = String(r.id || ref.id || '');
            const plBody = await request('/qishui/playlist', { id: pid, all: 1 }, 'get', userKey);
            const plData = plBody?.data || plBody || {};
            const rows = Array.isArray(plData.tracks) ? plData.tracks : [];
            const songs = rows.map((t) => externalCandidateToSong({
                ...t,
                songmid: t.songmid || `qs_${t.id}`,
                songid: t.id,
                songName: t.name || t.songName || '',
                singerName: t.artists || t.singerName || '',
                albumName: t.album || t.albumName || '',
                source: 'qishui',
                external: true,
            }, {}, ref)).filter(Boolean).slice(0, safeLimit * 2);
            const playlist = plData.playlist || {};
            return commonResult({ ...ref, kind: 'playlist' }, {
                kind: 'playlist',
                id: pid,
                songs,
                matched: songs.length,
                total: Number(playlist.trackCount || rows.length || songs.length),
                truncated: rows.length > songs.length,
                title: playlist.title || '',
                cover: playlist.cover || '',
            });
        }
        const tid = String(r.id || ref.id || '');
        if (!tid)
            throw new Error('API 未从汽水链接中解析出歌曲或歌单 ID');
        const t = r.track || {};
        const candidate = {
            songmid: r.songmid || `qs_${tid}`,
            songid: tid,
            songName: t.name || t.songName || `汽水歌曲 ${tid}`,
            singerName: t.artists || t.artist || t.singerName || '汽水音乐',
            albumName: t.album || t.albumName || '',
            cover: t.cover || '',
            duration: t.duration || 0,
            payplay: t.vip || t.payplay ? 1 : 0,
            source: 'qishui',
            external: true,
        };
        const song = externalCandidateToSong(candidate, candidate, { ...ref, kind: 'track', id: tid });
        return commonResult({ ...ref, kind: 'track' }, {
            kind: 'track',
            id: tid,
            songs: song ? [song] : [],
            matched: song ? 1 : 0,
            total: 1,
            title: song?.songName || '',
        });
    }
    if (ref.platform === 'bilibili') {
        const body = await request('/bilibili/video', { url: ref.url, allPages: false }, 'get', userKey);
        const rows = body?.data?.list || [];
        const songs = mappedTracks(rows, ref).slice(0, safeLimit);
        return commonResult(ref, {
            songs,
            matched: songs.length,
            total: Number(body?.data?.total || rows.length || 0),
            truncated: rows.length > songs.length,
        });
    }
    if (ref.kind === 'track') {
        const route = ref.platform === 'spotify' ? '/resolve/spotify' : '/resolve/apple';
        const body = await request(route, { url: ref.url, local: local ? 1 : 0 }, 'get', userKey);
        const data = body?.data || {};
        const metadata = ref.platform === 'spotify' ? data.spotify : data.apple;
        const song = data.matched ? externalCandidateToSong(data.match, metadata, ref) : null;
        return commonResult(ref, {
            songs: song ? [song] : [],
            matched: song ? 1 : 0,
            total: 1,
            note: data.note || '',
            metadata: metadata || null,
        });
    }
    const route = ref.platform === 'spotify'
        ? `/resolve/spotify/${ref.kind}`
        : '/resolve/apple/album';
    const body = await request(route, { url: ref.url, limit: safeLimit, match: 1, local: local ? 1 : 0 }, 'get', userKey);
    const data = body?.data || {};
    const rows = Array.isArray(data.tracks) ? data.tracks : [];
    const songs = rows
        .filter((row) => row?.matched && row?.match?.songmid)
        .map((row) => externalCandidateToSong(row.match, row, ref))
        .filter(Boolean)
        .slice(0, safeLimit);
    const container = data[ref.kind] || data.album || data.playlist || {};
    return commonResult(ref, {
        songs,
        matched: songs.length,
        total: rows.length || Number(container.totalTracks || 0),
        truncated: Boolean(container.truncated || rows.length >= safeLimit),
        title: container.name || '',
        artist: container.artist || container.owner || '',
        cover: container.cover || '',
        note: data.note || '',
    });
}
//# sourceMappingURL=external-resolve.js.map