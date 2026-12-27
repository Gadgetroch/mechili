import type { Game } from './game';

/** Raised when an event below changes in a way that breaks existing plugins. */
export const PLUGIN_API = 1;

/** Tells add-on scripts (plugins/README.md) that a match is ready, or about to be torn down. */
export function tellPlugins(moment: 'match' | 'match-end', game: Game): void {
    window.dispatchEvent(new CustomEvent(`mechili:${moment}`, { detail: { api: PLUGIN_API, game } }));
}
