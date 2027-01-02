// Checks backend/correspondence.php on a local PHP server: npm run check:correspondence (needs php).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createDecipheriv, createECDH, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { steamTexts, vdfFile } from './gen-steam-notification-texts.mjs';

const box = mkdtempSync(join(tmpdir(), 'correspondence-'));
const port = 8700 + (process.pid % 200);
// no notification leaves this machine: PHP's https is replaced by a file of what would have been sent
const sentFile = join(box, 'sent.txt');
writeFileSync(join(box, 'fake-push.php'), `<?php
class FakePush implements ArrayAccess {
    public $context;
    private string $status = 'HTTP/1.1 201 Created';
    function stream_open($url, $mode, $options, &$opened) {
        if (str_contains($url, '/gone')) $this->status = 'HTTP/1.1 410 Gone';
        file_put_contents(getenv('SENT_FILE'), json_encode(['url' => $url, 'body' => base64_encode(stream_context_get_options($this->context)['http']['content'])]) . "\\n", FILE_APPEND | LOCK_EX);
        return true;
    }
    function stream_read($count) { return ''; }
    function stream_eof() { return true; }
    function stream_stat() { return []; }
    function offsetExists(mixed $at): bool { return $at === 0; }
    function offsetGet(mixed $at): mixed { return $this->status; }
    function offsetSet(mixed $at, mixed $value): void {}
    function offsetUnset(mixed $at): void {}
}
stream_wrapper_unregister('https');
stream_wrapper_register('https', 'FakePush');
`);
// a stand-in for the Steam Web API: it keeps the sessions as Steam would, and every call it got
const steam = { calls: [], sessions: new Map(), tickets: new Map(), mode: 'ok', delay: 0, next: 1000 };
const fakeSteam = createServer((request, response) => {
    let text = '';
    request.on('data', (part) => { text += part; });
    request.on('end', () => {
        const url = new URL(request.url, 'http://steam');
        const fields = Object.fromEntries(request.method === 'POST' ? new URLSearchParams(text) : url.searchParams);
        const method = url.pathname.split('/')[2];
        const input = fields.input_json ? JSON.parse(fields.input_json) : fields;
        steam.calls.push({ method, input, fields, key: request.headers['x-webapi-key'], url: request.url, body: text });
        setTimeout(() => {
            if (steam.mode !== 'ok') return void response.writeHead(steam.mode === 'down' ? 503 : 403).end('no');
            let answer = {};
            if (method === 'AuthenticateUserTicket') {
                const who = steam.tickets.get(input.ticket);
                answer = who ? { params: { result: 'OK', ownersteamid: who.steamid, vacbanned: false, publisherbanned: false, ...who } } : { error: { errorcode: 101, errordesc: 'Invalid ticket' } };
            } else if (method === 'CreateSession') {
                const sessionid = String(++steam.next);
                steam.sessions.set(sessionid, { appid: input.appid, title: input.title, users: input.users });
                answer = { sessionid };
            } else if (method === 'UpdateSession') steam.sessions.set(input.sessionid, { appid: input.appid, title: input.title, users: input.users });
            else if (method === 'DeleteSession') steam.sessions.delete(input.sessionid);
            response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ response: answer }));
        }, steam.delay);
    });
});
await new Promise((done) => fakeSteam.listen(0, '127.0.0.1', done));
const steamKey = randomBytes(16).toString('hex').toUpperCase();
const keyFile = join(box, 'steam.key');
writeFileSync(keyFile, `${steamKey}\n`);
/** everything the server said, to look for the key in */
const said = [];
const logFile = join(box, 'php.log');
const log = openSync(logFile, 'a');
const serve = (at, env = {}) => spawn('php', ['-d', `auto_prepend_file=${join(box, 'fake-push.php')}`, '-d', 'log_errors=1', '-d', 'error_log=', '-S', `127.0.0.1:${at}`, '-t', join(import.meta.dirname, '../backend')], { stdio: ['ignore', log, log], detached: true, env: { ...process.env, CORRESPONDENCE_DIR: box, SENT_FILE: sentFile, PHP_CLI_SERVER_WORKERS: '4', STEAM_KEY_FILE: keyFile, STEAM_API_URL: `http://127.0.0.1:${fakeSteam.address().port}`, ...env } });
const php = serve(port);
// the server's workers outlive it when it alone is stopped, and answer a later run on the same port: the whole group goes
const stop = (server) => {
    try {
        if (process.platform === 'win32') server.kill();
        else process.kill(-server.pid);
    } catch { /* gone already */ }
};
const stopServer = () => stop(php);
process.on('exit', stopServer);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(1));
const post = async (action, body, at = port) => {
    const text = await (await fetch(`http://127.0.0.1:${at}/correspondence.php?action=${action}`, { method: 'POST', body: JSON.stringify(body) })).text();
    said.push(text);
    return JSON.parse(text);
};
const player = (name) => {
    const key = randomBytes(32).toString('hex');
    const ask = async (action, body = {}) => {
        if (action === 'sync') return sync(key, body);
        const answer = await post(action, { key, ...body });
        for (const { token, seat } of (action === 'list' && answer.matches) || []) seatOf.set(token, seat);
        return answer;
    };
    return { key, name, ask };
};
/** the seat of each token handed out */
const seatOf = new Map();
/** 1v1 in short: `from` and `messages` are this seat's, `have` counts the other's; the answer gives `mine` and `theirs` */
const sync = async (key, { from, messages, have = 0, ...body }) => {
    const seat = seatOf.get(body.token) ?? 0;
    const answer = await post('sync', { key, sent: messages ? { [seat]: { from, messages } } : {}, have: seat === 0 ? [0, have] : [have, 0], rev: [0, 0], ...body });
    return answer.ok ? { ...answer, mine: answer.news[seat], count: answer.news[seat].length, theirs: answer.news[1 - seat] } : answer;
};
const duel = (kind) => [{ side: 'a', kind: 'me' }, { side: 'b', kind }];
const build = { version: 1, contentHash: 'c0', build: 'b0' };
const start = async (who, more = {}) => {
    rmSync(join(box, 'quota.json'), { force: true }); // the limits per address have their own check
    const made = await who.ask('create', { ...build, seed: 5, settings: { a: [], b: {} }, seats: duel('friend'), seat: { name: who.name }, blindStart: true, ...more });
    if (!made.ok) return made;
    for (const { seat, token } of made.invites) seatOf.set(token, seat);
    return { ...made, invite: made.invites[0]?.token };
};
const enter = (who, id, token, more = {}) => who.ask('join', { id, token, seat: { name: who.name, ...more } });
/** a browser that asked for notifications, and what reached it (RFC 8291, decrypted as the browser does) */
const browser = (name) => {
    const mine = createECDH('prime256v1');
    const p256dh = mine.generateKeys();
    const auth = randomBytes(16);
    const endpoint = `https://fcm.googleapis.com/fcm/send/${name}`;
    const open = (sealed) => {
        const [salt, theirs] = [sealed.subarray(0, 16), sealed.subarray(21, 86)];
        const secret = hkdfSync('sha256', mine.computeSecret(theirs), auth, Buffer.concat([Buffer.from('WebPush: info\0'), p256dh, theirs]), 32);
        const part = (label, size) => Buffer.from(hkdfSync('sha256', Buffer.from(secret), salt, `Content-Encoding: ${label}\0`, size));
        const box = createDecipheriv('aes-128-gcm', part('aes128gcm', 16), part('nonce', 12));
        box.setAuthTag(sealed.subarray(-16));
        const text = Buffer.concat([box.update(sealed.subarray(86, -16)), box.final()]);
        return JSON.parse(text.subarray(0, text.lastIndexOf(2)).toString());
    };
    return {
        subscription: { endpoint, keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') }, texts: { title: 'Your turn', commander: 'Commander, {{name}}', round: 'Round {{round}}, {{name}}' } },
        async received(count) {
            const all = () => (existsSync(sentFile) ? readFileSync(sentFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []).filter((one) => one.url === endpoint);
            for (let i = 0; i < 20 && all().length < count; i++) await new Promise((done) => setTimeout(done, 50));
            return all().map((one) => open(Buffer.from(one.body, 'base64')));
        },
    };
};
const four = (...kinds) => kinds.map((kind, at) => ({ side: at < 2 ? 'a' : 'b', kind, ...(kind === 'ai' ? { name: 'Foe', aiDifficulty: 'hard' } : {}) }));
const pick = { type: 'action', round: 0, action: { kind: 'chooseCard' } };
const buy = { type: 'action', round: 1, action: { kind: 'buy', anchor: { x: 1.5 } } };
const finish = (round) => ({ type: 'action', round, action: { kind: 'endDeployment' } });
const quit = { type: 'quit', round: 0 };

/** what runs after an answer has no sign of its end: wait for its effect */
const until = async (what, test) => {
    for (let i = 0; i < 300; i++) {
        if (test()) return;
        await new Promise((done) => setTimeout(done, 20));
    }
    assert.fail(`still not there: ${what}`);
};
const pause = (ms = 300) => new Promise((done) => setTimeout(done, ms));
const APP = 4987230;
let accounts = 0;
/** a player of the desktop app, linked with a ticket Steam knows */
const steamPlayer = async (name, appid = APP, steamid = `7656119800000${String(++accounts).padStart(4, '0')}`) => {
    const who = player(name);
    const ticket = randomBytes(40).toString('hex');
    steam.tickets.set(ticket, { steamid });
    rmSync(join(box, 'quota.json'), { force: true });
    assert.deepEqual(await who.ask('steamLink', { ticket, appid }), { ok: true, on: true });
    return { ...who, steamid, ticket };
};
const calls = (method) => steam.calls.filter((one) => one.method === method);
const sessions = () => [...steam.sessions];
const stateOf = (who) => sessions().flatMap(([, session]) => session.users).find((one) => one.steamid === who.steamid);
const shows = (who, state) => until(`${who.name} ${state}`, () => stateOf(who)?.state === state);
/** a clean Steam, reachable again; the sessions of earlier checks are forgotten */
const freshSteam = async () => {
    await pause();
    rmSync(join(box, 'steam'), { recursive: true, force: true });
    Object.assign(steam, { calls: [], mode: 'ok', delay: 0 });
    steam.sessions.clear();
};
/** the minute between two retries has passed */
const later = async (who) => {
    await pause();
    for (const marker of ['paused', 'retried']) rmSync(join(box, 'steam', marker), { force: true });
    await who.ask('list');
};
/** both have chosen and placed round 1: the turn of `first`, who was waiting, comes with the last move */
const playRound = async (first, second) => {
    const match = await start(first);
    const { id, token, invite } = match;
    await enter(second, id, invite);
    await second.ask('sync', { id, token: invite, from: 0, messages: [pick] });
    await first.ask('sync', { id, token, from: 0, messages: [pick, buy, finish(1)] });
    await second.ask('sync', { id, token: invite, from: 1, messages: [finish(1)] });
    return match;
};
const over = { type: 'over', round: 0 };

const checks = {
    async 'a match is played, moves hidden until both have finished'() {
        const [bob, alice] = [player('Bob'), player('Alice')];
        const { id, token, invite } = await start(bob);
        const bobs = (more) => bob.ask('sync', { id, token, ...more });
        const alices = (more) => alice.ask('sync', { id, token: invite, ...more });
        assert.equal((await enter(alice, id, invite)).ok, true);
        assert.deepEqual((await bobs({ full: true })).settings, { a: [], b: {} });
        const chosen = await bobs({ from: 0, messages: [pick] });
        assert.deepEqual([chosen.myTurn, chosen.round], [true, 1], 'he goes on with round 1, whoever he will face');
        assert.deepEqual((await alices({})).theirs, []);
        assert.deepEqual((await alices({ from: 0, messages: [pick] })).theirs, [], 'his commander stays hidden while round 1 runs');
        assert.equal((await bobs({ from: 1, messages: [buy, finish(1)] })).count, 3);
        assert.equal((await bobs({ from: 1, messages: [buy, finish(1)] })).count, 3, 'a repeated send counts once');
        assert.equal((await bobs({ from: 1, messages: [finish(1)] })).error, 'stale');
        assert.equal((await bobs({ from: 9, messages: [finish(1)] })).error, 'stale');
        assert.equal((await bobs({ from: 3, messages: [{ type: 'x', round: 1 }] })).error, 'bad-request');
        assert.deepEqual((await alices({})).theirs, []);
        const seen = await alices({ from: 1, messages: [finish(1)] });
        assert.deepEqual([seen.theirs.length, seen.round], [3, 2]);
        await bobs({ from: 3, messages: [quit] });
        assert.equal((await alices({})).over, true);
    },
    async 'nobody gets ahead of the other to see their moves'() {
        const [bob, alice] = [player('Bob'), player('Alice')];
        const { id, token, invite } = await start(bob);
        const bobs = (from, ...messages) => bob.ask('sync', { id, token, from, messages });
        const alices = (from, ...messages) => alice.ask('sync', { id, token: invite, from, messages });
        await enter(alice, id, invite);
        assert.equal((await alices(0, buy)).error, 'bad-request', 'no round 1 without a commander');
        await alices(0, pick);
        const early = await alices(1, buy, finish(1));
        assert.deepEqual([early.count, early.myTurn], [3, false], 'round 1 does not wait for the other commander');
        assert.equal((await alices(3, { ...buy, round: 2 })).error, 'bad-request', 'round 2 does');
        assert.deepEqual((await bob.ask('sync', { id, token })).theirs, [], 'and he sees neither before he has chosen');
        await bobs(0, pick);
        for (const round of [99999, 2, 0, -1]) assert.equal((await bobs(1, finish(round))).error, 'bad-request', `a made-up end of round ${round}`);
        assert.equal((await bobs(1, finish(1), finish(2), finish(3))).error, 'bad-request', 'nor two rounds ahead');
        assert.equal((await bobs(1, { type: 'battleEnd', round: 1 })).error, 'bad-request', 'nor a battle that was not fought');
        const { theirs, count } = await bob.ask('sync', { id, token });
        assert.deepEqual([theirs, count], [[], 1], 'nothing seen, nothing kept');
        await bobs(1, finish(1));
        assert.equal((await bobs(2, { ...buy, round: 1 })).error, 'bad-request', 'a round already seen stays as it was');
        assert.equal((await bobs(2, { type: 'battleEnd', round: 1 }, { ...buy, round: 2 }, finish(2))).count, 5);
        assert.equal((await bobs(5, { ...buy, round: 3 })).error, 'bad-request', 'round 3 waits for Alice');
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
        assert.deepEqual([match.opponent, match.invites], ['Alice', []]);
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
        const seek = (who, more = {}) => who.ask('find', { ...build, build: undefined, seat: { name: who.name }, ...more });
        assert.equal((await seek(alice)).error, 'none');
        const { id, token } = await start(bob, { seats: duel('anyone') });
        await bob.ask('sync', { id, token, from: 0, messages: [pick] });
        assert.equal((await seek(bob)).error, 'none', 'not against oneself');
        assert.equal((await seek(alice, { version: 2 })).error, 'none', 'only the same version');
        assert.equal((await seek(alice, { build: 'b1' })).error, 'none', 'the desktop app has only its own build');
        const both = await Promise.all([seek(alice), seek(carol)]);
        assert.deepEqual(both.map((one) => one.id ?? one.error).sort(), [id, 'none'].sort());
        const [match] = (await bob.ask('list')).matches;
        assert.deepEqual([match.joined, match.seats[1].open], [true, false]);
        const left = await start(bob, { seats: duel('anyone') });
        await bob.ask('sync', { id: left.id, token: left.token, from: 0, messages: [quit] });
        assert.equal((await seek(alice)).error, 'none', 'given up: no longer offered');
    },
    async 'a rematch appears at the other player'() {
        const [bob, alice, thief] = [player('Bob'), player('Alice'), player('Thief')];
        const { id, token, invite } = await start(bob);
        assert.equal((await start(bob, { rematch: id })).error, 'unknown', 'nobody there yet');
        await enter(alice, id, invite, { loadout: ['old'] });
        await bob.ask('sync', { id, token, from: 0, messages: [quit] });
        assert.equal((await start(thief, { rematch: id })).error, 'unknown');
        const again = await start(alice, { rematch: id });
        const found = (await bob.ask('list')).matches.find((m) => m.id === again.id);
        assert.equal(found.opponent, 'Alice');
        assert.equal((await enter(bob, again.id, found.token, { loadout: ['new'] })).ok, true);
        assert.deepEqual((await bob.ask('sync', { ...found, full: true })).roster[1].loadout, ['new']);
        assert.equal((await enter(thief, again.id, found.token)).error, 'not-yours');
    },
    async "it's your turn: the right player, once, in their own words"() {
        const [bob, alice, thief] = [player('Bob'), player('Alice'), player('Thief')];
        const [bobs, alices, gone] = [browser('bob'), browser('alice'), browser('gone')];
        assert.match((await bob.ask('pushKey')).key, /^[\w-]{87}$/);
        for (const device of [bobs, gone]) assert.equal((await bob.ask('alertOn', device.subscription)).ok, true);
        assert.equal((await alice.ask('alertOn', alices.subscription)).ok, true);
        assert.equal((await thief.ask('alertOn', { ...bobs.subscription, endpoint: 'https://example.com/x' })).error, 'bad-request', 'browser services only');
        const { id, token, invite } = await start(bob);
        await enter(alice, id, invite);
        await alice.ask('sync', { id, token: invite, from: 0, messages: [pick] });
        assert.deepEqual(await bobs.received(1), [], 'it was already his turn');
        await bob.ask('sync', { id, token, from: 0, messages: [pick, buy, finish(1)] });
        await alice.ask('sync', { id, token: invite, from: 1, messages: [finish(1)] });
        const [told, ...more] = await bobs.received(1);
        assert.deepEqual([told, more], [{ match: id, title: 'Your turn', body: 'Round 2, Alice', link: `./?async=${id}.${token}` }, []]);
        assert.deepEqual((await alices.received(1)).map((one) => one.body), ['Round 1, Bob'], 'she had chosen and not placed: told once he has chosen');
        assert.equal((await gone.received(1)).length, 1);
        await new Promise((done) => setTimeout(done, 100));
        const kept = readdirSync(join(box, 'alerts')).map((name) => readFileSync(join(box, 'alerts', name), 'utf8')).join();
        assert.ok(!kept.includes('/gone'), 'a browser that is gone is forgotten');
        await alice.ask('sync', { id, token: invite, from: 2, messages: [quit] });
        const again = await start(alice, { rematch: id });
        const [, rematch] = await bobs.received(2);
        assert.deepEqual([rematch?.match, rematch?.body], [again.id, 'Commander, Alice']);
        await bob.ask('alertOff', bobs.subscription);
        await start(alice, { rematch: id });
        assert.equal((await bobs.received(3)).length, 2, 'turned off');
    },
    async 'who placed nothing yet hears that the other has chosen'() {
        const [bob, alice] = [player('Bob'), player('Alice')];
        const bobs = browser('bob-waits');
        await bob.ask('alertOn', bobs.subscription);
        const { id, token, invite } = await start(bob);
        await bob.ask('sync', { id, token, from: 0, messages: [pick] });
        await enter(alice, id, invite);
        await alice.ask('sync', { id, token: invite, from: 0, messages: [pick] });
        assert.deepEqual((await bobs.received(1)).map((one) => one.body), ['Round 1, Alice']);
        await alice.ask('sync', { id, token: invite, from: 1, messages: [buy, finish(1)] });
        assert.equal((await bobs.received(2)).length, 1, 'once is enough');
        await bob.ask('sync', { id, token, from: 1, messages: [finish(1)] });
        const next = await start(bob);
        await bob.ask('sync', { id: next.id, token: next.token, from: 0, messages: [pick, buy, finish(1)] });
        await enter(alice, next.id, next.invite);
        await alice.ask('sync', { id: next.id, token: next.invite, from: 0, messages: [pick] });
        assert.equal((await bobs.received(2)).length, 1, 'nothing to tell who has finished round 1');
    },
    async 'a match from before the blind start goes on as it was'() {
        const [bob, alice] = [player('Bob'), player('Alice')];
        const { id, token, invite } = await start(bob, { blindStart: undefined });
        await enter(alice, id, invite);
        await bob.ask('sync', { id, token, from: 0, messages: [pick] });
        assert.deepEqual((await alice.ask('sync', { id, token: invite, from: 0, messages: [pick] })).theirs, [pick], 'its build waits for the commanders');
    },
    async 'somebody met before: the same one in every match, and never flooded'() {
        const [bob, alice, carol] = [player('Bob'), player('Alice'), player('Alice')];
        const [first, other] = [await start(bob), await start(bob)];
        await enter(alice, first.id, first.invite);
        await enter(carol, other.id, other.invite);
        const more = await start(bob, { rematch: first.id });
        const rivals = Object.fromEntries((await bob.ask('list')).matches.map((m) => [m.id, m.rival]));
        assert.ok(rivals[first.id] === rivals[more.id] && rivals[first.id] !== rivals[other.id], 'two players of the same name stay two');
        assert.notEqual((await alice.ask('list')).matches[0].rival, rivals[first.id], 'it means nothing to anybody else');
        await start(bob, { rematch: first.id });
        assert.equal((await start(bob, { rematch: first.id })).error, 'unanswered');
        const waiting = (await alice.ask('list')).matches.find((m) => m.id === more.id);
        await alice.ask('sync', { id: more.id, token: waiting.token, from: 0, messages: [pick] });
        assert.equal((await start(bob, { rematch: first.id })).ok, true, 'one was answered');
    },
    async 'a turn is taken back only while nothing of it was seen'() {
        const [bob, alice, thief] = [player('Bob'), player('Alice'), player('Thief')];
        const { id, token, invite } = await start(bob);
        await enter(alice, id, invite);
        await bob.ask('sync', { id, token, from: 0, messages: [pick] });
        assert.equal((await bob.ask('reopen', { id, token })).error, 'too-late', 'a commander is final');
        await alice.ask('sync', { id, token: invite, from: 0, messages: [pick] });
        await bob.ask('sync', { id, token, from: 1, messages: [buy, finish(1)] });
        assert.equal((await thief.ask('reopen', { id, token })).error, 'not-yours');
        assert.equal((await bob.ask('reopen', { id, token })).ok, true);
        assert.deepEqual((await bob.ask('sync', { id, token, full: true })).mine, [pick, buy], 'the purchase stays');
        assert.equal((await bob.ask('reopen', { id, token })).error, 'too-late', 'nothing left to take back');
        await bob.ask('sync', { id, token, from: 2, messages: [finish(1)] });
        await alice.ask('sync', { id, token: invite, from: 1, messages: [finish(1)] });
        assert.equal((await bob.ask('reopen', { id, token })).error, 'too-late', 'the battle is on');
        assert.equal((await alice.ask('reopen', { id, token: invite })).error, 'too-late');
    },
    async 'nobody fills the server, and what is unused goes'() {
        const [bob, alice, carol] = [player('Bob'), player('Alice'), player('Carol')];
        const big = 'x'.repeat(30_000);
        assert.equal((await start(bob, { settings: { big } })).error, 'too-big');
        assert.equal((await start(bob, { seat: { name: 'Bob', loadout: [big] } })).error, 'too-big');
        assert.equal((await start(bob, { build: '../x' })).error, 'bad-request');
        rmSync(join(box, 'quota.json'), { force: true });
        const codes = [];
        for (let i = 0; i < 21; i++) codes.push(await bob.ask('linkCode'));
        assert.deepEqual([codes[19].ok, codes[20].error], [true, 'full']);
        assert.equal((await alice.ask('linkDevice', { code: codes[18].code })).error, 'bad-code', 'only the last code shown works');
        assert.equal((await carol.ask('alertOn', browser('carol').subscription)).error, 'full', 'nor by inventing players');
        const made = [];
        for (let i = 0; i < 20; i++) made.push(await start(bob));
        assert.equal((await start(bob)).error, 'too-many');
        const [alices, open] = [await start(alice), await start(carol, { seats: duel('anyone') })];
        assert.equal((await enter(bob, alices.id, alices.invite)).error, 'too-many', 'entering counts too');
        assert.equal((await bob.ask('find', { ...build, seat: { name: 'Bob' } })).error, 'too-many');
        assert.equal((await enter(bob, made[0].id, made[0].token)).ok, true, 'the matches they have stay open');
        const waiting = JSON.parse(readFileSync(join(box, 'waiting.json'), 'utf8'));
        writeFileSync(join(box, 'waiting.json'), JSON.stringify(waiting.map((one) => (one.id === open.id ? { ...one, at: 0 } : one))));
        const old = new Date(Date.now() - 100 * 24 * 3600_000);
        utimesSync(join(box, 'matches', `${made[1].id}.json`), old, old);
        rmSync(join(box, 'tidied'), { force: true });
        await start(alice);
        const left = (await bob.ask('list')).matches.map((m) => m.id);
        assert.ok(left.includes(made[0].id) && !left.includes(made[1].id), 'ninety days without a move');
        assert.deepEqual((await carol.ask('list')).matches, [], 'nobody came');
    },
    async 'two against two: allies share their plans, the other side sees nothing'() {
        const [bob, alice, carol, dave] = ['Bob', 'Alice', 'Carol', 'Dave'].map(player);
        const { id, token, invites } = await start(bob, { seats: four('me', 'friend', 'friend', 'friend') });
        assert.deepEqual(invites.map(({ seat, side }) => [seat, side]), [[1, 'a'], [2, 'b'], [3, 'b']]);
        const at = [token, ...invites.map((one) => one.token)];
        const team = [bob, alice, carol, dave];
        for (const seat of [1, 2, 3]) assert.equal((await enter(team[seat], id, at[seat])).ok, true);
        const plays = (seat, from, ...messages) => post('sync', { key: team[seat].key, id, token: at[seat], sent: { [seat]: { from, messages } } });
        const seen = async (seat) => (await plays(seat, 0)).news.map((log) => log.length);
        await plays(0, 0, pick);
        assert.deepEqual([await seen(1), await seen(2)], [[1, 0, 0, 0], [0, 0, 0, 0]]);
        assert.equal((await plays(2, 0, buy)).error, 'bad-request');
        for (const seat of [1, 2, 3]) await plays(seat, 0, pick);
        await plays(0, 1, buy, finish(1));
        await plays(2, 1, buy, finish(1));
        await plays(3, 1, finish(1));
        assert.deepEqual([await seen(1), await seen(2)], [[3, 1, 0, 0], [0, 0, 3, 2]], 'one of the four is missing');
        const [{ myTurn, opponent, seats, round }] = (await alice.ask('list')).matches;
        assert.deepEqual([myTurn, opponent, round, seats.map((one) => one.waited)], [true, 'Carol & Dave', 1, [false, true, false, false]]);
        assert.equal((await post('sync', { key: alice.key, id, token: at[1], sent: { 0: { from: 3, messages: [quit] } } })).error, 'stale', 'only her own seat');
        await bob.ask('reopen', { id, token });
        const { news, rev } = await plays(1, 1, finish(1));
        assert.deepEqual([news[0].length, rev], [2, [1, 0, 0, 0]], 'his ally learns that he took his turn back');
        await plays(0, 2, finish(1));
        assert.deepEqual([await seen(1), await seen(2)], [[3, 2, 3, 2], [3, 2, 3, 2]]);
        const again = await start(bob, { rematch: id, seats: four('me', 'friend', 'friend', 'friend') });
        assert.deepEqual((await dave.ask('list')).matches.map((one) => one.id).sort(), [id, again.id].sort(), 'a rematch finds all of them');
    },
    async 'the AI seats are played by one player, and take over from one who gives up'() {
        const [bob, alice, carol] = ['Bob', 'Alice', 'Carol'].map(player);
        const { id, token, invites } = await start(bob, { seats: four('me', 'friend', 'friend', 'ai') });
        const [alices, carols] = invites.map((one) => one.token);
        await enter(alice, id, alices);
        await enter(carol, id, carols);
        const sends = (who, own, sent) => post('sync', { key: who.key, id, token: own, sent });
        const moves = (from, ...messages) => ({ from, messages });
        assert.deepEqual((await sends(alice, alices, { 3: moves(0, pick) })).error, 'stale', 'the AI is not hers');
        const first = await sends(bob, token, { 0: moves(0, pick) });
        assert.deepEqual([first.writes, first.roster[3].controller, first.roster[3].aiDifficulty], [[0], 'ai', 'hard']);
        assert.equal((await sends(carol, carols, { 3: moves(0, quit) })).error, 'bad-request', 'nor does it ever give up');
        await sends(alice, alices, { 1: moves(0, pick) });
        assert.deepEqual((await sends(carol, carols, { 2: moves(0, pick), 3: moves(0, pick) })).writes, [2, 3]);
        await sends(alice, alices, { 1: moves(1, finish(1)) });
        await sends(bob, token, { 0: moves(1, buy, quit) });
        assert.deepEqual((await sends(carol, carols, {})).news[0], [], 'Carol does not learn what he did this round');
        const left = await sends(alice, alices, {});
        assert.deepEqual([left.writes, left.lost, left.myTurn, left.roster[0].controller], [[1, 0], null, true, 'ai'], 'an ally plays it, not the other side');
        const { news } = await sends(alice, alices, { 0: moves(3, finish(1)) });
        assert.deepEqual(news.map((log) => log.length), [4, 2, 0, 0]);
        assert.deepEqual((await sends(carol, carols, { 2: moves(1, finish(1)), 3: moves(1, finish(1)) })).news[0], [pick, buy, quit, finish(1)], 'and gets all of it in order');
        const [his] = (await bob.ask('list')).matches;
        assert.deepEqual([his.over, his.lost], [true, null], 'over for Bob alone');
        assert.equal((await sends(carol, carols, {})).over, false);
        await sends(alice, alices, { 1: moves(2, quit) });
        const { over, lost } = await sends(carol, carols, {});
        assert.deepEqual([over, lost], [true, 'a'], 'nobody is left on that side');
    },
    async 'a match with its own rules: offered to anyone, or filled with the AI'() {
        const [bob, alice, carol] = ['Bob', 'Alice', 'Carol'].map(player);
        const config = { mode: '2v2' };
        const { id, token } = await start(bob, { config, seats: four('me', 'anyone', 'anyone', 'ai') });
        assert.equal((await alice.ask('find', { ...build, seat: { name: 'Alice' } })).error, 'none', '"Play now" stays the standard match');
        assert.deepEqual((await bob.ask('open', build)).matches, [], 'not to himself');
        assert.deepEqual((await alice.ask('open', { ...build, version: 2 })).matches, []);
        const [offered] = (await alice.ask('open', build)).matches.filter((one) => one.id === id);
        assert.deepEqual(offered, { id, names: ['Bob'], seats: 4, free: 2, config });
        assert.equal((await alice.ask('find', { ...build, id, seat: { name: 'Alice' } })).id, id);
        const bots = [0, 1, 2].map((n) => ({ name: `Bot ${n}`, loadout: ['x'] }));
        const [hers] = (await alice.ask('list')).matches;
        assert.equal((await alice.ask('fill', { id, token: hers.token, bots })).error, 'too-late', 'the one who made it decides');
        assert.equal((await bob.ask('fill', { id, token, bots })).ok, true);
        const { roster, writes } = await post('sync', { key: bob.key, id, token, full: true });
        assert.deepEqual([roster.map((one) => one.name), writes], [['Bob', 'Alice', 'Bot 2', 'Foe'], [0, 2, 3]], 'nobody on their side: he plays both');
        assert.equal((await carol.ask('find', { ...build, id, seat: { name: 'Carol' } })).error, 'none');
        for (const seats of [undefined, [], duel('me'), four('me', 'x', 'ai', 'ai'), four('me', 'ai', 'ai', 'ai').map((one) => ({ ...one, side: 'a' }))]) {
            assert.equal((await start(bob, { seats })).error, 'bad-request');
        }
        const objects = [{ side: 'a', kind: {} }, { side: {}, kind: 'ai' }];
        assert.equal((await start(bob, { seats: objects })).error, 'bad-request');
        const odd = { key: bob.key, id, token, sent: [], have: { a: 1 }, rev: 'x' };
        assert.equal((await post('sync', odd)).ok, true);
        assert.equal((await start(bob, { seats: duel('ai').map((one) => ({ ...one, name: 'Foe' })) })).invites.length, 0, 'alone against the AI');
    },
    async 'giving up early or never coming back stops nobody'() {
        const [bob, alice, carol] = ['Bob', 'Alice', 'Carol'].map(player);
        const { id, token } = await start(bob, { config: {}, seats: four('me', 'friend', 'anyone', 'anyone') });
        const { token: hers } = await alice.ask('find', { ...build, id, seat: { name: 'Alice' } });
        const sends = (who, own, sent) => post('sync', { key: who.key, id, token: own, sent });
        await sends(alice, hers, { 2: { from: 0, messages: [quit] } });
        const { lost, over } = await sends(bob, token, {});
        assert.deepEqual([lost, over], [null, false], 'her ally may still come');
        const { token: his } = await carol.ask('find', { ...build, id, seat: { name: 'Carol' } });
        assert.deepEqual((await sends(carol, his, {})).writes, [3, 2]);
        await bob.ask('fill', { id, token, bots: [0, 1].map(() => ({ name: 'Bot' })) });
        await sends(bob, token, { 0: { from: 0, messages: [pick] }, 1: { from: 0, messages: [pick] } });
        assert.equal((await bob.ask('goOn', { id, token })).error, 'too-late', 'she still has time');
        const file = join(box, 'matches', `${id}.json`);
        writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), roundAt: 0 }));
        assert.deepEqual((await bob.ask('list')).matches[0].seats.map((one) => one.late), [false, false, false, true]);
        assert.equal((await carol.ask('goOn', { id, token: his })).error, 'too-late', 'not the one everybody waits for');
        assert.equal((await bob.ask('goOn', { id, token })).ok, true);
        assert.deepEqual([(await sends(bob, token, {})).lost, (await sends(carol, his, {})).over], ['b', true]);
    },
    async 'a move the others could not read is refused'() {
        const [bob, alice] = [player('Bob'), player('Alice')];
        const { id, token, invite } = await start(bob);
        await enter(alice, id, invite);
        const says = (message) => bob.ask('sync', { id, token, from: 0, messages: [message] });
        const long = { type: 'action', round: 0, action: { kind: 'chooseCard', cardId: 'x'.repeat(9000) } };
        for (const message of [{ type: 'action', round: 0 }, { type: 'action', round: 0, action: { kind: {} } }, { type: {}, round: 0 }, 'x', null, long]) {
            assert.equal((await says(message)).error, 'bad-request');
        }
    },
    async 'steam: the account is the one of the ticket, asked once'() {
        await freshSteam();
        const bob = await steamPlayer('Bob');
        await until('the question', () => calls('RequestNotifications').length === 1);
        const [check] = calls('AuthenticateUserTicket');
        assert.deepEqual([check.input.ticket, check.input.appid, check.input.identity], [bob.ticket, String(APP), 'melodan']);
        assert.deepEqual([check.key, check.url.includes(steamKey)], [steamKey, false], 'the key goes in a header, never in the address');
        assert.deepEqual(calls('RequestNotifications')[0].input, { appid: APP, steamid: bob.steamid });
        assert.equal((await bob.ask('steamLink', { ticket: bob.ticket, appid: APP })).ok, true, 'the next launch');
        await pause();
        assert.equal(calls('RequestNotifications').length, 1, 'whatever he answered, not again');
        const link = () => JSON.parse(readFileSync(join(box, 'steam/links', `${createHash('sha256').update(bob.key).digest('hex')}.json`), 'utf8'));
        const thief = player('Thief');
        assert.equal((await thief.ask('steamLink', { ticket: bob.ticket, appid: APP })).error, 'steam', 'a ticket of somebody else');
        assert.equal((await thief.ask('steamLink', { ticket: 'ab'.repeat(20), appid: APP, steamid: bob.steamid })).error, 'steam', 'a made-up ticket, whatever ID comes with it');
        assert.equal((await thief.ask('steamLink', { ticket: bob.ticket, appid: 480 })).error, 'bad-request', 'another game');
        assert.equal((await thief.ask('steamLink', { ticket: 'not hex', appid: APP })).error, 'bad-request');
        const banned = randomBytes(40).toString('hex');
        steam.tickets.set(banned, { steamid: '76561198999999999', publisherbanned: true });
        assert.equal((await thief.ask('steamLink', { ticket: banned, appid: APP })).error, 'steam');
        assert.equal(readdirSync(join(box, 'steam/links')).length, 1, 'none of them is linked');
        assert.equal(link().steamid, bob.steamid);
    },
    async 'steam: your turn, the click, the end; the other one in a browser'() {
        await freshSteam();
        const bob = await steamPlayer('Bob');
        const alice = player('Alice');
        const alices = browser('alice-mixed');
        await alice.ask('alertOn', alices.subscription);
        const { id, token, invite } = await start(bob);
        await enter(alice, id, invite);
        await alice.ask('sync', { id, token: invite, from: 0, messages: [pick] });
        await until('a session', () => steam.sessions.size === 1);
        assert.equal(stateOf(bob).state, 'waiting', 'it was already his turn: no notification, as on the web');
        await bob.ask('sync', { id, token, from: 0, messages: [pick, buy, finish(1)] });
        await alice.ask('sync', { id, token: invite, from: 1, messages: [finish(1)] });
        await shows(bob, 'ready');
        const [[sessionid, session]] = sessions();
        assert.deepEqual(session.title, { token: '#melodan_match', variables: [{ key: 'names', value: 'Bob, Alice' }] });
        assert.deepEqual([stateOf(bob).title.token, stateOf(bob).message], ['#melodan_your_turn', { token: '#melodan_round', variables: [{ key: 'name', value: 'Alice' }, { key: 'round', value: '2' }] }]);
        assert.deepEqual([session.users.length, session.appid], [1, APP], 'the browser player is not in it');
        assert.equal((await alices.received(1)).length, 1, 'and is told by her browser');
        const sent = steam.calls.length;
        for (let i = 0; i < 3; i++) await bob.ask('sync', { id, token });
        await pause();
        assert.equal(steam.calls.length, sent, 'looking again changes nothing');
        assert.deepEqual(await bob.ask('steamOpen', { sessionid }), { ok: true, id, token });
        assert.deepEqual(await alice.ask('steamOpen', { sessionid }), { ok: true, id, token: invite }, 'her own seat, never his');
        assert.equal((await player('Bob').ask('steamOpen', { sessionid })).error, 'not-yours');
        assert.equal((await bob.ask('steamOpen', { sessionid: '1' })).error, 'unknown');
        assert.equal((await bob.ask('steamOpen', { sessionid: '../1' })).error, 'bad-request');
        await bob.ask('sync', { id, token, from: 3, messages: [{ ...buy, round: 2 }, finish(2)] });
        await shows(bob, 'waiting');
        assert.equal(stateOf(bob).title.token, '#melodan_waiting');
        await bob.ask('sync', { id, token, from: 5, messages: [over] });
        await until('nothing left for him', () => steam.sessions.size === 0);
        await alice.ask('sync', { id, token: invite, from: 2, messages: [over] });
        await until('the record goes', () => !existsSync(join(box, 'steam/matches', `${id}.json`)));
        assert.equal((await bob.ask('steamOpen', { sessionid })).error, 'unknown');
    },
    async 'steam: the one who has not seen the end stays notified; giving up ends it for all'() {
        await freshSteam();
        const [bob, alice] = [await steamPlayer('Bob'), await steamPlayer('Alice')];
        const { id, token, invite } = await playRound(bob, alice);
        await shows(bob, 'ready');
        await alice.ask('sync', { id, token: invite, from: 2, messages: [over] });
        await until('she is out', () => !stateOf(alice));
        assert.equal(stateOf(bob).state, 'ready');
        await bob.ask('sync', { id, token, from: 3, messages: [over] });
        await until('all seen', () => steam.sessions.size === 0);
        const other = await playRound(bob, alice);
        await until('a session', () => steam.sessions.size === 1);
        await bob.ask('sync', { id: other.id, token: other.token, from: 3, messages: [quit] });
        await until('given up', () => steam.sessions.size === 0);
        assert.equal(calls('DeleteSession').length, 2);
    },
    async 'steam: two against two, with an AI seat'() {
        await freshSteam();
        const [bob, carol] = [await steamPlayer('Bob'), await steamPlayer('Carol')];
        const alice = player('Alice');
        const { id, token, invites } = await start(bob, { seats: four('me', 'friend', 'friend', 'ai') });
        const at = [token, ...invites.map((one) => one.token)];
        await enter(carol, id, at[1]);
        await enter(alice, id, at[2]);
        const sends = (who, own, sent) => post('sync', { key: who.key, id, token: own, sent });
        await sends(carol, at[1], { 1: { from: 0, messages: [pick] } });
        await sends(alice, at[2], { 2: { from: 0, messages: [pick] }, 3: { from: 0, messages: [pick] } });
        await sends(bob, token, { 0: { from: 0, messages: [pick, finish(1)] } });
        await sends(carol, at[1], { 1: { from: 1, messages: [finish(1)] } });
        await sends(alice, at[2], { 2: { from: 1, messages: [finish(1)] }, 3: { from: 1, messages: [finish(1)] } });
        await until('both are told', () => stateOf(bob)?.state === 'ready' && stateOf(carol)?.state === 'ready');
        assert.deepEqual([steam.sessions.size, sessions()[0][1].users.map((one) => one.steamid).sort()], [1, [bob.steamid, carol.steamid]]);
        await sends(carol, at[1], { 1: { from: 2, messages: [quit] } });
        await until('the AI has her seat', () => !stateOf(carol));
        assert.equal(stateOf(bob).state, 'ready');
    },
    async 'steam: without a key, or with another address than Steam, nothing happens'() {
        await freshSteam();
        const bob = player('Bob');
        const ticket = randomBytes(40).toString('hex');
        rmSync(keyFile);
        try {
            assert.deepEqual(await bob.ask('steamLink', { ticket, appid: APP }), { ok: true, on: false });
            const { id, token } = await start(bob);
            assert.equal((await bob.ask('sync', { id, token, from: 0, messages: [pick] })).ok, true);
            assert.equal((await bob.ask('steamOpen', { sessionid: '5' })).error, 'unknown');
        } finally {
            writeFileSync(keyFile, `${steamKey}\n`);
        }
        for (const [n, host] of ['http://steam.example', 'https://steam.example', 'http://127.0.0.1.example:80', 'http://127.0.0.1:80@steam.example'].entries()) {
            const other = serve(port + 200 + n, { STEAM_API_URL: host });
            try {
                let answer;
                for (let i = 0; i < 50 && !answer; i++) answer = await post('steamLink', { key: bob.key, ticket, appid: APP }, port + 200 + n).catch(() => pause(100));
                assert.deepEqual(answer, { ok: true, on: false }, host);
            } finally {
                stop(other);
            }
        }
        assert.deepEqual([steam.calls, existsSync(join(box, 'steam/links'))], [[], false]);
    },
    async 'steam: down or refusing, no move suffers and it is made up later'() {
        await freshSteam();
        const [bob, alice] = [await steamPlayer('Bob'), await steamPlayer('Alice')];
        await until('both asked', () => calls('RequestNotifications').length === 2);
        steam.mode = 'down';
        const { id, token } = await playRound(bob, alice);
        await pause();
        assert.deepEqual([steam.sessions.size, calls('CreateSession').length], [0, 1], 'one try, then left alone for a while');
        assert.equal((await player('Carol').ask('steamLink', { ticket: 'cd'.repeat(40), appid: APP })).error, 'steam');
        steam.mode = 'ok';
        await later(bob);
        await shows(bob, 'ready');
        steam.mode = 'refused';
        const before = steam.calls.length;
        await bob.ask('sync', { id, token, from: 3, messages: [quit] });
        await pause();
        assert.deepEqual([steam.sessions.size, steam.calls.length - before], [1, 1], 'a refused key: not asked again and again');
        steam.mode = 'ok';
        await later(alice);
        await until('cleaned up', () => steam.sessions.size === 0);
    },
    async 'steam: a slow Steam holds up no turn'() {
        await freshSteam();
        const [bob, alice] = [await steamPlayer('Bob'), await steamPlayer('Alice')];
        await pause();
        steam.delay = 2500;
        const times = [];
        const timed = async (ask) => {
            const from = performance.now();
            assert.equal((await ask()).ok, true);
            times.push(performance.now() - from);
        };
        let match;
        await timed(async () => (match = await start(bob)));
        const { id, token, invite } = match;
        await timed(() => enter(alice, id, invite));
        await timed(() => alice.ask('sync', { id, token: invite, from: 0, messages: [pick] }));
        await timed(() => bob.ask('sync', { id, token, from: 0, messages: [pick, buy, finish(1)] }));
        await timed(() => alice.ask('sync', { id, token: invite, from: 1, messages: [finish(1)] }));
        for (let i = 0; i < 4; i++) await timed(() => bob.ask('sync', { id, token }));
        const worst = Math.max(...times);
        console.log(`     Steam answers after ${steam.delay} ms, slowest of ${times.length} requests: ${worst.toFixed(0)} ms`);
        assert.ok(worst < 1000, `a request waited ${worst.toFixed(0)} ms`);
        await until('the newest state arrives', () => stateOf(bob)?.state === 'ready' && stateOf(alice)?.state === 'ready');
        assert.equal(steam.sessions.size, 1, 'one session, not one per move');
        steam.delay = 0;
    },
    async 'steam: another account, the playtest, and matches that expire'() {
        await freshSteam();
        const bob = await steamPlayer('Bob', 5115110);
        const { id } = await start(bob);
        await bob.ask('sync', { id, token: (await bob.ask('list')).matches.find((one) => one.id === id).token });
        await until('a session of the playtest', () => sessions()[0]?.[1].appid === 5115110);
        const other = await steamPlayer('Bob', 5115110);
        const ticket = randomBytes(40).toString('hex');
        steam.tickets.set(ticket, { steamid: other.steamid });
        await bob.ask('steamLink', { ticket, appid: 5115110 });
        await until('the new account takes over', () => !stateOf(bob) && stateOf(other));
        const old = new Date(Date.now() - 100 * 24 * 3600_000);
        utimesSync(join(box, 'matches', `${id}.json`), old, old);
        rmSync(join(box, 'tidied'), { force: true });
        rmSync(join(box, 'quota.json'), { force: true });
        await start(player('Carol'));
        await later(bob);
        await until('cleaned up', () => steam.sessions.size === 0);
    },
    async 'steam: the texts for Steamworks are those of the game, and the key is nowhere'() {
        assert.equal(readFileSync(vdfFile, 'utf8'), steamTexts(), 'node scripts/gen-steam-notification-texts.mjs');
        const used = readFileSync(join(import.meta.dirname, '../backend/steam.php'), 'utf8').match(/#melodan_\w+/g);
        for (const token of used) assert.ok(steamTexts().includes(`"${token.slice(1)}"`), token);
        const kept = readdirSync(box, { recursive: true, withFileTypes: true }).filter((one) => one.isFile() && one.name !== 'steam.key').map((one) => readFileSync(join(one.parentPath, one.name), 'utf8'));
        const logged = readFileSync(logFile, 'utf8');
        assert.ok(logged.includes('steam: status 503') && logged.includes('steam: status 403'), 'failures are logged');
        for (const text of [...said, ...kept, logged]) assert.ok(!text.includes(steamKey), 'the key left its file');
        assert.ok(!/Warning|Fatal error|Deprecated|Notice:/.test(logged), logged.split('\n').filter((line) => /Warning|Fatal|Deprecated|Notice:/.test(line)).join('\n'));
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
        assert.equal((await bob.ask('create', { ...build, seed: 5, settings: {}, seats: duel('friend'), seat: { name: 'Bob' } })).error, 'wait');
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
    stopServer();
    fakeSteam.close();
    fakeSteam.closeAllConnections();
    rmSync(box, { recursive: true, force: true });
}
process.exitCode = failed ? 1 : 0;
