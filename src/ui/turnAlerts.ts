/** "It's your turn" notifications of correspondence matches (public/sw.js shows them, backend/push.php sends them). */
import { call, isDesktop } from '../game/asyncMatch';
import { t } from '../i18n';

/** `install`: an iPhone, where only a game added to the Home Screen may notify */
export type AlertState = 'on' | 'off' | 'blocked' | 'install' | 'unsupported';

const isSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

async function subscription(): Promise<PushSubscription | null> {
    return (await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()) ?? null;
}

export async function alertState(): Promise<AlertState> {
    // Electron has the interfaces, but no push service behind them
    if (isDesktop) return 'unsupported';
    if (!isSupported) return isApple ? 'install' : 'unsupported';
    if (Notification.permission === 'denied') return 'blocked';
    return Notification.permission === 'granted' && (await subscription()) ? 'on' : 'off';
}

/** Tells the server which browser to notify, and with which sentences: it knows no language itself. */
async function register(device: PushSubscription): Promise<void> {
    const { endpoint, keys } = device.toJSON();
    const texts = {
        title: t('menu:correspondence.yourTurn'),
        commander: t('menu:correspondence.alertCommander', { name: '{{name}}' }),
        round: t('menu:correspondence.alertRound', { name: '{{name}}', round: '{{round}}' }),
    };
    await call('alertOn', { endpoint, keys, texts });
}

/** Call it straight from the tap, before any `await`: the browser only asks right after a gesture. */
export async function turnAlertsOn(): Promise<boolean> {
    if ((await Notification.requestPermission()) !== 'granted') return false;
    await navigator.serviceWorker.register('sw.js');
    const { pushManager } = await navigator.serviceWorker.ready;
    const options = { userVisibleOnly: true, applicationServerKey: (await call<{ key: string }>('pushKey')).key };
    const device = await pushManager.subscribe(options).catch(async (error: DOMException) => {
        if (error.name !== 'InvalidStateError') throw error;
        // subscribed with an older server key
        await (await pushManager.getSubscription())?.unsubscribe();
        return pushManager.subscribe(options);
    });
    await register(device);
    return true;
}

export async function turnAlertsOff(): Promise<void> {
    const device = await subscription();
    if (!device) return;
    await call('alertOff', { endpoint: device.endpoint });
    await device.unsubscribe();
}

/** The language, the browser's address or the player behind this device may have changed since. */
export async function refreshTurnAlerts(): Promise<void> {
    const device = isSupported && Notification.permission === 'granted' ? await subscription() : null;
    if (device) await register(device);
}
