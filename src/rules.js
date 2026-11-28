'use strict';
const { MENU } = require('./commands');
function rulesText(config) {
    return '*REGLAS — STICKERS CON SONIDO*\n\n' +
        '1. El grupo es solo para convertir videos y fotos en stickers y para compartir stickers. Otros temas no están permitidos.\n' +
        '2. Prohibidas las llamadas y videollamadas en el grupo. Quien inicie una es expulsado automáticamente.\n' +
        '3. No se permiten enlaces: tampoco invitaciones, acortadores ni dominios escritos sin https. El bot responderá con una advertencia y eliminará el mensaje. ' +
        'Única excepción: un enlace de YouTube o TikTok junto a un comando, por ejemplo para hacer un sticker de un tramo del video.\n' +
        `4. Los videos deben durar ${config.maxInputSeconds} segundos o menos. Los que superen ese límite se rechazan y se retiran del grupo.\n` +
        `5. Para convertir archivos, espera ${config.cooldownMs / 1000} segundos entre comandos. Archivos de hasta ${config.maxInputBytes / 1024 / 1024} MB.\n` +
        `6. Se convierten los primeros ${config.maxSeconds} segundos del video. Usa clips cortos para obtener mejor calidad.\n` +
        '7. Prohibido el spam: mensajes repetidos, cadenas o comandos en ráfaga.\n' +
        '8. Respeta a los demás: sin acoso, datos privados ni contenido íntimo sin consentimiento. Estas situaciones las revisan los administradores.\n\n' +
        'El bot funciona solo en este grupo y responde a sus comandos y a las infracciones automáticas. No conversa ni responde por privado.\n' +
        'La única expulsión automática es por llamar; ante otras reincidencias deciden los administradores.';
}
function announcement(config) { return `${MENU.replaceAll('/sv', config.command)}\n\n${rulesText(config)}`; }
module.exports = { rulesText, announcement };
