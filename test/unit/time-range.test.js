'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseTimeRange } = require('../../src/time-range');
const { parseCommand } = require('../../src/commands');
const { loadConfig } = require('../../src/config');

const config = loadConfig({ ALLOWED_GROUPS: '123@g.us', MAX_SECONDS: '20' });

test('a time gives that second plus the maximum; a range is kept up to the maximum', () => {
    assert.equal(parseTimeRange('/sv', 20), null);
    assert.deepEqual(parseTimeRange('/sv 5', 20), { start: 5, end: 25 });
    assert.deepEqual(parseTimeRange('/sv 0:05-0:15', 20), { start: 5, end: 15 });
    assert.deepEqual(parseTimeRange('/sv 1:00 - 2:00', 20), { start: 60, end: 80 });
    assert.match(parseTimeRange('/sv 0:15-0:05', 20).error, /mayor que el inicial/);
});

test('uploaded and quoted videos carry the range; link commands use their own', () => {
    const uploaded = parseCommand({ message: { videoMessage: { caption: '/sv 0:05-0:15' } } }, config);
    assert.equal(uploaded.media.type, 'video');
    assert.deepEqual(uploaded.range, { start: 5, end: 15 });
    const quoted = parseCommand({ message: { extendedTextMessage: { text: '/SV 3',
        contextInfo: { quotedMessage: { videoMessage: { seconds: 30 } } } } } }, config);
    assert.equal(quoted.isQuoted, true);
    assert.deepEqual(quoted.range, { start: 3, end: 23 });
    assert.equal(parseCommand({ message: { conversation: '/sv youtu.be/jNQXAC9IVRw 0:05' } }, config).range, null);
    assert.equal(parseCommand({ message: { videoMessage: { caption: '/sv' } } }, config).range, null);
});

test('"1:1" asks for a square crop and is never read as the time 1:01', () => {
    const cmd = text => parseCommand({ message: { videoMessage: { caption: text } } }, config);
    assert.equal(cmd('/sv 1:1').square, true);
    assert.equal(cmd('/sv 1:1').range, null);
    assert.deepEqual(cmd('/sv 1:1 0:05-0:10').range, { start: 5, end: 10 });
    assert.deepEqual(cmd('/sv 0:05 1:1.').range, { start: 5, end: 25 });
    assert.equal(cmd('/sv 0:05 1:1.').square, true);
    assert.equal(cmd('/sv 1:1-1:05').square, false, 'a range that starts at 1:01 is still a range');
    assert.deepEqual(cmd('/sv 1:1-1:05').range, { start: 61, end: 65 });
    assert.equal(cmd('/sv').square, false);
    const yt = parseCommand({ message: { conversation: '/sv youtu.be/jNQXAC9IVRw 1:1' } }, config);
    assert.equal(yt.square, true);
    assert.equal(yt.link.timed, false);
});
