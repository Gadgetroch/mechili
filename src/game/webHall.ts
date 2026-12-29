/**
 * The hall without Steam: PeerJS, for the web build — which is the test bench (several tabs,
 * or two machines, see one another in the hall). Same surface as the Steam hall (hallCommon's
 * `Hall`), so the panel and main.ts do not care which one runs.
 *
 * Shape: a well-known peer id per build and site (`melodan-hall-v…`). The first tab to claim it is the
 * hub and relays the roster and chat to everyone else; the others connect to it. When the hub
 * goes, the rest race to claim the id again — one wins, the others connect to the winner. A
 * single browser relaying everything is fine for testing and small numbers, nothing more:
 * Steam is where the real hall lives (no relay there, see steamHall.ts).
 *
 * Rooms waiting for an opponent come from the web room list (matchmaking.php), read while in
 * the hall. Nothing here is part of a match or the simulation.
 */

import Peer, { type DataConnection } from 'peerjs';
import { CHAT_COOLDOWN_MS, type ChatItem } from './emotes';
import {
    cleanItem,
    cleanJoin,
    cleanName,
    cleanStatus,
    HALL_BACKLOG_LINES,
    HallEmitter,
    MuteList,
    type Hall,
    type HallEvent,
    type HallJoin,
    type HallLine,
    type HallMember,
    type HallRoom,
    type HallProfile,
    type HallStatus,
} from './hallCommon';
import { fetchLobbyRooms, GAME_VERSION, getPeerServerConfig, matchUrl } from './net';

/** A copy of the game on another site has its own rooms and matches, so its own hall too; melodan.com keeps the plain id. */
function siteSuffix(): string {
    const { hostname } = new URL(matchUrl());
    return /(^|\.)melodan\.com$/.test(hostname) ? '' : `-${hostname.replace(/[^A-Za-z0-9]+/g, '-')}`;
}
const HUB_ID = `melodan-hall-v${String(GAME_VERSION).replace(/[^A-Za-z0-9]/g, '-')}${siteSuffix()}`;
/** the web room list (a PHP request): read this often while in the hall */
const ROOMS_POLL_MS = 20_000;
const CONNECT_TIMEOUT_MS = 6000;
const RETRY_MS = 10_000;
const MAX_MEMBERS = 64;

type Wire = Record<string, unknown> & { t?: unknown };

/** a fresh id per page load — a tab is a player here (names are shared by tabs of one browser) */
function tabId(): string {
    const a = new Uint32Array(2);
    crypto.getRandomValues(a);
    return `w${a[0]!.toString(36)}${a[1]!.toString(36)}`;
}

function openPeer(id?: string): Promise<Peer> {
    return new Promise((resolve, reject) => {
        const cfg = getPeerServerConfig();
        const opts = cfg
            ? { host: cfg.host, port: cfg.port, path: cfg.path, secure: cfg.secure ?? false, config: { iceServers: [] as RTCIceServer[] } }
            : undefined;
        const peer = id ? (opts ? new Peer(id, opts) : new Peer(id)) : opts ? new Peer(opts) : new Peer();
        const fail = (e: unknown) => {
            peer.destroy();
            reject(e);
        };
        peer.once('open', () => {
            peer.off('error', fail);
            resolve(peer);
        });
        peer.once('error', fail);
    });
}

function connectTo(peer: Peer, id: string): Promise<DataConnection> {
    return new Promise((resolve, reject) => {
        const conn = peer.connect(id, { reliable: true });
        const timer = setTimeout(() => {
            conn.close();
            reject(new Error('hall hub did not answer'));
        }, CONNECT_TIMEOUT_MS);
        conn.once('open', () => {
            clearTimeout(timer);
            resolve(conn);
        });
        const onErr = (e: unknown) => {
            clearTimeout(timer);
            reject(e);
        };
        conn.once('error', onErr);
        peer.once('error', onErr);
    });
}

