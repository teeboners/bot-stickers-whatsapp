# Base utilizada

Este proyecto adapta whatsapp-sound-sticker-bot, de Ismael Barrionuevo.

- Repositorio: https://github.com/DavidRamirez206/whatsapp-sound-sticker-bot
- Revisión: d70e1784f4ad563fcc8d91925f811aad4d097f01
- Licencia: MIT. Se conserva íntegra en LICENSE.

Se reutilizaron la conversión de medios, la codificación del audio en el campo 26
del sticker, las utilidades y las pruebas de esos módulos. Se añadieron comandos
en español, imágenes estáticas, respuestas a archivos citados, selección de grupos,
límites de descarga/cola, reconexión y preparación para Docker Compose en Ubuntu.

Baileys y las demás dependencias conservan sus respectivas licencias en npm.
Este proyecto no está afiliado a WhatsApp ni a Meta.

## Formato de sticker con sonido

El módulo `src/sound-envelope.js` adapta la estructura FutureProofMessage del campo
134 y el streamingSidecar de `src/sound-sticker.ts`, de Gabriel Fonseca Silva:
https://github.com/coelhobugado/whatsapp-figurinhas-com-som/blob/main/src/sound-sticker.ts

Licencia MIT, conservada íntegra en LICENSE.sound-sticker. El formato envuelve el
sticker y su audio para que los clientes lo identifiquen como sticker con sonido.
