'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { parseCommand, allowedMessage, isFresh, createCooldowns } = require('../../src/commands');
const { loadConfig } = require('../../src/config');
const { writeLimited, handleMedia } = require('../../src/group-handlers');
const config = loadConfig({ ALLOWED_GROUPS: '123@g.us' });

test('caption and quoted-image/video commands select the right media', () => {
    const quoted = { videoMessage: { seconds: 3, url: 'https://example.invalid/video' } };
    const command = parseCommand({ message: { extendedTextMessage: { text: ' /SV ', contextInfo: { quotedMessage: quoted } } } }, config);
    assert.equal(command.kind, 'sound');
    assert.equal(command.media.payload, quoted.videoMessage);
    const image = parseCommand({ message: { imageMessage: { caption: '/s' } } }, config);
    assert.equal(image.kind, 'plain');
    assert.equal(image.media.type, 'image');
    assert.equal(parseCommand({ message: { conversation: '/menu' } }, config).kind, 'menu');
    assert.equal(parseCommand({ message: { conversation: '/sv extra' } }, config).kind, 'sound');
    assert.equal(parseCommand({ message: { videoMessage: { caption: '/SV.' } } }, config).kind, 'sound');
    assert.equal(parseCommand({ message: { conversation: '/svv' } }, config), null);
    const asDocument = parseCommand({ message: { documentMessage: { caption: '/sv', mimetype: 'video/mp4' } } }, config);
    assert.equal(asDocument.kind, 'sound');
    assert.equal(asDocument.media, null, 'answered with "attach a photo or video", not ignored');
});

test('an early command is told to wait once; further ones are ignored until the wait ends', () => {
    const check = createCooldowns(10_000);
    assert.deepEqual(check('a', 0), { ok: true });
    assert.deepEqual(check('a', 3_000), { ok: false, waitSeconds: 7 });
    assert.deepEqual(check('a', 4_000), { ok: false });
    assert.deepEqual(check('b', 4_000), { ok: true });
    assert.deepEqual(check('a', 10_000), { ok: true });
    assert.deepEqual(check('a', 12_000), { ok: false, waitSeconds: 8 });
});

test('view-once content is ignored and ephemeral normal videos work', () => {
    const video = { videoMessage: { caption: '/sv' } };
    assert.equal(parseCommand({ message: { viewOnceMessage: { message: video } } }, config), null);
    assert.equal(parseCommand({ message: { ephemeralMessage: { message: video } } }, config).kind, 'sound');
});

test('only configured groups accept commands, including the owner and excluding private chats', () => {
    const msg = (remoteJid, fromMe = false) => ({ key: { remoteJid, fromMe } });
    assert.equal(allowedMessage(msg('123@g.us'), config), true);
    assert.equal(allowedMessage(msg('123@g.us', true), config), true);
    assert.equal(allowedMessage(msg('other@g.us'), config), false);
    assert.equal(allowedMessage(msg('123@s.whatsapp.net'), config), false);
    assert.equal(allowedMessage(msg('123@g.us'), loadConfig({})), false);
});

test('future and replayed messages are rejected', () => {
    const now = 1_000_000;
    assert.equal(isFresh({ messageTimestamp: now / 1000 + 120 }, 120, now), false);
    assert.equal(isFresh({ messageTimestamp: now / 1000 - 121 }, 120, now), false);
});

test('downloads enforce actual byte limit when declared size is absent', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker-limit-'));
    try {
        await assert.rejects(writeLimited(Readable.from([Buffer.alloc(4), Buffer.alloc(8)]), path.join(dir, 'large'), 10), /pesa más de/);
        await writeLimited(Readable.from([Buffer.alloc(4)]), path.join(dir, 'small'), 10);
        assert.equal(fs.statSync(path.join(dir, 'small')).size, 4);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('invalid media is rejected before downloading', async () => {
    let downloaded = false;
    const ctx = { sock: {}, config, download: async () => { downloaded = true; } };
    const message = { key: { remoteJid: '123@g.us' } };
    await assert.rejects(handleMedia(ctx, message, { kind: 'sound', media: null }), /Adjunta/);
    await assert.rejects(handleMedia(ctx, message, { kind: 'sound', media: { type: 'image', payload: {} } }), /video/);
    await assert.rejects(handleMedia(ctx, message, { kind: 'plain', media: { type: 'video', payload: { fileLength: 999999999 } } }), /pesa más de 20 MB/);
    await assert.rejects(handleMedia(ctx, message, { kind: 'sound', media: { type: 'video', payload: { seconds: 61 } } }),
        error => error.code === 'VIDEO_TOO_LONG');
    assert.equal(downloaded, false);
});

test('rules and command aliases are recognized; ordinary text is ignored', () => {
    for (const name of ['/menu', '/ayuda', '/comandos']) {
        assert.equal(parseCommand({ message: { conversation: name } }, config).kind, 'menu');
    }
    assert.equal(parseCommand({ message: { conversation: '/reglas' } }, config).kind, 'rules');
    assert.equal(parseCommand({ message: { conversation: 'hola bot, habla conmigo' } }, config), null);
});
