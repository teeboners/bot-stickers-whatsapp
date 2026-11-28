'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadConfig } = require('../../src/config');
const { findMember, createCallGuard } = require('../../src/calls');

const config = loadConfig({ ALLOWED_GROUPS: '123@g.us' });
const participants = [
    { id: '111@lid', phoneNumber: '5491100000001@s.whatsapp.net' },
    { id: '222@lid', admin: 'admin' }
];

test('the caller is found by LID or phone number, ignoring the device suffix', () => {
    assert.equal(findMember(participants, ['111:3@lid'])?.id, '111@lid');
    assert.equal(findMember(participants, [undefined, '5491100000001@s.whatsapp.net'])?.id, '111@lid');
    assert.equal(findMember(participants, ['999@lid']), undefined);
});

function fakeSocket() {
    const actions = [];
    return { actions, sock: {
        rejectCall: async id => actions.push(`reject:${id}`),
        groupMetadata: async () => ({ participants }),
        groupParticipantsUpdate: async (group, jids, action) => actions.push(`${action}:${jids.join()}`),
        sendMessage: async (group, content) => actions.push(`text:${content.mentions.join()}`)
    } };
}
const call = (extra = {}) => ({ id: 'c1', from: '111@lid', status: 'offer', isGroup: true, groupJid: '123@g.us', date: new Date(1000), ...extra });

test('a member who starts a group call is removed and the group is told why, once per call', async () => {
    const { sock, actions } = fakeSocket();
    const guard = createCallGuard(config, () => sock, () => 2000);
    await guard(call());
    await guard(call()); // same call reported twice
    assert.deepEqual(actions, ['reject:c1', 'remove:111@lid', 'text:111@lid']);
});

test('admins, other groups, private calls, other call states and stale calls are left alone', async () => {
    const { sock, actions } = fakeSocket();
    const guard = createCallGuard(config, () => sock, () => 2000);
    await guard(call({ id: 'a', from: '222@lid' }));
    await guard(call({ id: 'b', groupJid: 'other@g.us' }));
    await guard(call({ id: 'c', isGroup: false, groupJid: undefined }));
    await guard(call({ id: 'd', status: 'terminate' }));
    await guard(call({ id: 'e', date: new Date(2000 - 121_000) }));
    assert.deepEqual(actions, ['reject:a']);
});
