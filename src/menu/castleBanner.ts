/**
 * The player's flag on the castle in the menu painting: a long pennant in the player's colour
 * flying to the right from a tall pole on the keep, high over the castle, tapering to its tip
 * — the profile picture at the pole, the name along it as large as the places' signs. Larger
 * than the castle would carry, as a flag in a painting is. Waves; the wind picks up
 * under the pointer. Click: the profile. It stands in for the plate top left (profilePlate.ts)
 * wherever the menu's places stand in for its buttons (menuSites: `setShown`).
 */
import type { MenuBackdrop } from '../ui/menuMotion';
import { getAvatarDataUrl } from '../game/avatar';
import { getPlayerName } from '../game/player';
import { playerProgress } from './profilePlate';

/** the pole's top, where the flag flies from: high over the keep, painting uv (y down) */
const ANCHOR: [number, number] = [0.7065, 0.25];
/** the pole's foot: the top of the keep's battlements (painting uv y) */
const POLE_FOOT_V = 0.362;
/** the pole's thickness, in painting px (1920 wide) */
const WIDTH_PX = 4;

/** the wind: two waves running from the pole out to the tip (px; px per second) — unlike
 *  periods and speeds, so it never settles into an even swing */
const WAVES = [
    { period: 150, speed: 24, weight: 0.62 },
    { period: 83, speed: 35, weight: 0.38 },
];
/** how far the tip swings up and down (the displacement's scale, px) */
const SWING = 13;
/** room left above and below the cloth for the swing (px) */
const SWING_HOVER = SWING;
/** under the pointer the wind runs this much faster (eased in and out) */
const GUST = 4;
const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
/** an feImage's picture (href, and xlink:href for older WebKit) */
function setHref(img: Element, url: string): void {
    img.setAttribute('href', url);
    img.setAttributeNS(XLINK_NS, 'xlink:href', url);
}

/** a horizontal sine, one period every `period` px, as a displacement map (R = G = the wave, B = 0.5) */
function waveImage(width: number, height: number, period: number): string {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(width));
    c.height = 2;
    const g = c.getContext('2d')!;
    const img = g.createImageData(c.width, c.height);
    for (let x = 0; x < c.width; x++) {
        const v = Math.round(128 + 127 * Math.sin((x / period) * Math.PI * 2));
        for (let y = 0; y < c.height; y++) {
            const i = (y * c.width + x) * 4;
            img.data[i] = v;
            img.data[i + 1] = v;
            img.data[i + 2] = 128;
            img.data[i + 3] = 255;
        }
    }
    g.putImageData(img, 0, 0);
    void height;
    return c.toDataURL();
}

/** how much of the swing reaches each point: nothing at the pole, all of it at the tip */
function rampImage(width: number): string {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(width));
    c.height = 2;
    const g = c.getContext('2d')!;
    const img = g.createImageData(c.width, c.height);
    for (let x = 0; x < c.width; x++) {
        const v = Math.round(255 * Math.pow(x / c.width, 1.15));
        for (let y = 0; y < c.height; y++) {
            const i = (y * c.width + x) * 4;
            img.data[i] = v;
            img.data[i + 1] = v;
            img.data[i + 2] = v;
            img.data[i + 3] = 255;
        }
    }
    g.putImageData(img, 0, 0);
    return c.toDataURL();
}

/**
 * The flag's wind as an SVG filter on the cloth (with its picture and name): the two waves
 * (feImage, slid along each frame) mixed, faded in from the pole (× the ramp, around 0.5 =
 * still), moving the cloth's pixels up and down (feDisplacementMap).
 */
