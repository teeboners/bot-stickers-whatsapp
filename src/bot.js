'use strict';
const pino = require('pino');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const qrcode = require('qrcode-terminal');
const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers, proto } = require('@whiskeysockets/baileys');
const { log } = require('./logger');
const { createQueue } = require('./queue');
const { parseCommand, isFresh, createCooldowns, createSeenSet, allowedMessage, acceptsUpsert, MENU } = require('./commands');
const { handleMedia } = require('./group-handlers');
const { violationOf, moderateMessage, messageText } = require('./moderation');
const { rulesText } = require('./rules');
const { createWelcomer, ensureGuidePinned } = require('./welcome');
const { createCallGuard } = require('./calls');

async function startBot(config) {
    const queue = createQueue(config.maxParallelJobs);
    const moderationQueue = createQueue(1);
    const seen = createSeenSet(2000);
    const checkCooldown = createCooldowns(config.cooldownMs);
    let socket, reconnectTimer, stopping = false, reconnectAttempt = 0;
    let disconnectedAt = Date.now();
    let credentialSave = Promise.resolve();
    const welcome = createWelcomer(config, () => socket);
    const guardCall = createCallGuard(config, () => socket);
    let pinning = Promise.resolve();
    const keepGuidePinned = () => {
        pinning = pinning.then(() => ensureGuidePinned(socket, config))
            .catch(error => log('ERR', `No pude fijar la guía: código ${error?.output?.statusCode || error?.code || error?.name || 'desconocido'}.`));
    };
    setInterval(() => { if (!disconnectedAt) keepGuidePinned(); }, 12 * 3600_000).unref();
    const sendError = async (sock, message, text) => {
        try {
            await sock.sendMessage(message.key.remoteJid, { text }, { quoted: message });
            log('OUT', 'Respuesta enviada al grupo.');
        }
        catch { log('ERR', 'No pude enviar la respuesta al grupo.'); }
    };
    const watchdog = setInterval(() => {
        if (disconnectedAt && Date.now() - disconnectedAt > 10 * 60_000) {
            log('ERR', 'Sin conexión durante 10 minutos; reinicio del proceso.');
            process.exit(1);
        }
    }, 30_000);
    watchdog.unref();
    function scheduleReconnect() {
        if (stopping || reconnectTimer) return;
        const delay = Math.min(60_000, 2000 * 2 ** Math.min(reconnectAttempt++, 5));
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect().catch(() => { log('ERR', 'Falló la reconexión; reintentando.'); scheduleReconnect(); });
        }, delay);
    }
    async function connect() {
        await credentialSave;
        const { state, saveCreds } = await useMultiFileAuthState(config.sessionDir);
        const sock = makeWASocket({ auth: state, logger: pino({ level: 'silent' }),
            browser: Browsers.macOS('Chrome'), syncFullHistory: false, markOnlineOnConnect: false });
        socket = sock;
        let pairingRequested = false;
        sock.ev.on('creds.update', () => {
            credentialSave = credentialSave.then(saveCreds).catch(() => {
                log('ERR', 'No pude guardar la sesión.');
                process.exit(1);
            });
        });
        sock.ws.on('CB:notification,type:companion_reg_refresh', () => {
            log('LOGIN', 'WhatsApp solicita renovar el registro del dispositivo (companion_reg_refresh).');
        });
        sock.ev.on('connection.update', update => {
            (async () => {
                if (stopping || socket !== sock) return;
                const { connection, lastDisconnect, qr } = update;
                if (qr && config.pairingNumber && !pairingRequested) {
                    pairingRequested = true;
                    const code = await sock.requestPairingCode(config.pairingNumber);
                    fs.writeFileSync(path.join(config.sessionDir, 'login-code.txt'), code, { mode: 0o600 });
                    fs.rmSync(path.join(config.sessionDir, 'login-qr.txt'), { force: true });
                    log('LOGIN', `Código de vinculación: ${code}`);
                } else if (qr && !config.pairingNumber) {
                    fs.writeFileSync(path.join(config.sessionDir, 'login-qr.txt'), qr, { mode: 0o600 });
                    log('LOGIN', 'WhatsApp → Dispositivos vinculados → Vincular un dispositivo. Escanea este QR desde tu terminal privada:');
                    qrcode.generate(qr, { small: true });
                }
                if (connection === 'open') {
                    fs.rmSync(path.join(config.sessionDir, 'login-qr.txt'), { force: true });
                    fs.rmSync(path.join(config.sessionDir, 'login-code.txt'), { force: true });
                    disconnectedAt = 0;
                    reconnectAttempt = 0;
                    log('CONNECTION', 'Bot conectado. Comandos: /s /animado /sv /audio /menu');
                    if (config.listGroups) {
                        const groups = await sock.groupFetchAllParticipating();
                        for (const group of Object.values(groups)) console.log(`${group.subject}: ${group.id}`);
                        shutdown();
                        return;
                    }
                    if (!config.allowedGroups.length) log('CONFIG', 'Falta ALLOWED_GROUPS. No se procesarán conversiones.');
                    keepGuidePinned();
                } else if (connection === 'close') {
                    disconnectedAt ||= Date.now();
                    const status = lastDisconnect?.error?.output?.statusCode;
                    log('CONNECTION', `Conexión cerrada: código ${status || 'desconocido'}, registro ${state.creds.registered ? 'guardado' : 'pendiente'}.`);
                    if (status === DisconnectReason.loggedOut) {
                        log('LOGIN', 'Sesión desvinculada. Es necesario volver a vincular el dispositivo.');
                        process.exit(1);
                    }
                    scheduleReconnect();
                }
            })().catch(error => {
                log('ERR', `Error de vinculación: código ${error?.output?.statusCode || error?.code || error?.name || 'desconocido'}.`);
                if (config.pairingNumber) pairingRequested = false;
            });
        });
        async function route(message, edited = false) {
                if (stopping || config.listGroups || socket !== sock) return;
                if (!edited && !isFresh(message, config.maxMessageAgeSeconds)) return;
                if (!allowedMessage(message, config)) return;
                if (!message.message) {
                    // Not decrypted yet: Baileys asks for a resend that arrives with the same id, so it must not be marked as seen.
                    if (message.messageStubType === proto.WebMessageInfo.StubType.CIPHERTEXT) log('WARN', 'Llegó un mensaje que no se pudo descifrar; se pidió a WhatsApp que lo reenvíe.');
                    return;
                }
                const suffix = edited ? ':edit:' + createHash('sha256').update(messageText(message)).digest('hex').slice(0, 20) : '';
                if (!seen.add(`${message.key.remoteJid}:${message.key.id}${suffix}`)) return;
                const violation = violationOf(message, config);
                if (violation) {
                    await moderationQueue.run(() => moderateMessage(sock, config, message, violation));
                    return;
                }
                if (edited) return;
                const command = parseCommand(message, config);
                if (!command) return;
                if (command.kind === 'id' && message.key.fromMe && message.key.remoteJid?.endsWith('@g.us')) {
                    log('GROUP', `ID para ALLOWED_GROUPS: ${message.key.remoteJid}`);
                    return;
                }
                const sender = `${message.key.remoteJid}:${message.key.participant || ''}`;
                const cooldown = checkCooldown(sender);
                if (!cooldown.ok) {
                    if (cooldown.waitSeconds) void sendError(sock, message, `⏳ Espera ${cooldown.waitSeconds} s para otro comando.`);
                    return;
                }
                log('IN', `Comando recibido: ${command.kind}${command.quotedType ? ` (citando ${command.quotedType})` : ''}.`);
                if (command.kind === 'menu') {
                    void sendError(sock, message, MENU.replaceAll('/sv', config.command));
                    return;
                }
                if (command.kind === 'rules') {
                    void sendError(sock, message, rulesText(config));
                    return;
                }
                if (command.kind === 'id') return;
                if (queue.pending >= config.maxPendingJobs) {
                    void sendError(sock, message, 'Tengo varios archivos pendientes. Inténtalo en un momento.');
                    return;
                }
                queue.run(() => handleMedia({ sock, config }, message, command))
                    .then(() => log('OUT', 'Conversión enviada al grupo.')).catch(error => {
                    const known = /^(Adjunta|Este comando|El archivo|Ese video|Usa una|No pude comprimir|El sticker|El video|El tiempo|El fondo|Escribe|No encontré|Responde|No puedo)/.test(error.message);
                    // The reply text is safe to log; unknown errors keep only their code so no paths or data leak into logs.
                    log('ERR', `Falló una conversión: ${known ? error.message : error.code || error.name || 'Error'}`);
                    if (error.code === 'VIDEO_TOO_LONG' && !command.isQuoted) {
                        return moderationQueue.run(() => moderateMessage(sock, config, message, 'video'));
                    }
                    return sendError(sock, message, '❌ ' + (known ? error.message : 'No pude convertir ese archivo. Prueba con uno más corto o envíalo otra vez.'));
                });
        }
        sock.ev.on('messages.upsert', ({ messages, type }) => {
            for (const message of messages) {
                if (!acceptsUpsert(type, message)) continue;
                void route(message).catch(() => log('ERR', 'No pude procesar un mensaje del grupo.'));
            }
        });
        sock.ev.on('group-participants.update', ({ id, participants, action }) => {
            if (!stopping && socket === sock && action === 'add' && config.allowedGroups.includes(id)) welcome(id, participants);
        });
        sock.ev.on('call', calls => {
            if (stopping || socket !== sock) return;
            for (const call of calls) void guardCall(call).catch(error => log('ERR',
                `No pude expulsar a quien llamó: código ${error?.output?.statusCode || error?.code || error?.name || 'desconocido'}.`));
        });
        sock.ev.on('messages.update', updates => {
            for (const { key, update } of updates) {
                if (update.message) void route({ key, message: update.message }, true)
                    .catch(() => log('ERR', 'No pude revisar un mensaje editado.'));
            }
        });
    }
    async function shutdown() {
        stopping = true;
        clearTimeout(reconnectTimer);
        clearInterval(watchdog);
        // Let a conversion in progress reach the group; Docker kills the process after 10 s anyway.
        for (let i = 0; i < 16 && queue.active; i++) await new Promise(resolve => setTimeout(resolve, 500));
        socket?.end(new Error('Cierre del bot'));
        process.exit(0);
    }
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
    await connect();
}
module.exports = { startBot };
