'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { domainToASCII } = require('node:url');
const { allowedMessage, mediaOf, isVideoCommand } = require('./commands');
const { withoutVideoLinks } = require('./video-links');
const { log } = require('./logger');
const tlds = new Set(fs.readFileSync(path.join(__dirname, 'tlds.txt'), 'utf8')
    .split(/\r?\n/).filter(s => s && !s.startsWith('#')).map(s => s.toLowerCase()));

function currentContent(content) {
    for (let i = 0; content && i < 6; i++) {
        const nested = content.ephemeralMessage?.message || content.documentWithCaptionMessage?.message ||
            content.editedMessage?.message || content.protocolMessage?.editedMessage ||
            content.viewOnceMessage?.message || content.viewOnceMessageV2?.message;
        if (!nested) break;
        content = nested;
    }
    return content || {};
}
function messageText(message) {
    const body = currentContent(message?.message);
    return [body.conversation, body.extendedTextMessage?.text, body.extendedTextMessage?.matchedText,
        body.imageMessage?.caption, body.videoMessage?.caption, body.documentMessage?.caption,
        body.pollCreationMessage?.name, ...(body.pollCreationMessage?.options || []).map(o => o.optionName)]
        .filter(s => typeof s === 'string').join('\n');
}
function containsLink(text) {
    const value = String(text || '').normalize('NFKC').replace(/[\u200B-\u200F\u2060-\u206F\uFEFF]/g, '')
        .replace(/[。｡]/g, '.');
    if (/(?:\b[a-z][a-z0-9+.-]{1,20}:\s*\/\s*\/|\bhxxps?\s*:\s*\/\s*\/|\bwww\s*\.|\bmailto:|\btg:)/i.test(value)) return true;
    const domains = value.matchAll(/(?<![\p{L}\p{N}_-])((?:[\p{L}\p{N}][\p{L}\p{N}-]{0,62}\.)+[\p{L}\p{N}-]{2,63})(?![\p{L}\p{N}_-])/giu);
    for (const match of domains) {
        const ascii = domainToASCII(match[1]);
        if (ascii && tlds.has(ascii.split('.').at(-1))) return true;
    }
    for (const match of value.matchAll(/\b(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?(?:[/?#][^\s]*)?/g)) {
        if (match[1].split('.').every(n => Number(n) <= 255)) return true;
    }
    return false;
}
function violationOf(message, config) {
    if (!allowedMessage(message, config)) return null;
    if (config.blockLinks) {
        // A YouTube or TikTok link is allowed only inside a video command such as "/sv <link> 1:23"; any other link still counts.
        const text = messageText(message);
        if (containsLink(isVideoCommand(message, config) ? withoutVideoLinks(text) : text)) return 'link';
    }
    const media = mediaOf(currentContent(message.message));
    if (media?.type === 'video' && Number(media.payload.seconds) > config.maxInputSeconds) return 'video';
    return null;
}
async function moderateMessage(sock, config, message, forcedViolation) {
    if (!allowedMessage(message, config)) return false;
    const violation = forcedViolation || violationOf(message, config);
    if (!violation) return false;
    const text = violation === 'link'
        ? '⚠️ Advertencia: en este grupo no se permiten enlaces. No los vuelvas a publicar. Consulta /reglas.'
        : `⚠️ Advertencia: solo se permiten videos de hasta ${config.maxInputSeconds} segundos. Recorta el video antes de enviarlo. Consulta /reglas.`;
    // Quote the original to address the member. Never repeat its URL in the warning.
    try { await sock.sendMessage(message.key.remoteJid, { text }, { quoted: message }); }
    catch { log('ERR', 'No pude enviar la advertencia de moderación.'); }
    try {
        await sock.sendMessage(message.key.remoteJid, { delete: message.key });
        log('MOD', `Infracción ${violation}: advertencia solicitada y borrado enviado.`);
    } catch (error) {
        log('ERR', `No pude borrar la infracción ${violation}: código ${error?.output?.statusCode || error?.code || error?.name || 'desconocido'}.`);
        try {
            await sock.sendMessage(message.key.remoteJid, {
                text: '⚠️ No pude eliminar el mensaje. Un administrador debe revisarlo y comprobar mis permisos para borrar mensajes.'
            }, { quoted: message });
        } catch { /* Keep a moderation error from stopping other messages. */ }
    }
    return true;
}
module.exports = { currentContent, messageText, containsLink, violationOf, moderateMessage };
