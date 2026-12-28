/**
 * The hall on screen.
 *
 * - The hall's chat: a chat bar bottom-centre of the menu (where a room's chat sits too),
 *   "Hall · n online", opening into the conversation. Collapses again with ▾ (or a click
 *   elsewhere, or Escape).
 * - Notices, bottom centre over the menu and over a single-player match alike: someone came
 *   online, or wants a match — "Up for multiplayer?" [Yes] [Ignore] [×]. Yes makes us *open*
 *   (hall.setOpen): in the background, two open players are paired by themselves (main.ts
 *   tryHallPairing; the paired room's challenge is joined here without asking). While open, a
 *   card says so [Stop]. × = not now, ask again next time; Ignore = no more questions this
 *   session; Settings → "Ask when players come online" = never. Someone waiting for an
 *   opponent in a room [Join] shows too.
 *
 * Data and networking live in game/steamHall.ts / game/webHall.ts.
 */

import type { ChatItem } from '../game/emotes';
import { hall, type HallEvent, type HallJoin, type HallMember, type HallRoom } from '../game/hall';
import { prefs } from '../game/prefs';
import { t } from '../i18n';
import { ChatBar } from './chatBar';
import { ChatFloat, ChatLog } from './chatFloat';

export interface HallPanelActions {
    joinRoom(room: HallRoom): void;
    acceptChallenge(from: string, join: HallJoin): void;
    /** true while a single-player match runs (notices then say what accepting costs) */
    inSoloMatch(): boolean;
    /** a room is open or being joined, or an online match runs: no notices then */
    busyOnline(): boolean;
    /** the menu is up and showing a screen the hall bar belongs on */
    menuShowing(): boolean;
}

const NOTICE_MS = 15_000;
const NOTICE_MAX = 3;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

export class HallPanel {
    readonly el = el('div', 'mechili-hall');
    /** notices — mounted on the wrapper, so they also show over a match */
    readonly toastsEl = el('div', 'mechili-hall-toasts');
    private readonly float = new ChatFloat(true);
    private readonly log = new ChatLog();
    private readonly bar: ChatBar;
    private loggedSeq = 0;
    private shown = false;
    /** "Ignore": no notices for the rest of the session */
    private ignored = false;
    private lastCount: number | null = null;
    /** open players we already asked about (asked again only after they stopped being open) */
    private askedOpen = new Set<string>();

    constructor(private readonly actions: HallPanelActions) {
        this.el.style.display = 'none';
        const leading = el('div', 'hl-body');
        // open, the bar's strip is gone: this is the way back down
        const head = el('div', 'hl-head');
        const collapse = el('button', 'hl-collapse', '▾');
        collapse.type = 'button';
        collapse.title = t('menu:close');
        collapse.addEventListener('click', () => this.bar.close());
        head.append(el('div', 'hl-title', t('menu:hallChatTitle')), collapse);
        leading.append(head, this.log.el);
        this.bar = new ChatBar({
            onSend: (item: ChatItem) => {
                hall.say(item);
            },
            inline: true,
            leading,
            onOpen: () => this.log.scrollToEnd(),
        });
        this.el.append(this.float.el, this.bar.el);
        hall.subscribe((e) => this.onHall(e));
        this.render();
    }

    /** re-check whether the bar belongs on screen (menu view changes, match start/end) */
    sync(): void {
        // joining, hosting or playing online: what the cards offered is settled
        if (this.actions.busyOnline() && this.toastsEl.childElementCount) this.toastsEl.replaceChildren();
        const show = hall.active && this.actions.menuShowing();
        if (show === this.shown) return;
        this.shown = show;
        this.el.style.display = show ? '' : 'none';
        if (show) this.render();
        else this.bar.close();
    }

    private noticesAllowed(): boolean {
        return prefs().hallNotices && !this.ignored && !hall.isOpen && !this.actions.busyOnline();
    }

    /** "Up for multiplayer?" — about one member who came online or wants a match */
    private ask(member: HallMember, wants: boolean): void {
        // another build could not play the match
        if (!member.sameBuild || !this.noticesAllowed()) return;
        const solo = this.actions.inSoloMatch();
        const who = t(wants ? 'menu:hallWants' : 'menu:hallAskNew', { name: member.name });
        const q = t(solo ? 'menu:hallAskOpenSolo' : 'menu:hallAskOpen');
        this.notice(
            `${who} ${q}`,
            [
                { label: t('menu:hallAskYes'), run: () => this.setOpen(true) },
                { label: t('menu:hallAskIgnore'), run: () => this.ignore() },
            ],
            'ask:' + member.id,
        );
    }

    /** open for a match, or not anymore */
    setOpen(open: boolean): void {
        hall.setOpen(open);
    }

