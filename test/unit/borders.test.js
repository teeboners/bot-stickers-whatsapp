'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { barsCrop, detectBars } = require('../../src/media/borders');
const { assertFfmpegReady, runFfmpeg } = require('../../src/media/ffmpeg');

const size = { width: 640, height: 480 };

test('centred letterbox and pillarbox bars are removed, with even numbers for the encoder', () => {
    assert.deepEqual(barsCrop(size, { x1: 0, x2: 639, y1: 60, y2: 419 }), { w: 640, h: 360, x: 0, y: 60 });
    assert.deepEqual(barsCrop(size, { x1: 140, x2: 499, y1: 0, y2: 479 }), { w: 360, h: 480, x: 140, y: 0 });
    assert.deepEqual(barsCrop(size, { x1: 0, x2: 639, y1: 61, y2: 419 }), { w: 640, h: 360, x: 0, y: 60 });
});

test('thin edges, one-sided darkness and empty frames are left alone', () => {
    assert.equal(barsCrop(size, { x1: 23, x2: 616, y1: 0, y2: 479 }), null, 'vignette under 5 % per side');
    assert.equal(barsCrop(size, { x1: 0, x2: 639, y1: 150, y2: 479 }), null, 'dark only at the top');
    assert.equal(barsCrop(size, { x1: 0, x2: 639, y1: 60, y2: 300 }), null, 'bars of very different height');
    assert.equal(barsCrop(size, null), null);
    assert.equal(barsCrop(size, { x1: 639, x2: 0, y1: 479, y2: 0 }), null, 'an all-black clip');
});

test('real videos: bars are found, dark scenes and vignettes are not cropped', async t => {
    try { await assertFfmpegReady(); } catch (error) { return t.skip(error.message); }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bars-'));
    const make = async (name, source, filter) => {
        const file = path.join(dir, name);
        await runFfmpeg(['-f', 'lavfi', '-i', source, '-vf', filter, '-c:v', 'libx264', file]);
        return file;
    };
    try {
        const letterbox = await make('letterbox.mp4', 'testsrc2=s=640x360:r=15:d=3', 'pad=640:480:0:60:black,noise=alls=6:allf=t');
        assert.deepEqual(await detectBars(letterbox, null), { w: 640, h: 360, x: 0, y: 60 });
        const dark = await make('dark.mp4', 'testsrc=s=640x480:r=15:d=3', 'eq=brightness=-0.45:contrast=0.5');
        assert.equal(await detectBars(dark, null), null);
        const vignette = await make('vignette.mp4', 'testsrc2=s=640x480:r=15:d=3', 'eq=brightness=-0.25,vignette=PI/3');
        assert.equal(await detectBars(vignette, null), null);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