function createWind(id: string) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.position = 'absolute';
    const filter = document.createElementNS(SVG_NS, 'filter');
    filter.id = id;
    filter.setAttribute('filterUnits', 'userSpaceOnUse');
    filter.setAttribute('primitiveUnits', 'userSpaceOnUse');
    filter.setAttribute('color-interpolation-filters', 'sRGB');
    const prim = (tag: string, attrs: Record<string, string>) => {
        const e = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
        filter.append(e);
        return e;
    };
    const waves = WAVES.map((_, i) => prim('feImage', { result: `w${i}`, preserveAspectRatio: 'none' }));
    prim('feComposite', { in: 'w0', in2: 'w1', operator: 'arithmetic', k1: '0', k2: String(WAVES[0]!.weight), k3: String(WAVES[1]!.weight), k4: '0', result: 'mix' });
    const ramp = prim('feImage', { result: 'ramp', preserveAspectRatio: 'none' });
    // 0.5 + (mix − 0.5) · ramp
    prim('feComposite', { in: 'mix', in2: 'ramp', operator: 'arithmetic', k1: '1', k2: '0', k3: '-0.5', k4: '0.5', result: 'map' });
    prim('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', xChannelSelector: 'B', yChannelSelector: 'R', scale: String(SWING) });
    svg.append(filter);

    let w = 0;
    let h = 0;
    /** the waves' positions (px), run on by their speed × the wind's pace */
    const phase = WAVES.map(() => 0);
    let pace = 1;
    return {
        svg,
        /** the cloth's size changed (a new name): new maps */
        size(width: number, height: number) {
            if (Math.abs(width - w) < 1 && Math.abs(height - h) < 1) return;
            w = width;
            h = height;
            // (room for the swing above and below)
            filter.setAttribute('x', '-4');
            filter.setAttribute('y', String(-SWING_HOVER));
            filter.setAttribute('width', String(w + 8));
            filter.setAttribute('height', String(h + SWING_HOVER * 2));
            waves.forEach((img, i) => {
                const p = WAVES[i]!.period;
                setHref(img, waveImage(w + p * 2, h, p));
                img.setAttribute('y', String(-SWING_HOVER));
                img.setAttribute('width', String(w + p * 2));
                img.setAttribute('height', String(h + SWING_HOVER * 2));
            });
            setHref(ramp, rampImage(w));
            ramp.setAttribute('x', '0');
            ramp.setAttribute('y', String(-SWING_HOVER));
            ramp.setAttribute('width', String(w));
            ramp.setAttribute('height', String(h + SWING_HOVER * 2));
        },
        /** slide the waves out toward the tip; gusty: faster (only the pace changes) */
        frame(dt: number, gusty: boolean) {
            pace += ((gusty ? GUST : 1) - pace) * (1 - Math.exp(-dt * 3));
            waves.forEach((img, i) => {
                const { period, speed } = WAVES[i]!;
                phase[i] = (phase[i]! + speed * pace * dt) % period;
                // (out from the pole: the image slides right, one period and round again)
                const off = phase[i]!;
                img.setAttribute('x', (off - period).toFixed(2));
            });
        },
    };
}

export interface CastleBanner {
    el: HTMLElement;
    /** name and picture again */
    refresh(): void;
    /** the menu's places are up (the banner with them) or not */
    setShown(on: boolean): void;
}

export function createCastleBanner(opts: {
    backdrop: MenuBackdrop;
    onOpen: () => void;
    title: (done: number, total: number) => string;
}): CastleBanner {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'm-castle-banner';
    el.hidden = true;
    el.dataset.act = 'profile';
    const cloth = document.createElement('div');
    cloth.className = 'cb-cloth';
    const emblem = document.createElement('div');
    emblem.className = 'cb-emblem';
    const name = document.createElement('span');
    name.className = 'cb-name';
    // on the cloth: it waves with it
    cloth.append(emblem, name);
    el.append(cloth);
    el.addEventListener('click', () => opts.onOpen());
    const wind = createWind('cb-wind');
    el.append(wind.svg);
    cloth.style.setProperty('--cb-wind', 'url(#cb-wind)');
    let hover = false;
    el.addEventListener('pointerenter', () => (hover = true));
    el.addEventListener('pointerleave', () => (hover = false));
    let lastT = 0;

    const refresh = () => {
        name.textContent = getPlayerName();
        const avatar = getAvatarDataUrl();
        emblem.replaceChildren();
        emblem.classList.toggle('empty', !avatar);
        if (avatar) {
            const img = document.createElement('img');
            img.alt = '';
            img.draggable = false;
            img.src = avatar;
            emblem.append(img);
        }
        const { done, total } = playerProgress();
        el.title = opts.title(done, total);
    };
    refresh();

    const reduceMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    let shown = false;
    let raf = 0;
    let placed = '';
    /** follows the live scene's drifting camera every frame */
    const place = () => {
        raf = 0;
        if (!shown) return;
        const a = opts.backdrop.toClient(ANCHOR[0], ANCHOR[1]);
        const b = opts.backdrop.toClient(ANCHOR[0] + 0.1, ANCHOR[1]);
        if (a && b) {
            // client px per painting px
            const k = Math.hypot(b.x - a.x, b.y - a.y) / 192;
            const w = WIDTH_PX * k;
            const css = `${Math.round(a.x - w / 2)}|${Math.round(a.y)}|${w.toFixed(1)}`;
            if (css !== placed) {
                placed = css;
                el.style.transform = `translate(${Math.round(a.x)}px, ${Math.round(a.y)}px)`;
                el.style.setProperty('--cb-w', `${w.toFixed(1)}px`);
                el.style.setProperty('--cb-pole', `${((POLE_FOOT_V - ANCHOR[1]) * 1072 * k).toFixed(1)}px`);
            }
        }
        const now = performance.now();
        const dt = lastT ? Math.min(0.1, (now - lastT) / 1000) : 0;
        lastT = now;
        wind.size(cloth.offsetWidth, cloth.offsetHeight);
        if (!reduceMotion?.matches) wind.frame(dt, hover || el.matches(':focus-visible'));
        raf = requestAnimationFrame(place);
    };
    return {
        el,
        refresh,
        setShown(on) {
            if (on === shown) return;
            shown = on;
            el.hidden = !on;
            if (on && !raf) raf = requestAnimationFrame(place);
            if (!on && raf) {
                cancelAnimationFrame(raf);
                raf = 0;
            }
        },
    };
}
