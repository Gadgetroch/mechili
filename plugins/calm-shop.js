// The game rebuilds the whole shop and the top bar at each frame, even when nothing changes; here, three times per second at most for equal values.
(() => {
    const REST_MS = 300;
    const REPEATED = ['setSupply', 'setShopRuneCost', 'setPhase', 'setDeploys'];
    // position of the remaining time in setPhase(round, phase, seconds…)
    const SECONDS = 2;
    const eased = new WeakSet();

    /** Same values as a moment ago: the call is skipped. A real change goes through at once. */
    function rest(shape, name) {
        const run = shape[name];
        if (typeof run !== 'function') return;
        const last = new WeakMap();
        shape[name] = function (...given) {
            // the clock moves at each frame, its text once per second
            if (name === 'setPhase') given[SECONDS] = Math.ceil(given[SECONDS]);
            const before = last.get(this);
            const now = performance.now();
            if (before && now - before.at < REST_MS && before.given.length === given.length && before.given.every((one, i) => one === given[i])) return undefined;
            last.set(this, { given, at: now });
            return run.apply(this, given);
        };
    }

    function ease(game) {
        const shape = game?.hud && Object.getPrototypeOf(game.hud);
        if (!shape || eased.has(shape)) return;
        eased.add(shape);
        for (const name of REPEATED) rest(shape, name);
    }

    window.addEventListener('mechili:match', ({ detail: { game } }) => ease(game));
})();