export class WebHall implements Hall {
    readonly kind = 'web' as const;
    readonly available = typeof RTCPeerConnection !== 'undefined';
    private readonly me = tabId();
    private peer: Peer | null = null;
    /** member side: the link to the hub */
    private hubConn: DataConnection | null = null;
    /** hub side: every member's link, by their id */
    private readonly memberConns = new Map<string, DataConnection>();
    private isHub = false;
    private connected = false;
    private members = new Set<string>();
    private profiles = new Map<string, HallProfile>();
    private open = false;
    private lines: HallLine[] = [];
    private lineSeq = 0;
    private rooms: HallRoom[] = [];
    private announcedRooms = new Set<string>();
    private playingCount = 0;
    /** the roster / the room list were read since entering (see othersOnline) */
    private rosterKnown = false;
    private roomsKnown = false;
    private readonly muted = new MuteList();
    private readonly events = new HallEmitter();
    private readonly known = new Set<string>();
    private seenMembers = new Set<string>();
    private firstRoster = true;
    private readonly lastHeard = new Map<string, number>();
    private lastSaid = -Infinity;
    private wanted = false;
    private entering = false;
    private status: HallStatus = 'menu';
    private name = '';
    private roomsTimer: ReturnType<typeof setInterval> | null = null;
    private retryTimer: ReturnType<typeof setTimeout> | null = null;
    private rosterTimer: ReturnType<typeof setTimeout> | null = null;

    // ── public surface ──────────────────────────────────────────────────────

    get active(): boolean {
        return this.connected;
    }

    memberList(): HallMember[] {
        const list = [...this.members].map((id) => ({
            id,
            name: this.profiles.get(id)?.name || '…',
            status: this.profiles.get(id)?.status ?? 'menu',
            me: id === this.me,
            sameBuild: id === this.me || this.profiles.get(id)?.v === String(GAME_VERSION),
            open: id === this.me ? this.open : !!this.profiles.get(id)?.open,
        }));
        return list.sort((a, b) => Number(b.me) - Number(a.me) || a.name.localeCompare(b.name));
    }

    chatLines(): readonly HallLine[] {
        return this.lines;
    }

    openRooms(): readonly HallRoom[] {
        return this.rooms;
    }

    onlineCount(): number {
        return this.members.size + this.playingCount;
    }

    othersOnline(): number | null {
        if (!this.connected || !this.rosterKnown || !this.roomsKnown) return null;
        return this.members.size - 1 + this.playingCount;
    }

    isMuted(id: string): boolean {
        return this.muted.has(id);
    }

    setMuted(id: string, muted: boolean): void {
        this.muted.set(id, muted);
        this.events.emit(null);
    }

    subscribe(listener: (e: HallEvent | null) => void): () => void {
        return this.events.subscribe(listener);
    }

    setWanted(wanted: boolean): void {
        if (!this.available || wanted === this.wanted) return;
        this.wanted = wanted;
        if (wanted) void this.enter();
        else this.leave();
    }

    setProfile(name: string, status: HallStatus): void {
        const n = cleanName(name);
        if (n === this.name && status === this.status) return;
        this.name = n;
        this.status = status;
        this.publish();
    }

    get isOpen(): boolean {
        return this.open;
    }

    setOpen(open: boolean): void {
        if (open === this.open) return;
        this.open = open;
        this.publish();
        this.events.emit(null);
    }

    private publish(): void {
        this.profiles.set(this.me, this.myProfile());
        if (!this.connected) return;
        if (this.isHub) this.queueRoster();
        else this.toHub({ t: 'hi', id: this.me, ...this.myProfile() });
    }

    say(item: ChatItem): boolean {
        if (!this.connected) return false;
        const clean = cleanItem(item);
        if (!clean) return false;
        const now = performance.now();
        if (now - this.lastSaid < CHAT_COOLDOWN_MS) return false;
        this.lastSaid = now;
        if (this.isHub) this.relayLine(this.me, clean);
        else this.toHub({ t: 'say', item: clean });
        return true;
    }

    sendChallenge(to: string, join: HallJoin, mode: '1v1' | '2v2'): void {
        this.direct(to, { type: 'hallChallenge', join, mode, name: this.name, v: String(GAME_VERSION) });
    }

    declineChallenge(to: string): void {
        this.direct(to, { type: 'hallChallengeNo', name: this.name });
    }

    isHall(): boolean {
        return false;
    }

    // ── joining and leaving ─────────────────────────────────────────────────

    private myProfile(): HallProfile {
        return { name: this.name, status: this.status, v: String(GAME_VERSION), open: this.open };
    }

    private retryLater(ms = RETRY_MS): void {
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = setTimeout(() => {
            this.retryTimer = null;
            void this.enter();
        }, ms);
    }

