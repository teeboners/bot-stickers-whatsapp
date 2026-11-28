'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../../src/config');
const { containsLink } = require('../../src/moderation');
const { guideText, welcomeText, createWelcomer, ensureGuidePinned, RENEW_MS } = require('../../src/welcome');

const config = loadConfig({ ALLOWED_GROUPS: '123@g.us' });

test('guide lists the commands and limits and is not blocked as a link', () => {
    const text = guideText(config);
    for (const part of ['/sv', '/s ', '/animado', '/audio', '60 s', '20 MB', 'spam']) assert.ok(text.includes(part), part);
    assert.equal(containsLink(text), false);
    assert.equal(containsLink(welcomeText(['5491122334455@s.whatsapp.net', '9988@lid'], config)), false);
});

/** A fake clock and timer queue, so minutes of joins run instantly. */
function fakeTime() {
    const clock = { t: 1_000_000, timers: [] };
    const now = () => clock.t;
    const setTimer = (fn, ms) => { const timer = { at: clock.t + ms, fn }; clock.timers.push(timer); return timer; };
    const clearTimer = timer => { clock.timers = clock.timers.filter(x => x !== timer); };
    const advance = async ms => {
        const end = clock.t + ms;
        for (;;) {
            const next = clock.timers.filter(x => x.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!next) break;
            clock.t = next.at;
            clearTimer(next);
            await next.fn();
        }
        clock.t = end;
    };
    const forgetTimers = () => { clock.timers = []; };  // what a process restart does to pending timers
    return { now, setTimer, clearTimer, advance, forgetTimers };
}
function welcomeSetup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'welcome-'));
    const sent = [];
    const time = fakeTime();
    const sock = { sendMessage: async (jid, content) => { sent.push(content); } };
    const make = () => createWelcomer({ ...config, sessionDir: dir }, () => sock, time);
    return { dir, sent, time, make };
}

test('calm joins each get their own welcome about a minute later', async () => {
    const { dir, sent, time, make } = welcomeSetup();
    try {
        const welcome = make();
        welcome('123@g.us', [{ id: '111@lid' }]);
        await time.advance(59_000);
        assert.equal(sent.length, 0);
        await time.advance(1_000);
        assert.deepEqual(sent.map(m => m.mentions), [['111@lid']]);
        assert.match(sent[0].text, /^👋 Bienvenid@ @111/);
        await time.advance(10 * 60_000);
        welcome('123@g.us', ['222@s.whatsapp.net']);
        await time.advance(60_000);
        assert.deepEqual(sent.map(m => m.mentions), [['111@lid'], ['222@s.whatsapp.net']]);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a wave of joins every 10 s becomes one welcome when it calms down', async () => {
    const { dir, sent, time, make } = welcomeSetup();
    try {
        const welcome = make();
        for (let i = 0; i < 18; i++) {  // 3 minutes of joins
            welcome('123@g.us', [{ id: `${i}@lid` }]);
            await time.advance(10_000);
        }
        assert.equal(sent.length, 0, 'nothing is sent while people keep arriving');
        await time.advance(60_000);
        assert.equal(sent.length, 1);
        assert.equal(sent[0].mentions.length, 18);
        assert.match(sent[0].text, /^👋 Bienvenid@s /);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a wave that never stops gets at most one welcome every 10 minutes', async () => {
    const { dir, sent, time, make } = welcomeSetup();
    try {
        const welcome = make();
        for (let i = 0; i < 180; i++) {  // 30 minutes of joins
            welcome('123@g.us', [{ id: `${i}@lid` }]);
            await time.advance(10_000);
        }
        assert.ok(sent.length >= 2 && sent.length <= 3, `${sent.length} welcomes in 30 minutes`);
        await time.advance(60_000);
        assert.equal(sent.reduce((n, m) => n + m.mentions.length, 0), 180, 'everyone is greeted exactly once');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('people waiting for their welcome are still greeted after a restart', async () => {
    const { dir, sent, time, make } = welcomeSetup();
    try {
        make()('123@g.us', [{ id: '111@lid' }]);
        time.forgetTimers();
        make();  // the bot restarts before the minute is up
        await time.advance(60_000);
        assert.deepEqual(sent.map(m => m.mentions), [['111@lid']], 'greeted once, not twice');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('guide is posted once, pinned, and only re-pinned when the pin is about to expire', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-pin-'));
    const cfg = { ...config, sessionDir: dir };
    const calls = [];
    let n = 0;
    const sock = { sendMessage: async (jid, content) => { calls.push(content); return { key: { id: `m${++n}` } }; } };
    try {
        await ensureGuidePinned(sock, cfg, 1000);
        assert.deepEqual(calls.map(c => c.text ? 'text' : `pin${c.type}`), ['text', 'pin1']);
        assert.equal(calls[1].pin.id, 'm1');
        await ensureGuidePinned(sock, cfg, 1000 + RENEW_MS - 1);
        assert.equal(calls.length, 2);
        await ensureGuidePinned(sock, cfg, 1000 + RENEW_MS);
        assert.deepEqual(calls.slice(2).map(c => `pin${c.type}:${c.pin.id}`), ['pin1:m1']);
        await ensureGuidePinned(sock, { ...cfg, command: '/sonido' }, 2000 + RENEW_MS);
        assert.deepEqual(calls.slice(3).map(c => c.text ? 'text' : `pin${c.type}:${c.pin.id}`), ['pin2:m1', 'text', 'pin1:m5']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a failed pin is retried on the same message instead of posting the guide again', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guide-pin-'));
    const cfg = { ...config, sessionDir: dir };
    const calls = [];
    let failPin = true;
    const sock = { sendMessage: async (jid, content) => {
        calls.push(content);
        if (content.pin && failPin) throw new Error('not-authorized');
        return { key: { id: 'g1' } };
    } };
    try {
        await assert.rejects(ensureGuidePinned(sock, cfg, 1000));
        failPin = false;
        await ensureGuidePinned(sock, cfg, 2000);
        assert.deepEqual(calls.map(c => c.text ? 'text' : `pin:${c.pin.id}`), ['text', 'pin:g1', 'pin:g1']);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
