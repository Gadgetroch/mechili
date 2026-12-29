/**
 * Sealed deployment (`GameSettings.sealedDeploy`, star 1v1): the player facing
 * the host sends each build action as an envelope the host stores but cannot
 * read, and hands over the round's key once the host has committed to its own
 * deployment. No DOM, no network — Game carries the messages.
 *
 * Nothing is ever held back by the sender, and every envelope keeps its place
 * in the seat's `seq`: that is what makes a lost connection harmless. No path
 * here may stall a round: whatever cannot be opened is played without.
 */
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { isBuildMessage } from './actionCheck';
import type { LoggedAction } from './actions';
import type { NetMessage } from './net';
import type { SeatId } from './seats';

export type BuildMessage = Extract<NetMessage, { type: 'action' | 'undo' }>;

export interface SealedEnvelope {
    round: number;
    seq: number;
    /** hash of the round's key: one key, so one reading */
    commit: string;
    nonce: string;
    box: string;
    /** the sender's lock-in: nothing of this round may follow it */
    lock?: boolean;
}

/** envelopes are padded, so their size says little about their content */
const PAD = 256;
/** how long the key may be missing before it is asked for again, then given up on */
export const KEY_REMIND_S = 10;
export const KEY_GIVE_UP_S = 20;

const isLock = (msg: BuildMessage): boolean => msg.type === 'action' && msg.action.kind === 'endDeployment';
const header = (round: number, seat: SeatId, seq: number, lock: boolean): Uint8Array => utf8ToBytes(`${round}:${seat}:${seq}:${lock ? 1 : 0}`);

export const randomHex = (bytes: number): string => bytesToHex(randomBytes(bytes));
export const roundKey = (secret: string, round: number): string =>
    bytesToHex(hkdf(sha256, hexToBytes(secret), undefined, utf8ToBytes(`melodan.deploy.${round}`), 32));
export const keyCommit = (key: string): string => bytesToHex(sha256(utf8ToBytes(key)));

/** `t` = the sender's log time, kept for its own catch-up after a reconnect */
export function sealMessage(secret: string, seat: SeatId, msg: BuildMessage, t?: number): SealedEnvelope {
    const key = roundKey(secret, msg.round);
    const json = JSON.stringify({ seat, t, m: msg });
    const length = utf8ToBytes(json).length;
    // trailing spaces: still the same JSON
    const plain = utf8ToBytes(json + ' '.repeat(Math.ceil(length / PAD) * PAD - length));
    const nonce = randomBytes(24);
    const lock = isLock(msg);
    const box = xchacha20poly1305(hexToBytes(key), nonce, header(msg.round, seat, msg.seq, lock)).encrypt(plain);
    return { round: msg.round, seq: msg.seq, commit: keyCommit(key), nonce: bytesToHex(nonce), box: bytesToHex(box), ...(lock ? { lock } : {}) };
}

/** null for anything that is not exactly what its header says: wrong key, altered, moved */
export function openEnvelope(key: string, seat: SeatId, env: SealedEnvelope): { msg: BuildMessage; t?: number } | null {
    try {
        const cipher = xchacha20poly1305(hexToBytes(key), hexToBytes(env.nonce), header(env.round, seat, env.seq, !!env.lock));
        const inner = JSON.parse(new TextDecoder().decode(cipher.decrypt(hexToBytes(env.box))));
        const msg = inner.m as BuildMessage;
        if (inner.seat !== seat || msg.round !== env.round || msg.seq !== env.seq) return null;
        if ((msg.type !== 'action' && msg.type !== 'undo') || !isBuildMessage(msg) || isLock(msg) !== !!env.lock) return null;
        return { msg, t: typeof inner.t === 'number' ? inner.t : undefined };
    } catch {
        return null;
    }
}

/** key order and the `team` label (local to each machine) out of the way */
function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical);
    if (typeof value !== 'object' || value === null) return value;
    const entries = Object.entries(value).filter(([k, v]) => k !== 'team' && v !== undefined && v !== null);
    return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]));
}

/** what the host commits to: its side's actions of the round, seat by seat */
export function sideDigest(salt: string, log: readonly LoggedAction[], seats: readonly SeatId[], round: number): string {
    const of = (seat: SeatId) => log.filter((e) => e.round === round && e.action.seat === seat).map((e) => canonical(e.action));
    return bytesToHex(sha256(utf8ToBytes(salt + JSON.stringify(seats.map(of)))));
}

/** host: what has arrived from the sealed seat for one round and is not applied yet */
export class SealStore {
    round = 0;
    /** the seat locked in: nothing more is taken from it this round */
    locked = false;
    private queue: (SealedEnvelope | BuildMessage)[] = [];
    private commit: string | null = null;
    private key: string | null = null;
    private lastSeq: number | null = null;
    /** an envelope did not open: the rest of the round is dropped */
    private broken = false;
    private lockSeq: number | null = null;
    private lockGiven = false;
    private waited = 0;
    private reminded = false;

