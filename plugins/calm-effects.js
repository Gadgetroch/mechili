// On Ultra, contact shading (AO) is computed at full resolution; here at half resolution at most. Its blur hides the difference.
(() => {
    const MAX_SCALE = 0.5;
    const eased = new WeakSet();

    const LOOK_MS = 250;

    function ease(postFx) {
        const shape = Object.getPrototypeOf(postFx);
        const run = shape.applyAoResolution;
        if (typeof run !== 'function' || eased.has(shape)) return;
        eased.add(shape);
        shape.applyAoResolution = function () {
            run.call(this);
            const pass = this.aoPass;
            if (!pass) return;
            const [width, height] = [this.resolution.x, this.resolution.y].map((side) => Math.max(4, Math.floor(side * this.renderer.getPixelRatio() * MAX_SCALE)));
            if (pass.width > width) pass.setSize(width, height);
        };
        postFx.applyAoResolution();
    }

    window.addEventListener('mechili:match', ({ detail: { game } }) => {
        // the game announces itself before it has created its effects
        const look = setInterval(() => {
            if (!game.postFx && !game.disposed) return;
            clearInterval(look);
            if (game.postFx) ease(game.postFx);
        }, LOOK_MS);
    });
})();
