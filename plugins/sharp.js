// On a computer: a sharper picture (window.devicePixelRatio raised, edges smoothed under the effects). On touch screens: fewer pixels from the start. Everywhere, it steps back when the frame rate drops.
(() => {
    const KEY = 'melodan-sharp';
    // from the prettiest down to the original game; it only goes down
    const LEVELS = [{ factor: 1.25, smooth: true }, { factor: 1, smooth: true }, { factor: 1, smooth: false }];
    // on touch screens smoothness comes first: a phone screen has too many pixels for its chip
    const TOUCH_LEVELS = [1, 0.8, 0.65, 0.5].map((factor) => ({ factor, smooth: false }));
    const touch = window.matchMedia('(pointer: coarse)').matches;
    const levels = touch ? TOUCH_LEVELS : LEVELS;
    const RETRY_MS = 7 * 24 * 3600 * 1000;
    const SAMPLES = 4;
    const HALF_FLOAT = 1016;
    const RATIO_CAP = 2;
    const WARMUP_MS = touch ? 3000 : 10000;
    const SAMPLE_MS = touch ? 2000 : 5000;
    const LOW_FPS = 45;
    // frames led by calm-frames.js: below this share of the wanted pace, the device cannot keep up
    const LOW_LED_SHARE = 0.8;
    // led frames, far below the wanted pace: two levels at once, a battle is too short to go down one by one
    const FAR_SHARE = 0.7;
    const BAD_SAMPLES = touch ? 2 : 3;
    // below this gain, fewer pixels changed nothing: the CPU is the limit, and the picture gets its sharpness back
    const USEFUL_GAIN = 1.08;
    const MAX_GAP_MS = 1000;
    const IDLE_MS = 1000;
    const PREFS_MS = 1000;
    const LOOK_MS = 1000;

    const descriptor = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio') ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(window), 'devicePixelRatio');
    if (!descriptor) return;

    const native = () => (descriptor.get ? descriptor.get.call(window) : descriptor.value) || 1;
    const renderers = new Set();
    const smoothed = new Set();
    let level = readLevel();
    let slowRate = 0;
    let levelBefore = 0;
    let settled = false;
    let lastTick = 0;
    let lastBeat = 0;
    let lastPace = 0;
    let lastFrame = 0;
    let renderedAt = -Infinity;
    let warmed = 0;
    let elapsed = 0;
    let frames = 0;
    let bad = 0;

    function readLevel() {
        try {
            // a lower level lasts a week: a passing slowdown does not make it permanent
            const { level: saved, at } = JSON.parse(localStorage.getItem(KEY)) ?? {};
            if (saved in levels && Date.now() - at < RETRY_MS) return saved;
        } catch {}
        return 0;
    }

    function saveLevel() {
        try {
            localStorage.setItem(KEY, JSON.stringify({ level, at: Date.now() }));
        } catch {}
    }

    function boosted() {
        const ratio = native();
        if (touch) return Math.min(ratio, RATIO_CAP) * levels[level].factor;
        return ratio >= RATIO_CAP ? ratio : Math.min(ratio * levels[level].factor, RATIO_CAP);
    }

    // three.js announces each renderer to this object, meant for its debugging extension
    function watchRenderers() {
        const hub = (window.__THREE_DEVTOOLS__ ??= new EventTarget());
        hub.addEventListener('observe', ({ detail }) => {
            if (!detail?.isWebGLRenderer) return;
            renderers.add(new WeakRef(detail));
            smoothEffects(detail);
        });
    }

    function gamePrefs() {
        try {
            return JSON.parse(localStorage.getItem('mechili-prefs')) ?? {};
        } catch {
            return {};
        }
    }

    /** The game probes the chip on a canvas already taken by webgl2: it gets nothing and rates every phone as old. */
    function letGameProbe() {
        const canvas = window.HTMLCanvasElement?.prototype;
        if (!touch || !canvas) return;
        const open = canvas.getContext;
        const modern = new WeakSet();
        canvas.getContext = function (kind, ...rest) {
            if (kind === 'webgl' && modern.has(this)) return open.call(document.createElement('canvas'), kind);
            const context = open.call(this, kind, ...rest);
            if (kind === 'webgl2' && context) modern.add(this);
            return context;
        };
    }

    // asked at each frame: the player's setting is read again once per second
    let chosen;
    let readAt = -Infinity;

    function wantsAntialias(renderer) {
        if (Date.now() - readAt >= PREFS_MS) {
            chosen = gamePrefs().antialias;
            readAt = Date.now();
        }
        if (typeof chosen === 'boolean') return chosen;
        return renderer.getContext().getContextAttributes()?.antialias === true;
    }

    // with effects on, the game draws into an intermediate picture without smoothing: this gives it back
    function smoothEffects(renderer) {
        const bind = renderer.setRenderTarget;
        renderer.setRenderTarget = function (target, ...rest) {
            if (levels[level].smooth && target?.samples === 0 && target.depthTexture && target.texture.type === HALF_FLOAT && wantsAntialias(renderer)) {
                // before its first use, otherwise three.js keeps the picture already created
                target.dispose();
                target.samples = SAMPLES;
                smoothed.add(new WeakRef(target));
            }
            return bind.call(this, target, ...rest);
        };
    }

    function unsmooth() {
        for (const ref of smoothed) {
            const target = ref.deref();
            if (!target) continue;
            target.samples = 0;
            target.dispose();
        }
        smoothed.clear();
    }

    function liveRenderers() {
        const found = [];
        for (const ref of renderers) {
            const renderer = ref.deref();
            if (renderer) found.push(renderer);
            else renderers.delete(ref);
        }
        return found;
    }

    // reading a canvas size forces a layout: once per second, not at each frame
    let found = null;
    let foundAt = -Infinity;

    function gameRenderer(now) {
        if (now - foundAt < LOOK_MS && (!found || found.domElement.isConnected)) return found;
        foundAt = now;
        found = liveRenderers().find(({ domElement }) => domElement.isConnected && domElement.clientWidth >= window.innerWidth / 2) ?? null;
        return found;
    }

    /** The scale chosen by the player is kept. */
    function applyRatio(before) {
        const after = boosted();
        if (after === before) return;
        for (const renderer of liveRenderers()) {
            const scale = Math.round((renderer.getPixelRatio() / before) * 100) / 100;
            renderer.setPixelRatio(after * scale);
        }
        window.dispatchEvent(new Event('resize'));
    }

    function lower(isFar) {
        const before = boosted();
        let changed = false;
        levelBefore = level;
        if (isFar && level < levels.length - 2) level += 1;
        // a level with no visible effect (cap reached, no effect active) is skipped
        while (!changed && level < levels.length - 1) {
            level += 1;
            changed = boosted() < before || (!levels[level].smooth && smoothed.size > 0);
        }
        saveLevel();
        if (!levels[level].smooth) unsmooth();
        applyRatio(before);
        console.info(`melodan-sharp: low frame rate, level ${level} (×${levels[level].factor})`);
    }

    function goBack() {
        const before = boosted();
        level = levelBefore;
        settled = true;
        saveLevel();
        applyRatio(before);
        console.info(`melodan-sharp: no gain, back to level ${level}`);
    }

    function restart() {
        elapsed = 0;
        frames = 0;
        bad = 0;
        warmed = 0;
    }

    function sample(gap, low = LOW_FPS) {
        if (warmed < WARMUP_MS) {
            warmed += gap;
            return;
        }
        elapsed += gap;
        frames += 1;
        if (elapsed < SAMPLE_MS) return;
        const rate = (frames * 1000) / elapsed;
        bad = rate < low ? bad + 1 : 0;
        if (!bad) slowRate = 0;
        elapsed = 0;
        frames = 0;
        if (bad < BAD_SAMPLES) return;
        if (touch && slowRate && rate < slowRate * USEFUL_GAIN) goBack();
        else if (level < levels.length - 1) lower(low !== LOW_FPS && rate < low * FAR_SHARE);
        else settled = true;
        slowRate = rate;
        restart();
    }

    function tick(now) {
        const gap = now - lastTick;
        lastTick = now;
        const renderer = gameRenderer(now);
        if (renderer && renderer.info.render.frame !== lastFrame) {
            lastFrame = renderer.info.render.frame;
            renderedAt = now;
        }
        if (now - renderedAt > IDLE_MS) restart();
        else if (document.visibilityState === 'visible' && (touch || boosted() > native() || smoothed.size > 0)) sample(Math.min(gap, MAX_GAP_MS));
        if (settled || (!touch && level === levels.length - 1)) return;
        if (window.melodanPace) wait();
        else window.requestAnimationFrame(tick);
    }

    /** calm-frames.js leads the frames: asking for some here would wake the screen for nothing. */
    function wait() {
        if (!window.melodanPace) {
            restart();
            window.requestAnimationFrame(tick);
        } else setTimeout(wait, LOOK_MS);
    }

    function onBeat({ detail: { now, pace } }) {
        const gap = now - lastBeat;
        const isSamePace = pace === lastPace;
        lastBeat = now;
        lastPace = pace;
        if (settled) return;
        if (gap > MAX_GAP_MS || !isSamePace) restart();
        else sample(gap, pace * LOW_LED_SHARE);
    }

    if (!touch && level === levels.length - 1) return;
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: boosted });
    watchRenderers();
    letGameProbe();
    if (touch) window.addEventListener('melodan-beat', onBeat);
    window.requestAnimationFrame(tick);
})();
