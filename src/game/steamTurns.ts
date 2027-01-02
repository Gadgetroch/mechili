/**
 * "It's your turn" through Steam (backend/steam.php): the desktop app proves its Steam account once
 * per launch, and a click on a Steam notification opens that match. Both need the desktop app to
 * offer them (steam-electron-build); without, nothing happens here.
 */
import { steam } from 'steam-electron-build/native';
import type { MatchKey } from './asyncMatch';

type Call = <T>(action: string, body?: object) => Promise<T>;

/** backend/steam.php accepts only tickets made for this */
const TICKET_IDENTITY = 'melodan';
let linked = false;

/** Steam asks the player itself, the first time, whether he wants the notifications. */
export function linkSteam(call: Call): void {
    if (linked || !steam.getAuthTicketForWebApi) return;
    linked = true;
    void (async () => {
        const [ticket, appid] = await Promise.all([steam.getAuthTicketForWebApi!(TICKET_IDENTITY), steam.getAppId()]);
        if (ticket) await call('steamLink', { ticket, appid });
    })().catch((e: unknown) => console.warn('steam notifications', e));
}

/** The session of the notification the game was started with, handed out once. */
export async function steamLaunchSession(): Promise<string | null> {
    return (await steam.takeLaunchSessionId?.().catch(() => null)) || null;
}

/** A notification clicked while the game is running. */
export function onSteamSession(open: (sessionid: string) => void): void {
    steam.onLaunchSessionId?.(open);
}

export function steamMatch(call: Call, sessionid: string): Promise<MatchKey> {
    return call<MatchKey>('steamOpen', { sessionid });
}
