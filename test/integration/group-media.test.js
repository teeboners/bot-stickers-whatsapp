'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { proto, encodeWAMessage, unpadRandomMax16 } = require('@whiskeysockets/baileys');
const { loadConfig } = require('../../src/config');
const { handleMedia, prepareInput } = require('../../src/group-handlers');
const { assertFfmpegReady, runFfmpeg, runFfprobeJson } = require('../../src/media/ffmpeg');
const { installStickerAudioPatch } = require('../../src/sticker-audio-patch');
const { embeddedAudioSize } = require('../../src/whatsapp/send');
const { parseRawFields, findBytesField } = require('../../src/protobuf');
const config = loadConfig({ ALLOWED_GROUPS: '123@g.us', AUDIO_LEAD_MS: '0' });
let dir, unavailable;
test.before(async () => {
    try { await assertFfmpegReady(); } catch (error) { unavailable = error.message; return; }
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-group-it-'));
    await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=320x240:r=15:d=2',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-c:a', 'aac', '-shortest', path.join(dir, 'video.mp4')]);
    await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=1', '-frames:v', '1', path.join(dir, 'image.png')]);
    installStickerAudioPatch(proto);
});
test.after(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

for (const kind of ['plain', 'animated', 'audio', 'sound']) {
    test(`group handler converts ${kind} with local media and simulated network`, async t => {
        if (unavailable) return t.skip(unavailable);
        const image = kind === 'plain';
        const source = path.join(dir, image ? 'image.png' : 'video.mp4');
        const sent = [], relayed = [];
        const sock = { user: { id: '1@s.whatsapp.net' },
            sendMessage: async (jid, content, options) => sent.push({ jid, content, options }),
            waUploadToServer: async () => ({ mediaUrl: 'https://mmg.whatsapp.net/test', directPath: '/test' }),
            relayMessage: async (jid, content) => {
                const wire = encodeWAMessage({ ...content });
                relayed.push(Buffer.from(unpadRandomMax16(wire)));
            } };
        const message = { key: { remoteJid: '123@g.us', id: 'request', participant: '2@s.whatsapp.net', fromMe: false },
            message: { conversation: '/sv' } };
        await handleMedia({ sock, config, download: async () => fs.createReadStream(source) }, message,
            { kind, media: { type: image ? 'image' : 'video', payload: {} } });
        if (kind === 'sound') {
            assert.equal(relayed.length, 1);
            assert.ok(embeddedAudioSize(relayed[0]) > 0, 'audio must survive encoding the full message');
            assert.ok(findBytesField(parseRawFields(relayed[0]), 134), 'clients need the sound-sticker wrapper');
        } else {
            assert.equal(sent.length, 1);
            assert.equal(sent[0].jid, '123@g.us');
            assert.equal(sent[0].options.quoted, message);
            if (kind === 'audio') {
                assert.equal(sent[0].content.ptt, true);
                assert.ok(sent[0].content.audio.length > 0);
            } else {
                const webp = sent[0].content.sticker;
                assert.equal(webp.toString('ascii', 8, 12), 'WEBP');
                assert.ok(webp.length <= (image ? 100 : 500) * 1024);
                if (image) {
                    const file = path.join(dir, 'static.webp');
                    fs.writeFileSync(file, webp);
                    const probed = await runFfprobeJson(['-show_entries', 'stream=width,height', file]);
                    assert.equal(probed.streams[0].width, 512);
                    assert.equal(probed.streams[0].height, 512);
                }
            }
        }
    });
}

test('real duration over 60 seconds is rejected even when the incoming metadata claims a short clip', async t => {
    if (unavailable) return t.skip(unavailable);
    const file = path.join(dir, 'too-long.mp4');
    await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=black:s=32x32:r=1:d=61', '-c:v', 'libx264', file]);
    let sent = false;
    const sock = { sendMessage: async () => { sent = true; } };
    await assert.rejects(handleMedia({ sock, config, download: async () => fs.createReadStream(file) },
        { key: { remoteJid: '123@g.us' } },
        { kind: 'plain', media: { type: 'video', payload: { seconds: 1 } } }), error => error.code === 'VIDEO_TOO_LONG');
    assert.equal(sent, false);
});

test('a time range on an uploaded video converts only that part', async t => {
    if (unavailable) return t.skip(unavailable);
    const file = path.join(dir, 'twelve.mp4');
    await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=green:s=320x240:r=15:d=12', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=12',
        '-c:v', 'libx264', '-c:a', 'aac', '-shortest', file]);
    const sent = [];
    const ctx = { sock: { sendMessage: async (jid, content) => sent.push(content) }, config,
        download: async () => fs.createReadStream(file) };
    const message = { key: { remoteJid: '123@g.us' } };
    await handleMedia(ctx, message, { kind: 'audio', media: { type: 'video', payload: {} }, range: { start: 5, end: 8 } });
    const voice = path.join(dir, 'range.ogg');
    fs.writeFileSync(voice, sent[0].audio);
    const seconds = Number((await runFfprobeJson(['-show_entries', 'format=duration', voice])).format.duration);
    assert.ok(Math.abs(seconds - 3) < 0.2, `expected about 3 s, got ${seconds}`);
    await assert.rejects(handleMedia(ctx, message, { kind: 'audio', media: { type: 'video', payload: {} }, range: { start: 30, end: 40 } }),
        /El video dura 12 s/);
});

test('1:1 crops the centre of a video or photo into a square before converting', async t => {
    if (unavailable) return t.skip(unavailable);
    const size = async file => {
        const { streams: [s] } = await runFfprobeJson(['-select_streams', 'v:0', '-show_entries', 'stream=width,height', file]);
        return `${s.width}x${s.height}`;
    };
    const work = fs.mkdtempSync(path.join(dir, 'square-'));
    assert.equal(await size(await prepareInput(path.join(dir, 'video.mp4'), work, { square: true })), '240x240');
    const photo = path.join(dir, 'wide.png');
    await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=blue:s=301x161:d=1', '-frames:v', '1', photo]);
    assert.equal(await size(await prepareInput(photo, work, { square: true, image: true })), '160x160');
    const sent = [];
    await handleMedia({ sock: { sendMessage: async (jid, content) => sent.push(content) }, config,
        download: async () => fs.createReadStream(path.join(dir, 'video.mp4')) },
    { key: { remoteJid: '123@g.us' } }, { kind: 'animated', media: { type: 'video', payload: {} }, square: true });
    assert.equal(sent[0].sticker.toString('ascii', 8, 12), 'WEBP');
});
