// Plugin "Good graphics by default": once per computer, raises settings that are too low; a phone keeps the game's light choice. After that, what the player changes stays.
(() => {
    const PREFS = 'mechili-prefs';
    const DONE = 'melodan-graphics';
    const MODERN_TEXTURE = 8192;
    const LADDER = ['off', 'low', 'medium', 'high', 'ultra'];
    const PHONE_DONE = '2';
    // the game's "Low", "Medium" and "High" presets (src/game/prefs.ts): the settings menu shows their name
    const LOW = { scenery: 'low', groundEffects: 'low', fireVfx: 'low', bloodFx: 'low', stuckProjectiles: 'off', buildingDamage: 'off', renderScale: 0.75, shadows: 'low', renderDeadUnits: false, antialias: false, vignette: 'off', bloom: 'off', ao: 'off', uiEffects: 'low' };
    const MEDIUM = { scenery: 'medium', groundEffects: 'medium', fireVfx: 'medium', bloodFx: 'medium', stuckProjectiles: 'low', buildingDamage: 'off', renderScale: 1, shadows: 'medium', renderDeadUnits: true, antialias: true, vignette: 'off', bloom: 'off', ao: 'off' };
    const HIGH = { scenery: 'high', groundEffects: 'high', fireVfx: 'high', bloodFx: 'high', stuckProjectiles: 'medium', buildingDamage: 'high', renderScale: 1, shadows: 'high', renderDeadUnits: true, antialias: true, vignette: 'high', bloom: 'high', ao: 'low' };

    const rank = (value) => (typeof value === 'string' ? LADDER.indexOf(value) : Number(value ?? -1));
    const best = (saved, wanted) => (rank(saved) > rank(wanted) ? saved : wanted);

    /** null: device too old, the game keeps its own choice. */
    function wantedFor() {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return null;
        const isModern = gl.getParameter(gl.MAX_TEXTURE_SIZE) >= MODERN_TEXTURE;
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        if (!isModern) return null;
        // never the core count: Brave reports a fake one
        return HIGH;
    }

    /** This plugin used to put phones on "Medium", too heavy: those still on it go back down, once. */
    function easePhone() {
        if (localStorage.getItem(DONE) === PHONE_DONE) return;
        const saved = JSON.parse(localStorage.getItem(PREFS)) ?? {};
        const wasRaised = localStorage.getItem(DONE) && Object.entries(MEDIUM).every(([key, value]) => saved[key] === value);
        if (wasRaised) localStorage.setItem(PREFS, JSON.stringify({ ...saved, ...LOW, mobileTuned: true }));
        localStorage.setItem(DONE, PHONE_DONE);
    }

    try {
        if (window.matchMedia('(pointer: coarse)').matches) {
            easePhone();
            return;
        }
        if (localStorage.getItem(DONE)) return;
        const wanted = wantedFor();
        if (!wanted) return;
        const saved = JSON.parse(localStorage.getItem(PREFS)) ?? {};
        const raised = Object.fromEntries(Object.entries(wanted).map(([key, value]) => [key, best(saved[key], value)]));
        // without mobileTuned, the game would put its low setting back on a phone
        localStorage.setItem(PREFS, JSON.stringify({ ...saved, ...raised, mobileTuned: true }));
        localStorage.setItem(DONE, '1');
    } catch (error) {
        console.warn('melodan-graphics', error);
    }
})();
