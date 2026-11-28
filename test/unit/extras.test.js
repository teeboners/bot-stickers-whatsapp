'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCommand } = require('../../src/commands');
const { handleMedia } = require('../../src/group-handlers');
const { loadConfig } = require('../../src/config');

const config = loadConfig({ ALLOWED_GROUPS: '123@g.us', MAX_SECONDS: '10' });
const cmd = (text, media = { videoMessage: { caption: text } }) => parseCommand({ message: media }, config);

test('"texto:" writes on the sticker: top | bottom, or all at the bottom; nothing after it is read as an option', () => {
    assert.deepEqual(cmd('/sv texto: YO VIENDO EL EXAMEN | QUE NO ESTUDIÉ 😭').caption, { top: 'YO VIENDO EL EXAMEN', bottom: 'QUE NO ESTUDIÉ 😭' });
    assert.deepEqual(cmd('/sv TEXTO: hola mundo').caption, { top: '', bottom: 'hola mundo' });
    assert.deepEqual(cmd('/sv texto: a | b | c').caption, { top: 'a', bottom: 'b | c' });
    const both = cmd('/sv 1:1 0:02-0:05 texto: a las 3:00 1:1 sinfondo');
    assert.deepEqual(both.range, { start: 2, end: 5 });
    assert.equal(both.square, true);
    assert.equal(both.noBackground, false, 'words after texto: are text, not options');
    assert.equal(both.caption.bottom, 'a las 3:00 1:1 sinfondo');
    assert.equal(cmd('/sv texto:').caption, null);
    assert.equal(cmd('/sv porfa').caption, null, 'extra words without texto: are not written');
});

test('"sinfondo" is an option for photos; /texto makes a text-only sticker', () => {
    assert.equal(cmd('/s sinfondo', { imageMessage: { caption: '/s sinfondo' } }).noBackground, true);
    assert.equal(cmd('/s SinFondo.', { imageMessage: { caption: '/s SinFondo.' } }).noBackground, true);
    assert.equal(cmd('/s', { imageMessage: { caption: '/s' } }).noBackground, false);
    assert.deepEqual(parseCommand({ message: { conversation: '/texto cuando llega el lunes 😭' } }, config),
        { kind: 'text', name: '/texto', text: 'cuando llega el lunes 😭' });
    assert.equal(parseCommand({ message: { conversation: '/TEXTO: hola' } }, config).text, 'hola');
    assert.equal(parseCommand({ message: { conversation: '/texto' } }, config).text, '');
});

test('helpful answers instead of silence for /texto without text and sinfondo on a video', async () => {
    const ctx = { sock: {}, config, download: async () => assert.fail('nothing to download') };
    const message = { key: { remoteJid: '123@g.us' } };
    await assert.rejects(handleMedia(ctx, message, { kind: 'text', text: '' }), /^Error: Escribe el texto después de \/texto/);
    await assert.rejects(handleMedia(ctx, message, { kind: 'plain', media: { type: 'video', payload: {} }, noBackground: true }),
        /El fondo solo se puede quitar en fotos/);
});

test('quoting a round video note works; quoting the sticker or a view-once explains what to quote instead', async () => {
    const reply = quotedMessage => parseCommand({ message: { extendedTextMessage: { text: '/sv 1:1', contextInfo: { quotedMessage } } } }, config);
    const note = reply({ ptvMessage: { seconds: 5 } });
    assert.equal(note.media.type, 'video');
    assert.equal(note.quotedType, 'ptvMessage');
    assert.equal(reply({ messageContextInfo: {}, videoMessage: {} }).quotedType, 'videoMessage');
    const ctx = { sock: {}, config, download: async () => assert.fail('nothing to download') };
    const message = { key: { remoteJid: '123@g.us' } };
    await assert.rejects(handleMedia(ctx, message, reply({ stickerMessage: {} })), /Responde al video o foto original, no al sticker/);
    await assert.rejects(handleMedia(ctx, message, reply({ viewOnceMessageV2: { message: { videoMessage: {} } } })), /ver una vez/);
    await assert.rejects(handleMedia(ctx, message, reply({ conversation: 'hola' })), /Adjunta una foto o video/);
});
