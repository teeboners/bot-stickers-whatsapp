'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { downloadContentFromMessage } = require('@whiskeysockets/baileys');
const { createWorkDir } = require('./workdir');
const { probeVideo } = require('./media/probe');
const { runFfmpeg } = require('./media/ffmpeg');
const { convertToSticker, stickerFilter } = require('./media/sticker');
const { extractAudio } = require('./media/audio');
const { parseWebp } = require('./media/webp');
const { sendSoundSticker } = require('./whatsapp/send');
const { downloadClip } = require('./video-links');
const { detectBars } = require('./media/borders');
const visionTools = require('./media/vision');
const { log } = require('./logger');
const tooBig = maxBytes => new Error(`El archivo pesa más de ${Math.round(maxBytes / 1024 / 1024)} MB, el máximo permitido.`);
const EVEN = 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
const X264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18', '-c:a', 'pcm_s16le'];
async function writeLimited(stream, file, maxBytes) {
    let bytes = 0;
    const limiter = new Transform({ transform(chunk, encoding, callback) {
        bytes += chunk.length;
        callback(bytes > maxBytes ? tooBig(maxBytes) : null, chunk);
    } });
    await pipeline(Readable.from(stream), limiter, fs.createWriteStream(file), { signal: AbortSignal.timeout(90_000) });
}
async function staticSticker(input, output) {
    for (const quality of [80, 60, 40, 20, 5]) {
        await runFfmpeg(['-i', input, '-frames:v', '1', '-an', '-vf', stickerFilter(1).replace(/^fps=1,/, ''),
            '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(quality), output]);
        if (fs.statSync(output).size > 0 && fs.statSync(output).size <= 100 * 1024) return;
    }
    throw new Error('No pude comprimir la imagen; prueba con otra.');
}
const cropTo = box => `crop=${box.w}:${box.h}:${box.x}:${box.y}`;
/**
 * Cuts the requested seconds, removes black bars and/or crops a square before converting, in one pass,
 * so the sticker and audio code keep starting at second 0 and only see the real picture. `square` is
 * the smart square { x, y, side } or `true` for a centred one.
 */
async function prepareInput(input, dir, { range, square, image, bars }) {
    const filters = [...(bars ? [cropTo(bars)] : []),
        ...(square?.side ? [cropTo({ w: square.side, h: square.side, x: square.x, y: square.y })]
            : square ? ["crop='trunc(min(iw,ih)/2)*2':'trunc(min(iw,ih)/2)*2'"] : [])];
    if (image) {
        const output = path.join(dir, 'prepared.png');
        await runFfmpeg(['-i', input, '-frames:v', '1', ...(filters.length ? ['-vf', filters.join(',')] : []), output]);
        return output;
    }
    const output = path.join(dir, 'prepared.mkv');
    await runFfmpeg([...(range ? ['-ss', String(range.start)] : []), '-i', input,
        ...(range ? ['-t', String(range.end - range.start)] : []), '-map', '0:v:0', '-map', '0:a:0?',
        '-vf', [...filters, EVEN].join(','), ...X264, output]);
    return output;
}
/** A few frames spread over the part that will be used, with the bars already cut, for the smart square. */
async function sampleFrames(input, dir, { cut, bars, image, seconds, count = 5 }) {
    const folder = path.join(dir, 'frames');
    fs.mkdirSync(folder, { recursive: true });
    const crop = bars ? [cropTo(bars)] : [];
    if (image) {
        await runFfmpeg(['-i', input, '-frames:v', '1', ...(crop.length ? ['-vf', crop[0]] : []), path.join(folder, 'f01.png')]);
    } else {
        const span = cut ? cut.end - cut.start : seconds;
        await runFfmpeg([...(cut ? ['-ss', String(cut.start)] : []), '-i', input, '-t', String(span),
            '-vf', [...crop, `fps=${count}/${span}`].join(','), '-frames:v', String(count), path.join(folder, 'f%02d.png')]);
    }
    return fs.readdirSync(folder).sort().map(name => path.join(folder, name));
}
/** Writes the caption on every frame; the text layer is sized to the picture and keeps clear of faces at the top. */
async function addCaption(input, dir, caption, { image, seconds, renderText }) {
    const frame = path.join(dir, 'caption-frame.png');
    await runFfmpeg(['-i', input, '-frames:v', '1', frame]);
    const layer = await renderText(path.join(dir, 'caption.png'), { like: frame, top: caption.top, bottom: caption.bottom });
    if (image) {
        const output = path.join(dir, 'captioned.png');
        await runFfmpeg(['-i', input, '-i', layer, '-filter_complex', '[0:v][1:v]overlay=0:0:format=auto[v]', '-map', '[v]',
            '-frames:v', '1', output]);
        return output;
    }
    const output = path.join(dir, 'captioned.mkv');
    await runFfmpeg(['-i', input, '-i', layer, '-filter_complex', `[0:v][1:v]overlay=0:0,${EVEN}[v]`, '-map', '[v]',
        '-map', '0:a:0?', '-t', String(seconds), ...X264, output]);
    return output;
}
async function handleMedia({ sock, config, download = downloadContentFromMessage, fetchClip = downloadClip,
    findBars = detectBars, vision = visionTools }, message, command) {
    const chat = message.key.remoteJid;
    if (command.kind === 'text') {
        if (!command.text) throw new Error('Escribe el texto después de /texto. Ejemplo: /texto hola 😄');
        const work = createWorkDir({ ...config, saveOutputs: false });
        try {
            const png = await vision.renderText(path.join(work.dir, 'text.png'), { size: '512x512', middle: command.text });
            const webp = path.join(work.dir, 'sticker.webp');
            await staticSticker(png, webp);
            await sock.sendMessage(chat, { sticker: fs.readFileSync(webp) }, { quoted: message });
        } finally { work.cleanup(); }
        return;
    }
    const link = !command.media && command.link;
    if (link?.error) throw new Error(link.error);
    const range = !link && command.range;
    if (range?.error) throw new Error(range.error);
    const media = command.media || (link && { type: 'video', payload: {} });
    if (!media && command.quotedType === 'stickerMessage') {
        throw new Error('Responde al video o foto original, no al sticker. El sticker ya perdió la calidad y el sonido.');
    }
    if (!media && /^viewOnceMessage/.test(command.quotedType || '')) throw new Error('No puedo usar fotos o videos de "ver una vez".');
    if (!media) throw new Error('Adjunta una foto o video (no como documento), o responde a uno con el comando.');
    if (command.kind !== 'plain' && media.type !== 'video') throw new Error('Este comando necesita un video.');
    if (command.noBackground && media.type !== 'image') throw new Error('El fondo solo se puede quitar en fotos. Usa /s sinfondo con una foto.');
    if (media.type === 'video' && Number(media.payload.seconds) > config.maxInputSeconds) {
        const error = new Error(`El video supera ${config.maxInputSeconds} segundos. Recórtalo y vuelve a enviarlo.`);
        error.code = 'VIDEO_TOO_LONG';
        throw error;
    }
    if (Number(media.payload.fileLength || 0) > config.maxInputBytes) throw tooBig(config.maxInputBytes);
    const work = createWorkDir({ ...config, saveOutputs: false });
    const image = media.type === 'image';
    let input = path.join(work.dir, 'input');
    const webp = path.join(work.dir, 'sticker.webp');
    const ogg = path.join(work.dir, 'audio.ogg');
    try {
        if (link) {
            input = await fetchClip(link, work.dir).catch(error => {
                if (error.code !== 'CLIP_TOO_LONG') throw error;
                const max = config.maxSeconds;
                throw new Error(`Ese video dura más de ${max} s. Indica el tramo, por ejemplo: ` +
                    `${command.name || config.command} ${link.link} 0:00-0:${String(max).padStart(2, '0')}`);
            });
            if (fs.statSync(input).size > config.maxInputBytes) throw tooBig(config.maxInputBytes);
        } else {
            const stream = await download(media.payload, media.type, { options: { timeout: 30_000 } });
            await writeLimited(stream, input, config.maxInputBytes);
        }
        let info = await probeVideo(input);
        if (!info.video) throw new Error('El archivo no contiene una imagen o video válido.');
        if (media.type === 'video' && info.duration > config.maxInputSeconds) {
            const error = new Error(`El video supera ${config.maxInputSeconds} segundos. Recórtalo y vuelve a enviarlo.`);
            error.code = 'VIDEO_TOO_LONG';
            throw error;
        }
        if (info.video.width * info.video.height > 3840 * 2160) throw new Error('Usa una imagen o video de hasta 4K.');
        const cut = media.type === 'video' && range ? range : null;
        if (cut && info.duration && cut.start >= info.duration) {
            throw new Error(`El video dura ${Math.floor(info.duration)} s; el tramo debe empezar antes.`);
        }
        if (command.noBackground) {
            input = await vision.removeBackground(input, path.join(work.dir, 'cutout.png'));
        } else {
            // Detection is a convenience: if it fails the sticker is still made, just with the bars.
            const bars = await findBars(input, cut).catch(() => null);
            if (bars) log('STEP', `bordes negros quitados: queda ${bars.w}x${bars.h}`);
            let square = command.square || null;
            if (square) {
                // A failed analysis falls back to the centred square.
                square = await sampleFrames(input, work.dir, { cut, bars, image, seconds: config.maxSeconds })
                    .then(frames => vision.findFocus(frames)).catch(() => true);
                if (square.why) log('STEP', `1:1 centrado en: ${square.why}`);
            }
            if (cut || square || bars) input = await prepareInput(input, work.dir, { range: cut, square, image, bars });
        }
        if (command.caption) {
            input = await addCaption(input, work.dir, command.caption, { image, seconds: config.maxSeconds, renderText: vision.renderText });
        }
        info = await probeVideo(input);
        const duration = Math.min(info.duration || config.maxSeconds, config.maxSeconds);
        if ((command.kind === 'sound' || command.kind === 'audio') && !info.hasAudio) {
            throw new Error('Ese video no tiene audio. Usa /s para convertirlo sin sonido.');
        }
        if (command.kind === 'audio') {
            await extractAudio(input, ogg, duration, { kbps: config.audioKbps });
            await sock.sendMessage(chat, { audio: fs.readFileSync(ogg), mimetype: 'audio/ogg; codecs=opus', ptt: true }, { quoted: message });
            return;
        }
        if (image) {
            await staticSticker(input, webp);
        } else {
            const result = await convertToSticker(input, webp, duration, { maxBytes: config.maxStickerBytes, maxFrames: config.maxFrames });
            if (result.oversized) throw new Error('El sticker quedó demasiado pesado. Prueba con un video más corto.');
        }
        if (command.kind === 'sound') {
            const animation = parseWebp(fs.readFileSync(webp));
            if (!animation?.animated || animation.duration <= 0) throw new Error('El video es demasiado corto para animarlo.');
            await extractAudio(input, ogg, animation.duration, { kbps: config.audioKbps, leadMs: config.audioLeadMs });
            await sendSoundSticker(sock, chat, { webpPath: webp, oggPath: ogg,
                seconds: Math.max(1, Math.round(animation.duration)), quoted: message });
        } else {
            await sock.sendMessage(chat, { sticker: fs.readFileSync(webp), isAnimated: !image }, { quoted: message });
        }
    } finally { work.cleanup(); }
}
module.exports = { handleMedia, writeLimited, staticSticker, prepareInput };