    private async enter(): Promise<void> {
        if (!this.wanted || this.connected || this.entering) return;
        this.entering = true;
        try {
            // the hub's id: whoever holds it is the hub
            try {
                const hub = await openPeer(HUB_ID);
                if (!this.wanted) {
                    hub.destroy();
                    return;
                }
                this.becomeHub(hub);
                return;
            } catch (e) {
                if ((e as { type?: string })?.type !== 'unavailable-id') throw e;
            }
            const peer = await openPeer();
            if (!this.wanted) {
                peer.destroy();
                return;
            }
            try {
                const conn = await connectTo(peer, HUB_ID);
                if (!this.wanted) {
                    peer.destroy();
                    return;
                }
                this.becomeMember(peer, conn);
            } catch {
                // the hub went between our claim and our call: try again shortly (someone reclaims)
                peer.destroy();
                this.retryLater(500 + Math.random() * 1500);
            }
        } catch (e) {
            console.warn('[hall] web hall unreachable', e);
            this.retryLater();
        } finally {
            this.entering = false;
        }
    }

    private joinedCommon(peer: Peer): void {
        this.peer = peer;
        this.connected = true;
        this.members = new Set([this.me]);
        this.profiles.set(this.me, this.myProfile());
        this.known.add(this.me);
        // lost the signalling server: dial it back, the data links stay up meanwhile
        peer.on('disconnected', () => {
            if (this.peer === peer && !peer.destroyed) peer.reconnect();
        });
        void this.pollRooms();
        this.roomsTimer = setInterval(() => void this.pollRooms(), ROOMS_POLL_MS);
    }

    private becomeHub(peer: Peer): void {
        this.isHub = true;
        this.joinedCommon(peer);
        peer.on('connection', (conn) => this.acceptMember(conn));
        this.queueRoster();
        this.events.emit(null);
        // a new hub (the last one left) gets everyone back over a second or two: count after that
        setTimeout(() => {
            if (this.peer !== peer) return;
            this.rosterKnown = true;
            this.events.emit(null);
        }, 2500);
    }

    private becomeMember(peer: Peer, conn: DataConnection): void {
        this.isHub = false;
        this.hubConn = conn;
        this.joinedCommon(peer);
        conn.on('data', (d) => this.fromHub(d as Wire));
        const lost = () => {
            if (this.hubConn !== conn) return;
            this.leave();
            // the hub left: everyone races to claim its id, so stagger the tries
            if (this.wanted) this.retryLater(200 + Math.random() * 1300);
        };
        conn.on('close', lost);
        conn.on('error', lost);
        this.toHub({ t: 'hi', id: this.me, ...this.myProfile() });
        this.events.emit(null);
    }

    private leave(): void {
        if (this.roomsTimer) clearInterval(this.roomsTimer);
        if (this.rosterTimer) clearTimeout(this.rosterTimer);
        this.roomsTimer = this.rosterTimer = null;
        if (!this.wanted && this.retryTimer) {
            clearTimeout(this.retryTimer);
            this.retryTimer = null;
        }
        const peer = this.peer;
        this.peer = null;
        this.hubConn = null;
        this.memberConns.clear();
        this.isHub = false;
        this.connected = false;
        this.members = new Set();
        this.firstRoster = true;
        this.rosterKnown = false;
        this.roomsKnown = false;
        this.seenMembers.clear();
        peer?.destroy();
        this.events.emit(null);
    }

    // ── hub side ────────────────────────────────────────────────────────────

