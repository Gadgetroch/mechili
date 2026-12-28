/** Correspondence match windows (src/game/asyncMatch.ts): match list, invitation, other device, leaving, status banner. */
import { AsyncError, call, createAsyncMatch, enterAsync, enterOpenMatch, fillWithAi, goOnWithout, listAsyncMatches, listOpenMatches, matchLink, playAgain, playAnyone, type Invite, type ListedMatch, type MatchKey, type SeatWish } from '../game/asyncMatch';
import type { CustomGameConfig } from '../game/net';
import type { CanonicalSeatDef } from '../game/seats';
import { OPEN_SEAT_NAME, seatChipsOf } from '../menu/lobbyRoster';
import { t } from '../i18n';
import { alertState, refreshTurnAlerts, turnAlertsOff, turnAlertsOn } from './turnAlerts';

const STYLE = `
.async-back { position: fixed; inset: 0; z-index: 10000; display: grid; place-items: center; background: rgb(8 10 14 / .72); font: 16px/1.4 system-ui, sans-serif; color: #f1e9d8; }
.async-box { box-sizing: border-box; width: min(92vw, 460px); max-height: 86vh; overflow: auto; padding: 20px; border: 1px solid #8a744a; border-radius: 10px; background: #1d2027; }
.async-box:focus { outline: none; }
.async-box h2 { margin: 0 0 12px; font-size: 20px; }
.async-box p { margin: 0 0 12px; }
.async-box button, .async-box input { box-sizing: border-box; width: 100%; min-height: 48px; margin: 0 0 10px; padding: 8px 12px; border: 1px solid #8a744a; border-radius: 8px; background: #2a2f3a; color: inherit; font: inherit; text-align: left; }
.async-box button { cursor: pointer; }
.async-box button:hover, .async-box button:focus-visible { background: #3a4252; }
.async-box button:disabled { opacity: .55; cursor: default; }
.async-box button.main { background: #7a5a1e; text-align: center; }
.async-links { display: flex; gap: 8px; margin: -4px 0 14px; }
.async-links button { margin: 0; min-height: 44px; font-size: 14px; text-align: center; }
.async-box button small { display: block; opacity: .8; }
.async-badge { position: fixed; left: 50%; top: 96px; width: max-content; transform: translateX(-50%); z-index: 9000; box-sizing: border-box; max-width: 92vw; text-align: center; padding: 6px 14px; border: 1px solid #8a744a; border-radius: 8px; background: rgb(29 32 39 / .92); color: #f1e9d8; font: 14px/1.3 system-ui, sans-serif; pointer-events: none; }
@media (max-width: 600px) { .async-badge { top: 156px; } }
.async-badge.good { border-color: #6fbf73; animation: async-badge-leaves .6s 6s forwards; }
@keyframes async-badge-leaves { to { opacity: 0; visibility: hidden; } }
.async-badge.bad { border-color: #e06c5a; }
.async-box h3 { margin: 16px 0 8px; font-size: 17px; }
.async-box p strong::after { content: ':'; }
.async-who { opacity: .75; }
.async-turn { position: fixed; left: 4px; top: 70px; z-index: 9000; max-width: 92px; min-height: 48px; padding: 4px 8px; border: 1px solid #8a744a; border-radius: 8px; background: #1d2027; color: #f1e9d8; font: 600 13px/1.3 system-ui, sans-serif; cursor: pointer; }
.async-turn:hover, .async-turn:focus-visible { background: #3a4252; }
body:has(.overlay-open, .mechili-pause, .mechili-settings, .mechili-gameover) .async-turn { visibility: hidden; }
`;

export function addStyle(): void {
    if (document.getElementById('async-style')) return;
    const style = document.createElement('style');
    style.id = 'async-style';
    style.textContent = STYLE;
    document.head.append(style);
}

export function openBox(title: string): { box: HTMLElement; close: () => void } {
    addStyle();
    document.querySelector('.async-back')?.remove();
    const back = document.createElement('div');
    back.className = 'async-back';
    const box = document.createElement('div');
    box.className = 'async-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', title);
    box.tabIndex = -1;
    box.append(Object.assign(document.createElement('h2'), { textContent: title }));
    back.append(box);
    for (const kind of ['keydown', 'pointerdown', 'wheel']) back.addEventListener(kind, (e) => e.stopPropagation());
    document.body.append(back);
    box.focus();
    // on the window: the button that had the focus may be gone by then
    const closeOnEscape = (e: KeyboardEvent): void => {
        if (back.isConnected && e.key !== 'Escape') return;
        window.removeEventListener('keydown', closeOnEscape, true);
        if (!back.isConnected) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        back.remove();
    };
    window.addEventListener('keydown', closeOnEscape, true);
    return { box, close: () => back.remove() };
}

