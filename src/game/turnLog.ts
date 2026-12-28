/** The moves of one player in a correspondence match, in words (src/ui/turnWindow.ts shows them). */
import { itemName, roundCardTitle, t, tacticName, techName, unitName } from '../i18n';
import type { Action } from './actions';

export interface Move {
    type: string;
    round: number;
    action?: Action;
}
const FAMILIES = ['bought', 'unlocked', 'card', 'talents', 'levels', 'runes', 'sold', 'other'] as const;
type Family = (typeof FAMILIES)[number];
/** a line of the summary: a title and what is under it */
export type TurnLine = [title: string, text: string];

/** What was really played: an undo takes the last move of its round with it. */
export function keptMoves(log: readonly Move[]): Move[] {
    const kept: Move[] = [];
    for (const move of log) {
        if (move.type === 'action') kept.push(move);
        else if (move.type === 'undo' && kept.at(-1)?.round === move.round) kept.pop();
    }
    return kept;
}

/** A card made for one round is named by its contents (see roundGifts.ts). */
function cardName(id: string): string {
    const [kind, ...rest] = id.split(':');
    const body = rest.join(':');
    if (kind === 'u') return `${rest[1]}× ${unitName(rest[0]!)}`;
    if (kind === 'r') return body.split('+').map((rune) => itemName(rune)).join(' + ');
    return kind === 's' ? tacticName(body) : roundCardTitle(id);
}

/** Which family a move belongs to, its name and how many; "null" for what the player did not choose. */
function describe(action: Action): [Family, string, number] | null {
    switch (action.kind) {
        case 'buy':
            return ['bought', unitName(action.typeId), 1];
        case 'unlockUnit':
            return ['unlocked', unitName(action.typeId), 1];
        case 'roundCard':
            return action.cardId === null ? null : ['card', cardName(action.cardId), 1];
        case 'buyTech':
            return ['talents', `${techName(action.techId)} (${unitName(action.typeId)})`, 1];
        case 'buyLevel':
            return ['levels', '', 1];
        case 'buyLevelBatch':
            return ['levels', '', action.unitIds.length];
        case 'buyRune':
            return ['runes', itemName(action.itemId), 1];
        case 'sellUnit':
            return ['sold', '', 1];
        case 'endDeployment':
        case 'chooseCard':
            return null;
        default:
            return ['other', '', 1];
    }
}

/** One line per family; empty when nothing was played in this round. */
export function turnLines(log: readonly Move[], round: number): TurnLine[] {
    const families = new Map<Family, Map<string, number>>();
    for (const { action, round: at } of keptMoves(log)) {
        const [family, name, count] = (at === round && action && describe(action)) || [];
        if (!family) continue;
        const names = families.get(family) ?? new Map<string, number>();
        families.set(family, names.set(name!, (names.get(name!) ?? 0) + count!));
    }
    return FAMILIES.filter((family) => families.has(family)).map((family) => [
        t(`menu:correspondence.turn.${family}`),
        [...families.get(family)!].map(([name, count]) => (name === '' ? `${count}` : count > 1 ? `${count}× ${name}` : name)).join(', '),
    ]);
}