    /** the "you are open" card follows the hall's state; open players we have not asked about yet are asked about */
    private syncOpen(): void {
        const has = !!this.toastsEl.querySelector('[data-key="open"]');
        if (hall.isOpen && !has) {
            for (const card of [...this.toastsEl.children] as HTMLElement[]) if (card.dataset.key?.startsWith('ask:')) card.remove();
            this.notice(t('menu:hallOpenNow'), [{ label: t('menu:hallOpenStop'), run: () => this.setOpen(false) }], 'open', 0);
        } else if (!hall.isOpen && has) this.dropNotice('open');
        const openIds = new Set<string>();
        for (const m of hall.memberList()) {
            if (m.me || !m.open) continue;
            openIds.add(m.id);
            if (this.askedOpen.has(m.id)) continue;
            this.askedOpen.add(m.id);
            this.ask(m, true);
        }
        for (const id of [...this.askedOpen]) {
            if (openIds.has(id)) continue;
            this.askedOpen.delete(id);
            this.dropNotice('ask:' + id);
        }
    }

    private onHall(e: HallEvent | null): void {
        if (!e) {
            this.sync();
            this.syncOpen();
            if (this.shown) this.render();
            return;
        }
        switch (e.kind) {
            case 'said':
                this.appendLines();
                if (this.shown) {
                    this.float.addMessage(e.line.name, e.line.item, 'neutral');
                    this.bar.markUnread();
                }
                return;
            case 'joined': {
                if (!e.initial) this.log.addSystem(t('menu:hallToastJoined', { name: e.member.name }));
                // already open: syncOpen asks about them as such
                if (e.member.open) return;
                this.ask(e.member, false);
                return;
            }
            case 'room': {
                if (!this.noticesAllowed()) return;
                const solo = this.actions.inSoloMatch();
                const text = t(solo ? 'menu:hallToastRoomSolo' : 'menu:hallToastRoom', { name: e.room.host, mode: e.room.mode });
                this.notice(text, [{ label: t('menu:hallJoin'), run: () => this.actions.joinRoom(e.room) }], 'room:' + e.room.key);
                return;
            }
            case 'challenge': {
                // the room the pairing opened for us: open means yes already
                if (!hall.isOpen || this.actions.busyOnline()) {
                    hall.declineChallenge(e.from);
                    return;
                }
                hall.setOpen(false);
                this.actions.acceptChallenge(e.from, e.join);
                return;
            }
            case 'declined':
                return;
        }
    }

    private ignore(): void {
        this.ignored = true;
        this.toastsEl.replaceChildren();
    }

    /** the scrollback picks up whatever the hall holds that it has not shown yet */
    private appendLines(): void {
        for (const l of hall.chatLines()) {
            if (l.seq <= this.loggedSeq) continue;
            this.loggedSeq = l.seq;
            if (!hall.isMuted(l.id)) this.log.addMessage(l.name, l.item, 'neutral');
        }
    }

    private render(): void {
        const strip = this.bar.el.querySelector('.c-strip');
        // others only; while the hall is still finding out (entering, a new hub), the last
        // known number stays — or, before there is one, just "Chat"
        const n = hall.othersOnline();
        if (n !== null) this.lastCount = n;
        if (strip) {
            strip.textContent = this.lastCount === null ? t('menu:hallChatTitle') : t('menu:hallStrip', { count: this.lastCount });
        }
        this.appendLines();
    }

    private dropNotice(key: string): void {
        for (const card of [...this.toastsEl.children] as HTMLElement[]) if (card.dataset.key === key) card.remove();
    }

    /** a notice card, bottom centre */
    private notice(text: string, buttons: { label: string; run: () => void }[] = [], key?: string, ms = NOTICE_MS): void {
        if (key) this.dropNotice(key);
        const card = el('div', 'hl-toast');
        if (key) card.dataset.key = key;
        card.append(el('span', 'hl-toast-text', text));
        const close = () => card.remove();
        for (const b of buttons) {
            const btn = el('button', 'hl-btn', b.label);
            btn.type = 'button';
            btn.addEventListener('click', () => {
                close();
                b.run();
            });
            card.append(btn);
        }
        // the "you are open" card goes with its own button only
        if (key !== 'open') {
            const x = el('button', 'hl-toast-x', '×');
            x.type = 'button';
            x.addEventListener('click', close);
            card.append(x);
        }
        this.toastsEl.append(card);
        while (this.toastsEl.children.length > NOTICE_MAX) {
            const oldest = [...this.toastsEl.children].find((c) => (c as HTMLElement).dataset.key !== 'open');
            if (!oldest) break;
            oldest.remove();
        }
        if (ms > 0) setTimeout(() => card.remove(), ms);
    }
}