    private acceptMember(conn: DataConnection): void {
        let id = '';
        conn.on('data', (d) => {
            const msg = d as Wire;
            if (!msg || typeof msg !== 'object') return;
            if (msg.t === 'hi') {
                const claimed = typeof msg.id === 'string' ? msg.id.slice(0, 24) : '';
                if (!claimed || claimed === this.me) return;
                if (!this.memberConns.has(claimed) && this.memberConns.size >= MAX_MEMBERS) {
                    conn.close();
                    return;
                }
                const isNew = !this.memberConns.has(claimed);
                id = claimed;
                this.memberConns.set(id, conn);
                this.members.add(id);
                this.known.add(id);
                this.profiles.set(id, { name: cleanName(msg.name), status: cleanStatus(msg.status), v: cleanName(msg.v), open: msg.open === true });
                if (isNew && this.lines.length) conn.send({ t: 'backlog', lines: this.lines.filter((l) => !this.muted.has(l.id)) });
                this.queueRoster();
                this.events.emit(null);
                return;
            }
            if (msg.t === 'to') {
                // also from a short-lived link of someone who left the hall (a challenger)
                const from = id || (typeof msg.from === 'string' && this.known.has(msg.from) ? msg.from : '');
                if (!from || typeof msg.to !== 'string' || !msg.msg || typeof msg.msg !== 'object') return;
                if (msg.to === this.me) this.directIn(from, msg.msg as Wire);
                else this.memberConns.get(msg.to)?.send({ t: 'from', from, msg: msg.msg });
                return;
            }
            if (!id) return;
            if (msg.t === 'say') {
                const item = cleanItem(msg.item);
                if (!item) return;
                const now = performance.now();
                if (now - (this.lastHeard.get(id) ?? -Infinity) < CHAT_COOLDOWN_MS * 0.5) return;
                this.lastHeard.set(id, now);
                this.relayLine(id, item);
            }
        });
        const gone = () => {
            if (!id || this.memberConns.get(id) !== conn) return;
            this.memberConns.delete(id);
            this.members.delete(id);
            this.profiles.delete(id);
            this.roomsSoon();
            this.queueRoster();
            this.events.emit(null);
        };
        conn.on('close', gone);
        conn.on('error', gone);
    }

    private queueRoster(): void {
        if (this.rosterTimer) return;
        this.rosterTimer = setTimeout(() => {
            this.rosterTimer = null;
            if (!this.isHub) return;
            const list = [...this.members].map((id) => ({ id, ...(this.profiles.get(id) ?? { name: '', status: 'menu', v: '', open: false }) }));
            for (const conn of this.memberConns.values()) conn.send({ t: 'roster', list });
            this.noticeNewcomers();
        }, 300);
    }

    private relayLine(from: string, item: ChatItem): void {
        const name = this.profiles.get(from)?.name || '…';
        for (const conn of this.memberConns.values()) conn.send({ t: 'said', id: from, name, item });
        this.addLine(from, name, item);
    }

    // ── member side ─────────────────────────────────────────────────────────

    private toHub(msg: Wire): void {
        this.hubConn?.send(msg);
    }

    private fromHub(msg: Wire): void {
        if (!msg || typeof msg !== 'object') return;
        switch (msg.t) {
            case 'roster': {
                if (!Array.isArray(msg.list)) return;
                const ids = new Set<string>([this.me]);
                for (const e of msg.list.slice(0, MAX_MEMBERS + 1) as Record<string, unknown>[]) {
                    const id = typeof e?.id === 'string' ? e.id : '';
                    if (!id) continue;
                    ids.add(id);
                    this.known.add(id);
                    if (id !== this.me) this.profiles.set(id, { name: cleanName(e.name), status: cleanStatus(e.status), v: cleanName(e.v), open: e.open === true });
                }
                if ([...this.members].some((m) => !ids.has(m))) this.roomsSoon();
                this.members = ids;
                this.rosterKnown = true;
                for (const id of [...this.profiles.keys()]) if (!ids.has(id)) this.profiles.delete(id);
                this.noticeNewcomers();
                this.events.emit(null);
                return;
            }
            case 'said': {
                const item = cleanItem(msg.item);
                const id = typeof msg.id === 'string' ? msg.id : '';
                if (item && id) this.addLine(id, cleanName(msg.name) || '…', item);
                return;
            }
            case 'backlog': {
                if (!Array.isArray(msg.lines) || this.lines.length) return;
                for (const l of msg.lines.slice(-HALL_BACKLOG_LINES) as Record<string, unknown>[]) {
                    const item = cleanItem(l?.item);
                    const id = typeof l?.id === 'string' ? l.id : '';
                    if (item && id) this.lines.push({ seq: ++this.lineSeq, id, name: cleanName(l.name) || '…', item, at: Number(l.at) || 0 });
                }
                this.events.emit(null);
                return;
            }
            case 'from':
                if (typeof msg.from === 'string' && msg.msg && typeof msg.msg === 'object') this.directIn(msg.from, msg.msg as Wire);
                return;
        }
    }

    // ── shared ──────────────────────────────────────────────────────────────