export function addText(box: HTMLElement, text: string): HTMLElement {
    const line = Object.assign(document.createElement('p'), { textContent: text });
    box.append(line);
    return line;
}

export function addButton(box: HTMLElement, label: string, run: () => void, note = '', main = false): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (main) button.className = 'main';
    if (note) button.append(Object.assign(document.createElement('small'), { textContent: note }));
    button.addEventListener('click', run);
    box.append(button);
    return button;
}

/** The address in a field, and a button that copies it. */
function addShare(box: HTMLElement, link: string): void {
    const field = document.createElement('input');
    field.readOnly = true;
    field.value = link;
    field.setAttribute('aria-label', t('menu:correspondence.friendLink'));
    field.addEventListener('focus', () => field.select());
    box.append(field);
    const copy = addButton(box, t('menu:correspondence.copy'), () => {
        field.select();
        void navigator.clipboard?.writeText(link).then(() => (copy.textContent = t('menu:correspondence.copied')));
    });
}

function go(key: MatchKey): void {
    document.querySelector('.async-back')?.remove();
    void enterAsync(key);
}

function reasonOf(e: unknown): string {
    console.warn('correspondence', e);
    const known = e instanceof AsyncError && ['too-many', 'wait', 'full', 'bad-code', 'unanswered', 'none'].includes(e.message) ? e.message : 'unreachable';
    return t(`menu:correspondence.error.${known}`);
}

/** Runs what a button asks for; what goes wrong is said in the match list. */
async function attempt(action: () => Promise<void>): Promise<void> {
    await action().catch((e: unknown) => openAsyncPanel(reasonOf(e)));
}

function stateText(m: ListedMatch): string {
    if (m.over) return t('menu:correspondence.playAgain');
    if (m.myTurn) return t('menu:correspondence.yourTurn');
    const free = m.seats.filter(({ name }) => name === null);
    if (free.length > 1) return t('menu:correspondence.freeSeats', { n: free.length });
    if (free.length === 1) return t(free[0]!.open ? 'menu:correspondence.waitingAnyone' : 'menu:correspondence.waitingFriend');
    const waited = m.seats.filter((seat, at) => seat.waited && at !== m.seat).map(({ name }) => name);
    if (waited.length > 1) return t('menu:correspondence.waitingFor', { name: waited.join(', ') });
    return t('menu:correspondence.theirTurn', { name: waited[0] ?? m.opponent });
}

function whoText(m: ListedMatch): string {
    if (m.seats.length === 2) return m.opponent ?? t(m.seats.some(({ open }) => open) ? 'menu:correspondence.anyone' : 'menu:correspondence.friend');
    const { side } = m.seats[m.seat]!;
    const names = (ours: boolean): string => m.seats.filter((seat, at) => at !== m.seat && (seat.side === side) === ours).map(({ name }) => name ?? t('menu:correspondence.freeSeat')).join(', ');
    return t('menu:correspondence.teams', { ally: names(true), rivals: names(false) });
}

function addMatch(list: HTMLElement, m: ListedMatch): void {
    const where = m.over ? t('menu:correspondence.finished') : m.round < 1 ? t('menu:correspondence.commander') : t('menu:correspondence.round', { round: m.round });
    const open = m.over ? () => void attempt(async () => go(await playAgain(m))) : () => go(m);
    addButton(list, `${whoText(m)} · ${where}`, open, stateText(m)).disabled = m.over && !m.joined;
    if (m.over) return;
    if (m.invites.length > 0) addButton(list, t('menu:correspondence.inviteAgain'), () => showInvites(m, m.invites, m.seats));
    const late = m.seats.filter((seat) => seat.late).map(({ name }) => name);
    if (late.length > 0 && !m.seats[m.seat]!.late) addButton(list, t('menu:correspondence.goOn', { name: late.join(', ') }), () => void attempt(async () => {
        await goOnWithout(m);
        await openAsyncPanel();
    }), t('menu:correspondence.goOnHint'));
    if (m.mayFill) addButton(list, t('menu:correspondence.fill'), () => void attempt(async () => {
        await fillWithAi(m);
        go(m);
    }));
}

