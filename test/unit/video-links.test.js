'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseVideoLink } = require('../../src/video-links');
const { parseCommand } = require('../../src/commands');
const { violationOf } = require('../../src/moderation');
const { handleMedia } = require('../../src/group-handlers');
const { loadConfig } = require('../../src/config');

const config = loadConfig({ ALLOWED_GROUPS: '123@g.us' });
const ID = 'jNQX_C9-VRw';
const YT = `https://www.youtube.com/watch?v=${ID}`;

test('every common YouTube link form becomes the clean watch URL with the case-sensitive id', () => {
    for (const url of [`https://www.youtube.com/watch?v=${ID}`, `youtube.com/watch?feature=share&v=${ID}`,
        `https://youtu.be/${ID}?si=abc`, `https://youtube.com/shorts/${ID}`, `https://m.youtube.com/watch?v=${ID}`,
        `https://music.youtube.com/watch?v=${ID}&list=x`, `https://www.youtube.com/live/${ID}`]) {
        const link = parseVideoLink(`/sv ${url}`, 15);
        assert.equal(link?.url, YT, url);
        assert.equal(link.site, 'YouTube');
    }
    assert.equal(parseVideoLink('/sv https://vimeo.com/123', 15), null);
    assert.equal(parseVideoLink('/sv', 15), null);
});

test('TikTok video and share links become clean URLs; nothing else the member typed is kept', () => {
    const url = text => parseVideoLink(`/sv ${text} 0:02`, 10)?.url;
    assert.equal(url('https://www.tiktok.com/@some.user_1/video/7710348513128828191?is_from_webapp=1'),
        'https://www.tiktok.com/@/video/7710348513128828191');
    assert.equal(url('tiktok.com/@x/video/7710348513128828191'), 'https://www.tiktok.com/@/video/7710348513128828191');
    assert.equal(url('https://vm.tiktok.com/ZMabc123/'), 'https://vm.tiktok.com/ZMabc123/');
    assert.equal(url('https://vt.tiktok.com/ZSxyz789/?k=1'), 'https://vt.tiktok.com/ZSxyz789/');
    assert.equal(url('https://www.tiktok.com/t/ZTabc123/'), 'https://www.tiktok.com/t/ZTabc123/');
    assert.equal(url('https://www.tiktok.com/@x/photo/7710348513128828191'), undefined, 'photo posts are not videos');
    assert.deepEqual(parseVideoLink('/sv https://vm.tiktok.com/ZMabc123/ 0:02-0:06', 10),
        { site: 'TikTok', url: 'https://vm.tiktok.com/ZMabc123/', link: 'https://vm.tiktok.com/ZMabc123/', start: 2, end: 6, timed: true });
});

test('the clip is the given second plus the maximum, the given range, or the link start; never longer than the maximum (15 s here)', () => {
    const at = text => { const { start, end, error } = parseVideoLink(text, 15); return error || [start, end]; };
    assert.deepEqual(at(`/sv youtu.be/${ID}`), [0, 15]);
    assert.deepEqual(at(`/sv youtu.be/${ID} 1:23`), [83, 98]);
    assert.deepEqual(at(`/sv youtu.be/${ID} 1:23-1:26`), [83, 86]);
    assert.deepEqual(at(`/sv youtu.be/${ID} 1:23 - 1:26.`), [83, 86]);
    assert.deepEqual(at(`/sv 1:02:03 youtu.be/${ID}`), [3723, 3738]);
    assert.deepEqual(at(`/sv youtu.be/${ID} 125`), [125, 140]);
    assert.deepEqual(at(`/sv youtu.be/${ID} 1:00-1:20`), [60, 75]);
    assert.deepEqual(at(`/sv youtu.be/${ID}?t=83`), [83, 98]);
    assert.deepEqual(at(`/sv youtube.com/watch?v=${ID}&t=1m23s`), [83, 98]);
    assert.match(at(`/sv youtu.be/${ID} 1:26-1:23`), /mayor que el inicial/);
});

