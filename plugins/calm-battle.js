// Smoother battles: values recomputed identically are kept for a moment. No result changes (checked by replaying a real match and comparing every battle).
(() => {
    const ICONS_MS = 300;
    const VIEWS_MS = 250;
    const ACTING_MS = 1000;
    const eased = new WeakSet();

    function replace(shape, name, make) {
        if (typeof shape?.[name] === 'function') shape[name] = make(shape[name]);
    }

    /** The ground almost never has a puddle: the grid is read in one straight pass, in the game's own order. */
    const readCells = (grid) => (run) => function (tell) {
        const cells = this[grid];
        if (cells?.length !== this.cellCols * this.cellRows) return run.call(this, tell);
        for (let i = 0; i < cells.length; i++) {
            if (cells[i] === 0) continue;
            const { x, z } = this.cellCenter(i % this.cellCols, Math.floor(i / this.cellCols));
            tell(x, z, cells[i]);
        }
        return undefined;
    };

    /** A soldier's talents, read again at every aim: kept for one battle step, and read again if it was just hexed. */
    function keepTalents(run) {
        const kept = new WeakMap();
        return function (actor) {
            const isHexed = this.isEmpd(actor);
            const last = kept.get(actor);
            if (last && last.sim === this && last.at === this.elapsed && last.isHexed === isHexed && last.type === actor.unit.type) return last.talents;
            const talents = run.call(this, actor);
            kept.set(actor, { sim: this, at: this.elapsed, isHexed, type: actor.unit.type, talents });
            return talents;
        };
    }

    /** The spells brewing above the castle walked every action of the match at each frame. */
    function keepIcons(run) {
        const kept = new WeakMap();
        return function (unit) {
            const now = performance.now();
            const state = `${this.phase} ${this.round}`;
            const last = kept.get(unit);
            if (last && last.state === state && now - last.at < ICONS_MS) return last.icons;
            const icons = run.call(this, unit);
            kept.set(unit, { state, at: now, icons });
            return icons;
        };
    }

    let actedAt = -Infinity;
    for (const name of ['pointerdown', 'pointermove', 'pointerup', 'keydown']) window.addEventListener(name, () => (actedAt = performance.now()), { passive: true, capture: true });

    /** The spell lists, rebuilt at each frame: kept for a moment, unless the player has just made a gesture. */
    function keepView(run) {
        const kept = new WeakMap();
        return function () {
            const now = performance.now();
            const state = `${this.host?.phase} ${this.host?.round}`;
            const last = kept.get(this);
            if (last && last.state === state && now - last.at < VIEWS_MS && now - actedAt > ACTING_MS) return last.view;
            const view = run.call(this);
            kept.set(this, { state, at: now, view });
            return view;
        };
    }

    function ease(shape, changes) {
        if (!shape || eased.has(shape)) return;
        eased.add(shape);
        for (const [name, make] of changes) replace(shape, name, make);
    }

    const shapeOf = (one) => one && Object.getPrototypeOf(one);

    window.addEventListener('mechili:match', ({ detail: { game } }) => {
        ease(shapeOf(game), [['spellForgingIcons', keepIcons]]);
        // the ground is created after the game object, the battle later still
        const look = setInterval(() => {
            ease(shapeOf(game.hudViews), [['tacticsView', keepView], ['enemyInventoryView', keepView]]);
            ease(shapeOf(game.oilField), [['forEachOilCell', readCells('oilExpires')], ['forEachAcidCell', readCells('acidExpires')]]);
            if (typeof game.sim?.isEmpd !== 'function') return;
            ease(shapeOf(game.sim), [['techProfiles', keepTalents]]);
            clearInterval(look);
        }, 250);
    });
})();