/** What others have opened with their own settings: a tap takes a free seat. */
async function addOpenMatches(place: HTMLElement): Promise<void> {
    const matches = await listOpenMatches();
    if (matches.length === 0) return;
    place.append(Object.assign(document.createElement('h3'), { textContent: t('menu:correspondence.openMatches') }));
    for (const { id, names, seats, free } of matches) {
        addButton(place, `${names.join(', ')} · ${seats === 4 ? '2v2' : '1v1'}`, () => void attempt(async () => go(await enterOpenMatch(id))), t('menu:correspondence.freeSeats', { n: free }));
    }
}

/** "Tell me when it is my turn": on, off, or what the browser needs first. */
async function addAlerts(place: HTMLElement): Promise<void> {
    const state = await alertState();
    if (state === 'unsupported') return;
    if (state === 'install' || state === 'blocked') {
        addText(place, t(`menu:correspondence.alert.${state}`));
        return;
    }
    if (state === 'on') void refreshTurnAlerts().catch((e: unknown) => console.warn('correspondence', e));
    const button = addButton(place, t(`menu:correspondence.alert.${state}`), () => {
        button.disabled = true;
        const change = state === 'on' ? turnAlertsOff() : turnAlertsOn();
        void change.then(
            () => {
                place.textContent = '';
                return addAlerts(place);
            },
            (e: unknown) => {
                console.warn('correspondence', e);
                place.textContent = '';
                addText(place, t('menu:correspondence.alert.failed'));
            },
        );
    }, t(`menu:correspondence.alert.${state}Hint`));
}

/** the lobby where a match is set up (main.ts) */
let setUpMatch: (() => void) | null = null;
export function onSetUpMatch(open: () => void): void {
    setUpMatch = open;
}

export async function openAsyncPanel(notice = ''): Promise<void> {
    const { box, close } = openBox(t('menu:correspondence.title'));
    if (notice) addText(box, notice).setAttribute('role', 'status');
    const list = document.createElement('div');
    list.textContent = t('menu:correspondence.loading');
    box.append(list);
    addButton(box, t('menu:correspondence.playAnyone'), () => void attempt(async () => go(await playAnyone())), t('menu:correspondence.playAnyoneHint'), true);
    addButton(box, t('menu:correspondence.playFriend'), () => void attempt(chooseFriend), t('menu:correspondence.playFriendHint'));
    if (setUpMatch) {
        addButton(box, t('menu:correspondence.setUp'), () => {
            close();
            setUpMatch?.();
        }, t('menu:correspondence.setUpHint'));
    }
    const others = document.createElement('div');
    box.append(others);
    void addOpenMatches(others).catch((e: unknown) => console.warn('correspondence', e));
    const alerts = document.createElement('div');
    box.append(alerts);
    void addAlerts(alerts);
    addButton(box, t('menu:correspondence.device'), openDevicePanel, t('menu:correspondence.deviceHint'));
    addButton(box, t('common:close'), close);
    try {
        const matches = await listAsyncMatches();
        list.textContent = '';
        // running ones first, then the last few that ended
        for (const m of [...matches.filter((one) => !one.over), ...matches.filter((one) => one.over).slice(0, 5)]) addMatch(list, m);
        if (matches.length === 0) addText(list, t('menu:correspondence.empty'));
    } catch (e) {
        list.textContent = reasonOf(e);
    }
}

async function inviteFriend(): Promise<void> {
    const seats: SeatWish[] = [{ side: 'a', kind: 'me' }, { side: 'b', kind: 'friend' }];
    const made = await createAsyncMatch(seats);
    showInvites(made, made.invites, seats);
}

/** The match set up in the lobby: who the seats without an AI are for, then it starts. */
export function startSetUpMatch(config: CustomGameConfig, roster: readonly CanonicalSeatDef[]): void {
    const isFree = (seat: CanonicalSeatDef): boolean => seat.name === OPEN_SEAT_NAME;
    // an army remembered from another lobby counts only where the lobby offers the choice
    const { races = false } = config as { races?: boolean };
    const chipsOf = (seat: CanonicalSeatDef) => ({ ...seatChipsOf(seat), ...(races ? {} : { army: undefined }) });
    const start = (kindOf: (seat: CanonicalSeatDef) => 'friend' | 'anyone') => () => void attempt(async () => {
        const seats = roster.map((seat, at): SeatWish => {
            const { side, name, loadout } = seat;
            if (at === 0) return { side, kind: 'me', ...chipsOf(seat) };
            return isFree(seat) ? { side, kind: kindOf(seat), ...chipsOf(seat) } : { side, kind: 'ai', name, loadout, ...chipsOf(seat) };
        });
        const made = await createAsyncMatch(seats, config);
        if (made.invites.length > 0) showInvites(made, made.invites, seats);
        else go(made);
    });
    const free = roster.filter(isFree);
    if (free.length === 0) return start(() => 'friend')();
    const { box, close } = openBox(t('menu:correspondence.seatsFor'));
    addButton(box, t('menu:correspondence.byLink'), start(() => 'friend'), t('menu:correspondence.byLinkHint'), true).focus();
    const mySide = roster[0]!.side;
    if (free.some(({ side }) => side === mySide) && free.some(({ side }) => side !== mySide)) {
        addButton(box, t('menu:correspondence.allyByLink'), start(({ side }) => (side === mySide ? 'friend' : 'anyone')));
    }
    addButton(box, t('menu:correspondence.byAnyone'), start(() => 'anyone'), t('menu:correspondence.byAnyoneHint'));
    addButton(box, t('menu:correspondence.back'), close);
}

