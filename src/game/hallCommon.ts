/**
 * What both halls share — the Steam one (steamHall.ts, a Steam lobby) and the web one
 * (webHall.ts, PeerJS, for testing in several tabs): the shapes the panel and main.ts see, the
 * cleaning of whatever another client sent, and the local mute list.
 */

import { CHAT_TEXT_LIMIT, emoteById, type ChatItem } from './emotes';

export const HALL_NAME_LIMIT = 32;
export const HALL_BACKLOG_LINES = 50;
const MUTE_KEY = 'melodan-hall-muted';

export type HallStatus = 'menu' | 'solo';

export interface HallMember {
    id: string;
    name: string;
    status: HallStatus;
    me: boolean;
    /** plays this build — only then can a challenge be played */
    sameBuild: boolean;
    /** wants a match ("Ja" to the hall's question): two such players are paired by themselves */
    open: boolean;
}

/** what each member tells the hall about themself */
export interface HallProfile {
    name: string;
    status: HallStatus;
    v: string;
    open: boolean;
}

export interface HallLine {
    /** rises by one per line this client learned of, so a view can tell new from shown */
    seq: number;
    id: string;
    name: string;
    item: ChatItem;
    at: number;
}

/** how to get into a match room: a Steam lobby, or a web room by its host's name */
export type HallJoin = { transport: 'steam'; lobbyId: string } | { transport: 'web'; name: string };

/** a match room someone opened and waits in */
export interface HallRoom {
    key: string;
    host: string;
    mode: '1v1' | '2v2';
    members: number;
    limit: number;
    /** opened for us by a challenge (that notice says so already) */
    forMe: boolean;
    join: HallJoin;
}

export type HallEvent =
    /** `initial`: already here when we came (the first look at the hall), not just arrived */
    | { kind: 'joined'; member: HallMember; initial: boolean }
    | { kind: 'said'; line: HallLine }
    | { kind: 'room'; room: HallRoom }
    | { kind: 'challenge'; from: string; name: string; join: HallJoin; mode: '1v1' | '2v2' }
    | { kind: 'declined'; name: string };

export interface Hall {
    readonly kind: 'steam' | 'web';
    readonly available: boolean;
    readonly active: boolean;
    memberList(): HallMember[];
    chatLines(): readonly HallLine[];
    openRooms(): readonly HallRoom[];
    onlineCount(): number;
    /**
     * Everyone else online — the hall's other members plus the players in match rooms, nobody
     * counted twice, ourselves not at all. Null until both the roster and the room list have
     * been read once since entering (a number then would only jump).
     */
    othersOnline(): number | null;
    isMuted(id: string): boolean;
    setMuted(id: string, muted: boolean): void;
    /** `null` = something changed (roster, rooms, count); otherwise the event itself */
    subscribe(listener: (e: HallEvent | null) => void): () => void;
    /** whether we should be in the hall right now (menu or single player, no online match) */
    setWanted(wanted: boolean): void;
    setProfile(name: string, status: HallStatus): void;
    /** wants a match (see HallMember.open) */
    setOpen(open: boolean): void;
    readonly isOpen: boolean;
    say(item: ChatItem): boolean;
    /** a room was opened for member `to`: tell them how to get in */
    sendChallenge(to: string, join: HallJoin, mode: '1v1' | '2v2'): void;
    declineChallenge(to: string): void;
    /** is this Steam lobby the hall (a friend's "Join Game" may point here) */
    isHall(lobbyId: string): boolean;
}

export function cleanName(v: unknown): string {
    return typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, HALL_NAME_LIMIT) : '';
}

export function cleanStatus(v: unknown): HallStatus {
    return v === 'solo' ? 'solo' : 'menu';
}

export function cleanItem(v: unknown): ChatItem | null {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    if (o.kind === 'emote' && typeof o.id === 'string' && emoteById(o.id)) return { kind: 'emote', id: o.id };
    if (o.kind === 'text' && typeof o.text === 'string') {
        const text = o.text.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, CHAT_TEXT_LIMIT);
        return text ? { kind: 'text', text } : null;
    }
    return null;
}

export function cleanJoin(v: unknown): HallJoin | null {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    if (o.transport === 'steam' && typeof o.lobbyId === 'string' && /^\d+$/.test(o.lobbyId)) {
        return { transport: 'steam', lobbyId: o.lobbyId };
    }
    if (o.transport === 'web') {
        const name = cleanName(o.name);
        return name ? { transport: 'web', name } : null;
    }
    return null;
}

/** muted accounts, kept across sessions */
export class MuteList {
    private readonly ids: Set<string>;

    constructor() {
        let ids: string[] = [];
        try {
            const raw = JSON.parse(localStorage.getItem(MUTE_KEY) ?? '[]');
            if (Array.isArray(raw)) ids = raw.filter((x): x is string => typeof x === 'string');
        } catch {
            /* none */
        }
        this.ids = new Set(ids);
    }

    has(id: string): boolean {
        return this.ids.has(id);
    }

    set(id: string, muted: boolean): void {
        if (muted) this.ids.add(id);
        else this.ids.delete(id);
        try {
            localStorage.setItem(MUTE_KEY, JSON.stringify([...this.ids]));
        } catch {
            /* ignore */
        }
    }
}

/** listeners, errors in one never reaching the others */
export class HallEmitter {
    private readonly listeners = new Set<(e: HallEvent | null) => void>();

    subscribe(listener: (e: HallEvent | null) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    emit(e: HallEvent | null): void {
        for (const l of this.listeners) {
            try {
                l(e);
            } catch (err) {
                console.error('[hall] listener', err);
            }
        }
    }
}
