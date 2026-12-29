// Battle mood: a short "To battle!" with a push of the camera when a battle starts, and a red glow at
// the edges when you lose HP. Page styling only: it reads the HUD, never the game. Off with reduced motion.
(() => {
    const TITLE_MS = 1700;
    const HURT_MS = 900;
    const WATCH_MS = 250;
    const TITLE = { en: 'To battle!', de: 'In die Schlacht!', fr: 'Au combat !' };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const STYLE = `
.battle-title { position: fixed; inset: 0; z-index: 8000; display: grid; place-items: center; pointer-events: none; animation: battle-title-leaves .5s ${TITLE_MS - 500}ms forwards; }
.battle-title span { padding: .1em 1.2em; font-size: clamp(30px, 6vw, 68px); letter-spacing: .08em; color: #f6e7c3; text-shadow: 0 2px 0 #3a2a12, 0 0 26px rgb(255 170 60 / .55); background: linear-gradient(90deg, transparent, rgb(0 0 0 / .45) 25% 75%, transparent); animation: battle-title-word .45s cubic-bezier(.2, 1.4, .4, 1) both; }
canvas.battle-rush { animation: battle-rush .9s cubic-bezier(.2, .8, .3, 1); }
.battle-hurt { position: fixed; inset: 0; z-index: 7000; pointer-events: none; box-shadow: inset 0 0 18vmin rgb(200 20 10 / .6); animation: battle-hurt ${HURT_MS}ms ease-out forwards; }
@keyframes battle-rush { from { transform: scale(1.07); } }
@keyframes battle-hurt { from { opacity: 0; } 20% { opacity: 1; } to { opacity: 0; } }
@keyframes battle-title-word { from { opacity: 0; transform: scale(1.5); } }
@keyframes battle-title-leaves { to { opacity: 0; } }`;

    function showTitle(text) {
        const title = document.createElement('div');
        const word = document.createElement('span');
        title.className = 'battle-title';
        title.ariaHidden = 'true';
        word.textContent = text;
        title.append(word);
        document.body.append(title);
        setTimeout(() => title.remove(), TITLE_MS);
    }

    function rush(canvases) {
        for (const canvas of canvases) {
            canvas.classList.add('battle-rush');
            canvas.addEventListener('animationend', () => canvas.classList.remove('battle-rush'), { once: true });
        }
    }

    function showHurt() {
        const veil = Object.assign(document.createElement('div'), { className: 'battle-hurt', ariaHidden: 'true' });
        document.body.append(veil);
        setTimeout(() => veil.remove(), HURT_MS);
    }

    const wideCanvases = () => [...document.querySelectorAll('canvas')].filter((one) => one.clientWidth >= window.innerWidth / 2);

    let fighting = false;
    let health = NaN;

    function watch() {
        const now = Boolean(document.querySelector('.mechili-topbar.battle'));
        // the first bar is the player's own
        const left = Number(document.querySelector('.mechili-fightbar .hp-val')?.textContent || NaN);
        if (document.visibilityState === 'visible') {
            if (now && !fighting) {
                showTitle(TITLE[document.documentElement.lang] ?? TITLE.en);
                rush(wideCanvases());
            }
            if (now && left < health && !document.querySelector('.battle-hurt')) showHurt();
        }
        fighting = now;
        health = left;
    }

    document.head.append(Object.assign(document.createElement('style'), { textContent: STYLE }));

    let timer = 0;
    window.addEventListener('mechili:match', ({ detail: { api } }) => {
        if (api !== 1) return; // the events changed: this script no longer knows them
        clearInterval(timer);
        fighting = false;
        health = NaN;
        timer = setInterval(watch, WATCH_MS);
    });
    window.addEventListener('mechili:match-end', () => clearInterval(timer));
})();
