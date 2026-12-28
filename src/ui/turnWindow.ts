/** A turn of a correspondence match: what was played, taking it back, the question before sending it, the last battle again. */
import type { TurnLine } from '../game/turnLog';
import { t } from '../i18n';
import { addButton, addText, openBox } from './asyncPanel';

export interface TurnView {
    round: number;
    /** finished and sent: waiting for the opponent */
    sent: boolean;
    lines: TurnLine[];
    /** the last round all have finished and this player has watched */
    last: { round: number; mine: TurnLine[]; others: { name: string; lines: TurnLine[] }[] } | null;
    /** the players still to finish this round */
    waited: string;
}
export interface TurnActions {
    /** resolves to "false" when the opponent was faster */
    reopen: () => Promise<boolean>;
    rewatch: () => void;
}

function addLines(box: HTMLElement, lines: TurnLine[]): void {
    if (lines.length === 0) addText(box, t('menu:correspondence.turn.nothing'));
    for (const [title, text] of lines) {
        const line = addText(box, ` ${text}`);
        line.prepend(Object.assign(document.createElement('strong'), { textContent: title }));
    }
}

function addTitle(box: HTMLElement, text: string): void {
    box.append(Object.assign(document.createElement('h3'), { textContent: text }));
}

/** Days can lie between two turns: one sent by mistake costs more than a question. */
export function askEndTurn({ round, lines }: TurnView, end: () => void): void {
    const { box, close } = openBox(t('menu:correspondence.turn.askEnd', { round }));
    addLines(box, lines);
    addButton(box, t('menu:correspondence.turn.keepPlaying'), close, '', true).focus();
    addButton(box, t('menu:correspondence.turn.send'), () => {
        close();
        end();
    });
}

export function openTurn({ round, sent, lines, last, waited }: TurnView, { reopen, rewatch }: TurnActions): void {
    const { box, close } = openBox(t(sent ? 'menu:correspondence.turn.sent' : 'menu:correspondence.turn.mine', { round }));
    addLines(box, lines);
    if (sent) {
        const change = addButton(box, t('menu:correspondence.turn.change'), () => {
            change.disabled = true;
            void reopen().then((done) => done || (change.textContent = t('menu:correspondence.turn.tooLate')), (e: unknown) => {
                console.warn('correspondence', e);
                change.textContent = t('menu:correspondence.error.unreachable');
            });
        }, t('menu:correspondence.turn.changeHint', { name: waited }));
    }
    if (last) {
        addTitle(box, t('menu:correspondence.turn.last', { round: last.round }));
        addText(box, t('menu:correspondence.turn.you')).className = 'async-who';
        addLines(box, last.mine);
        for (const { name, lines: played } of last.others) {
            addText(box, name).className = 'async-who';
            addLines(box, played);
        }
        addButton(box, t('menu:correspondence.turn.rewatch'), rewatch);
    }
    addButton(box, t('common:close'), close, '', true).focus();
}

export function openRewatched(round: number, back: () => void): void {
    const { box } = openBox(t('menu:correspondence.turn.rewatched', { round }));
    addText(box, t('menu:correspondence.turn.unchanged'));
    addButton(box, t('menu:correspondence.turn.back'), back, '', true).focus();
    addButton(box, t('menu:correspondence.turn.rewatch'), () => location.reload());
}

/** The button at the left edge, under the player card; "null" takes it away. */
export function setTurnButton(text: string | null, run: () => void = () => undefined): void {
    let button = document.querySelector<HTMLButtonElement>('.async-turn');
    if (text === null) {
        button?.remove();
        return;
    }
    if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'async-turn';
        button.addEventListener('pointerdown', (e) => e.stopPropagation());
        document.body.append(button);
    }
    button.textContent = text;
    button.onclick = run;
}
