'use strict';
const { parseVideoLink } = require('./video-links');
const { parseTimeRange } = require('./time-range');
const SQUARE = /(?:^|\s)1:1(?=[\s.,]|$)/g;
const CAPTION = /(?:^|\s)texto:/i;
const NO_BACKGROUND = /(?:^|\s)sinfondo(?=[\s.,]|$)/i;
function unwrap(content) {
    for (let i = 0; content && i < 4; i++) {
        const nested = content.ephemeralMessage?.message || content.documentWithCaptionMessage?.message;
        if (!nested) break;
        content = nested;
    }
    return content || {};
}
function mediaOf(content) {
    const body = unwrap(content);
    if (body.imageMessage) return { type: 'image', payload: body.imageMessage };
    if (body.videoMessage) return { type: 'video', payload: body.videoMessage };
    // Round video notes are video messages under another name; they download with the same keys.
    if (body.ptvMessage) return { type: 'video', payload: body.ptvMessage };
    return null;
}
function parseCommand(message, config) {
    if (!message?.message) return null;
    const body = unwrap(message.message);
    const direct = mediaOf(body);
    const raw = (direct?.payload.caption || body.documentMessage?.caption || body.conversation ||
        body.extendedTextMessage?.text || '').trim();
    const text = raw.toLowerCase();
    const kinds = { '/s': 'plain', '/sticker': 'plain', '/animado': 'animated',
        '/audio': 'audio', '/menu': 'menu', '/ayuda': 'menu', '/comandos': 'menu',
        '/reglas': 'rules', '/id': 'id', '/texto': 'text', [config.command]: 'sound' };
    // "/sv porfa" or "/sv." still count: only the first word, without trailing punctuation, is the command.
    const first = text.split(/\s+/)[0];
    const name = first.replace(/[.,;:!?]+$/, '');
    const kind = kinds[name];
    if (!kind) return null;
    if (kind === 'text') return { kind, name, text: raw.slice(first.length).trim().slice(0, 200) };
    const context = body.extendedTextMessage?.contextInfo || direct?.payload.contextInfo;
    // "texto:" starts what is written on the sticker; nothing after it is read as an option or a time.
    const at = raw.search(CAPTION);
    const options = at < 0 ? raw : raw.slice(0, at);
    const written = at < 0 ? '' : raw.slice(at).replace(CAPTION, '').trim().slice(0, 200);
    const bar = written.indexOf('|');
    const caption = !written ? null : bar < 0 ? { top: '', bottom: written }
        : { top: written.slice(0, bar).trim(), bottom: written.slice(bar + 1).trim() };
    const noBackground = NO_BACKGROUND.test(options);
    // "1:1" asks for a square crop; it must not be read as the time 1:01.
    const times = options.replace(SQUARE, ' ');
    const square = times !== options;
    // An attached file wins over a YouTube or TikTok link, and the link wins over a quoted file.
    const link = direct ? null : parseVideoLink(times, config.maxSeconds);
    const quoted = link ? null : mediaOf(context?.quotedMessage);
    // What kind of message was quoted (videoMessage, stickerMessage...), to explain a failure and for the log.
    const quotedType = Object.keys(unwrap(context?.quotedMessage)).find(key => key !== 'messageContextInfo') || null;
    // "/sv 0:05-0:15" on an uploaded or quoted video keeps only that part.
    const range = link ? null : parseTimeRange(times, config.maxSeconds);
    return { kind, name, media: direct || quoted, link, range, square, caption, noBackground, isQuoted: !!quoted, quotedType };
}
const VIDEO_KINDS = new Set(['plain', 'animated', 'audio', 'sound']);
function isVideoCommand(message, config) {
    return VIDEO_KINDS.has(parseCommand(message, config)?.kind);
}
function isFresh(message, maxAgeSeconds, nowMs = Date.now()) {
    const age = nowMs / 1000 - Number(message?.messageTimestamp || 0);
    return Number.isFinite(age) && age >= -60 && age <= maxAgeSeconds;
}
/** Per-sender wait between commands. The first early command is told how long to wait; later ones are ignored quietly. */
function createCooldowns(ms) {
    const until = new Map();
    const warned = new Set();
    return (sender, now = Date.now()) => {
        for (const [key, end] of until) if (end <= now) { until.delete(key); warned.delete(key); }
        const end = until.get(sender);
        if (!end) { until.set(sender, now + ms); return { ok: true }; }
        if (warned.has(sender)) return { ok: false };
        warned.add(sender);
        return { ok: false, waitSeconds: Math.ceil((end - now) / 1000) };
    };
}
function createSeenSet(limit) {
    const ids = new Set();
    return { add(id) {
        if (!id || ids.has(id)) return false;
        ids.add(id);
        if (ids.size > limit) ids.delete(ids.values().next().value);
        return true;
    } };
}
function allowedMessage(message, config) {
    const chat = message?.key?.remoteJid || '';
    return chat.endsWith('@g.us') && config.allowedGroups.includes(chat);
}
// Baileys marks messages that arrived while the bot was reconnecting as 'append'; its own sent messages are 'append' too.
function acceptsUpsert(type, message) {
    return type === 'notify' || (type === 'append' && !message?.key?.fromMe);
}
const MENU = '*COMANDOS — STICKERS CON SONIDO*\n\n/s o /sticker — imagen → sticker; video → animación sin sonido\n/animado — video o GIF → sticker animado\n/sv — video → sticker con sonido\n/audio — video → nota de voz\n/menu, /ayuda o /comandos — lista de comandos\n/reglas — normas del grupo\n/texto hola — sticker de solo texto\n\nEscribe el comando como pie del archivo o respondiendo a una imagen/video. Para usar solo una parte del video: /sv 0:05-0:15 (o /sv 0:05 para empezar ahí). Para escuchar /sv, toca el icono de sonido del sticker.\n\n*Extras* (agrégalos al comando): 1:1 para que salga cuadrado, centrado en las caras o en lo importante; sinfondo para quitar el fondo de una foto (/s sinfondo); texto: arriba | abajo para escribir sobre el sticker.\n\n*Desde YouTube o TikTok:* /sv + enlace del video + minuto. Ejemplo: /sv (enlace) 1:23 empieza en 1:23; /sv (enlace) 1:23-1:30 usa ese tramo. Si el video es corto, basta con el enlace. El máximo está en /reglas.';
module.exports = { unwrap, mediaOf, parseCommand, isVideoCommand, isFresh, createCooldowns, createSeenSet, allowedMessage, acceptsUpsert, MENU };
