'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { log } = require('./logger');
const { parseTimeRange } = require('./time-range');

const execFileAsync = promisify(execFile);

/** `?t=83`, `?t=83s` or `?t=1m23s` in a YouTube link, in seconds. */
function linkStart(url) {
    const t = /[?&]t=(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?(?:[&#]|$)/.exec(url);
    return t ? Number(t[1] || 0) * 3600 + Number(t[2] || 0) * 60 + Number(t[3] || 0) : 0;
}

/**
 * Supported links. Each rebuilds a clean URL from the id or code alone, so nothing else the member
 * typed ever reaches yt-dlp.
 */
const SITES = [
    {   // youtube.com/watch?v=ID, youtu.be/ID, /shorts/ID, /live/ID, /embed/ID, m. and music. subdomains
        name: 'YouTube',
        source: String.raw`(?:https?:\/\/)?(?:(?:www|m|music)\.)?(?:youtube\.com\/(?:watch\?(?:[^\s#]*&)?v=|shorts\/|live\/|embed\/)|youtu\.be\/)([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])\S*`,
        url: m => `https://www.youtube.com/watch?v=${m[1]}`,
        start: m => linkStart(m[0]),
        timed: m => /[?&]t=/.test(m[0])
    },
    {   // tiktok.com/@user/video/ID; the user part is not needed
        name: 'TikTok',
        source: String.raw`(?:https?:\/\/)?(?:(?:www|m)\.)?tiktok\.com\/@[\w.-]*\/video\/(\d{8,25})(?!\d)\S*`,
        url: m => `https://www.tiktok.com/@/video/${m[1]}`
    },
    {   // short share links: vm.tiktok.com/CODE, vt.tiktok.com/CODE, tiktok.com/t/CODE
        name: 'TikTok',
        source: String.raw`(?:https?:\/\/)?(?:(vm|vt)\.tiktok\.com|(?:www\.)?tiktok\.com\/t)\/([A-Za-z0-9]{5,20})(?![A-Za-z0-9])\S*`,
        url: m => (m[1] ? `https://${m[1]}.tiktok.com/${m[2]}/` : `https://www.tiktok.com/t/${m[2]}/`)
    }
];
const ANY_LINK = new RegExp(SITES.map(site => site.source).join('|'), 'gi');

/**
 * Finds a YouTube or TikTok link in a command and the part to clip: `1:23` (`maxSeconds` from there)
 * or `1:23-1:26`. Uses the original text because ids are case-sensitive. `timed` is false when the
 * member gave no time at all; then only a video that fits whole is accepted.
 *
 * @returns {{ site: string, url: string, link: string, start: number, end: number, timed: boolean } | { error: string } | null}
 */
function parseVideoLink(text, maxSeconds) {
    for (const site of SITES) {
        const match = new RegExp(site.source, 'i').exec(text || '');
        if (!match) continue;
        const range = parseTimeRange(text.replace(match[0], ' '), maxSeconds);
        if (range?.error) return range;
        const start = range ? range.start : site.start?.(match) || 0;
        return { site: site.name, url: site.url(match), link: match[0].slice(0, 200), start,
            end: range ? range.end : start + maxSeconds, timed: !!range || !!site.timed?.(match) };
    }
    return null;
}

/** The text without its YouTube and TikTok links, so a command that carries one is not treated as a forbidden link. */
function withoutVideoLinks(text) {
    return String(text || '').replace(ANY_LINK, ' ');
}

/**
 * Downloads only the requested seconds at 480p or less. Without a time, a video longer than the clip
 * is not downloaded at all and the error carries code CLIP_TOO_LONG.
 */
async function downloadClip({ site, url, start, end, timed = true }, dir) {
    // 1 s of slack so a 10.4 s video still counts as fitting in 10 s.
    const filter = timed ? '!is_live' : `!is_live & duration <= ${end - start + 1}`;
    let failed = false;
    try {
        await execFileAsync('yt-dlp', ['--ignore-config', '--no-cache-dir', '--no-playlist', '--quiet', '--no-warnings',
            '--js-runtimes', 'node', '--match-filter', filter, '-f', 'bv*[height<=480]+ba/b[height<=480]/b',
            '--download-sections', `*${start}-${end}`, '--force-keyframes-at-cuts', '-o', path.join(dir, 'clip.%(ext)s'), url],
        { cwd: dir, env: { ...process.env, HOME: dir }, timeout: 90_000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
    } catch (error) {
        failed = true;
        log('ERR', `yt-dlp: ${String(error.stderr || error.code || error.message).trim().split('\n').at(-1).slice(0, 200)}`);
    }
    const file = fs.readdirSync(dir).find(name => name.startsWith('clip.') && !name.endsWith('.part'));
    // yt-dlp exits cleanly without a file when the filter rejects the video.
    if (!file && !failed && !timed) throw Object.assign(new Error(`El video de ${site} es más largo que el máximo.`), { code: 'CLIP_TOO_LONG' });
    if (!file || fs.statSync(path.join(dir, file)).size === 0) {
        throw new Error(`Ese video de ${site} no se pudo descargar: revisa el tiempo y que no sea privado, en vivo o +18.`);
    }
    return path.join(dir, file);
}

module.exports = { parseVideoLink, withoutVideoLinks, downloadClip };
