// Checks backend/correspondence.php on a local PHP server: npm run check:correspondence (needs php).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const box = mkdtempSync(join(tmpdir(), 'correspondence-'));
const port = 8700 + (process.pid % 200);
const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', join(import.meta.dirname, '../backend')], { stdio: 'ignore', env: { ...process.env, CORRESPONDENCE_DIR: box, PHP_CLI_SERVER_WORKERS: '4' } });
const post = async (action, body) => (await fetch(`http://127.0.0.1:${port}/correspondence.php?action=${action}`, { method: 'POST', body: JSON.stringify(body) })).json();
const player = (name) => {
    const key = randomBytes(32).toString('hex');
    return { key, name, ask: (action, body = {}) => post(action, { key, ...body }) };
};
const build = { version: 1, contentHash: 'h' };
const start = async (who, more = {}) => {
    rmSync(join(box, 'created.json'), { force: true }); // the pause between two matches has its own check
    return who.ask('create', { ...build, seed: 5, settings: { a: [], b: {} }, seat: { name: who.name }, ...more });
};
const enter = (who, id, token, more = {}) => who.ask('join', { id, token, seat: { name: who.name, ...more } });
const pick = { type: 'action', round: 0, action: { kind: 'chooseCard' } };
const buy = { type: 'action', round: 1, action: { kind: 'buy', anchor: { x: 1.5 } } };
const finish = (round) => ({ type: 'action', round, action: { kind: 'endDeployment' } });
const quit = { type: 'quit', round: 0 };

