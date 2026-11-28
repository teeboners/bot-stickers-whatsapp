'use strict';

/**
 * Uploading and sending a sticker with sound.
 *
 * Steps:
 *   1. Upload the Ogg/Opus file as an audio message to WhatsApp's media servers.
 *   2. Upload the WebP file as an animated sticker.
 *   3. Build an `AudioMessage` that points at the uploaded audio and register it
 *      with the encoder patch (see `sticker-audio-patch.js`).
 *   4. Build the sticker message (optionally quoting the request) and relay it.
 */

const fs = require('node:fs');
const { prepareWAMessageMedia, generateWAMessageFromContent, proto } = require('@whiskeysockets/baileys');
const { log } = require('../logger');
const { runStep } = require('../retry');
const { computeWaveform } = require('../media/audio');
const { STICKER_SIZE } = require('../media/sticker');
const { parseRawFields, findBytesField, describeRawFields } = require('../protobuf');
const { STICKER_AUDIO_FIELD } = require('../sticker-audio-patch');
const { SOUND_CONTENT, SOUND_FIELD, buildEnvelope, installEnvelopeEncoder, createStreamingSidecar } = require('../sound-envelope');

const AUDIO_MIMETYPE = 'audio/ogg; codecs=opus';
/** Field number of `stickerMessage` inside `Message`. */
const MESSAGE_STICKER_FIELD = 26;

/**
 * Checks that an encoded `Message` really carries the audio inside its sticker.
 *
 * @param {Buffer} encodedMessage
 * @returns {number | null} Size of the embedded audio message, or `null` if missing.
 */
function embeddedAudioSize(encodedMessage) {
    let fields = parseRawFields(encodedMessage);
    const wrapped = findBytesField(fields, SOUND_FIELD);
    if (wrapped) {
        const inner = findBytesField(parseRawFields(wrapped.payload), 1);
        if (!inner) return null;
        fields = parseRawFields(inner.payload);
    }
    const sticker = findBytesField(fields, MESSAGE_STICKER_FIELD);
    if (!sticker) return null;
    const audio = findBytesField(parseRawFields(/** @type {Buffer} */ (sticker.payload)), STICKER_AUDIO_FIELD);
    return audio ? /** @type {number} */ (audio.length) : null;
}

/**
 * The JID we speak as. In `@lid` chats our own LID must be used, otherwise the
 * quoted participant ends up empty and clients do not show what we replied to.
 *
 * @param {any} sock
 * @param {string} chatJid
 */
function ownJidFor(sock, chatJid) {
    const me = sock.user || {};
    return chatJid.endsWith('@lid') && me.lid ? me.lid : me.id;
}

/**
 * @typedef {object} UploadedMedia
 * @property {any} audio Uploaded `audioMessage` fields (url, keys, hashes).
 * @property {any} sticker Uploaded `stickerMessage` fields.
 */

/**
 * Uploads both files and sends the sticker with sound to `chatJid`.
 *
 * @param {any} sock Baileys socket.
 * @param {string} chatJid Destination chat.
 * @param {object} params
 * @param {string} params.webpPath
 * @param {string} params.oggPath
 * @param {number} params.seconds Audio length shown by clients (whole seconds, >= 1).
 * @param {any} [params.quoted] Message to reply to.
 * @param {boolean} [params.debug] Print the raw outgoing message.
 * @returns {Promise<UploadedMedia>}
 */
async function sendSoundSticker(sock, chatJid, { webpPath, oggPath, seconds, quoted, debug = false }) {
    const uploadOptions = { upload: sock.waUploadToServer };

    const uploadedAudio = await runStep('upload audio', () => prepareWAMessageMedia(
        { audio: fs.readFileSync(oggPath), mimetype: AUDIO_MIMETYPE, seconds }, uploadOptions), { retries: 2 });
    const waveform = await runStep('waveform', () => computeWaveform(oggPath));
    const uploadedSticker = await runStep('upload sticker', () => prepareWAMessageMedia(
        { sticker: fs.readFileSync(webpPath), isAnimated: true }, uploadOptions), { retries: 2 });

    const audio = uploadedAudio.audioMessage;
    const streamingSidecar = await createStreamingSidecar(fs.readFileSync(oggPath), audio.mediaKey, audio.fileEncSha256);
    const sound = proto.Message.AudioMessage.create({
        url: audio.url,
        mimetype: AUDIO_MIMETYPE,
        fileSha256: audio.fileSha256,
        fileLength: audio.fileLength,
        seconds,
        ptt: false,
        mediaKey: audio.mediaKey,
        fileEncSha256: audio.fileEncSha256,
        directPath: audio.directPath,
        mediaKeyTimestamp: audio.mediaKeyTimestamp || Math.floor(Date.now() / 1000),
        waveform,
        streamingSidecar
    });

    const sticker = uploadedSticker.stickerMessage;
    sticker.isAnimated = true;
    sticker.width = STICKER_SIZE;
    sticker.height = STICKER_SIZE;

    installEnvelopeEncoder();
    {
        const message = generateWAMessageFromContent(chatJid, { stickerMessage: sticker },
            { quoted, userJid: ownJidFor(sock, chatJid) });
        message.message[SOUND_CONTENT] = buildEnvelope(message.message.stickerMessage, sound);

        const context = message.message.stickerMessage && message.message.stickerMessage.contextInfo;
        if (context && context.stanzaId) {
            log('REPLY', `replying to ${context.stanzaId} | participant=${context.participant || '(EMPTY)'}`);
        }

        const encoded = Buffer.from(proto.Message.encode(message.message).finish());
        if (debug) console.log(`[RAW-OUT] outgoing message:\n${describeRawFields(encoded)}`);
        const audioSize = embeddedAudioSize(encoded);
        if (audioSize === null) throw new Error('No se pudo incorporar el audio al sticker.');
        if (!findBytesField(parseRawFields(encoded), SOUND_FIELD)) throw new Error('Falta el formato de sticker con sonido.');
        log('CHECK', `sound envelope 134, audio=${audioSize} bytes, sidecar=${streamingSidecar.length} bytes, ${seconds}s`);

        await runStep('send message', () => sock.relayMessage(chatJid, message.message, { messageId: message.key.id }));
    }
    return { audio, sticker };
}

module.exports = { sendSoundSticker, embeddedAudioSize, ownJidFor };
