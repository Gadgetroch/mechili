import type { Game } from './game';

/**
 * EXPERIMENTAL — until the release (March 2027), then removed or replaced: add-on scripts for
 * quick trials (plugins/README.md). Only a dev server or a build asked for them loads any; the
 * official builds (Steam, melodan.com) never do.
 *
 * Raised when an event below changes in a way that breaks existing plugins.
 */
export const PLUGIN_API = 1;

/** the plugins this page loaded (vite.config.js writes the list into index.html) */
export function activePlugins(): readonly string[] {
    const list = (window as { melodanPlugins?: unknown }).melodanPlugins;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
}

/** Tells the plugins that a match is ready (board, HUD, effects built), or about to be torn down. */
export function tellPlugins(moment: 'match' | 'match-end', game: Game): void {
    if (activePlugins().length === 0) return;
    window.dispatchEvent(new CustomEvent(`mechili:${moment}`, { detail: { api: PLUGIN_API, game } }));
}

/** one line for the room's chat: the others see that this player's game runs with plugins */
export function pluginsChatLine(): string | null {
    const list = activePlugins();
    if (list.length === 0) return null;
    const line = `🧩 Plugins: ${list.join(', ')}`;
    return line.length > 118 ? `${line.slice(0, 117)}…` : line;
}
