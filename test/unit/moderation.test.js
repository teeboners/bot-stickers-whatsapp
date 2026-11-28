'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { containsLink, violationOf, moderateMessage } = require('../../src/moderation');
const { loadConfig } = require('../../src/config');
const { announcement } = require('../../src/rules');
const { summarizeGroup } = require('../../src/admin');
const config = loadConfig({ ALLOWED_GROUPS: '123@g.us' });
const message = (content, remoteJid = '123@g.us') => ({ key: { remoteJid, participant: '2@lid', id: 'one' }, message: content });

test('blocks ordinary, bare, international and zero-width-obfuscated links', () => {
    for (const text of ['https://example.com/a', 'HTTP://example.com', 'www.example.com', 'wa.me/12345',
        'chat.whatsapp.com/ABC', 'youtu.be/abc', 'bit.ly/a', 'example.com', 'https://127.0.0.1',
        '192.168.1.1:8080', 'https://localhost', 'https://test.invalid', 'hxxps://example.com',
        'exam\u200Bple.com', 'ｅｘａｍｐｌｅ．ｃｏｍ', 'пример.рф', 'mailto:test@example.com']) {
        assert.equal(containsLink(text), true, text);
    }
});
test('normal conversation, filenames and the published rules do not trigger deletion', () => {
    for (const text of ['Hola amigos', '/sv', 'foto.jpg', 'video.mp4', 'Duración: 60 segundos.', announcement(config)]) {
        assert.equal(containsLink(text), false, text);
    }
});
test('moderates current captions and edits but never links inside quoted messages', () => {
    assert.equal(violationOf(message({ imageMessage: { caption: 'example.com' } }), config), 'link');
    assert.equal(violationOf(message({ editedMessage: { message: { conversation: 'example.com' } } }), config), 'link');
    assert.equal(violationOf(message({ extendedTextMessage: { text: '¿Qué pasó?',
        contextInfo: { quotedMessage: { conversation: 'example.com' } } } }), config), null);
});
test('link and video restrictions apply to the selected group only', () => {
    assert.equal(violationOf(message({ conversation: 'example.com' }, 'other@g.us'), config), null);
    assert.equal(violationOf(message({ conversation: 'example.com' }, '2@s.whatsapp.net'), config), null);
    assert.equal(violationOf(message({ videoMessage: { seconds: 60 } }), config), null);
    assert.equal(violationOf(message({ videoMessage: { seconds: 61 } }), config), 'video');
});
test('warns the member by replying, then deletes exactly the offending message', async () => {
    const sent = [];
    const sock = { sendMessage: async (...args) => { sent.push(args); } };
    const offending = message({ conversation: 'https://example.com/spam' });
    assert.equal(await moderateMessage(sock, config, offending), true);
    assert.equal(sent.length, 2);
    assert.equal(sent[0][2].quoted, offending);
    assert.match(sent[0][1].text, /Advertencia/);
    assert.equal(containsLink(sent[0][1].text), false, 'the warning must not repost the forbidden URL');
    assert.deepEqual(sent[1], ['123@g.us', { delete: offending.key }]);
});
test('never deletes ordinary messages or messages from other groups', async () => {
    const sock = { sendMessage: async () => { throw new Error('must not send'); } };
    assert.equal(await moderateMessage(sock, config, message({ conversation: 'hola' })), false);
    assert.equal(await moderateMessage(sock, config, message({ conversation: 'example.com' }, 'other@g.us')), false);
});
test('a failed warning does not prevent deletion; a failed deletion reports the permission problem', async () => {
    const offending = message({ conversation: 'example.com' });
    const sent = [];
    await moderateMessage({ sendMessage: async (group, content) => {
        sent.push(content);
        if (content.text) throw new Error('warning failed');
    } }, config, offending);
    assert.ok(sent.some(content => content.delete === offending.key));
    const failures = [];
    await moderateMessage({ sendMessage: async (group, content) => {
        failures.push(content);
        if (content.delete) throw new Error('not admin');
    } }, config, offending);
    assert.match(failures.at(-1).text, /No pude eliminar/);
});
test('admin check matches either linked-device PN or LID and does not assume every member is an admin', () => {
    const meta = { id: '123@g.us', subject: 'Stickers', participants: [{ id: '42@lid', admin: 'admin' }] };
    assert.equal(summarizeGroup(meta, { id: '56:7@s.whatsapp.net', lid: '42:7@lid' }).selfAdmin, true);
    assert.equal(summarizeGroup(meta, { id: '88@s.whatsapp.net' }).selfAdmin, false);
});
