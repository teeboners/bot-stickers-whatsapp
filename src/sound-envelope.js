'use strict';
// Adapted from Gabriel Fonseca Silva's sound-sticker.ts (MIT).
// See LICENSE.sound-sticker and THIRD_PARTY_NOTICES.md.
const { createCipheriv, createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { proto, getMediaKeys } = require('@whiskeysockets/baileys');

const SOUND_CONTENT = Symbol.for('stickers-con-sonido.envelope');
const PATCHED = Symbol.for('stickers-con-sonido.envelope-encoder');
const SOUND_FIELD = 134;

function varint(value) {
    const result = [];
    do {
        const remaining = Math.floor(value / 128);
        result.push(value % 128 + (remaining ? 128 : 0));
        value = remaining;
    } while (value);
    return Buffer.from(result);
}
function bytesField(field, bytes) {
    return Buffer.concat([varint(field * 8 + 2), varint(bytes.length), Buffer.from(bytes)]);
}
function buildEnvelope(sticker, audio) {
    const stickerWithAudio = Buffer.concat([
        proto.Message.StickerMessage.encode(sticker).finish(),
        bytesField(26, proto.Message.AudioMessage.encode(audio).finish())
    ]);
    return bytesField(1, bytesField(26, stickerWithAudio));
}
function installEnvelopeEncoder() {
    const original = proto.Message.encode;
    if (original[PATCHED]) return;
    const encode = function(message, writer) {
        const envelope = message?.[SOUND_CONTENT];
        if (!envelope) return original.call(this, message, writer);
        // Keep stickerMessage on the object for Baileys' media classification,
        // but serialize only the sound-sticker envelope on the wire.
        const rest = { ...message };
        delete rest.stickerMessage;
        delete rest[SOUND_CONTENT];
        return original.call(this, rest, writer).uint32(SOUND_FIELD * 8 + 2).bytes(envelope);
    };
    encode[PATCHED] = true;
    proto.Message.encode = encode;
}

async function createStreamingSidecar(audioBytes, mediaKey, expectedEncryptedHash) {
    const { iv, cipherKey, macKey } = await getMediaKeys(Buffer.from(mediaKey), 'audio');
    const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
    const encrypted = Buffer.concat([cipher.update(audioBytes), cipher.final()]);
    const mac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, 10);
    const actualHash = createHash('sha256').update(encrypted).update(mac).digest();
    const expected = Buffer.from(expectedEncryptedHash);
    if (expected.length !== actualHash.length || !timingSafeEqual(actualHash, expected)) {
        throw new Error('El audio cifrado no coincide con el archivo subido.');
    }
    const blocks = [];
    for (let offset = 0; offset < encrypted.length; offset += 65536) {
        const previous = offset ? encrypted.subarray(offset - 16, offset) : iv;
        blocks.push(createHmac('sha256', macKey).update(previous)
            .update(encrypted.subarray(offset, offset + 65536)).digest().subarray(0, 10));
    }
    return Buffer.concat(blocks);
}
module.exports = { SOUND_CONTENT, SOUND_FIELD, bytesField, buildEnvelope, installEnvelopeEncoder, createStreamingSidecar };