const checks = {
    async 'a match is played, moves hidden until both have finished'() {
        const [bob, alice] = [player('Bob'), player('Alice')];
        const { id, token, invite } = await start(bob);
        const bobs = (more) => bob.ask('sync', { id, token, ...more });
        const alices = (more) => alice.ask('sync', { id, token: invite, ...more });
        assert.equal((await enter(alice, id, invite)).ok, true);
        assert.deepEqual((await bobs({ full: true })).settings, { a: [], b: {} });
        assert.equal((await bobs({ from: 0, messages: [pick] })).myTurn, false);
        assert.deepEqual((await alices({})).theirs, []);
        assert.equal((await alices({ from: 0, messages: [pick] })).theirs.length, 1);
        assert.equal((await bobs({ from: 1, messages: [buy, finish(1)] })).count, 3);
        assert.equal((await bobs({ from: 1, messages: [buy, finish(1)] })).count, 3, 'a repeated send counts once');
        assert.equal((await bobs({ from: 1, messages: [finish(1)] })).error, 'stale');
        assert.equal((await bobs({ from: 9, messages: [finish(1)] })).error, 'stale');
        assert.equal((await bobs({ from: 3, messages: [{ type: 'x', round: 1 }] })).error, 'bad-request');
        assert.equal((await alices({})).theirs.length, 1);
        const seen = await alices({ have: 1, from: 1, messages: [finish(1)] });
        assert.deepEqual([seen.theirs.length, seen.round], [2, 2]);
        await bobs({ from: 3, messages: [quit] });
        assert.equal((await alices({})).over, true);
    },
    async 'nobody plays in the place of somebody else'() {
        const [bob, alice, thief] = [player('Bob'), player('Alice'), player('Bob')];
        const { id, token, invite } = await start(bob);
        assert.equal((await thief.ask('sync', { id, token, full: true })).error, 'not-yours', 'same name, copied address');
        assert.equal((await enter(thief, id, token)).error, 'not-yours');
        assert.equal((await enter(bob, id, invite)).error, 'own-invite');
        assert.equal((await enter(alice, id, invite)).ok, true);
        assert.equal((await enter(thief, id, invite)).error, 'not-yours', 'an invitation works once');
        assert.equal((await thief.ask('sync', { id, token: invite, from: 0, messages: [quit] })).error, 'not-yours');
        assert.deepEqual((await thief.ask('list')).matches, []);
        assert.equal((await post('list', {})).error, 'bad-key');
        assert.equal((await post('list', { key: 'x'.repeat(64) })).error, 'bad-key');
        assert.equal((await bob.ask('sync', { id: '../../player', token })).error, 'unknown');
        const [match] = (await bob.ask('list')).matches;
        assert.deepEqual([match.opponent, match.invite], ['Alice', undefined]);
        const answers = JSON.stringify([await bob.ask('sync', { id, token, full: true }), await bob.ask('list')]);
        const kept = readdirSync(box, { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => one.name + readFileSync(join(one.parentPath, one.name), 'utf8')).join();
        for (const { key } of [bob, alice, thief]) assert.ok(!kept.includes(key), 'a secret is never stored');
        assert.ok(!answers.includes('owners') && !answers.includes(invite), 'nor is the other seat handed out');
    },
    async 'a second device, with a code that works once'() {
        const [bob, phone, thief] = [player('Bob'), player('Phone'), player('Thief')];
        const { id, token } = await start(bob);
        const own = await start(phone);
        const { code } = await bob.ask('linkCode');
        assert.match(code, /^([A-Z2-9]{4}-){2}[A-Z2-9]{4}$/);
        assert.equal((await phone.ask('linkDevice', { code: 'AAAA-AAAA-AAAA' })).error, 'bad-code');
        assert.equal((await phone.ask('linkDevice', { code: code.toLowerCase() })).ok, true);
        assert.equal((await thief.ask('linkDevice', { code })).error, 'bad-code');
        assert.equal((await phone.ask('sync', { id, token })).ok, true);
        assert.deepEqual((await bob.ask('list')).matches.map((m) => m.id).sort(), [id, own.id].sort(), 'the phone brought its own match');
        assert.equal((await bob.ask('sync', { id: own.id, token: own.token })).ok, true);
    },
    async 'an open match waits for anyone, taken once'() {
        const [bob, alice, carol] = [player('Bob'), player('Alice'), player('Carol')];
        const seek = (who, more = {}) => who.ask('find', { ...build, seat: { name: who.name }, ...more });
        assert.equal((await seek(alice)).error, 'none');
        const { id, token } = await start(bob, { open: true });
        await bob.ask('sync', { id, token, from: 0, messages: [pick] });
        assert.equal((await seek(bob)).error, 'none', 'not against oneself');
        assert.equal((await seek(alice, { version: 2 })).error, 'none', 'only the same build');
        const both = await Promise.all([seek(alice), seek(carol)]);
        assert.deepEqual(both.map((one) => one.id ?? one.error).sort(), [id, 'none'].sort());
        const [match] = (await bob.ask('list')).matches;
        assert.deepEqual([match.joined, match.open], [true, false]);
        const left = await start(bob, { open: true });
        await bob.ask('sync', { id: left.id, token: left.token, from: 0, messages: [quit] });
        assert.equal((await seek(alice)).error, 'none', 'given up: no longer offered');
    },
    async 'a rematch appears at the other player'() {
        const [bob, alice, thief] = [player('Bob'), player('Alice'), player('Thief')];
        const { id, token, invite } = await start(bob);
        await enter(alice, id, invite, { loadout: ['old'] });
        assert.equal((await start(bob, { rematch: id })).error, 'unknown', 'only once finished');
        await bob.ask('sync', { id, token, from: 0, messages: [quit] });
        assert.equal((await start(thief, { rematch: id })).error, 'unknown');
        const again = await start(alice, { rematch: id });
        const found = (await bob.ask('list')).matches.find((m) => m.id === again.id);
        assert.equal(found.opponent, 'Alice');
        assert.equal((await enter(bob, again.id, found.token, { loadout: ['new'] })).ok, true);
        assert.deepEqual((await bob.ask('sync', { ...found, full: true })).roster[1].loadout, ['new']);
        assert.equal((await enter(thief, again.id, found.token)).error, 'not-yours');
    },
    async 'names, chat and limits'() {
        const [bob, alice] = [player('Bob'), player('Alice')];
        const { id, token, invite } = await start(bob);
        await enter(alice, id, invite);
        await alice.ask('join', { id, token: invite, seat: { name: 'Alicia', loadout: ['cheat'] } });
        const { opponent, roster } = await bob.ask('sync', { id, token, full: true });
        assert.deepEqual([opponent, roster[1].loadout], ['Alicia', ['cheat']], 'not started yet: the loadout may change');
        await alice.ask('sync', { id, token: invite, from: 0, messages: [pick] });
        await alice.ask('join', { id, token: invite, seat: { name: 'Player4821', loadout: ['late'] } });
        assert.deepEqual((await bob.ask('sync', { id, token, full: true })).roster[1], { side: 'b', controller: 'human', name: 'Alicia', loadout: ['cheat'] });
        const say = (key, text) => bob.ask('sync', { id, token, chat: [{ key, item: { kind: 'text', text } }] });
        assert.equal((await say('00000000000000aa', ' Hi\u0007you ')).chat[0].item.text, 'Hi you');
        assert.equal((await say('00000000000000aa', 'Hi')).chat.length, 1);
        assert.equal((await say('bad', 'Hi')).chat.length, 1);
        assert.equal((await alice.ask('sync', { id, token: invite })).chat.length, 1);
        await start(bob);
        assert.equal((await bob.ask('create', { ...build, seed: 5, settings: {}, seat: { name: 'Bob' } })).error, 'wait');
        const answer = await fetch(`http://127.0.0.1:${port}/correspondence.php?action=sync`, { method: 'POST', body: ' '.repeat(700_000) });
        assert.equal((await answer.json()).error, 'too-big');
    },
};

let failed = 0;
try {
    for (let i = 0; i < 50 && !(await post('list', {}).catch(() => null)); i++) await new Promise((done) => setTimeout(done, 100));
    for (const [label, run] of Object.entries(checks)) {
        await run().then(() => console.log(`ok   ${label}`), (error) => { failed++; console.error(`FAIL ${label}\n${error.stack}`); });
    }
} finally {
    php.kill();
    rmSync(box, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
