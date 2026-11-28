'use strict';
// Local maintenance only: run with the normal bot stopped to avoid two clients
// writing the same WhatsApp session. No administrative command is exposed in chat.
const { default: makeWASocket, useMultiFileAuthState, Browsers, jidNormalizedUser } = require('@whiskeysockets/baileys');
const pino = require('pino');
const { loadEnvFile, loadConfig } = require('./config');
const { announcement } = require('./rules');
const { silenceSignalSessionDumps } = require('./logger');

function summarizeGroup(metadata, own) {
    const identities = new Set([own?.id, own?.lid].filter(Boolean).map(jidNormalizedUser));
    const member = (metadata.participants || []).find(p => [p.id, p.lid, p.phoneNumber]
        .filter(Boolean).some(jid => identities.has(jidNormalizedUser(jid))));
    return { subject: metadata.subject, id: metadata.id, members: metadata.participants?.length || 0,
        selfAdmin: member?.admin === 'admin' || member?.admin === 'superadmin',
        selfFound: !!member, onlyAdminsCanSend: !!metadata.announce };
}

async function main() {
    loadEnvFile();
    silenceSignalSessionDumps();
    const config = loadConfig();
    const [action, group] = process.argv.slice(2);
    if (!['metadata', 'publish'].includes(action) || !config.allowedGroups.includes(group)) {
        throw new Error('Uso: node src/admin.js metadata|publish ID_GRUPO_PERMITIDO');
    }
    const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir);
    let saving = Promise.resolve();
    const sock = makeWASocket({ auth: state, browser: Browsers.macOS('Chrome'),
        logger: pino({ level: 'silent' }), syncFullHistory: false, markOnlineOnConnect: false });
    const timeout = setTimeout(() => { console.error('Tiempo de conexión agotado.'); process.exit(1); }, 35_000);
    let started = false;
    sock.ev.on('creds.update', () => { saving = saving.then(saveCreds); });
    sock.ev.on('connection.update', update => {
        if (update.connection !== 'open' || started) return;
        started = true;
        (async () => {
            const metadata = await sock.groupMetadata(group);
            const summary = summarizeGroup(metadata, sock.user);
            if (action === 'publish') {
                if (!summary.selfFound) throw new Error('No pude comprobar la membresía del bot.');
                const sent = await sock.sendMessage(group, { text: announcement(config) });
                summary.publishedMessageId = sent?.key?.id;
            }
            await saving;
            console.log(JSON.stringify(summary));
            clearTimeout(timeout);
            sock.end(new Error('Mantenimiento terminado'));
            process.exit(0);
        })().catch(error => {
            console.error(`Mantenimiento falló: ${error.message}`);
            clearTimeout(timeout);
            process.exit(1);
        });
    });
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exit(1); });
module.exports = { summarizeGroup };
