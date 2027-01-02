/** How many correspondence matches wait for this player: a button in the main menu, the tab's title and, once the game is installed, its icon. */
import { listAsyncMatches } from '../game/asyncMatch';
import { hasPlayerKey } from '../game/playerKey';
import { t } from '../i18n';
import { lineIcon } from './lineIcons';

const CHECK_MS = 2 * 60_000;
const title = document.title;

/** beside the "n online" button; there only while a turn waits */
export const turnsButton = document.createElement('button');
turnsButton.type = 'button';
turnsButton.className = 'turns-waiting';
turnsButton.hidden = true;

/** Its place depends on how long "n online" is in this language. */
export function placeBeside(online: HTMLElement): void {
    new ResizeObserver(() => {
        if (online.offsetWidth > 0) turnsButton.style.left = `calc(50% - ${Math.ceil(online.offsetWidth / 2) + 8}px)`;
    }).observe(online);
}

function showCount(count: number): void {
    turnsButton.hidden = count === 0;
    const label = `${t('menu:correspondence.yourTurn')} (${count})`;
    turnsButton.replaceChildren(lineIcon('swords'), String(count));
    turnsButton.title = label;
    turnsButton.setAttribute('aria-label', label);
}

async function refresh(): Promise<void> {
    // nobody who never used these matches asks the server anything
    if (!hasPlayerKey()) return;
    const count = (await listAsyncMatches()).filter(({ myTurn, over }) => myTurn && !over).length;
    showCount(count);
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