test('a command with a link uses it; an attached video still wins', () => {
    const command = parseCommand({ message: { conversation: `/SV https://youtu.be/${ID} 0:10` } }, config);
    assert.equal(command.kind, 'sound');
    assert.deepEqual(command.link, { site: 'YouTube', url: YT, link: `https://youtu.be/${ID}`, start: 10, end: 20, timed: true });
    assert.equal(command.name, '/sv');
    assert.equal(command.media, null);
    const attached = parseCommand({ message: { videoMessage: { caption: `/sv youtu.be/${ID}` } } }, config);
    assert.equal(attached.link, null);
    assert.equal(attached.media.type, 'video');
});

test('YouTube and TikTok links are allowed only inside a video command', () => {
    const msg = text => ({ key: { remoteJid: '123@g.us', id: 'x' }, message: { conversation: text } });
    assert.equal(violationOf(msg(`/sv https://youtu.be/${ID} 1:23`), config), null);
    assert.equal(violationOf(msg(`/audio youtube.com/watch?v=${ID}`), config), null);
    assert.equal(violationOf(msg('/sv https://vm.tiktok.com/ZMabc123/ 0:02'), config), null);
    assert.equal(violationOf(msg('/s https://www.tiktok.com/@a/video/7710348513128828191'), config), null);
    assert.equal(violationOf(msg(`https://youtu.be/${ID}`), config), 'link');
    assert.equal(violationOf(msg('https://vm.tiktok.com/ZMabc123/'), config), 'link');
    assert.equal(violationOf(msg(`/menu https://youtu.be/${ID}`), config), 'link');
    assert.equal(violationOf(msg(`/sv https://youtu.be/${ID} example.com`), config), 'link');
    assert.equal(violationOf(msg(`/sv https://youtu.be/${ID} texto: visita example.com`), config), 'link', 'a link written on the sticker still counts');
});

test('a link command downloads the clip instead of a WhatsApp file and reports bad ranges', async () => {
    let asked = null;
    const ctx = { sock: {}, config, download: async () => assert.fail('must not download from WhatsApp'),
        fetchClip: async clip => { asked = clip; throw new Error('Ese video de TikTok no se pudo descargar.'); } };
    const message = { key: { remoteJid: '123@g.us' } };
    const clip = { site: 'TikTok', url: 'https://vm.tiktok.com/ZMabc123/', link: 'vm.tiktok.com/ZMabc123', start: 3, end: 8 };
    await assert.rejects(handleMedia(ctx, message, { kind: 'sound', media: null, link: clip }), /TikTok/);
    assert.deepEqual(asked, clip);
    await assert.rejects(handleMedia(ctx, message, { kind: 'sound', media: null, link: { error: 'El tiempo final debe ser mayor.' } }), /El tiempo/);
});

test('without a time only a video that fits whole is used; a longer one gets an example with the same link', async () => {
    assert.equal(parseVideoLink(`/sv youtu.be/${ID}`, 20).timed, false);
    assert.equal(parseVideoLink(`/sv youtu.be/${ID}?t=30`, 20).timed, true);
    assert.equal(parseVideoLink(`/sv youtu.be/${ID} 0:30`, 20).timed, true);
    const ctx = { sock: {}, config: { ...config, maxSeconds: 20 },
        fetchClip: async () => { throw Object.assign(new Error('long'), { code: 'CLIP_TOO_LONG' }); } };
    await assert.rejects(handleMedia(ctx, { key: { remoteJid: '123@g.us' } },
        { kind: 'audio', name: '/audio', media: null, link: { site: 'YouTube', url: YT, link: `youtu.be/${ID}`, start: 0, end: 20, timed: false } }),
    { message: `Ese video dura más de 20 s. Indica el tramo, por ejemplo: /audio youtu.be/${ID} 0:00-0:20` });
});