    private addLine(id: string, name: string, item: ChatItem): void {
        const line: HallLine = { seq: ++this.lineSeq, id, name, item, at: Date.now() };
        this.lines.push(line);
        if (this.lines.length > HALL_BACKLOG_LINES) this.lines.shift();
        if (!this.muted.has(id)) this.events.emit({ kind: 'said', line });
    }

    private noticeNewcomers(): void {
        for (const m of this.memberList()) {
            if (this.seenMembers.has(m.id) || !this.profiles.get(m.id)?.name) continue;
            this.seenMembers.add(m.id);
            if (!m.me) this.events.emit({ kind: 'joined', member: m, initial: this.firstRoster });
        }
        this.firstRoster = false;
    }

    /**
     * A packet for one member, through the hub. Still in the hall: over the open link. Out of
     * it (a challenger is in their own room by now): a short-lived link to the hub, tried a few
     * times — if the challenger WAS the hub, someone else needs a moment to take its id.
     */
    private direct(to: string, msg: Wire): void {
        if (this.connected) {
            if (this.isHub) this.memberConns.get(to)?.send({ t: 'from', from: this.me, msg });
            else this.toHub({ t: 'to', to, msg });
            return;
        }
        void (async () => {
            for (let attempt = 0; attempt < 4; attempt++) {
                if (attempt) await new Promise((r) => setTimeout(r, 1500));
                let peer: Peer | null = null;
                try {
                    peer = await openPeer();
                    const conn = await connectTo(peer, HUB_ID);
                    conn.send({ t: 'to', from: this.me, to, msg });
                    const p = peer;
                    setTimeout(() => p.destroy(), 1500);
                    return;
                } catch {
                    peer?.destroy();
                }
            }
        })();
    }

    private directIn(from: string, msg: Wire): void {
        if (!this.known.has(from) || this.muted.has(from)) return;
        if (msg.type === 'hallChallenge') {
            if (msg.v !== String(GAME_VERSION)) return;
            const join = cleanJoin(msg.join);
            if (!join) return;
            const mode = msg.mode === '2v2' ? '2v2' : '1v1';
            this.events.emit({ kind: 'challenge', from, name: cleanName(msg.name) || '…', join, mode });
        } else if (msg.type === 'hallChallengeNo') {
            this.events.emit({ kind: 'declined', name: cleanName(msg.name) || '…' });
        }
    }

    /** rooms waiting for an opponent, from the web room list */
    /** someone left the hall — likely for a room of their own: look at the rooms again soon
     *  (twice: the room may take a moment to be listed) rather than at the next round */
    private roomsSoon(): void {
        if (this.roomsSoonTimers.length) return;
        for (const ms of [1500, 5000]) {
            this.roomsSoonTimers.push(
                setTimeout(() => {
                    this.roomsSoonTimers.shift();
                    void this.pollRooms();
                }, ms),
            );
        }
    }
    private roomsSoonTimers: ReturnType<typeof setTimeout>[] = [];

    private async pollRooms(): Promise<void> {
        if (!this.connected) return;
        let list: Awaited<ReturnType<typeof fetchLobbyRooms>>;
        try {
            list = await fetchLobbyRooms();
        } catch {
            return;
        }
        if (!this.connected) return;
        const mine = this.name.toLowerCase();
        // a host still listed in the hall (moving over right now) is counted there already
        const inHall = new Set([...this.profiles.values()].map((p) => p.name.toLowerCase()));
        let playing = 0;
        const rooms: HallRoom[] = [];
        for (const r of list) {
            const name = r.name.toLowerCase();
            if (name === mine) continue;
            if (r.kind === 'spectate') {
                playing += (r.roster?.length ?? 2) - (inHall.has(name) ? 1 : 0);
                continue;
            }
            if (!inHall.has(name)) playing += 1;
            const limit = r.mode === '2v2' ? 4 : 2;
            rooms.push({
                key: `web:${r.name}`,
                host: cleanName(r.name) || '…',
                mode: r.mode,
                members: 1,
                limit,
                forMe: false,
                join: { transport: 'web', name: r.name },
            });
        }
        this.rooms = rooms;
        this.playingCount = Math.max(0, playing);
        this.roomsKnown = true;
        for (const room of rooms) {
            if (this.announcedRooms.has(room.key)) continue;
            this.announcedRooms.add(room.key);
            this.events.emit({ kind: 'room', room });
        }
        this.events.emit(null);
    }
}
