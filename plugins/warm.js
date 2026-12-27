// Shorter match start: large pictures are decoded off the page, and the fire texture is made before the match instead of delaying it.
(() => {
    const warn = (error) => console.warn('melodan-warm', error);
    const touch = window.matchMedia('(pointer: coarse)').matches;

    const MIN_SIDE = 1024;
    // four bytes per pixel: 384 MB at most, given back soon after the match starts
    const BUDGET = 96 * 2 ** 20;
    const RELEASE_MS = 20000;
    // the upload ignores the context's settings for a picture already decoded: three.js's own are applied here
    const OPTIONS = { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
    const decoded = new Map();
    let held = 0;
    let releasing = false;

    // an old browser ignores flipY: the pictures would be upside down there
    async function flips() {
        const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 2 });
        const pen = canvas.getContext('2d', { willReadFrequently: true });
        pen.fillStyle = '#fff';
        pen.fillRect(0, 0, 1, 1);
        const blob = await new Promise((done) => canvas.toBlob(done));
        const bitmap = await createImageBitmap(blob, OPTIONS);
        pen.clearRect(0, 0, 1, 2);
        pen.drawImage(bitmap, 0, 0);
        // Brave slightly scrambles colours read back: never compare strictly
        return pen.getImageData(0, 1, 1, 1).data[3] > 128;
    }

    function keep(image, bitmap) {
        const size = bitmap.width * bitmap.height;
        if (Math.min(bitmap.width, bitmap.height) < MIN_SIDE || held + size > BUDGET) {
            bitmap.close();
            return;
        }
        held += size;
        decoded.set(image, bitmap);
    }

    function releaseSoon() {
        if (releasing) return;
        releasing = true;
        setTimeout(() => {
            for (const bitmap of decoded.values()) bitmap.close();
            decoded.clear();
            held = 0;
            releasing = false;
        }, RELEASE_MS);
    }

    function decodeAhead() {
        const context = window.WebGL2RenderingContext?.prototype;
        const source = Object.getOwnPropertyDescriptor(window.HTMLImageElement.prototype, 'src');
        if (!context || !source?.set || !window.createImageBitmap) return;
        const usable = flips().catch(() => false);

        async function prepare(image, address) {
            if (!(await usable)) return address;
            const blob = await (await fetch(address)).blob();
            keep(image, await createImageBitmap(blob, OPTIONS));
            return URL.createObjectURL(blob);
        }

        Object.defineProperty(window.HTMLImageElement.prototype, 'src', {
            ...source,
            set(address) {
                // only three.js textures carry crossOrigin
                if (this.crossOrigin === null || !/\/assets\/[^?]+\.(webp|jpe?g|png)$/.test(address)) {
                    source.set.call(this, address);
                    return;
                }
                prepare(this, address).then((local) => {
                    if (local !== address) this.addEventListener('load', () => URL.revokeObjectURL(local), { once: true });
                    source.set.call(this, local);
                }, () => source.set.call(this, address));
            },
        });

        for (const name of ['texImage2D', 'texSubImage2D']) {
            const send = context[name];
            context[name] = function (...rest) {
                const bitmap = decoded.get(rest.at(-1));
                if (bitmap && this.getParameter(this.UNPACK_FLIP_Y_WEBGL) && !this.getParameter(this.UNPACK_PREMULTIPLY_ALPHA_WEBGL)) {
                    rest[rest.length - 1] = bitmap;
                    releaseSoon();
                }
                return send.apply(this, rest);
            };
        }
    }

    // the game keeps this texture once made; same method, called earlier
    async function bakeFire() {
        let fire = null;
        try {
            fire = JSON.parse(localStorage.getItem('mechili-prefs'))?.fireVfx;
        } catch {}
        if (fire === 'off') return;
        const fine = fire ? fire !== 'low' : !touch;
        for (const { href } of document.querySelectorAll('link[rel=modulepreload]')) {
            const board = Object.values(await import(href)).find((one) => typeof one === 'function' && one.prototype?.setFirePatches);
            if (!board) continue;
            board.prototype.setFirePatches.call({}, true, fine, false);
            return;
        }
    }

    // making it blocks the page for a moment: never during a gesture
    function whenCalm(task) {
        let last = performance.now();
        for (const name of ['pointermove', 'pointerdown', 'wheel', 'keydown']) window.addEventListener(name, () => (last = performance.now()), { passive: true });
        const look = setInterval(() => {
            if (document.hidden || document.querySelector('.mechili-loading') || performance.now() - last < 1000) return;
            clearInterval(look);
            task();
        }, 250);
    }

    // on touch screens the upload is already short and memory matters
    if (!touch) decodeAhead();
    const bake = () => bakeFire().catch(warn);
    // direct link to a match: during the downloads; otherwise when the menu is idle
    if (/[?&](async|room|spectate)=/.test(location.search)) document.addEventListener('DOMContentLoaded', bake);
    else window.addEventListener('load', () => setTimeout(() => whenCalm(bake), 1500));
})();
