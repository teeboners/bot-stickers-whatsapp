'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { proto, encodeWAMessage, unpadRandomMax16, prepareWAMessageMedia } = require('@whiskeysockets/baileys');
const { SOUND_CONTENT, buildEnvelope, installEnvelopeEncoder, createStreamingSidecar } = require('../../src/sound-envelope');
const { parseRawFields, findBytesField } = require('../../src/protobuf');
const { embeddedAudioSize } = require('../../src/whatsapp/send');
installEnvelopeEncoder();
const sticker = { fileSha256: Buffer.alloc(32, 9), isAnimated: true, width: 512, height: 512 };
const audio = { mimetype: 'audio/ogg; codecs=opus', seconds: 3, streamingSidecar: Buffer.alloc(10, 4) };
const marked = () => ({ stickerMessage: sticker, [SOUND_CONTENT]: buildEnvelope(sticker, audio) });

test('sound stickers have envelope 134 and embedded audio, without a competing plain sticker', () => {
    const bytes = Buffer.from(proto.Message.encode(marked()).finish());
    const fields = parseRawFields(bytes);
    assert.ok(findBytesField(fields, 134));
    assert.equal(findBytesField(fields, 26), undefined);
    assert.ok(embeddedAudioSize(bytes) > 0);
    const wrapper = findBytesField(fields, 134).payload;
    const inner = findBytesField(parseRawFields(wrapper), 1).payload;
    const rawSticker = findBytesField(parseRawFields(inner), 26).payload;
    const rawAudio = findBytesField(parseRawFields(rawSticker), 26).payload;
    const decoded = proto.Message.AudioMessage.decode(rawAudio);
    assert.deepEqual(Buffer.from(decoded.streamingSidecar), audio.streamingSidecar);
});

test('envelope survives Baileys group encoding, object spreads and own-device copies', () => {
    const content = { ...marked() };
    const wire = Buffer.from(unpadRandomMax16(encodeWAMessage(content)));
    assert.ok(embeddedAudioSize(wire) > 0);
    const dsm = { deviceSentMessage: { destinationJid: '123@g.us', message: { ...content } } };
    const encoded = Buffer.from(unpadRandomMax16(encodeWAMessage(dsm)));
    const deviceCopy = findBytesField(parseRawFields(encoded), 31).payload;
    const inner = findBytesField(parseRawFields(deviceCopy), 2).payload;
    assert.ok(embeddedAudioSize(inner) > 0);
});

test('normal stickers remain unchanged and encoder installation is idempotent', () => {
    const plain = { stickerMessage: sticker };
    const before = Buffer.from(proto.Message.encode(plain).finish());
    installEnvelopeEncoder();
    assert.deepEqual(Buffer.from(proto.Message.encode(plain).finish()), before);
    assert.equal(findBytesField(parseRawFields(before), 134), undefined);
    assert.equal(parseRawFields(Buffer.from(proto.Message.encode(marked()).finish())).filter(f => f.field === 134).length, 1);
});

test('streaming sidecar matches media encrypted by Baileys and rejects mismatched audio', async () => {
    const bytes = Buffer.alloc(140000, 42);
    const prepared = await prepareWAMessageMedia({ audio: bytes, seconds: 3, mimetype: 'audio/ogg; codecs=opus' },
        { upload: async () => ({ mediaUrl: 'https://mmg.whatsapp.net/test', directPath: '/test' }) });
    const uploaded = prepared.audioMessage;
    const sidecar = await createStreamingSidecar(bytes, uploaded.mediaKey, uploaded.fileEncSha256);
    assert.equal(sidecar.length, 30, 'three encrypted chunks need three authentication tags');
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    await assert.rejects(createStreamingSidecar(changed, uploaded.mediaKey, uploaded.fileEncSha256), /no coincide/);
});
