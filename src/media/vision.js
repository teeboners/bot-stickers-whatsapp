'use strict';
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileAsync = promisify(execFile);
const SCRIPT = path.join(__dirname, 'vision.py');

/** Runs vision.py; values are passed as `--name=value` so text that starts with "-" is never read as an option. */
function vision(args, timeout = 60_000) {
    return execFileAsync('python3', ['-I', SCRIPT, ...args], { timeout, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
}

/** Text as a transparent PNG: centred in `size` (text-only sticker) or as top/bottom captions sized to the `like` frame. */
async function renderText(out, { size, like, top, bottom, middle }) {
    await vision(['text', `--out=${out}`, like ? `--like=${like}` : `--size=${size}`,
        ...(top ? [`--top=${top}`] : []), ...(bottom ? [`--bottom=${bottom}`] : []), ...(middle ? [`--middle=${middle}`] : [])]);
    return out;
}

/** The photo's main subject on a transparent background, trimmed to its edges. */
async function removeBackground(input, out) {
    try {
        await vision(['nobg', `--input=${input}`, `--out=${out}`], 120_000);
    } catch (error) {
        if (error.code === 3) throw new Error('No encontré nada que recortar en esa foto.');
        throw error;
    }
    return out;
}

/** The square (x, y, side) that keeps faces, or else the main subject, inside; all frames share one size. */
async function findFocus(frames) {
    const { stdout } = await vision(['focus', ...frames]);
    return JSON.parse(stdout);
}

module.exports = { renderText, removeBackground, findFocus };
