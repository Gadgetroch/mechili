/**
 * Correspondence match: two to four seats, for players never online at the same time. This browser is both
 * referee and player: the session below looks like a guest's link to the game and answers in the host's
 * place. The server (backend/correspondence.php) only keeps the moves, and hides a round from the other side
 * until every seat finished it. The AI seats are played by the browser the server names (`writes`).
 */
import { Game } from './game';
import type { Action, LoggedAction } from './actions';
import type { CustomGameConfig, GuestSession, NetMessage } from './net';
import { NO_COMMANDER_CARD_ID } from './cards';
import { BUILD_ID, findBuild, leaveOldBuild } from './builds';
import { contentHashFor, correspondenceUrl, formatGameVersion, GAME_VERSION } from './net';
import type { ChatItem } from './emotes';
import { getPlayerName } from './player';
import { getAvatarDataUrl } from './avatar';
import { activeLoadout, randomLoadout } from './loadouts';
import type { CanonicalSeatDef } from './seats';
import { starAiName } from '../menu/lobbyRoster';
import { lobbyMatchSettings } from '../menu/matchSettings';
import { forgetBattles, hookBattles, keepBattles } from './battleMemory';
import { addStyle, askLeave, openAsyncPanel, setBadge } from '../ui/asyncPanel';
import { followTurnCount } from '../ui/turnCount';
import { askEndTurn, openRewatched, openTurn, setTurnButton, type TurnView } from '../ui/turnWindow';
import { keptMoves, turnLines, type Move } from './turnLog';
import { hasPlayerKey, playerKey } from './playerKey';
import { linkSteam, onSteamSession, steamLaunchSession, steamMatch } from './steamTurns';
import { t } from '../i18n';

type Stored = Extract<NetMessage, { type: 'action' | 'undo' | 'battleEnd' }> | { type: 'quit' | 'over'; round: number };
type CatchUp = Extract<NetMessage, { type: 'matchCatchUp' }>;
export interface MatchKey {
    id: string;
    token: string;
}
/** what the lobby sets on a seat, and who it is for */
export type SeatWish = Partial<Pick<CanonicalSeatDef, 'name' | 'loadout' | 'army' | 'yearRole' | 'aiDifficulty' | 'aiPersonality'>> & {
    side: 'a' | 'b';
    kind: 'me' | 'friend' | 'anyone' | 'ai';
};
export interface SeatSummary {
    /** null: nobody has taken it yet */
    name: string | null;
    side: 'a' | 'b';
    ai: boolean;
    /** an AI from the start, not the stand-in of a player who gave up */
    bot: boolean;
    /** anyone may take it */
    open: boolean;
    /** has not finished the round yet */
    waited: boolean;
    /** has been waited for since a week: the others may go on without */
    late: boolean;
}
export interface Invite {
    seat: number;
    side: 'a' | 'b';
    token: string;
}
export interface MatchSummary {
    seat: number;
    seats: SeatSummary[];
    /** every seat is taken */
    joined: boolean;
    /** the names on the other side */
    opponent: string | null;
    round: number;
    myTurn: boolean;
    over: boolean;
    /** the side whose last player gave up */
    lost: 'a' | 'b' | null;
    updated: number;
    /** the build it was started with, and can only be continued with */
    version: number;
}
export interface ListedMatch extends MatchSummary, MatchKey {
    /** 1v1: the same opponent has the same one in every match of this player */
    rival: string | null;
    /** the free seats' links, for the player who made the match */
    invites: Invite[];
    /** the free seats can be given to the AI */
    mayFill: boolean;
    config: CustomGameConfig | null;
}
export interface OpenMatch {
    id: string;
    names: string[];
    seats: number;
    free: number;
}
interface ChatLine {
    key: string;
    item: ChatItem;
    seat: number;
    /** rank given by the server */
    seq: number;
}
interface SyncAnswer extends MatchSummary {
    /** the seats whose moves this player sends: its own, and maybe the AI's */
    writes: number[];
    /** changes when a seat takes a move back */
    rev: number[];
    rosterRev: number;
    /** per seat, what came after the moves already known */
    news: Stored[][];
    chat?: ChatLine[];
    contentHash?: string;
    build?: string;
    seed?: number;
    settings?: CatchUp['settings'];
    roster?: CatchUp['roster'];
}

const WEEK_SECONDS = 7 * 24 * 3600;
const POLL_MS = 5_000;
const UNDO = 'asyncUndo';
/** nobody is looking, or the match has ended */
const IDLE_POLL_MS = 60_000;
export const isDesktop = location.protocol === 'file:';

export class AsyncError extends Error {}

