/** Correspondence match windows (src/game/asyncMatch.ts): match list, invitation, other device, leaving, status banner. */
import { AsyncError, call, createAsyncMatch, enterAsync, enterOpenMatch, fillWithAi, goOnWithout, listAsyncMatches, listOpenMatches, matchLink, playAgain, playAnyone, type Invite, type ListedMatch, type MatchKey, type SeatWish } from '../game/asyncMatch';
import type { CustomGameConfig } from '../game/net';
import type { CanonicalSeatDef } from '../game/seats';
import { OPEN_SEAT_NAME, seatChipsOf } from '../menu/lobbyRoster';
import { t } from '../i18n';
import { INK, INK_MUTED, INK_RUST, PARCHMENT_EDGE, PARCHMENT_FILL, THEME, WOOD_BUTTON } from '../theme';
import { lineIcon, type LineIcon } from './lineIcons';
import { alertState, refreshTurnAlerts, turnAlertsOff, turnAlertsOn } from './turnAlerts';

/**
 * Only what these windows add: the dialog itself is ours (.mechili-name-edit: parchment, wooden
 * buttons, theme.ts), so it looks like the profile and replay windows.
 */
const STYLE = `
.async-back { position: fixed; z-index: 10000; }
.async-back .async-box { width: min(440px, 92vw); max-width: min(440px, 92vw); }
.async-back .async-box:focus { outline: none; }
.async-back .async-box > div { display: flex; flex-direction: column; gap: 10px; }
.async-back .async-box > div > div { display: flex; flex-direction: column; gap: 10px; }
.async-back .async-box > div:empty, .async-back .async-box [hidden] { display: none; }
.async-back .async-box button { width: 100%; min-height: 44px; text-align: left; }
.async-back .async-box button.primary { text-align: center; }
.async-back .async-box button.with-icon { display: flex; align-items: center; gap: 10px; text-align: left; }
.async-back .line-icon { flex: none; width: 22px; height: 22px; opacity: .75; }
.async-back .line-icon svg { display: block; }
.async-back .async-more .line-icon { width: 18px; }
.async-back .async-more .line-icon svg { width: 18px; height: 22px; }
.async-back .async-box .async-more { display: flex; flex-flow: row wrap; gap: 6px; margin-top: -6px; }
.async-back .async-box .async-more:empty { display: none; }
.async-back .async-box .async-more button { flex: 1 1 45%; width: auto; min-height: 40px; padding: 6px 10px; font-size: 13px; }
.async-back .async-apart { margin-top: 4px; padding-top: 12px; border-top: 1px solid rgba(90, 48, 16, 0.35); }
.async-back .async-box button small { display: block; margin-top: 2px; font-size: 12px; font-weight: normal; opacity: .8; }
.async-back .async-box p { margin: 0; font-size: 13px; line-height: 1.4; }
.async-back .async-box p strong::after { content: ':'; }
.async-back .async-box h3 { margin: 6px 0 0; font-size: 13px; font-weight: 600; color: ${INK_RUST}; }
.async-back .async-who { color: ${INK_MUTED}; font-weight: 600; }
.async-badge { position: fixed; left: 50%; top: 96px; width: max-content; max-width: 92vw; transform: translateX(-50%); z-index: 9000; box-sizing: border-box; padding: 7px 16px; text-align: center; font-size: 14px; line-height: 1.3; color: ${INK}; background: ${PARCHMENT_FILL}; box-shadow: ${PARCHMENT_EDGE}; pointer-events: none; }
@media (max-width: 600px) { .async-badge { top: 156px; } }
.async-badge.good { color: #3d6e2a; }
.async-badge button { display: block; margin: 7px auto 2px; min-height: 36px; padding: 4px 16px; border-radius: 3px; font: inherit; font-weight: bold; cursor: pointer; pointer-events: auto; ${WOOD_BUTTON} }
.async-badge button:hover, .async-badge button:focus-visible { outline: none; border-color: #6a6058; color: ${THEME.ui.brassLight}; }
body:has(.overlay-open, .mechili-pause, .mechili-settings, .mechili-gameover) .async-badge button { visibility: hidden; }
.async-badge.bad { color: #9a2a1a; }
.async-turn { position: fixed; left: 4px; top: 70px; z-index: 9000; max-width: 96px; min-height: 44px; padding: 4px 8px; border-radius: 3px; font-family: inherit; font-size: 13px; font-weight: bold; line-height: 1.3; cursor: pointer; ${WOOD_BUTTON} }
.async-turn:hover, .async-turn:focus-visible { outline: none; border-color: #6a6058; color: ${THEME.ui.brassLight}; }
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
    back.className = 'mechili-name-edit async-back';
    const box = document.createElement('div');
    box.className = 'box async-box';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', title);
    box.tabIndex = -1;
    box.append(Object.assign(document.createElement('div'), { className: 'title', textContent: title }));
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

export function addButton(box: HTMLElement, label: string, run: () => void, note = '', main = false, icon: LineIcon | null = null): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    if (main) button.classList.add('primary');
    const text = document.createElement('span');
    text.textContent = label;
    if (note) text.append(Object.assign(document.createElement('small'), { textContent: note }));
    if (icon) {
        button.classList.add('with-icon');
        button.append(lineIcon(icon));
    }
    button.append(text);
    button.addEventListener('click', run);
    box.append(button);
    return button;
}

function addSection(box: HTMLElement, title: string): HTMLElement {
    const section = document.createElement('div');
    section.append(Object.assign(document.createElement('h3'), { textContent: title }));
    box.append(section);
    return section;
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
        void navigator.clipboard?.writeText(link).then(() => (copy.lastElementChild!.textContent = t('menu:correspondence.copied')));
    }, '', false, 'copy');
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
    addButton(list, `${whoText(m)} · ${where}`, open, stateText(m), false, m.over ? 'again' : m.myTurn ? 'swords' : 'hourglass').disabled = m.over && !m.joined;
    if (m.over) return;
    // what else can be done with this match: smaller, side by side right under it
    const more = Object.assign(document.createElement('div'), { className: 'async-more' });
    list.append(more);
    const addMinor = (label: string, icon: LineIcon, run: () => void, note = ''): void => void addButton(more, label, run, note, false, icon);
    if (m.invites.length > 0) addMinor(t('menu:correspondence.inviteAgain'), 'link', () => showInvites(m, m.invites, m.seats));
    const late = m.seats.filter((seat) => seat.late).map(({ name }) => name);
    if (late.length > 0 && !m.seats[m.seat]!.late) addMinor(t('menu:correspondence.goOn', { name: late.join(', ') }), 'forward', () => void attempt(async () => {
        await goOnWithout(m);
        await openAsyncPanel();
    }), t('menu:correspondence.goOnHint'));
    if (m.mayFill) addMinor(t('menu:correspondence.fill'), 'ai', () => void attempt(async () => {
        await fillWithAi(m);
        go(m);
    }));
}

/** A button that shows or hides what is under it. */
function addFold(box: HTMLElement, label: string, icon: LineIcon, open = false): HTMLElement {
    const rows = document.createElement('div');
    rows.hidden = !open;
    const fold = addButton(box, label, () => {
        rows.hidden = !rows.hidden;
        fold.setAttribute('aria-expanded', String(!rows.hidden));
    }, '', false, icon);
    fold.setAttribute('aria-expanded', String(open));
    box.append(rows);
    return rows;
}

/** My turn first, then the ones that wait for somebody; those that ended stay folded behind one button. */
function addMatches(list: HTMLElement, ended: HTMLElement, matches: ListedMatch[]): void {
    const running = matches.filter((m) => !m.over);
    for (const [title, group] of [
        [t('menu:correspondence.yourTurn'), running.filter((m) => m.myTurn)],
        [t('menu:correspondence.waiting'), running.filter((m) => !m.myTurn)],
    ] as const) {
        if (group.length === 0) continue;
        const section = addSection(list, `${title} (${group.length})`);
        for (const m of group) addMatch(section, m);
    }
    const over = matches.filter((m) => m.over).slice(0, 5);
    if (over.length === 0) return;
    const rows = addFold(ended, `${t('menu:correspondence.ended')} (${over.length})`, 'ended');
    for (const m of over) addMatch(rows, m);
}

/** What others have opened with their own settings: a tap takes a free seat. */
async function addOpenMatches(place: HTMLElement): Promise<void> {
    const matches = await listOpenMatches();
    if (matches.length === 0) return;
    const section = addSection(place, t('menu:correspondence.openMatches'));
    for (const { id, names, seats, free } of matches) {
        addButton(section, `${names.join(', ')} · ${seats === 4 ? '2v2' : '1v1'}`, () => void attempt(async () => go(await enterOpenMatch(id))), t('menu:correspondence.freeSeats', { n: free }), false, 'seat');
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
    }, t(`menu:correspondence.alert.${state}Hint`), false, state === 'on' ? 'bell' : 'bellOff');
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
    // with matches running, all that is not one of them stays folded
    const making = document.createElement('div');
    box.append(making);
    const others = document.createElement('div');
    addNewMatch(addSection(making, t('menu:correspondence.newMatch')), others, close);
    void addOpenMatches(others).catch((e: unknown) => console.warn('correspondence', e));
    const ended = document.createElement('div');
    box.append(ended);
    const settings = addFold(box, t('menu:settings'), 'settings');
    const alerts = document.createElement('div');
    settings.append(alerts);
    void addAlerts(alerts);
    addButton(settings, t('menu:correspondence.device'), openDevicePanel, t('menu:correspondence.deviceHint'), false, 'phone');
    addButton(box, t('common:close'), close);
    try {
        const matches = await listAsyncMatches();
        list.textContent = '';
        addMatches(list, ended, matches);
        if (matches.length === 0) addText(list, t('menu:correspondence.empty'));
        if (matches.some((m) => !m.over)) {
            const section = making.firstElementChild!;
            section.firstElementChild!.remove();
            addFold(making, t('menu:correspondence.newMatch'), 'swords').append(section);
        }
    } catch (e) {
        list.textContent = reasonOf(e);
    }
}

function addNewMatch(start: HTMLElement, others: HTMLElement, close: () => void): void {
    addButton(start, t('menu:correspondence.playAnyone'), () => void attempt(async () => go(await playAnyone())), t('menu:correspondence.playAnyoneHint'), true, 'globe');
    addButton(start, t('menu:correspondence.playFriend'), () => void attempt(chooseFriend), t('menu:correspondence.playFriendHint'), false, 'friends');
    if (setUpMatch) {
        addButton(start, t('menu:correspondence.setUp'), () => {
            close();
            setUpMatch?.();
        }, t('menu:correspondence.setUpHint'), false, 'settings');
    }
    start.append(others);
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
    addButton(box, t('menu:correspondence.byLink'), start(() => 'friend'), t('menu:correspondence.byLinkHint'), true, 'friends').focus();
    const mySide = roster[0]!.side;
    if (free.some(({ side }) => side === mySide) && free.some(({ side }) => side !== mySide)) {
        addButton(box, t('menu:correspondence.allyByLink'), start(({ side }) => (side === mySide ? 'friend' : 'anyone')), '', false, 'ally');
    }
    addButton(box, t('menu:correspondence.byAnyone'), start(() => 'anyone'), t('menu:correspondence.byAnyoneHint'), false, 'globe');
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
        addButton(box, latest!.opponent!, () => void attempt(async () => go(await createAsyncMatch([{ side: 'a', kind: 'me' }, { side: 'b', kind: 'friend' }], null, latest!.id))), running ? t('menu:correspondence.running', { n: running }) : '', false, 'person');
    }
    addButton(box, t('menu:correspondence.somebodyNew'), () => void attempt(inviteFriend), t('menu:correspondence.playFriendHint'), true, 'link');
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
    addButton(box, t('menu:correspondence.start'), () => go(own), '', true, 'swords');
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
    addButton(box, t('menu:correspondence.leaveKept'), leave, '', true, 'keep');
    addButton(box, t('menu:correspondence.stay'), close, '', false, 'swords');
    addButton(box, t('menu:correspondence.forfeit'), () => {
        close();
        forfeit();
    }, t(hasAlly ? 'menu:correspondence.forfeitAlly' : 'menu:correspondence.forfeitHint'), false, 'flag');
}

export function setBadge(text: string | null, kind: 'good' | 'bad' | 'wait' = 'wait', action?: { label: string; run: () => void }): void {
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
    // the same again: a button being pressed stays where it is
    const shown = `${text}${action?.label ?? ''}`;
    if (badge.textContent === shown) return;
    badge.textContent = text;
    if (!action) return;
    const button = Object.assign(document.createElement('button'), { type: 'button', textContent: action.label });
    button.addEventListener('pointerdown', (e) => e.stopPropagation());
    button.addEventListener('click', action.run);
    badge.append(button);
}
