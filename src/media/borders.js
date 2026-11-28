'use strict';
const { runFfmpegVerbose } = require('./ffmpeg');

/** Pixels at or below this luma count as black; compression noise in real bars stays under it. */
const BLACK = 32;
/** Each bar must take at least this share of its side, and both bars must match within the skew. */
const MIN_BAR = 0.05;
const MAX_SKEW = 0.03;

/**
 * Decides the crop from the frame size and the union box of non-black pixels. Only centred bars of
 * at least 5 % per side count, so dark scenes and vignettes are left alone. Values are even for x264.
 *
 * @param {{ width: number, height: number }} size Frame size after rotation.
 * @param {{ x1: number, x2: number, y1: number, y2: number } | null} box
 * @returns {{ w: number, h: number, x: number, y: number } | null}
 */
function barsCrop(size, box) {
    if (!box || box.x2 < box.x1 || box.y2 < box.y1) return null;
    const axis = (full, lo, hi) => {
        const before = lo, after = full - 1 - hi;
        if (before < full * MIN_BAR || after < full * MIN_BAR || Math.abs(before - after) > full * MAX_SKEW + 2) return [0, full];
        const start = lo & ~1;
        return [start, (hi + 1 - start) & ~1];
    };
    const [x, w] = axis(size.width, box.x1, box.x2);
    const [y, h] = axis(size.height, box.y1, box.y2);
    return w === size.width && h === size.height ? null : { w, h, x, y };
}

/**
 * Looks at up to 10 s of the part that will be used, 2 frames per second, and returns the crop that
 * removes black letterbox or pillarbox bars, or null. Runs after rotation, like the conversion.
 */
async function detectBars(input, range) {
    const seconds = range ? Math.min(range.end - range.start, 10) : 10;
    const log = await runFfmpegVerbose([...(range ? ['-ss', String(range.start)] : []), '-i', input, '-t', String(seconds),
        '-an', '-vf', `fps=2,showinfo,bbox=min_val=${BLACK}`, '-f', 'null', '-']);
    const size = / s:(\d+)x(\d+)/.exec(log);
    let box = null;
    for (const [, x1, x2, y1, y2] of log.matchAll(/x1:(\d+) x2:(\d+) y1:(\d+) y2:(\d+)/g)) {
        const frame = { x1: +x1, x2: +x2, y1: +y1, y2: +y2 };
        box = box ? { x1: Math.min(box.x1, frame.x1), x2: Math.max(box.x2, frame.x2),
            y1: Math.min(box.y1, frame.y1), y2: Math.max(box.y2, frame.y2) } : frame;
    }
    return size ? barsCrop({ width: +size[1], height: +size[2] }, box) : null;
}

module.exports = { barsCrop, detectBars };