export async function call<T>(action: string, body: object = {}): Promise<T> {
    const response = await fetch(`${correspondenceUrl()}?action=${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: playerKey(), ...body }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as T & { ok: boolean; error?: string };
    if (!data.ok) throw new AsyncError(data.error ?? 'refused');
    return data;
}

/** The page's address with a match in it; the desktop app has no address of its own to share. */
export function matchLink({ id, token }: MatchKey, shared = false): string {
    const page = shared && isDesktop ? 'https://play.melodan.com/' : `${location.href.split(/[?#]/)[0]}`;
    return `${page}?async=${id}.${token}`;
}

export async function listAsyncMatches(): Promise<ListedMatch[]> {
    return (await call<{ matches: ListedMatch[] }>('list')).matches;
}

const mySeatEntry = () => ({ name: getPlayerName(), avatar: getAvatarDataUrl() || undefined, loadout: activeLoadout() });

const thisBuild = () => ({ version: GAME_VERSION, contentHash: contentHashFor(undefined) });
// a website keeps its older builds online, the desktop app has only this one
const onlyBuild = isDesktop ? { build: BUILD_ID } : {};

/** `config`: null for the standard 1v1; `rematch`: the "friend" seats go to the players of that match. */
export async function createAsyncMatch(seats: SeatWish[], config: CustomGameConfig | null = null, rematch?: string): Promise<MatchKey & { invites: Invite[] }> {
    const roster = seats.map(({ side, kind, name }) => ({ side, controller: kind === 'ai' ? ('ai' as const) : ('human' as const), name: name ?? '…' }));
    const { seed, ...settings } = lobbyMatchSettings(config, false, roster);
    settings.buildTimeSeconds = WEEK_SECONDS;
    settings.specialistTimeSeconds = WEEK_SECONDS;
    settings.cardTimeSeconds = WEEK_SECONDS;
    return call('create', { version: GAME_VERSION, contentHash: contentHashFor(settings.level), build: BUILD_ID, seed, settings, config, seats, seat: mySeatEntry(), rematch, blindStart: true });
}

/** The same seats and settings again. */
export function playAgain(m: ListedMatch): Promise<MatchKey> {
    const seats = m.seats.map(({ side, bot, name }, at): SeatWish => {
        if (at === m.seat) return { side, kind: 'me' };
        return bot ? { side, kind: 'ai', name: name!, loadout: randomLoadout() } : { side, kind: 'friend' };
    });
    return createAsyncMatch(seats, m.config, m.id);
}

/** Nobody has to be there: takes the oldest match waiting for anyone, else opens one that waits. */
export async function playAnyone(): Promise<MatchKey> {
    try {
        return await call<MatchKey>('find', { ...thisBuild(), ...onlyBuild, seat: mySeatEntry() });
    } catch (e) {
        if (e instanceof AsyncError && e.message === 'none') return createAsyncMatch([{ side: 'a', kind: 'me' }, { side: 'b', kind: 'anyone' }]);
        throw e;
    }
}

/** The matches with their own settings that anyone may enter. */
export async function listOpenMatches(): Promise<OpenMatch[]> {
    return (await call<{ matches: OpenMatch[] }>('open', { ...thisBuild(), ...onlyBuild })).matches;
}

export function enterOpenMatch(id: string): Promise<MatchKey> {
    return call<MatchKey>('find', { ...thisBuild(), ...onlyBuild, id, seat: mySeatEntry() });
}

/** Those who have not played for a week have given up. */
export function goOnWithout(m: ListedMatch): Promise<unknown> {
    return call('goOn', { id: m.id, token: m.token });
}

/** Nobody came: the AI takes the free seats. */
export function fillWithAi(m: ListedMatch): Promise<unknown> {
    const roster = m.seats.map(({ side, name }) => ({ side, controller: 'human' as const, name: name ?? '' }));
    return call('fill', { id: m.id, token: m.token, bots: roster.map((_, at) => ({ name: starAiName(at, roster), loadout: randomLoadout() })) });
}

/**
 * A seat's moves, undos included: an undone purchase consumes a squad number,
 * erasing it would shift the numbers that later moves refer to.
 */
function logOf(messages: Stored[], seat: number): LoggedAction[] {
    const log: LoggedAction[] = [];
    for (const m of messages) {
        if (m.type === 'action') log.push({ round: m.round, t: 0, action: { ...m.action, seat } });
        else if (m.type === 'undo') log.push({ round: m.round, t: 0, action: { kind: UNDO, team: 'player', seat } as unknown as Action });
    }
    return log;
}

const endsRound = (m: Stored): boolean =>
    m.type === 'action' && (m.action.kind === 'endDeployment' || (m.round === 0 && m.action.kind === 'chooseCard'));
const lastRound = (messages: Stored[], test: (m: Stored) => boolean): number =>
    messages.reduce((max, m) => (test(m) ? Math.max(max, m.round) : max), -1);
/** the game recounts the moves on each rebuild: start from its count */
const lastSeqSeen = (game: Game | null): number[] => game?.['lastSeqSeen'] ?? [];
const isMove = (m: Stored): m is Extract<Stored, { type: 'action' | 'undo' }> => m.type === 'action' || m.type === 'undo';
const toMenu = (): void => location.assign(location.pathname);
const isOver = (game: Game | null): boolean => game?.['matchOver'] ?? false;

/** Presents itself to the game as a guest's link, and answers in the host's place. */
export class AsyncSession implements GuestSession {
    readonly hostless = true;
    onClose: (() => void) | null = null;
    private handler: ((msg: NetMessage) => void) | null = null;
    private readonly backlog: NetMessage[] = [];
    /** the moves of every seat, as far as this player may know them */
    private logs: Stored[][] = [];
    /** how many of them the server has, or gave */
    private acked: number[] = [];
    /** how many of them the game has */
    private shown: number[] = [];
    private rev: number[] = [];
    private rosterRev = 0;
    private writes: number[] = [];
    /** the AI seats the running game was built to play */
    aiSeats: number[] = [];
    private seat = 0;
    private base!: Pick<CatchUp, 'version' | 'contentHash' | 'seed' | 'settings' | 'roster'>;
    private build = '';
    private summary!: MatchSummary;
    /** seats that have not chosen a commander yet: the game has "none" in their place, so round 1 can be played at once */
    private standIns: number[] = [];
    /** last round whose battle the game was told to start */
    private shownRound = -1;
    private ready = false;
    private game: Game | null = null;
    /** gives up in the game as it is now: the question may still be open while the match is built anew */
    private quitGame: () => void = () => {};
    private syncing = false;
    private failed = false;
    private closed = false;
    private rebuildWanted = false;
    /** the AI seats are ours once the battle under way has been watched */
    private takeOver = false;
    private timer: ReturnType<typeof setTimeout> | undefined;
    private readonly compared = new Set<string>();
    /** everything said, shown again on every return to the match */
    private readonly chat: Omit<ChatLine, 'seq'>[] = [];
    private unsaid: Pick<ChatLine, 'key' | 'item'>[] = [];
    private heard = 0;

    /** `rewatching`: the match as it was before its last battle; nothing done there is sent */
    private constructor(private readonly key: MatchKey, private readonly rewatching: boolean) {}

    static async open(key: MatchKey, rewatching = false): Promise<AsyncSession> {
        await call('join', { ...key, seat: mySeatEntry() });
        linkSteam(call);
        const session = new AsyncSession(key, rewatching);
        const full = await session.request(true);
        session.seat = full.seat;
        session.logs = full.news;
        session.acked = full.news.map((log) => log.length);
        session.rev = full.rev;
        session.rosterRev = full.rosterRev;
        session.writes = full.writes;
        session.summary = full;
        session.build = full.build ?? '';
        session.base = {
            version: full.version,
            contentHash: full.contentHash,
            seed: full.seed!,
            settings: full.settings!,
            roster: full.roster!,
        };
        if (rewatching) {
            session.stopBeforeLastBattle();
            return session;
        }
        session.receiveChat(full.chat);
        session.restoreUnsent();
        // the desktop app would refuse to close without a word; what is unsent is kept on the device anyway
        if (!isDesktop) window.addEventListener('beforeunload', session.warnUnsent);
        document.addEventListener('visibilitychange', session.lookAgain);
        session.schedule();
        return session;
    }

    private get mine(): Stored[] {
        return this.logs[this.seat]!;
    }

    get over(): boolean {
        return this.summary.over;
    }

    get version(): number {
        return this.summary.version;
    }

    get buildId(): string {
        return this.build;
    }

    /** a battle is only the same on the build the match was started with */
    get playable(): boolean {
        return !this.over && this.build === BUILD_ID && this.base.contentHash === contentHashFor(this.base.settings.level);
    }

    private stopBeforeLastBattle(): void {
        const round = this.completeRound();
        this.logs = this.logs.map((log, at) => log.filter((m) => m.round < round || (m.round === round && (at !== this.seat || m.type !== 'battleEnd'))));
        this.acked = this.logs.map((log) => log.length);
        this.writes = [this.seat];
    }

    // --- server --------------------------------------------------------------

    private outboxKey(seat: number): string {
        return `melodan-async-unsent-${this.key.id}-${seat}`;
    }

    /** Moves played that never reached the server: page closed or network cut too early. */
    private restoreUnsent(): void {
        for (const at of this.writes) {
            const saved = JSON.parse(localStorage.getItem(this.outboxKey(at)) ?? 'null') as { from: number; messages: Stored[] } | null;
            const log = this.logs[at]!;
            if (saved && saved.from <= log.length) log.push(...saved.messages.slice(log.length - saved.from));
        }
    }

    private saveUnsent(at: number): void {
        const from = this.acked[at]!;
        const messages = this.logs[at]!.slice(from);
        if (messages.length === 0) localStorage.removeItem(this.outboxKey(at));
        else localStorage.setItem(this.outboxKey(at), JSON.stringify({ from, messages }));
    }

    private readonly warnUnsent = (e: BeforeUnloadEvent): void => {
        if (this.hasUnsent) e.preventDefault();
    };

    private get hasUnsentMoves(): boolean {
        return this.writes.some((at) => this.acked[at]! < this.logs[at]!.length);
    }

    private get hasUnsent(): boolean {
        return this.hasUnsentMoves || this.unsaid.length > 0;
    }

    /** The server takes one round at a time (round 1 right after the commander): what comes after waits until it has this one of every seat. */
    private sendable(at: number, open: number): Stored[] {
        const waiting = this.logs[at]!.slice(this.acked[at]);
        const end = waiting.findIndex((m) => (isMove(m) ? m.round > Math.max(open, 0) + 1 : m.type === 'battleEnd' && m.round > open));
        return end < 0 ? waiting : waiting.slice(0, end);
    }

    private async request(full = false): Promise<SyncAnswer> {
        const open = Math.min(...this.logs.map((log, at) => lastRound(log.slice(0, this.acked[at]), endsRound)));
        const batches = full ? [] : this.writes.map((at) => ({ at, messages: this.sendable(at, open) })).filter(({ messages }) => messages.length > 0);
        const have = [...this.acked];
        for (const { at, messages } of batches) have[at]! += messages.length;
        const answer = await call<SyncAnswer>('sync', {
            ...this.key,
            full,
            sent: Object.fromEntries(batches.map(({ at, messages }) => [at, { from: this.acked[at], messages }])),
            have,
            rev: this.rev,
            rosterRev: this.rosterRev,
            heard: this.heard,
            chat: this.unsaid.slice(0, 10),
        });
        if (!full) this.takeMoves(answer, have);
        return answer;
    }

    private takeMoves({ news, rev, writes }: SyncAnswer, have: number[]): void {
        // a seat played here has moves from elsewhere, or took its turn back there: resending ours would undo that
        if (this.writes.some((at) => news[at]!.length > 0 || rev[at] !== this.rev[at])) throw new AsyncError('stale');
        news.forEach((messages, at) => {
            if (rev[at] === this.rev[at]) this.logs[at]!.push(...messages);
            else if (JSON.stringify(messages) !== JSON.stringify(this.logs[at])) {
                this.logs[at] = messages;
                this.rebuildWanted = true;
            }
            this.acked[at] = rev[at] === this.rev[at] ? have[at]! + messages.length : messages.length;
        });
        for (const at of this.writes) this.saveUnsent(at);
        this.rev = rev;
        if (`${writes}` !== `${this.writes}`) this.rebuildWanted = true;
        this.writes = writes;
    }

    private schedule(delay = POLL_MS): void {
        clearTimeout(this.timer);
        const isIdle = !this.hasUnsent && (document.hidden || this.over);
        if (!this.closed) this.timer = setTimeout(() => void this.sync(), isIdle ? IDLE_POLL_MS : delay);
    }

    private readonly lookAgain = (): void => {
        if (!document.hidden) this.schedule(0);
    };

    private async sync(): Promise<void> {
        if (this.syncing || this.rewatching) return;
        this.syncing = true;
        try {
            this.receive(await this.request());
            this.failed = false;
        } catch (e) {
            this.failed = true;
            if (e instanceof AsyncError && e.message === 'stale') this.stopStale();
            else console.warn('async sync', e);
        }
        this.syncing = false;
        this.refreshBadge();
        this.schedule(!this.failed && this.hasUnsent ? 200 : POLL_MS);
    }

    private receive(answer: SyncAnswer): void {
        this.summary = answer;
        if (answer.roster) this.takeRoster(answer.roster, answer.rosterRev);
        this.receiveChat(answer.chat);
        this.reveal();
        // the seat belongs to the AI from now on
        if (!this.hasUnsentMoves && this.mine.some((m) => m.type === 'quit')) this.close();
    }

    /** Somebody came or gave up: the game starts again from its moves. A new picture can wait. */
    private takeRoster(roster: CatchUp['roster'], rev: number): void {
        const seats = (entries: CatchUp['roster']): string => JSON.stringify(entries.map((entry) => ({ ...entry, avatar: null })));
        if (seats(roster) !== seats(this.base.roster)) this.rebuildWanted = true;
        this.base.roster = roster;
        this.rosterRev = rev;
    }

    private stopStale(): void {
        this.close();
        for (const at of this.writes) localStorage.removeItem(this.outboxKey(at));
        setBadge(t('menu:correspondence.elsewhere'), 'bad');
    }

    private store(message: Stored, at = this.seat): void {
        if (this.closed) return;
        const log = this.logs[at]!;
        const last = log.at(-1);
        // the AI picks its card after its last move: for the others the round has ended by then
        if (at !== this.seat && last && endsRound(last) && last.round === message.round) log.splice(-1, 0, message);
        else log.push(message);
        this.shown[at] = log.length;
        if (this.rewatching) return;
        this.saveUnsent(at);
        this.refreshBadge();
        // an AI plays its whole round in one go: sent together
        if (at === this.seat) void this.sync();
        else this.schedule(0);
    }

    // --- chat ----------------------------------------------------------------

    private sayToFriend(item: ChatItem): void {
        if (this.closed || this.rewatching) return;
        const key = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, '0')).join('');
        this.chat.push({ key, item, seat: this.seat });
        this.unsaid.push({ key, item });
        void this.sync();
    }

    private receiveChat(lines: ChatLine[] = []): void {
        const fresh = lines.filter(({ key }) => !this.chat.some((known) => known.key === key));
        this.chat.push(...fresh);
        this.heard = lines.at(-1)?.seq ?? this.heard;
        this.unsaid = this.unsaid.filter(({ key }) => !lines.some((line) => line.key === key));
        this.showChat(fresh);
    }

    private showChat(lines: Omit<ChatLine, 'seq'>[]): void {
        const nameOf = (seat: number): string => this.summary.seats[seat]?.name ?? t('menu:correspondence.opponent');
        this.game?.seedChatHistory(lines.map(({ item, seat }) => ({ name: nameOf(seat), item, role: 'player' })));
    }

    // --- referee -------------------------------------------------------------

    /** What to replay at once; the last battle is held back if not watched yet. */
    catchUp(): CatchUp {
        const seen = lastRound(this.mine, (m) => m.type === 'battleEnd');
        const complete = this.completeRound();
        this.standIns = [];
        this.shownRound = complete >= 1 && seen < complete ? complete - 1 : complete;
        this.ready = false;
        this.rebuildWanted = false;
        const isLater = (m: Stored): boolean => isMove(m) && m.round > this.shownRound;
        const bots = this.writes.filter((at) => at !== this.seat);
        // taken over with moves of a round not reached here yet: first the battle, then a rebuild
        const mayPlay = !this.rewatching && !bots.some((at) => this.logs[at]!.some((m) => isMove(m) && m.round > complete && complete > this.shownRound));
        this.aiSeats = mayPlay ? bots : [];
        this.takeOver = !mayPlay && !this.rewatching;
        this.shown = this.logs.map((log, at) => {
            const later = at === this.seat || this.aiSeats.includes(at) ? -1 : log.findIndex(isLater);
            return later < 0 ? log.length : later;
        });
        return {
            type: 'matchCatchUp',
            ...structuredClone(this.base),
            actions: [...this.logs.flatMap((log, at) => logOf(log.slice(0, this.shown[at]), at)), ...this.takeStandIns().map((action) => ({ round: 0, t: 0, action }))].sort((x, y) => x.round - y.round),
            battleElapsed: null,
            phaseRemaining: WEEK_SECONDS,
            speedMultiplier: 1,
            viewer: { kind: 'seat', seat: this.seat },
        };
    }

    /** The last round every seat has finished, as far as this player may know. */
    private completeRound(): number {
        return Math.min(...this.logs.map((log) => lastRound(log, endsRound)));
    }

    /** Once this player has chosen: a commander "none" for each seat that has not. The real choice builds the game anew. */
    private takeStandIns(): Action[] {
        if (this.rewatching || lastRound(this.mine, endsRound) < 0) return [];
        const missing = this.logs.flatMap((log, at) => (at !== this.seat && !this.aiSeats.includes(at) && !this.standIns.includes(at) && lastRound(log, endsRound) < 0 ? [at] : []));
        this.standIns.push(...missing);
        return missing.map((seat): Action => ({ kind: 'chooseCard', team: this.summary.seats[seat]!.side === 'a' ? 'player' : 'enemy', cardId: NO_COMMANDER_CARD_ID, seat }));
    }

    /** The last round that is settled for this player: the commander is, as soon as it is chosen. */
    private settledRound(): number {
        return Math.max(this.completeRound(), Math.min(0, lastRound(this.mine, endsRound)));
    }

    private rebuild(): void {
        this.game?.onNeedsFullResync?.(this, this.catchUp());
    }

    /** Shows the game what it does not have yet, and starts the battle once every seat has finished. */
    private reveal(): void {
        if (!this.ready || this.closed) return;
        const { lost } = this.summary;
        if (lost) {
            this.deliver({ type: 'starForfeit', team: lost === 'a' ? 'player' : 'enemy' });
            this.close();
            return;
        }
        if (this.standIns.some((at) => lastRound(this.logs[at]!, endsRound) >= 0)) this.rebuildWanted = true;
        if (this.rebuildWanted && this.game?.['phase'] !== 'battle') {
            this.rebuild();
            return;
        }
        this.compareBattles();
        const standIns = this.takeStandIns();
        // the game takes moves in order: an ally's round 1 would block the commanders that come after it
        const isOpen = this.logs.every((log, at) => this.standIns.includes(at) || lastRound(log, endsRound) >= 0);
        const upTo = this.logs.map((log, at) => {
            const later = isOpen || at === this.seat || this.aiSeats.includes(at) ? -1 : log.findIndex((m) => isMove(m) && m.round > 0);
            return later < 0 ? log.length : later;
        });
        for (const action of standIns) this.deliver({ type: 'action', round: 0, action, seq: (lastSeqSeen(this.game)[action.seat!] ?? 0) + 1 });
        const fresh = this.logs.flatMap((log, seat) => log.slice(this.shown[seat], upTo[seat]).filter(isMove).map((m) => ({ m, seat })));
        this.shown = upTo;
        // by round: the game takes them in order, and an ally may be a round ahead
        for (const { m, seat } of fresh.sort((x, y) => x.m.round - y.m.round)) {
            const seq = (lastSeqSeen(this.game)[seat] ?? 0) + 1;
            this.deliver(m.type === 'action' ? { ...m, action: { ...m.action, seat }, seq } : { ...m, seat, seq });
        }
        const complete = this.completeRound();
        if (complete <= this.shownRound) return;
        this.shownRound = complete;
        if (complete >= 1) this.deliver({ type: 'starBattleStart', round: complete });
    }

    private compareBattles(): void {
        for (const [at, log] of this.logs.entries()) {
            for (const m of at === this.seat ? [] : log) {
                if (m.type !== 'battleEnd' || this.compared.has(`${at}:${m.round}`)) continue;
                const own = this.mine.find((o) => o.type === 'battleEnd' && o.round === m.round);
                if (own?.type !== 'battleEnd') continue;
                this.compared.add(`${at}:${m.round}`);
                if (own.hash === m.hash) continue;
                console.error(`async desync round ${m.round}, seat ${at}`, own.hash, m.hash);
                this.say(t('menu:correspondence.desync', { round: m.round }));
            }
        }
    }

    private say(text: string): void {
        this.deliver({ type: 'chat', item: { kind: 'text', text }, from: { name: 'Melodan', role: 'system' } });
    }

    private deliver(msg: NetMessage): void {
        if (this.handler) this.handler(msg);
        else this.backlog.push(msg);
    }

    // --- GuestSession --------------------------------------------------------

    send(msg: NetMessage): void {
        switch (msg.type) {
            case 'action': {
                const seat = msg.action.seat ?? this.seat;
                this.store(msg, this.aiSeats.includes(seat) ? seat : this.seat);
                break;
            }
            case 'undo':
                this.store(msg);
                break;
            case 'battleEnd':
                this.store(msg);
                setTimeout(() => {
                    this.deliver({ type: 'starNextRound', round: msg.round });
                    if (this.rewatching) return this.endRewatch(msg.round);
                    this.noteEnd();
                    if (this.game) keepBattles(this.key.id, this.game);
                    if (this.takeOver) this.rebuild();
                });
                break;
            case 'starCheck':
                setTimeout(() => {
                    this.deliver({ type: 'starSync', suspended: false, round: msg.round, phase: 'battle', target: 0, names: [] });
                });
                break;
            case 'ready':
                this.ready = true;
                setTimeout(() => this.reveal());
                break;
            case 'starResyncRequest':
                setTimeout(() => this.rebuild());
                break;
            case 'quit':
                this.store({ type: 'quit', round: 0 });
                break;
            case 'chat':
                this.sayToFriend(msg.item);
                break;
        }
    }

    private noteEnd(): void {
        if (isOver(this.game) && !this.mine.some((m) => m.type === 'over')) this.store({ type: 'over', round: 0 });
    }

    attach(handler: (msg: NetMessage) => void): void {
        this.handler = handler;
        while (this.backlog.length > 0) handler(this.backlog.shift()!);
    }

    once(): Promise<NetMessage> {
        return Promise.reject(new Error('unused'));
    }

    redial(): Promise<GuestSession> {
        return Promise.resolve(this);
    }

    close(): void {
        this.closed = true;
        clearTimeout(this.timer);
        window.removeEventListener('beforeunload', this.warnUnsent);
        document.removeEventListener('visibilitychange', this.lookAgain);
        setBadge(null);
        setTurnButton(null);
    }

    // --- page ----------------------------------------------------------------

    /** Every game built on this match: "quit" no longer means "forfeit". */
    onGame(game: Game): void {
        this.game = game;
        const quit = game.voluntaryQuit.bind(game);
        this.quitGame = quit;
        game.voluntaryQuit = () => {
            if (this.rewatching) return this.backToMatch();
            if (!isOver(game)) {
                askLeave(() => this.quitGame(), toMenu, this.hasAlly);
                return;
            }
            history.replaceState(null, '', location.pathname);
            quit();
        };
        // once the player cards are in place, which give messages their colour
        setTimeout(() => {
            if (this.game !== game) return;
            this.showChat(this.chat);
            this.askBeforeSending(game);
        });
        this.refreshBadge();
    }

    /** A controller asks by itself: its button has to be held. */
    private askBeforeSending(game: Game): void {
        const { hud, gamepad } = { hud: game['hud'], gamepad: game['gamepad'] };
        const end = hud.onEndDeployment;
        if (!end || this.rewatching) return;
        if (gamepad) gamepad.onEndDeploy = end;
        hud.onEndDeployment = () => {
            if (game['phase'] === 'build' && !this.over) askEndTurn(this.turnView(), end);
        };
    }

    /** another player on this side: giving up leaves them the AI */
    private get hasAlly(): boolean {
        const { seats } = this.summary;
        return seats.some(({ side, ai, name }, at) => at !== this.seat && side === seats[this.seat]!.side && !ai && name !== null);
    }

    /** the players still to finish this round */
    private get waitedNames(): string {
        const names = this.summary.seats.filter(({ waited }, at) => waited && at !== this.seat).map(({ name }) => name ?? t('menu:correspondence.freeSeat'));
        return names.join(', ') || (this.summary.opponent ?? t('menu:correspondence.opponent'));
    }

    private turnView(): TurnView {
        const complete = this.completeRound();
        const settled = this.settledRound();
        const sent = lastRound(this.mine, endsRound) > settled;
        const watched = lastRound(this.mine, (m) => m.type === 'battleEnd');
        const linesOf = (log: Stored[], round: number) => turnLines(log as Move[], round);
        const others = this.summary.seats.flatMap(({ name }, at) =>
            at === this.seat ? [] : [{ name: name ?? t('menu:correspondence.opponent'), lines: linesOf(this.logs[at]!, complete) }],
        );
        return {
            round: settled + 1,
            sent,
            lines: linesOf(this.mine, settled + 1),
            last: complete >= 1 && watched >= complete ? { round: complete, mine: linesOf(this.mine, complete), others } : null,
            waited: this.waitedNames,
        };
    }

    /** The page starts again from its own moves: the turn is open as it was. */
    private async reopen(): Promise<boolean> {
        try {
            await call('reopen', this.key);
        } catch (e) {
            if (e instanceof AsyncError && e.message === 'too-late') return false;
            throw e;
        }
        this.close();
        location.reload();
        return true;
    }

    private readonly backToMatch = (): void => location.assign(matchLink(this.key));

    /** Asked again once the result is on screen and the next round is there. */
    private endRewatch(round: number): void {
        const wait = setInterval(() => {
            if (this.game?.['phase'] !== 'build' && !isOver(this.game)) return;
            clearInterval(wait);
            openRewatched(round, this.backToMatch);
        }, 300);
    }

    private refreshTurnButton(): void {
        if (this.rewatching) {
            setTurnButton(t('menu:correspondence.turn.back'), this.backToMatch);
            return;
        }
        const { round, sent, lines } = this.turnView();
        if (round < 1 || isOver(this.game) || this.mine.some((m) => m.type === 'over' || m.type === 'quit')) {
            setTurnButton(null);
            return;
        }
        const count = keptMoves(this.mine as Move[]).filter((m) => m.round === round && m.action?.kind !== 'roundCard').length;
        const label = sent ? t('menu:correspondence.turn.change') : lines.length ? t('menu:correspondence.turn.count', { n: count }) : t('menu:correspondence.turn.nothing');
        setTurnButton(label, () => openTurn(this.turnView(), { reopen: () => this.reopen(), rewatch: () => location.assign(`${matchLink(this.key)}&rewatch`) }));
    }

    private refreshBadge(): void {
        if (this.closed || !this.game) return;
        addStyle();
        this.refreshTurnButton();
        if (this.rewatching) return;
        if (this.mine.some((m) => m.type === 'over' || m.type === 'quit')) setBadge(null);
        else if (this.hasUnsentMoves && this.failed) setBadge(t('menu:correspondence.offline'), 'bad');
        else if (this.hasUnsentMoves) setBadge(t('menu:correspondence.sending'));
        else if (lastRound(this.mine, endsRound) > this.settledRound()) {
            const isThinking = this.aiSeats.some((at) => lastRound(this.logs[at]!, endsRound) <= this.settledRound());
            if (isThinking) setBadge(t('menu:correspondence.aiPlays'));
            else setBadge(t('menu:correspondence.sent', { name: this.waitedNames }), 'good', { label: t('hud:backToMainMenu'), run: toMenu });
        } else setBadge(null);
    }
}

/** The three places where a correspondence match differs from a live one, kept out of game.ts; a renamed method stops the build. */
function hookGame(): void {
    const redispatch = Game.prototype['redispatch'];
    Game.prototype['redispatch'] = function (this: Game, entry: LoggedAction): void {
        if ((entry.action.kind as string) === UNDO) this['dispatcher'].undoLast(entry.round, entry.action.seat!);
        else redispatch.call(this, entry);
    };
    const wire = Game.prototype['wireStarGuestSession'];
    Game.prototype['wireStarGuestSession'] = function (this: Game, session: GuestSession): void {
        wire.call(this, session);
        if (session instanceof AsyncSession) session.onGame(this);
    };
}

function parseLink(search: string): MatchKey | null {
    const found = /^([a-f0-9]{16})\.([a-f0-9]{24})$/.exec(new URLSearchParams(search).get('async') ?? '');
    return found ? { id: found[1]!, token: found[2]! } : null;
}

type Play = (session: AsyncSession, first: NetMessage) => void;
/** set once the page can open a match; the match it holds, one per page */
let playHere: Play | null = null;
let openedId: string | null = null;

/** The match of a Steam notification, if this player sits in it; it becomes the address. */
async function steamKeyOf(sessionid: string): Promise<MatchKey | null> {
    try {
        const key = await steamMatch(call, sessionid);
        history.replaceState(null, '', matchLink(key));
        return key;
    } catch (e) {
        showOpenError(e);
        return null;
    }
}

function showOpenError(e: unknown): void {
    const known = e instanceof AsyncError && ['unknown', 'not-yours', 'own-invite'].includes(e.message) ? e.message : 'unreachable';
    void openAsyncPanel(t(`menu:correspondence.error.${known}`));
}

/** Opens the match of the address or of a Steam notification, if there is one; "false": the menu shows as usual. */
export async function startAsync(play: Play): Promise<boolean> {
    followTurnCount();
    playHere = play;
    if (hasPlayerKey()) linkSteam(call);
    // whatever is running, the page starts again on that match
    onSteamSession((sessionid) => void steamMatch(call, sessionid).then((key) => location.assign(matchLink(key)), showOpenError));
    const sessionid = await steamLaunchSession();
    const key = (sessionid ? await steamKeyOf(sessionid) : null) ?? parseLink(location.search);
    return key ? openLinked(key, play) : leaveOldBuild();
}

/** From the menu: without loading the page again, so the units it has prepared are ready to use. */
export async function enterAsync(key: MatchKey): Promise<void> {
    const link = matchLink(key);
    if (!playHere || openedId) {
        location.assign(link);
        return;
    }
    history.replaceState(null, '', link);
    if (!(await openLinked(key, playHere))) history.replaceState(null, '', location.pathname);
}

async function openLinked(key: MatchKey, play: Play): Promise<boolean> {
    try {
        const session = await AsyncSession.open(key, new URLSearchParams(location.search).has('rewatch'));
        if (session.playable) {
            hookGame();
            hookBattles((game) => (game['star']?.role === 'guest' && game['star'].session instanceof AsyncSession ? key.id : null));
            openedId = key.id;
            void listAsyncMatches().then((all) => forgetBattles(all.map(({ id }) => id))).catch(() => undefined);
            play(session, session.catchUp());
            return true;
        }
        session.close();
        const build = session.over ? null : await findBuild(session.version, session.buildId);
        if (build) {
            location.replace(build + location.search);
            return true;
        }
        void openAsyncPanel(session.over ? t('menu:correspondence.finished') : t('menu:correspondence.otherBuild', { version: formatGameVersion(session.version) }));
    } catch (e) {
        showOpenError(e);
    }
    return false;
}
