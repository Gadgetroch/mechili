/**
 * This device's secret for correspondence matches (backend/correspondence.php): 32 random bytes,
 * made once, never shown, sent only to our own backend, which stores nothing but its SHA-256.
 * It proves who holds a seat; the player's name does not. Another device gets its own secret and is
 * linked with a one-time code, so the secret itself never travels between devices.
 */
const KEY = 'mechili-player-key';
let inMemory = '';

/** Has this device ever used correspondence matches? */
export function hasPlayerKey(): boolean {
    try {
        return localStorage.getItem(KEY) !== null;
    } catch {
        return false;
    }
}

export function playerKey(): string {
    try {
        const saved = localStorage.getItem(KEY);
        if (saved && /^[a-f0-9]{64}$/.test(saved)) return saved;
    } catch {
        /* private browsing */
    }
    inMemory ||= Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    try {
        localStorage.setItem(KEY, inMemory);
    } catch {
        /* private browsing: the matches last as long as this page */
    }
    return inMemory;
}
