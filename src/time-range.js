'use strict';
const TIME = String.raw`\d{1,5}(?::\d{1,2}){0,2}`;
const RANGE = new RegExp(String.raw`(?:^|\s)(${TIME})(?:\s*-\s*(${TIME}))?(?=[\s.,]|$)`);

function toSeconds(value) {
    return value.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/**
 * Reads `1:23` (`maxSeconds` from there) or `1:23-1:30` from a command, never longer than `maxSeconds`.
 *
 * @returns {{ start: number, end: number } | { error: string } | null} null when the text has no time.
 */
function parseTimeRange(text, maxSeconds) {
    const times = RANGE.exec(text || '');
    if (!times) return null;
    const start = toSeconds(times[1]);
    const end = times[2] ? toSeconds(times[2]) : start + maxSeconds;
    if (end <= start) return { error: 'El tiempo final debe ser mayor que el inicial. Ejemplo: 1:23-1:30.' };
    return { start, end: Math.min(end, start + maxSeconds) };
}

module.exports = { parseTimeRange };
