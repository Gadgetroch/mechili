// Fewer frames when nothing moves. In deployment without input: 30 per second, then 20 if the screen is left alone; under a menu, 12; every frame again at the first gesture. Battles keep every frame on a computer and show 30 per second on a phone.
(() => {
    // a little above 60: exactly on it, Pixi's limiter would skip every other frame
    const TOUCH_FULL = 70;
    const TOUCH_BATTLE = 30;
    // divisors of 60 and 120: a frame always lands on a screen refresh
    const REST = 30;
    const LEFT = 20;
    const COVERED = 12;
    // the wait ends just before the wanted frame; any earlier, a 120 Hz screen would give one too many
    const EARLY_MS = 5;
    const REST_MS = 2000;
    const LEFT_MS = 15000;
    const LOOK_MS = 500;
    const COVER = '.mechili-pause';
    // a 120 Hz phone screen would make the game draw twice as much, for nothing visible
    const touch = window.matchMedia('(pointer: coarse)').matches;
    const full = touch ? TOUCH_FULL : 0;
    let game = null;
    let touchedAt = 0;
    let pose = '';
    let pace = 0;
    let timer = 0;
    let frame = 0;

    /** Battle, health dropping, arrival, departure, match being watched: all of it happens on screen. */
    const isMoving = () => game.phase !== 'build' || game.introActive || game.outroActive || game.watching;

    /** Frames per second led by this script; 0: the game's own loop, every frame. */
    function wantedPace() {
        if (game.disposed) return 0;
        if (isMoving()) return touch ? TOUCH_BATTLE : 0;
        if (document.querySelector(COVER)) return COVERED;
        const quiet = performance.now() - touchedAt;
        if (quiet < REST_MS) return 0;
        return quiet < LEFT_MS ? REST : LEFT;
    }

    /** Pixi's two other tickers (hover, memory cleanup): left alone, they wake the screen at every refresh. */
    const others = ({ constructor: { system, shared } }) => [system, shared].filter(Boolean);

    /** Between two frames nothing is asked of the screen: otherwise it wakes the browser 120 times per second. */
    function lead(ticker, from = performance.now()) {
        timer = setTimeout(() => {
            frame = window.requestAnimationFrame((now) => {
                for (const other of others(ticker)) {
                    // Pixi starts it again by itself as soon as it is given a task
                    other.stop();
                    other.update(now);
                }
                ticker.update(now);
                // sharp.js judges the frame rate on these frames, at rest as in battle
                window.dispatchEvent(new CustomEvent('melodan-beat', { detail: { now, pace } }));
                follow();
                if (pace) lead(ticker, now);
            });
        }, Math.max(0, from + 1000 / pace - EARLY_MS - performance.now()));
    }

    /** Mouse left at the edge, key held down: the camera glides without any event. */
    function noticeCamera() {
        const camera = game.rig?.camera;
        const seen = camera ? [...camera.position.toArray(), ...camera.quaternion.toArray()].join() : '';
        if (seen !== pose) touchedAt = performance.now();
        pose = seen;
    }

    function follow() {
        noticeCamera();
        const { ticker } = game.pixiApp;
        const wasLed = pace > 0;
        pace = wantedPace();
        window.melodanPace = pace;
        if (pace && !wasLed) {
            for (const one of [ticker, ...others(ticker)]) one.stop();
            ticker.maxFPS = 0;
            lead(ticker);
        } else if (!pace) {
            clearTimeout(timer);
            window.cancelAnimationFrame(frame);
            // match left: the menu keeps the game's own pace
            const most = game.disposed ? 0 : full;
            if (ticker.maxFPS !== most) ticker.maxFPS = most;
            for (const one of [ticker, ...others(ticker)]) if (!one.started) one.start();
        }
    }

    function wake() {
        touchedAt = performance.now();
        if (game) follow();
    }

    for (const name of ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'keydown']) window.addEventListener(name, wake, { passive: true, capture: true });
    window.addEventListener('mechili:match', ({ detail }) => {
        if (!game) setInterval(follow, LOOK_MS);
        game = detail.game;
        wake();
    });
})();
