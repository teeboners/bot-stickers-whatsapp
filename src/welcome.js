'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { log } = require('./logger');

const PIN_SECONDS = 30 * 24 * 3600; // longest pin WhatsApp allows
const RENEW_MS = (PIN_SECONDS - 2 * 24 * 3600) * 1000; // renew two days before it expires

function guideText(config) {
    return '🤖 *BOT DE STICKERS — CÓMO USARLO*\n' +
        'Envía una foto o video con el comando como pie, o responde a uno con el comando.\n\n' +
        `${config.command} — video → sticker *con sonido* 🔊\n` +
        '/s — foto o video → sticker normal\n' +
        '/animado — video → sticker animado sin sonido\n' +
        '/audio — video → nota de voz\n' +
        '/texto hola — sticker de solo texto\n' +
        '/menu · /reglas — ayuda y normas\n\n' +
        '✨ *Extras* (agrégalos al comando):\n' +
        '1:1 → cuadrado, centrado en las caras o en lo importante\n' +
        'sinfondo → quita el fondo de una foto (/s sinfondo)\n' +
        'texto: arriba | abajo → escribe sobre el sticker\n' +
        `0:05-0:12 → usa solo ese tramo del video\n\n` +
        `▶️ *Desde YouTube o TikTok* (máx. ${config.maxSeconds} s):\n` +
        `${config.command} (enlace) → video completo si dura ${config.maxSeconds} s o menos\n` +
        `${config.command} (enlace) 1:23 → ${config.maxSeconds} s desde 1:23\n` +
        `${config.command} (enlace) 1:23-1:30 → solo ese tramo\n\n` +
        `⏱️ Videos de hasta ${config.maxInputSeconds} s y ${config.maxInputBytes / 1024 / 1024} MB; se usan los primeros ${config.maxSeconds} s.\n` +
        `⏳ Espera ${config.cooldownMs / 1000} s entre comandos; se procesan por turnos.\n\n` +
        '🎯 Este grupo es solo para crear y compartir stickers.\n' +
        '📵 Prohibidas las llamadas y videollamadas: quien llame es expulsado.\n' +
        '🚫 Prohibido el spam: mensajes repetidos, cadenas o comandos en ráfaga.\n' +
        `🚫 Enlaces (salvo YouTube o TikTok con un comando) y videos de más de ${config.maxInputSeconds} s se borran automáticamente.\n` +
        '🤝 Respeto: sin acoso, datos privados ni contenido íntimo.';
}

function welcomeText(jids, config) {
    return `👋 Bienvenid@${jids.length > 1 ? 's' : ''} ${jids.map(jid => '@' + jid.split('@')[0]).join(' ')}\n` +
        `Manda un video con ${config.command} y te lo devuelvo como sticker con sonido 🔊\n` +
        '📌 Todo lo demás está en la guía fijada o con /menu. Sin enlaces, spam ni llamadas.';
}

const QUIET_MS = 60_000; // greet once nobody else has joined for a minute
const MIN_GAP_MS = 5 * 60_000; // at most one welcome every 5 minutes per group
const MAX_WAIT_MS = 10 * 60_000; // during a long wave, nobody waits more than 10 minutes

/**
 * Greets new members without flooding the group: calm joins get their own welcome a minute later;
 * a wave of joins becomes one welcome that mentions everyone, sent when the wave calms down (or after
 * 10 minutes if it does not). Who is waiting is kept on disk, so a restart does not lose them.
 */
function createWelcomer(config, getSocket, { now = Date.now, setTimer = (fn, ms) => setTimeout(fn, ms).unref(),
    clearTimer = clearTimeout } = {}) {
    const file = path.join(config.sessionDir, 'welcome-pending.json');
    const timers = new Map();
    let groups = {};
    try { groups = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* nobody waiting yet */ }
    for (const [group, entry] of Object.entries(groups)) {
        // Older versions kept a plain list per group.
        if (Array.isArray(entry)) groups[group] = { jids: entry, firstAt: now(), lastJoinAt: now(), lastSentAt: 0 };
    }
    const save = () => fs.writeFileSync(file, JSON.stringify(groups), { mode: 0o600 });

    function flush(group) {
        timers.delete(group);
        const entry = groups[group];
        const mentions = entry.jids;
        Object.assign(entry, { jids: [], firstAt: 0, lastSentAt: now() });
        save();
        return Promise.resolve().then(() => getSocket().sendMessage(group, { text: welcomeText(mentions, config), mentions }))
            .then(() => log('OUT', `Bienvenida enviada a ${mentions.length} miembro(s).`))
            .catch(() => log('ERR', 'No pude enviar la bienvenida.'));
    }
    function schedule(group) {
        const { firstAt, lastJoinAt, lastSentAt } = groups[group];
        const at = Math.min(Math.max(lastJoinAt + QUIET_MS, lastSentAt + MIN_GAP_MS), firstAt + MAX_WAIT_MS);
        clearTimer(timers.get(group));
        timers.set(group, setTimer(() => flush(group), Math.max(0, at - now())));
    }
    for (const [group, entry] of Object.entries(groups)) if (entry.jids.length) schedule(group);

    return (group, participants) => {
        const entry = groups[group] ||= { jids: [], firstAt: 0, lastJoinAt: 0, lastSentAt: 0 };
        const jids = new Set(entry.jids);
        for (const p of participants) jids.add(typeof p === 'string' ? p : p.id);
        Object.assign(entry, { jids: [...jids], firstAt: entry.firstAt || now(), lastJoinAt: now() });
        save();
        schedule(group);
    };
}

/** Publishes the guide once per group and keeps it pinned, renewing the 30-day pin before it expires. */
async function ensureGuidePinned(sock, config, now = Date.now()) {
    const file = path.join(config.sessionDir, 'guide-pin.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first run */ }
    const text = guideText(config);
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 16);
    const save = () => fs.writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
    for (const group of config.allowedGroups) {
        let entry = saved[group];
        if (entry?.hash === hash && entry.pinnedAt && now - entry.pinnedAt < RENEW_MS) continue;
        if (entry?.hash !== hash) {
            if (entry) await sock.sendMessage(group, { pin: entry.key, type: 2 }).catch(() => {});
            // Saved before pinning so a failed pin is retried on the same message instead of posting the guide again.
            entry = saved[group] = { key: (await sock.sendMessage(group, { text })).key, hash, pinnedAt: 0 };
            save();
        }
        await sock.sendMessage(group, { pin: entry.key, type: 1, time: PIN_SECONDS });
        entry.pinnedAt = now;
        save();
        log('OUT', 'Guía del grupo fijada por 30 días.');
    }
}

module.exports = { PIN_SECONDS, RENEW_MS, QUIET_MS, MIN_GAP_MS, MAX_WAIT_MS, guideText, welcomeText, createWelcomer, ensureGuidePinned };
