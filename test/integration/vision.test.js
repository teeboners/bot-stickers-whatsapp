'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { renderText, removeBackground, findFocus } = require('../../src/media/vision');
const { handleMedia } = require('../../src/group-handlers');
const { runFfmpeg, runFfprobeJson } = require('../../src/media/ffmpeg');
const { loadConfig } = require('../../src/config');

const config = loadConfig({ ALLOWED_GROUPS: '123@g.us', MAX_SECONDS: '10' });
let dir, unavailable;
test.before(() => {
    try {
        execFileSync('python3', ['-c', 'import cv2, onnxruntime, PIL, numpy']);
        if (!fs.existsSync(path.join(process.env.VISION_MODELS || '/opt/models', 'u2netp.onnx'))) throw new Error('models missing');
    } catch (error) { unavailable = `vision tools not installed: ${error.message}`; return; }
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-'));
});
test.after(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

const size = async file => {
    const { streams: [s] } = await runFfprobeJson(['-select_streams', 'v:0', '-show_entries', 'stream=width,height', file]);
    return `${s.width}x${s.height}`;
};
// A grey scene with one red ball on the right: the obvious main subject.
const scene = async (name, w, h, x) => {
    const file = path.join(dir, name);
    await runFfmpeg(['-f', 'lavfi', '-i', `color=c=0x707070:s=${w}x${h}:d=1`, '-vf',
        `geq=r='if(lt(hypot(X-${x},Y-${h / 2}),${h / 5}),230,112)':g='if(lt(hypot(X-${x},Y-${h / 2}),${h / 5}),30,112)':b='if(lt(hypot(X-${x},Y-${h / 2}),${h / 5}),30,112)'`,
        '-frames:v', '1', file]);
    return file;
};

test('text renders as a transparent layer of the requested size, with emoji', async t => {
    if (unavailable) return t.skip(unavailable);
    const sticker = await renderText(path.join(dir, 'text.png'), { size: '512x512', middle: '-cuando llega el lunes 😭' });
    assert.equal(await size(sticker), '512x512');
    const frame = await scene('frame.png', 640, 360, 500);
    const caption = await renderText(path.join(dir, 'caption.png'), { like: frame, top: 'ARRIBA', bottom: 'ABAJO 😂' });
    assert.equal(await size(caption), '640x360');
});

test('without faces, 1:1 centres on the main subject', async t => {
    if (unavailable) return t.skip(unavailable);
    const frame = await scene('focus.png', 640, 360, 520);
    const focus = await findFocus([frame]);
    assert.equal(focus.side, 360);
    assert.equal(focus.why, 'objeto principal');
    assert.ok(focus.x > 200, `square starts at x=${focus.x}, it should move right towards the ball`);
});

test('the background is removed around the main subject', async t => {
    if (unavailable) return t.skip(unavailable);
    const photo = await scene('photo.png', 600, 400, 300);
    const cut = await removeBackground(photo, path.join(dir, 'cut.png'));
    const [w, h] = (await size(cut)).split('x').map(Number);
    assert.ok(w < 400 && h < 300, `cut-out ${w}x${h} should be close to the ball, not the whole photo`);
});

test('/texto, a caption and sinfondo all end in a sticker sent to the group', async t => {
    if (unavailable) return t.skip(unavailable);
    const sent = [];
    const photo = await scene('send.png', 600, 400, 300);
    const ctx = { sock: { sendMessage: async (jid, content) => sent.push(content) }, config, download: async () => fs.createReadStream(photo) };
    const message = { key: { remoteJid: '123@g.us' } };
    await handleMedia(ctx, message, { kind: 'text', text: 'hola 😄' });
    await handleMedia(ctx, message, { kind: 'plain', media: { type: 'image', payload: {} }, caption: { top: 'ARRIBA', bottom: 'ABAJO' } });
    await handleMedia(ctx, message, { kind: 'plain', media: { type: 'image', payload: {} }, noBackground: true });
    await handleMedia(ctx, message, { kind: 'plain', media: { type: 'image', payload: {} }, square: true });
    assert.equal(sent.length, 4);
    for (const content of sent) assert.equal(content.sticker.toString('ascii', 8, 12), 'WEBP');
});
