/**
 * The hall on screen: a chat bar bottom-centre of the main menu (where a room's chat sits too)
 * that opens into who is online, the rooms waiting for an opponent, and the hall's chat — plus
 * small notice cards (someone waits, someone challenges you, someone came online) that also
 * show over a single-player match. Data and networking live in game/steamHall.ts.
 */

import type { ChatItem } from '../game/emotes';
import { hall, type HallEvent, type HallJoin, type HallMember, type HallRoom } from '../game/hall';
import { t } from '../i18n';
import { ChatBar } from './chatBar';
import { ChatFloat, ChatLog } from './chatFloat';

export interface HallPanelActions {
    joinRoom(room: HallRoom): void;
    challenge(member: HallMember): void;
    acceptChallenge(from: string, join: HallJoin): void;
    /** true while a single-player match runs (notices then say what accepting costs) */
    inSoloMatch(): boolean;
    /** the menu is up and showing a screen the hall bar belongs on */
    menuShowing(): boolean;
}

const TOAST_MS = 9000;
const TOAST_MAX = 3;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
}

export class HallPanel {
    readonly el = el('div', 'mechili-hall');
    readonly toastsEl = el('div', 'mechili-hall-toasts');
    private readonly float = new ChatFloat(true);
    private readonly log = new ChatLog();
    private readonly bar: ChatBar;
    private readonly listEl = el('div', 'hl-list');
    private readonly roomsEl = el('div', 'hl-rooms');
    private readonly countEl = el('div', 'hl-count');
    private loggedSeq = 0;
    private shown = false;

    constructor(private readonly actions: HallPanelActions) {
        this.el.style.display = 'none';
        const leading = el('div', 'hl-body');
        leading.append(
            el('div', 'hl-title', t('menu:hallTitle')),
            this.countEl,
            this.listEl,
            this.roomsEl,
            el('div', 'hl-title', t('menu:hallChatTitle')),
            this.log.el,
        );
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
        const show = hall.active && this.actions.menuShowing();
        if (show === this.shown) return;
        this.shown = show;
        this.el.style.display = show ? '' : 'none';
        // re-rendered on hall changes only: a rebuild under the pointer would eat a click
        if (show) this.render();
        else this.bar.close();
    }

    private onHall(e: HallEvent | null): void {
        if (!e) {
            this.sync();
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
            case 'joined':
                this.toast(t('menu:hallToastJoined', { name: e.member.name }));
                return;
            case 'room': {
                const solo = this.actions.inSoloMatch();
                const text = t(solo ? 'menu:hallToastRoomSolo' : 'menu:hallToastRoom', { name: e.room.host, mode: e.room.mode });
                this.toast(text, [{ label: t('menu:hallJoin'), run: () => this.actions.joinRoom(e.room) }]);
                return;
            }
            case 'challenge': {
                const solo = this.actions.inSoloMatch();
                const text = t(solo ? 'menu:hallToastChallengeSolo' : 'menu:hallToastChallenge', { name: e.name, mode: e.mode });
                this.toast(
                    text,
                    [
                        { label: t('menu:hallAccept'), run: () => this.actions.acceptChallenge(e.from, e.join) },
                        { label: t('menu:hallDecline'), run: () => hall.declineChallenge(e.from) },
                    ],
                    30_000,
                );
                return;
            }
            case 'declined':
                this.toast(t('menu:hallDeclined', { name: e.name }));
                return;
        }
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
        const members = hall.memberList();
        const rooms = hall.openRooms();
        const count = hall.onlineCount();
        const strip = this.bar.el.querySelector('.c-strip');
        if (strip) {
            strip.textContent = rooms.length
                ? t('menu:hallStripRooms', { count, rooms: rooms.length })
                : t('menu:hallStrip', { count });
        }
        this.bar.el.classList.toggle('hall-rooms', rooms.length > 0);
        const playing = count - members.length;
        this.countEl.textContent = playing > 0 ? t('menu:hallPlaying', { count: playing }) : '';
        this.countEl.style.display = playing > 0 ? '' : 'none';

        this.listEl.replaceChildren();
        if (members.length <= 1) this.listEl.append(el('div', 'hl-empty', t('menu:hallAlone')));
        for (const m of members) {
            const row = el('div', m.me ? 'hl-row me' : 'hl-row');
            const name = el('span', 'hl-name', m.me ? `${m.name} (${t('menu:hallYou')})` : m.name);
            const state = el('span', 'hl-state', t(m.status === 'solo' ? 'menu:hallStatusSolo' : 'menu:hallStatusMenu'));
            row.append(name, state);
            if (!m.me) {
                const muted = hall.isMuted(m.id);
                const mute = el('button', 'hl-btn hl-mute', t(muted ? 'menu:hallUnmute' : 'menu:hallMute'));
                mute.type = 'button';
                mute.addEventListener('click', () => hall.setMuted(m.id, !muted));
                row.append(mute);
                // another build could not play the match the challenge opens
                if (m.sameBuild) {
                    const challenge = el('button', 'hl-btn', t('menu:hallChallenge'));
                    challenge.type = 'button';
                    challenge.addEventListener('click', () => this.actions.challenge(m));
                    row.append(challenge);
                }
            }
            this.listEl.append(row);
        }

        this.roomsEl.replaceChildren();
        if (rooms.length) {
            this.roomsEl.append(el('div', 'hl-title', t('menu:hallRoomsTitle')));
            for (const r of rooms) {
                const row = el('div', 'hl-row room');
                row.append(
                    el('span', 'hl-name', t('menu:hallRoomRow', { name: r.host, mode: r.mode })),
                    el('span', 'hl-state', `${r.members}/${r.limit}`),
                );
                const join = el('button', 'hl-btn', t('menu:hallJoin'));
                join.type = 'button';
                join.addEventListener('click', () => this.actions.joinRoom(r));
                row.append(join);
                this.roomsEl.append(row);
            }
        }
        this.appendLines();
    }

    /** a notice card, top centre, over the menu and over a single-player match alike */
    toast(text: string, buttons: { label: string; run: () => void }[] = [], ms = TOAST_MS): void {
        const card = el('div', 'hl-toast');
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
        const x = el('button', 'hl-toast-x', '×');
        x.type = 'button';
        x.addEventListener('click', close);
        card.append(x);
        this.toastsEl.append(card);
        while (this.toastsEl.children.length > TOAST_MAX) this.toastsEl.firstChild?.remove();
        setTimeout(close, ms);
    }
}
