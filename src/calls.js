'use strict';
const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const { createSeenSet } = require('./commands');
const { log } = require('./logger');

/** The group member behind any of the caller's ids (LID or phone number, with or without device suffix). */
function findMember(participants, ids) {
    const wanted = new Set(ids.filter(Boolean).map(jidNormalizedUser));
    return participants.find(p => [p.id, p.lid, p.phoneNumber].filter(Boolean).some(jid => wanted.has(jidNormalizedUser(jid))));
}

/** Calls are banned in the group: whoever starts one is removed, unless they are an admin. */
function createCallGuard(config, getSocket, now = () => Date.now()) {
    const seen = createSeenSet(500);
    return async call => {
        if (call.status !== 'offer' || !call.isGroup || !config.allowedGroups.includes(call.groupJid)) return;
        if (now() - new Date(call.date).getTime() > 120_000 || !seen.add(call.id)) return;
        const sock = getSocket();
        await sock.rejectCall(call.id, call.from).catch(() => {});
        const { participants = [] } = await sock.groupMetadata(call.groupJid);
        const member = findMember(participants, [call.from, call.callerPn]);
        if (!member || member.admin) return;
        await sock.groupParticipantsUpdate(call.groupJid, [member.id], 'remove');
        await sock.sendMessage(call.groupJid, {
            text: `📵 @${member.id.split('@')[0]} fue expulsado por hacer una llamada. Las llamadas no están permitidas.`,
            mentions: [member.id]
        });
        log('MOD', `Expulsado por iniciar una ${call.isVideo ? 'videollamada' : 'llamada'} en el grupo.`);
    };
}

module.exports = { findMember, createCallGuard };
