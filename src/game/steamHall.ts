/**
 * The hall: one public Steam lobby every running copy of the game sits in while it is NOT in a
 * match lobby — in the menu, and during single player. It exists because there are very few
 * players: a room nobody sees is a room nobody joins. In the hall you see who else is around,
 * can talk to them, see who is waiting in a room right now, and challenge someone directly.
 *
 * Shape:
 * - The hall is a Steam lobby tagged `game: HALL_GAME` (not 'melodan', so room lists and quick
 *   match never mistake it for a match). The biggest one is joined; none → one is opened. Two
 *   halls that happen to exist at once drift together: members of the smaller (on a tie: the
 *   one with the higher id) move over.
 * - Who is there is the lobby's member list. Names, status and chat go over P2P, relayed by the
 *   lobby OWNER (a star, like the match rooms): members talk to the owner only, and the owner
 *   sends everyone the roster and each line said. Steam hands ownership on when the owner
 *   leaves; everyone then says hello to the new owner, who already holds the last roster.
 * - The runtime holds ONE lobby at a time and leaving one closes every P2P connection, so the
 *   hall steps aside whenever a match lobby opens (net-steam calls `suspend`) and comes back
 *   once it is gone (`released`) — see net-steam's openMatchLobby.
 * - Open match rooms (waiting for an opponent) come from Steam's lobby list, polled while here.
 * - A challenge: the challenger opens a room reserved for the other player, then tells them its
 *   lobby id directly over P2P (no lobby shared any more by then; P2P only needs the account).
 *
 * Nothing here is part of a match or the simulation: it is menu presence only.
 */

import { lobby, steam } from 'steam-electron-build/native';
import { CHAT_COOLDOWN_MS, CHAT_TEXT_LIMIT, emoteById, type ChatItem } from './emotes';
import { GAME_VERSION } from './net';
import { HALL_GAME, onLobbyChatUpdate, sendSteamRaw, setHallHooks, steamMatchLobbyActive } from './net-steam';

/** bumped when the hall's messages change shape: halls of other protocols are never joined */
const HALL_PROTO = '1';
/** Steam's largest lobby */
const HALL_SIZE = 250;
/** how often the lobby list is read (open rooms, a second hall): it is a Steam web request */
const LIST_POLL_MS = 20_000;
/** a member re-says hello this often, so a roster the owner lost (handover) heals by itself */
const HELLO_EVERY_MS = 45_000;
/** after the match lobby is gone, a moment before coming back (a rematch may open the next) */
const RESUME_DELAY_MS = 1500;
const NAME_LIMIT = 32;
const BACKLOG_LINES = 30;
const MUTE_KEY = 'melodan-hall-muted';

export type HallStatus = 'menu' | 'solo';

export interface HallMember {
    id: string;
    name: string;
    status: HallStatus;
    me: boolean;
    /** plays this build — only then can a challenge be played */
    sameBuild: boolean;
}

export interface HallLine {
    /** rises by one per line this client learned of, so a view can tell new from shown */
    seq: number;
    id: string;
    name: string;
    item: ChatItem;
    at: number;
}

/** a match room someone opened and waits in */
export interface HallRoom {
    lobbyId: string;
    host: string;
    owner: string;
    mode: '1v1' | '2v2';
    members: number;
    limit: number;
    /** opened for us by a challenge (that notice says so already) */
    forMe: boolean;
}

export type HallEvent =
    | { kind: 'joined'; member: HallMember }
    | { kind: 'said'; line: HallLine }
    | { kind: 'room'; room: HallRoom }
    | { kind: 'challenge'; from: string; name: string; lobbyId: string; mode: '1v1' | '2v2' }
    | { kind: 'declined'; name: string };

type Wire = { type: string } & Record<string, unknown>;

function cleanName(v: unknown): string {
    return typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, NAME_LIMIT) : '';
}

function cleanStatus(v: unknown): HallStatus {
    return v === 'solo' ? 'solo' : 'menu';
}

function cleanItem(v: unknown): ChatItem | null {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    if (o.kind === 'emote' && typeof o.id === 'string' && emoteById(o.id)) return { kind: 'emote', id: o.id };
    if (o.kind === 'text' && typeof o.text === 'string') {
        const text = o.text.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, CHAT_TEXT_LIMIT);
        return text ? { kind: 'text', text } : null;
    }
    return null;
}