    constructor(private readonly seat: SeatId) {}

    /** move on to `round`; false for one already past */
    private at(round: number): boolean {
        if (!Number.isInteger(round) || round < this.round) return false;
        if (round > this.round) this.clear(round);
        return true;
    }

    clear(round: number): void {
        this.round = round;
        this.queue = [];
        this.commit = this.key = this.lastSeq = this.lockSeq = null;
        this.locked = this.broken = this.lockGiven = this.reminded = false;
        this.waited = 0;
    }

    add(env: SealedEnvelope): boolean {
        if (!this.at(env.round) || this.locked || typeof env.commit !== 'string') return false;
        if (this.commit !== null && env.commit !== this.commit) return false;
        this.commit = env.commit;
        this.queue.push(env);
        this.note(env.seq, !!env.lock);
        return true;
    }

    /** a cleartext message behind pending envelopes waits its turn */
    addPlain(msg: BuildMessage): boolean {
        if (!this.at(msg.round) || this.locked) return false;
        this.queue.push(msg);
        this.note(msg.seq, isLock(msg));
        return true;
    }

    private note(seq: number, lock: boolean): void {
        if (!lock) return;
        this.locked = true;
        this.lockSeq = seq;
    }

    setKey(round: number, key: string): boolean {
        if (!this.at(round) || typeof key !== 'string' || key.length !== 64) return false;
        if (this.commit !== null && keyCommit(key) !== this.commit) return false;
        this.key = key;
        return true;
    }

    /** whether something is still waiting to be opened */
    get pending(): boolean {
        return this.queue.length > 0;
    }

    /** the envelopes the sender may need back after a reconnect */
    envelopes(round: number): SealedEnvelope[] {
        return round === this.round ? this.queue.filter((q): q is SealedEnvelope => 'box' in q) : [];
    }

    /** what can be applied now, in order of arrival */
    take(): BuildMessage[] {
        const out: BuildMessage[] = [];
        // a key that came before the first envelope was not checked yet
        if (this.key !== null && this.commit !== null && keyCommit(this.key) !== this.commit) this.key = null;
        while (this.queue.length > 0) {
            const item = this.queue[0]!;
            if (this.broken) {
                this.queue = [];
            } else if (!('box' in item)) {
                this.queue.shift();
                out.push(item);
                this.lastSeq = item.seq;
                if (isLock(item)) this.lockGiven = true;
            } else if (this.key === null) {
                break;
            } else {
                const open = openEnvelope(this.key, this.seat, item);
                if (!open || (this.lastSeq !== null && item.seq !== this.lastSeq + 1)) {
                    this.broken = true;
                    continue;
                }
                this.queue.shift();
                out.push(open.msg);
                this.lastSeq = item.seq;
                if (item.lock) this.lockGiven = true;
            }
        }
        if (this.broken && this.locked && !this.lockGiven) out.push(this.bareLock());
        return out;
    }

    get isBroken(): boolean {
        return this.broken;
    }

    /** give up on the content: the round goes on with the lock-in alone */
    abandon(): BuildMessage[] {
        this.queue = [];
        this.broken = this.locked = true;
        return this.lockGiven ? [] : [this.bareLock()];
    }

    private bareLock(): BuildMessage {
        this.lockGiven = true;
        const seq = this.lockSeq ?? (this.lastSeq ?? 0) + 1;
        // Game stamps the real team and seat
        return { type: 'action', round: this.round, seq, action: { kind: 'endDeployment', team: 'enemy', seat: this.seat } };
    }

    /** the host's commitment is out: count how long the key is missing */
    wait(dtSeconds: number): 'remind' | 'give-up' | null {
        if (!this.locked || !this.pending) return null;
        this.waited += dtSeconds;
        if (this.waited >= KEY_GIVE_UP_S) return 'give-up';
        if (this.waited < KEY_REMIND_S || this.reminded) return null;
        this.reminded = true;
        return 'remind';
    }
}

const SECRET_KEY = 'melodan.sealSecret';

/** sender: this match's secret, kept across a reload (one match at a time) */
export function sealSecret(seed: number, seat: SeatId): string {
    const id = `${seed}:${seat}`;
    try {
        const saved = JSON.parse(localStorage.getItem(SECRET_KEY) ?? 'null');
        if (saved?.id === id && typeof saved.secret === 'string') return saved.secret;
    } catch {
        // unreadable: a new one below
    }
    const secret = randomHex(32);
    try {
        localStorage.setItem(SECRET_KEY, JSON.stringify({ id, secret }));
    } catch {
        // no storage: a reload loses the secret, and the host is told to reset
    }
    return secret;
}
