/** How many correspondence matches wait for this player: in the tab's title and, once the game is installed, on its icon. */
import { listAsyncMatches } from '../game/asyncMatch';
import { hasPlayerKey } from '../game/playerKey';

const CHECK_MS = 2 * 60_000;
const title = document.title;

async function refresh(): Promise<void> {
    // nobody who never used these matches asks the server anything
    if (!hasPlayerKey()) return;
    const count = (await listAsyncMatches()).filter(({ myTurn, over }) => myTurn && !over).length;
    document.title = count > 0 ? `(${count}) ${title}` : title;
    if ('setAppBadge' in navigator) await (count > 0 ? navigator.setAppBadge(count) : navigator.clearAppBadge());
}

export function followTurnCount(): void {
    // no network: the last count stays
    const check = (): void => void refresh().catch(() => undefined);
    check();
    setInterval(check, CHECK_MS);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
}