function loadMuted(): Set<string> {
    try {
        const raw = JSON.parse(localStorage.getItem(MUTE_KEY) ?? '[]');
        return new Set(Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []);
    } catch {
        return new Set();
    }
}

class SteamHall {
    /** the hall lobby we are in, null when out (suspended, not wanted, or not found yet) */
    private hallId: string | null = null;
    private owner = '';
    private me = '';
    private members = new Set<string>();
    /** what each member said about themself (name, status) — the owner's truth, a copy elsewhere */
    private profiles = new Map<string, { name: string; status: HallStatus; v: string }>();
    private lines: HallLine[] = [];
    private lineSeq = 0;
    private rooms: HallRoom[] = [];
    /** lobby ids of rooms already announced, so each `room` event fires once */
    private announcedRooms = new Set<string>();
    /** members of every match lobby in the list (running and waiting) — "playing right now" */
    private playingCount = 0;
    private readonly muted = loadMuted();

    private wanted = false;
    private status: HallStatus = 'menu';
    private name = '';
    /** serialises every lobby move: join, leave, merge never overlap */
    private queue: Promise<void> = Promise.resolve();
    private listTimer: ReturnType<typeof setInterval> | null = null;
    private helloTimer: ReturnType<typeof setInterval> | null = null;
    private resumeTimer: ReturnType<typeof setTimeout> | null = null;
    private rosterTimer: ReturnType<typeof setTimeout> | null = null;
    private unsubscribeLobby: (() => void) | null = null;
    private lastSaid = -Infinity;
    /** owner side: last relayed line per sender, the receive-side clamp */
    private readonly lastHeard = new Map<string, number>();
    /** members seen in the roster before, so `joined` fires for newcomers only */
    private seenMembers = new Set<string>();
    private firstRoster = true;
    private readonly listeners = new Set<(e: HallEvent | null) => void>();

    constructor() {
        if (!steam.isAvailable()) return;
        setHallHooks({
            suspend: () => this.suspend(),
            released: () => this.scheduleResume(),
            receive: (from, msg) => this.receive(from, msg),
        });
    }

    // ── public surface ──────────────────────────────────────────────────────

    get available(): boolean {
        return steam.isAvailable();
    }

    get active(): boolean {
        return this.hallId !== null;
    }

    get lobbyId(): string | null {
        return this.hallId;
    }

    /** the hall's members, me first, then by name */
    memberList(): HallMember[] {
        const list = [...this.members].map((id) => ({
            id,
            name: this.profiles.get(id)?.name || '…',
            status: this.profiles.get(id)?.status ?? 'menu',
            me: id === this.me,
            sameBuild: id === this.me || this.profiles.get(id)?.v === String(GAME_VERSION),
        }));
        return list.sort((a, b) => Number(b.me) - Number(a.me) || a.name.localeCompare(b.name));
    }

    chatLines(): readonly HallLine[] {
        return this.lines;
    }

    openRooms(): readonly HallRoom[] {
        return this.rooms;
    }

    /** everyone in the hall plus everyone in a match lobby */
    onlineCount(): number {
        return this.members.size + this.playingCount;
    }

    isMuted(id: string): boolean {
        return this.muted.has(id);
    }

    setMuted(id: string, muted: boolean): void {
        if (muted) this.muted.add(id);
        else this.muted.delete(id);
        try {
            localStorage.setItem(MUTE_KEY, JSON.stringify([...this.muted]));
        } catch {
            /* ignore */
        }
        this.emit(null);
    }

