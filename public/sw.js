// Shows "It's your turn" (backend/correspondence.php), even with the game closed. Registered only by players who ask for it (src/ui/turnAlerts.ts).
const ICON = 'favicon-256.png';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const openPages = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true });
const shows = (page, match) => page.url.includes(`async=${match}.`);

self.addEventListener('push', (event) => {
    const { match, title, body, link } = event.data.json();
    event.waitUntil((async () => {
        const watched = (await openPages()).some((page) => page.visibilityState === 'visible' && shows(page, match));
        await self.registration.showNotification(title, {
            body,
            icon: ICON,
            tag: match,
            renotify: true,
            data: { match, link },
            // Safari takes the permission back when nothing is shown: a match already on screen gets a silent one
            ...(watched ? { silent: true } : {}),
        });
    })());
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const { match, link } = event.notification.data;
    event.waitUntil((async () => {
        const playing = (await openPages()).find((page) => shows(page, match));
        await (playing ? playing.focus() : self.clients.openWindow(link));
    })());
});
