/**
 * The hall: one public Steam lobby every running copy of the game sits in while it is NOT in a
 * match lobby — in the menu, and during single player. It exists because there are very few
 * players: a room nobody sees is a room nobody joins. In the hall you see who else is around,
 * can talk to them, see who is waiting in a room right now, and challenge someone directly.
 *
 * Shape — Steam carries all of it, no player relays for others and no server of ours is involved:
 * - The hall is a Steam lobby tagged `game: HALL_GAME` (not 'melodan', so room lists and quick
 *   match never mistake it for a match). The biggest one is joined; none → one is opened. Two
 *   halls that happen to exist at once drift together: members of the smaller (on a tie: the
 *   one with the higher id) move over. A full hall (250) is passed by, so a second one opens.
 * - Who is there: the lobby's member list. Name, status and build: each member's own lobby
 *   member data, which Steam shows every member (read here every few seconds).
 * - Chat: Steam's lobby chat — one send, Steam hands the line to everyone (the sender too).
 * - The runtime holds ONE lobby at a time and leaving one closes every P2P connection, so the
 *   hall steps aside whenever a match lobby opens (net-steam calls `suspend`) and comes back
 *   once it is gone (`released`) — see net-steam's openMatchLobby.
 * - Open match rooms (waiting for an opponent) come from Steam's lobby list, filtered by Steam
 *   to this game and build, polled while here.
 * - A challenge: the challenger opens a room reserved for the other player, then tells them its
 *   lobby id directly over P2P (no lobby shared any more by then; P2P only needs the account).
 *
 * Needs steam-electron-build 1.12.10+ (lobby chat + member data); without it the hall stays off.
 * Nothing here is part of a match or the simulation: it is menu presence only.
 */

import { lobby, steam } from 'steam-electron-build/native';
import { CHAT_COOLDOWN_MS, CHAT_TEXT_LIMIT, emoteById, type ChatItem } from './emotes';
import { GAME_VERSION } from './net';
import { HALL_GAME, onLobbyChatUpdate, sendSteamRaw, setHallHooks, steamMatchLobbyActive } from './net-steam';

/** bumped when the hall's data or lines change shape: halls of other protocols are never joined */
const HALL_PROTO = '2';
/** Steam's largest lobby */
const HALL_SIZE = 250;
/** how often the lobby list is read (open rooms, a second hall): it is a Steam web request */
const LIST_POLL_MS = 20_000;
/** member data (names, status) is re-read this often — a local read from the Steam client */
const ROSTER_POLL_MS = 3000;
/** after the match lobby is gone, a moment before coming back (a rematch may open the next) */
const RESUME_DELAY_MS = 1500;
const NAME_LIMIT = 32;
const BACKLOG_LINES = 50;
const MEMBER_KEYS = ['name', 'status', 'v'];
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