/** Somebody met before is one tap away; anybody else gets a link. */
async function chooseFriend(): Promise<void> {
    const met = new Map<string, ListedMatch[]>();
    for (const m of await listAsyncMatches()) if (m.rival && m.opponent) met.set(m.rival, [...(met.get(m.rival) ?? []), m]);
    if (met.size === 0) return inviteFriend();
    const { box } = openBox(t('menu:correspondence.playFriend'));
    for (const matches of met.values()) {
        const [latest] = matches;
        const running = matches.filter((m) => !m.over).length;
        addButton(box, latest!.opponent!, () => void attempt(async () => go(await createAsyncMatch([{ side: 'a', kind: 'me' }, { side: 'b', kind: 'friend' }], null, latest!.id))), running ? t('menu:correspondence.running', { n: running }) : '');
    }
    addButton(box, t('menu:correspondence.somebodyNew'), () => void attempt(inviteFriend), t('menu:correspondence.playFriendHint'), true);
    addButton(box, t('menu:correspondence.back'), () => void openAsyncPanel());
}

/** One link per seat; a single one needs no title of its own. */
function showInvites(own: MatchKey, invites: Invite[], seats: readonly { side: 'a' | 'b' }[]): void {
    const { box } = openBox(t(invites.length > 1 ? 'menu:correspondence.friendLinks' : 'menu:correspondence.friendLink'));
    addText(box, t('menu:correspondence.friendLinkHint'));
    for (const { side, token } of invites) {
        if (seats.length > 2) box.append(Object.assign(document.createElement('h3'), { textContent: t(side === seats[0]!.side ? 'menu:correspondence.allyLink' : 'menu:correspondence.rivalLink') }));
        addShare(box, matchLink({ id: own.id, token }, true));
    }
    addButton(box, t('menu:correspondence.start'), () => go(own), '', true);
}

/** The same player on another device: a code read there, typed here, or the other way round. */
function openDevicePanel(): void {
    const { box } = openBox(t('menu:correspondence.device'));
    const told = addText(box, t('menu:correspondence.deviceSteps'));
    addButton(box, t('menu:correspondence.showCode'), () => void attempt(async () => {
        told.textContent = t('menu:correspondence.codeIs', { code: (await call<{ code: string }>('linkCode')).code });
    }));
    const field = document.createElement('input');
    field.placeholder = 'ABCD-EFGH-JKLM';
    field.autocomplete = 'off';
    field.setAttribute('aria-label', t('menu:correspondence.enterCode'));
    box.append(field);
    addButton(box, t('menu:correspondence.enterCode'), () => {
        if (field.value.trim()) void attempt(async () => {
            await call('linkDevice', { code: field.value });
            await openAsyncPanel(t('menu:correspondence.linked'));
        });
    });
    addButton(box, t('menu:correspondence.back'), () => void openAsyncPanel());
}

export function askLeave(forfeit: () => void, leave: () => void, hasAlly = false): void {
    const { box, close } = openBox(t('menu:correspondence.leave'));
    addButton(box, t('menu:correspondence.leaveKept'), leave, '', true);
    addButton(box, t('menu:correspondence.stay'), close);
    addButton(box, t('menu:correspondence.forfeit'), () => {
        close();
        forfeit();
    }, t(hasAlly ? 'menu:correspondence.forfeitAlly' : 'menu:correspondence.forfeitHint'));
}

export function setBadge(text: string | null, kind: 'good' | 'bad' | 'wait' = 'wait'): void {
    let badge = document.querySelector<HTMLElement>('.async-badge');
    if (text === null) {
        badge?.remove();
        return;
    }
    addStyle();
    if (!badge) {
        badge = document.createElement('div');
        document.body.append(badge);
    }
    badge.className = `async-badge ${kind}`;
    badge.textContent = text;
}