    /** `null` = something changed (roster, rooms, count); otherwise the event itself */
    subscribe(listener: (e: HallEvent | null) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** whether we should be in the hall right now (menu or single player, no online match) */
    setWanted(wanted: boolean): void {
        if (!this.available || wanted === this.wanted) return;
        this.wanted = wanted;
        if (wanted) this.scheduleResume(0);
        else void this.suspend();
    }

    setProfile(name: string, status: HallStatus): void {
        const n = cleanName(name);
        if (n === this.name && status === this.status) return;
        this.name = n;
        this.status = status;
        if (this.hallId) this.sayHello();
    }

    say(item: ChatItem): boolean {
        if (!this.hallId) return false;
        const clean = cleanItem(item);
        if (!clean) return false;
        const now = performance.now();
        if (now - this.lastSaid < CHAT_COOLDOWN_MS) return false;
        this.lastSaid = now;
        if (this.owner === this.me) this.relayLine(this.me, clean);
        else sendSteamRaw(this.owner, { type: 'hallSay', item: clean });
        return true;
    }

    /** a room was opened for `to` (see main.ts's challenge flow): tell them where */
    sendChallenge(to: string, lobbyId: string, mode: '1v1' | '2v2'): void {
        sendSteamRaw(to, { type: 'hallChallenge', lobbyId, mode, name: this.name, v: String(GAME_VERSION) });
    }

    declineChallenge(to: string): void {
        sendSteamRaw(to, { type: 'hallChallengeNo', name: this.name });
    }

    /** is this lobby a hall we know of (a friend's "Join Game" may point here) */
    isHall(lobbyId: string): boolean {
        return lobbyId === this.hallId;
    }

    // ── moving between lobbies ──────────────────────────────────────────────

    private enqueue(op: () => Promise<void>): Promise<void> {
        const run = this.queue.then(op).catch((e: unknown) => console.warn('[hall]', e));
        this.queue = run;
        return run;
    }

    private scheduleResume(delay = RESUME_DELAY_MS): void {
        if (this.resumeTimer) clearTimeout(this.resumeTimer);
        this.resumeTimer = setTimeout(() => {
            this.resumeTimer = null;
            if (this.wanted && !steamMatchLobbyActive() && !this.hallId) void this.enqueue(() => this.enter());
        }, delay);
    }

    private canEnter(): boolean {
        return this.wanted && !steamMatchLobbyActive();
    }

    /** step aside: resolved once the hall's lobby is left (net-steam awaits this) */
    suspend(): Promise<void> {
        if (this.resumeTimer) clearTimeout(this.resumeTimer);
        this.resumeTimer = null;
        return this.enqueue(async () => {
            if (!this.hallId) return;
            await this.leaveHall();
        });
    }

    private async enter(): Promise<void> {
        if (!this.canEnter() || this.hallId) return;
        if (!this.me) this.me = String(await steam.getSteamId());
        const list = await lobby.getLobbies();
        this.readRooms(list);
        if (!this.canEnter()) return;
        const halls = list
            .filter((r) => r.data.game === HALL_GAME && r.data.proto === HALL_PROTO && r.memberCount > 0)
            .sort((a, b) => b.memberCount - a.memberCount || (a.id < b.id ? -1 : 1));
        for (const hall of halls) {
            if ((hall.memberLimit ?? HALL_SIZE) <= hall.memberCount) continue;
            const room = await lobby.join(hall.id);
            if (!this.canEnter()) {
                if (room) await lobby.leave();
                return;
            }
            if (room) {
                this.joined(room.id, room.owner);
                return;
            }
        }
        const room = await lobby.create('public', HALL_SIZE);
        if (!room) return;
        if (!this.canEnter()) {
            await lobby.leave();
            return;
        }
        await lobby.mergeFullData({ game: HALL_GAME, proto: HALL_PROTO });
        this.joined(room.id, room.owner);
    }

    private joined(id: string, owner: string): void {
        this.hallId = id;
        this.owner = owner;
        this.members = new Set([this.me]);
        this.profiles.set(this.me, { name: this.name, status: this.status, v: String(GAME_VERSION) });
        this.unsubscribeLobby = onLobbyChatUpdate((u) => {
            if (u.lobby === this.hallId) void this.refreshMembers();
        });
        void this.refreshMembers();
        this.sayHello();
        this.listTimer = setInterval(() => void this.pollList(), LIST_POLL_MS);
        this.helloTimer = setInterval(() => this.sayHello(), HELLO_EVERY_MS);
        this.emit(null);
    }

    private async leaveHall(): Promise<void> {
        this.unsubscribeLobby?.();
        this.unsubscribeLobby = null;
        if (this.listTimer) clearInterval(this.listTimer);
        if (this.helloTimer) clearInterval(this.helloTimer);
        if (this.rosterTimer) clearTimeout(this.rosterTimer);
        this.listTimer = this.helloTimer = this.rosterTimer = null;
        this.hallId = null;
        this.members = new Set();
        this.firstRoster = true;
        this.seenMembers.clear();
        await lobby.leave();
        this.emit(null);
    }

    private async refreshMembers(): Promise<void> {
        const hall = this.hallId;
        if (!hall) return;
        const [ids, owner] = await Promise.all([lobby.getMembers(), lobby.getOwner()]);
        if (this.hallId !== hall) return;
        this.members = new Set(ids.map(String));
        this.members.add(this.me);
        for (const id of [...this.profiles.keys()]) if (!this.members.has(id)) this.profiles.delete(id);
        const ownerChanged = !!owner && owner !== this.owner;
        if (owner) this.owner = owner;
        if (ownerChanged && this.owner !== this.me) this.sayHello();
        if (this.owner === this.me) this.queueRoster();
        this.emit(null);
    }

    private async pollList(): Promise<void> {
        if (!this.hallId) return;
        const list = await lobby.getLobbies();
        if (!this.hallId) return;
        this.readRooms(list);
        // two halls at once (both opened in the same moment, or a split): the smaller moves over
        const mine = list.find((r) => r.id === this.hallId);
        const myCount = mine?.memberCount ?? this.members.size;
        const better = list.find(
            (r) =>
                r.id !== this.hallId &&
                r.data.game === HALL_GAME &&
                r.data.proto === HALL_PROTO &&
                r.memberCount > 0 &&
                r.memberCount < (r.memberLimit ?? HALL_SIZE) &&
                (r.memberCount > myCount || (r.memberCount === myCount && r.id < this.hallId!)),
        );
        if (!better) return;
        void this.enqueue(async () => {
            if (!this.hallId || !this.canEnter()) return;
            await this.leaveHall();
            if (!this.canEnter()) return;
            const room = await lobby.join(better.id);
            if (room && this.canEnter()) this.joined(room.id, room.owner);
            else if (room) await lobby.leave();
            else await this.enter();
        });
    }

    private readRooms(list: Awaited<ReturnType<typeof lobby.getLobbies>>): void {
        const version = String(GAME_VERSION);
        let playing = 0;
        const rooms: HallRoom[] = [];
        for (const r of list) {
            if (r.data.game !== 'melodan') continue;
            playing += r.memberCount;
            if (r.owner === this.me) continue;
            if (r.data.version && r.data.version !== version) continue;
            if (r.data.round) continue;
            if (r.data.reserved && r.data.reserved !== this.me) continue;
            const mode = r.data.mode === '2v2' ? '2v2' : '1v1';
            const limit = r.memberLimit ?? (mode === '2v2' ? 4 : 2);
            if (r.memberCount >= limit) continue;
            rooms.push({ lobbyId: r.id, host: cleanName(r.data.host) || 'Steam', owner: r.owner, mode, members: r.memberCount, limit, forMe: !!r.data.reserved });
        }
        this.rooms = rooms;
        this.playingCount = playing;
        for (const room of rooms) {
            if (this.announcedRooms.has(room.lobbyId)) continue;
            this.announcedRooms.add(room.lobbyId);
            if (!room.forMe) this.emit({ kind: 'room', room });
        }
        this.emit(null);
    }

    // ── messages ────────────────────────────────────────────────────────────

    private sayHello(): void {
        if (!this.hallId) return;
        this.profiles.set(this.me, { name: this.name, status: this.status, v: String(GAME_VERSION) });
        if (this.owner === this.me) this.queueRoster();
        else sendSteamRaw(this.owner, { type: 'hallHi', name: this.name, status: this.status, v: String(GAME_VERSION) });
        this.emit(null);
    }

    /** owner: the roster to everyone, a little later (a burst of hellos is one send) */
    private queueRoster(): void {
        if (this.rosterTimer) return;
        this.rosterTimer = setTimeout(() => {
            this.rosterTimer = null;
            if (!this.hallId || this.owner !== this.me) return;
            const list = [...this.members].map((id) => ({
                id,
                name: this.profiles.get(id)?.name ?? '',
                status: this.profiles.get(id)?.status ?? 'menu',
                v: this.profiles.get(id)?.v ?? '',
            }));
            this.broadcast({ type: 'hallRoster', list });
            this.noticeNewcomers();
        }, 400);
    }

    private broadcast(msg: Wire): void {
        for (const id of this.members) if (id !== this.me) sendSteamRaw(id, msg);
    }

    private relayLine(from: string, item: ChatItem): void {
        const line: HallLine = { seq: ++this.lineSeq, id: from, name: this.profiles.get(from)?.name || '…', item, at: Date.now() };
        this.broadcast({ type: 'hallSaid', id: line.id, name: line.name, item, at: line.at });
        this.addLine(line);
    }

    private addLine(line: HallLine): void {
        this.lines.push(line);
        if (this.lines.length > BACKLOG_LINES) this.lines.shift();
        if (!this.muted.has(line.id)) this.emit({ kind: 'said', line });
    }

    private noticeNewcomers(): void {
        for (const m of this.memberList()) {
            if (this.seenMembers.has(m.id) || !this.profiles.get(m.id)?.name) continue;
            this.seenMembers.add(m.id);
            if (!this.firstRoster && !m.me) this.emit({ kind: 'joined', member: m });
        }
        this.firstRoster = false;
    }

    private receive(from: string, msg: Wire): void {
        switch (msg.type) {
            // ── owner side ──
            case 'hallHi': {
                if (!this.hallId || this.owner !== this.me) return;
                if (!this.members.has(from)) {
                    // the hello can outrun Steam's member list reaching us: look once more
                    if (msg.retried) return;
                    void this.refreshMembers().then(() => this.receive(from, { ...msg, retried: true }));
                    return;
                }
                const isNew = !this.profiles.has(from);
                this.profiles.set(from, { name: cleanName(msg.name), status: cleanStatus(msg.status), v: cleanName(msg.v) });
                this.queueRoster();
                // a newcomer gets what was said before they came
                if (isNew && this.lines.length) {
                    sendSteamRaw(from, { type: 'hallBacklog', lines: this.lines.filter((l) => !this.muted.has(l.id)) });
                }
                this.emit(null);
                return;
            }
            case 'hallSay': {
                if (!this.hallId || this.owner !== this.me || !this.members.has(from)) return;
                const item = cleanItem(msg.item);
                if (!item) return;
                const now = performance.now();
                if (now - (this.lastHeard.get(from) ?? -Infinity) < CHAT_COOLDOWN_MS * 0.5) return;
                this.lastHeard.set(from, now);
                this.relayLine(from, item);
                return;
            }
            // ── member side: only the owner speaks for the hall ──
            case 'hallRoster': {
                if (!this.hallId || from !== this.owner || !Array.isArray(msg.list)) return;
                for (const e of msg.list.slice(0, HALL_SIZE) as Record<string, unknown>[]) {
                    const id = typeof e?.id === 'string' ? e.id : '';
                    if (!id || id === this.me) continue;
                    this.profiles.set(id, { name: cleanName(e.name), status: cleanStatus(e.status), v: cleanName(e.v) });
                }
                this.noticeNewcomers();
                this.emit(null);
                return;
            }
            case 'hallSaid': {
                if (!this.hallId || from !== this.owner) return;
                const item = cleanItem(msg.item);
                const id = typeof msg.id === 'string' ? msg.id : '';
                if (!item || !id) return;
                this.addLine({ seq: ++this.lineSeq, id, name: cleanName(msg.name) || '…', item, at: Number(msg.at) || Date.now() });
                return;
            }
            case 'hallBacklog': {
                if (!this.hallId || from !== this.owner || !Array.isArray(msg.lines) || this.lines.length) return;
                for (const l of msg.lines.slice(-BACKLOG_LINES) as Record<string, unknown>[]) {
                    const item = cleanItem(l?.item);
                    const id = typeof l?.id === 'string' ? l.id : '';
                    if (item && id) this.lines.push({ seq: ++this.lineSeq, id, name: cleanName(l.name) || '…', item, at: Number(l.at) || 0 });
                }
                this.emit(null);
                return;
            }
            // ── direct, from anyone we have seen in the hall ──
            case 'hallChallenge': {
                if (!this.profiles.has(from) && !this.seenMembers.has(from)) return;
                if (this.muted.has(from) || msg.v !== String(GAME_VERSION)) return;
                const lobbyId = typeof msg.lobbyId === 'string' && /^\d+$/.test(msg.lobbyId) ? msg.lobbyId : '';
                if (!lobbyId) return;
                const mode = msg.mode === '2v2' ? '2v2' : '1v1';
                this.emit({ kind: 'challenge', from, name: cleanName(msg.name) || '…', lobbyId, mode });
                return;
            }
            case 'hallChallengeNo':
                this.emit({ kind: 'declined', name: cleanName(msg.name) || '…' });
                return;
        }
    }

    private emit(e: HallEvent | null): void {
        for (const l of this.listeners) {
            try {
                l(e);
            } catch (err) {
                console.error('[hall] listener', err);
            }
        }
    }
}

/** the one hall of this process (inert without Steam) */
export const hall = new SteamHall();