/** the runtime has what the hall needs (older steam-electron-build: no lobby chat) */
function runtimeReady(): boolean {
    try {
        return steam.isAvailable() && typeof lobby.hasChat === 'function' && lobby.hasChat();
    } catch {
        return false;
    }
}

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
    private me = '';
    private members = new Set<string>();
    /** what each member put in their lobby member data */
    private profiles = new Map<string, { name: string; status: HallStatus; v: string }>();
    private lines: HallLine[] = [];
    private lineSeq = 0;
    private rooms: HallRoom[] = [];
    /** lobby ids of rooms already announced, so each `room` event fires once */
    private announcedRooms = new Set<string>();
    /** members of every match lobby of this build in the list (running and waiting) */
    private playingCount = 0;
    private readonly muted = loadMuted();

    private wanted = false;
    private status: HallStatus = 'menu';
    private name = '';
    /** serialises every lobby move: join, leave, merge never overlap */
    private queue: Promise<void> = Promise.resolve();
    private listTimer: ReturnType<typeof setInterval> | null = null;
    private rosterTimer: ReturnType<typeof setInterval> | null = null;
    private resumeTimer: ReturnType<typeof setTimeout> | null = null;
    private unsubscribeLobby: (() => void) | null = null;
    private lastSaid = -Infinity;
    /** receive-side clamp per sender: their cooldown runs in a client we do not control */
    private readonly lastHeard = new Map<string, number>();
    /** members seen with a name before, so `joined` fires for newcomers only */
    private seenMembers = new Set<string>();
    /** accounts seen in the hall this session — the only ones a direct challenge is taken from */
    private readonly known = new Set<string>();
    private firstRoster = true;
    private readonly listeners = new Set<(e: HallEvent | null) => void>();
    readonly available = runtimeReady();

    constructor() {
        if (!this.available) return;
        setHallHooks({
            suspend: () => this.suspend(),
            released: () => this.scheduleResume(),
            receive: (from, msg) => this.receive(from, msg),
        });
        lobby.onChatMessage((m) => {
            if (m.lobby === this.hallId) this.heard(String(m.sender), m.message);
        });
    }

    // ── public surface ──────────────────────────────────────────────────────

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

    /** everyone in the hall plus everyone in a match lobby of this build */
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
        if (this.hallId) this.publishProfile();
    }

    say(item: ChatItem): boolean {
        if (!this.hallId) return false;
        const clean = cleanItem(item);
        if (!clean) return false;
        const now = performance.now();
        if (now - this.lastSaid < CHAT_COOLDOWN_MS) return false;
        this.lastSaid = now;
        // Steam echoes the line back to us too: it is shown when it arrives, like everyone's
        void lobby.sendChat(JSON.stringify({ k: 'say', item: clean }));
        return true;
    }

    /** a room was opened for `to` (see main.ts's challenge flow): tell them where */
    sendChallenge(to: string, lobbyId: string, mode: '1v1' | '2v2'): void {
        sendSteamRaw(to, { type: 'hallChallenge', lobbyId, mode, name: this.name, v: String(GAME_VERSION) });
    }

    declineChallenge(to: string): void {
        sendSteamRaw(to, { type: 'hallChallengeNo', name: this.name });
    }

    /** is this lobby the hall we are in (a friend's "Join Game" may point here) */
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
            if (this.canEnter() && !this.hallId) void this.enqueue(() => this.enter());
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
            if (this.hallId) await this.leaveHall();
        });
    }

    private hallFilter(): Record<string, string> {
        return { game: HALL_GAME, proto: HALL_PROTO };
    }

    private async enter(): Promise<void> {
        if (!this.canEnter() || this.hallId) return;
        if (!this.me) this.me = String(await steam.getSteamId());
        const [halls] = await Promise.all([lobby.getLobbies(this.hallFilter()), this.pollRooms()]);
        if (!this.canEnter()) return;
        const open = halls
            .filter((r) => r.memberCount > 0 && r.memberCount < (r.memberLimit ?? HALL_SIZE))
            .sort((a, b) => b.memberCount - a.memberCount || (a.id < b.id ? -1 : 1));
        for (const hall of open) {
            const room = await lobby.join(hall.id);
            if (room && !this.canEnter()) {
                await lobby.leave();
                return;
            }
            if (room) {
                this.joined(room.id);
                return;
            }
        }
        const room = await lobby.create('public', HALL_SIZE);
        if (!room) return;
        if (!this.canEnter()) {
            await lobby.leave();
            return;
        }
        await lobby.mergeFullData(this.hallFilter());
        this.joined(room.id);
    }

    private joined(id: string): void {
        this.hallId = id;
        this.members = new Set([this.me]);
        this.known.add(this.me);
        this.publishProfile();
        this.unsubscribeLobby = onLobbyChatUpdate((u) => {
            if (u.lobby === this.hallId) void this.readRoster();
        });
        void this.readRoster();
        this.listTimer = setInterval(() => void this.pollList(), LIST_POLL_MS);
        this.rosterTimer = setInterval(() => void this.readRoster(), ROSTER_POLL_MS);
        this.emit(null);
    }

    private async leaveHall(): Promise<void> {
        this.unsubscribeLobby?.();
        this.unsubscribeLobby = null;
        if (this.listTimer) clearInterval(this.listTimer);
        if (this.rosterTimer) clearInterval(this.rosterTimer);
        this.listTimer = this.rosterTimer = null;
        this.hallId = null;
        this.members = new Set();
        this.profiles.clear();
        this.firstRoster = true;
        this.seenMembers.clear();
        await lobby.leave();
        this.emit(null);
    }

    private publishProfile(): void {
        this.profiles.set(this.me, { name: this.name, status: this.status, v: String(GAME_VERSION) });
        void lobby.setMemberData({ name: this.name, status: this.status, v: String(GAME_VERSION) });
        this.emit(null);
    }

    /** members and their member data, one round trip (all local reads in the Steam client) */
    private async readRoster(): Promise<void> {
        const hall = this.hallId;
        if (!hall) return;
        const data = await lobby.getMemberData(MEMBER_KEYS);
        if (this.hallId !== hall) return;
        const ids = Object.keys(data);
        if (!ids.length) return; // a read between lobbies: keep the last picture
        let changed = ids.length !== this.members.size || ids.some((id) => !this.members.has(id));
        this.members = new Set(ids);
        this.members.add(this.me);
        for (const id of [...this.profiles.keys()]) if (!this.members.has(id)) this.profiles.delete(id);
        for (const id of ids) {
            if (id === this.me) continue;
            this.known.add(id);
            const row = data[id] ?? {};
            const next = { name: cleanName(row.name), status: cleanStatus(row.status), v: cleanName(row.v) };
            const prev = this.profiles.get(id);
            if (!prev || prev.name !== next.name || prev.status !== next.status || prev.v !== next.v) changed = true;
            this.profiles.set(id, next);
        }
        this.noticeNewcomers();
        if (changed) this.emit(null);
    }

    private noticeNewcomers(): void {
        for (const m of this.memberList()) {
            if (this.seenMembers.has(m.id) || !this.profiles.get(m.id)?.name) continue;
            this.seenMembers.add(m.id);
            if (!this.firstRoster && !m.me) this.emit({ kind: 'joined', member: m });
        }
        this.firstRoster = false;
    }

    private async pollList(): Promise<void> {
        if (!this.hallId) return;
        const [halls] = await Promise.all([lobby.getLobbies(this.hallFilter()), this.pollRooms()]);
        if (!this.hallId) return;
        // two halls at once (both opened in the same moment, or a split): the smaller moves over
        const mine = halls.find((r) => r.id === this.hallId);
        const myCount = mine?.memberCount ?? this.members.size;
        const better = halls.find(
            (r) =>
                r.id !== this.hallId &&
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
            if (room && this.canEnter()) this.joined(room.id);
            else if (room) await lobby.leave();
            else await this.enter();
        });
    }

    /** match rooms of this build, filtered by Steam (its 50 results are all ours) */
    private async pollRooms(): Promise<void> {
        const list = await lobby.getLobbies({ game: 'melodan', version: String(GAME_VERSION) });
        let playing = 0;
        const rooms: HallRoom[] = [];
        for (const r of list) {
            playing += r.memberCount;
            if (r.owner === this.me) continue;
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

    /** a hall chat line, as Steam delivered it */
    private heard(from: string, raw: string): void {
        if (raw.length > 4000) return;
        let msg: unknown;
        try {
            msg = JSON.parse(raw);
        } catch {
            return;
        }
        if (!msg || typeof msg !== 'object' || (msg as Record<string, unknown>).k !== 'say') return;
        const item = cleanItem((msg as Record<string, unknown>).item);
        if (!item) return;
        if (from !== this.me) {
            const now = performance.now();
            if (now - (this.lastHeard.get(from) ?? -Infinity) < CHAT_COOLDOWN_MS * 0.5) return;
            this.lastHeard.set(from, now);
        }
        const name = from === this.me ? this.name : this.profiles.get(from)?.name || '…';
        const line: HallLine = { seq: ++this.lineSeq, id: from, name, item, at: Date.now() };
        this.lines.push(line);
        if (this.lines.length > BACKLOG_LINES) this.lines.shift();
        if (!this.muted.has(from)) this.emit({ kind: 'said', line });
    }

    /** direct P2P: only challenges, only from accounts seen in the hall */
    private receive(from: string, msg: Wire): void {
        if (!this.known.has(from) || this.muted.has(from)) return;
        if (msg.type === 'hallChallenge') {
            if (msg.v !== String(GAME_VERSION)) return;
            const lobbyId = typeof msg.lobbyId === 'string' && /^\d+$/.test(msg.lobbyId) ? msg.lobbyId : '';
            if (!lobbyId) return;
            const mode = msg.mode === '2v2' ? '2v2' : '1v1';
            this.emit({ kind: 'challenge', from, name: cleanName(msg.name) || '…', lobbyId, mode });
        } else if (msg.type === 'hallChallengeNo') {
            this.emit({ kind: 'declined', name: cleanName(msg.name) || '…' });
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

/** the one hall of this process (inert without Steam, or with a runtime older than 1.12.10) */
export const hall = new SteamHall();
