/**
 * The main menu in the painting: its buttons are places in it — the war camp bottom left
 * (Multiplayer), the tournament field below the castle (Single Player), the training yard
 * bottom right (Tutorial), the watchtower on the hill left of the middle (Settings), cut in by misc/make-menu-sites.py. A wooden sign stands over
 * each; the place itself is clickable too, and lights up (in the live scene) while the
 * pointer is on it or its sign. Where they don't fit — a small or narrow window — the menu
 * keeps its buttons in the panel (`onActive(false)`).
 */
import type { MenuBackdrop } from './menuMotion';
import { onPainting } from './menuScene';
import { iconHtml } from './iconAtlas';

export interface MenuSite {
    /** the main menu button it stands for (data-mode) */
    mode: string;
    /** i18n key of its name */
    label: string;
    /** where its sign stands: the sign's centre, on the middle of the place, painting uv (y down) */
    at: [number, number];
    /** an icon under the name (icon atlas id) */
    icon?: string;
}

/** in the masks' channel order (menu-sites.png R, G, B, then menu-sites-b.png R) */
export const MENU_SITES: readonly MenuSite[] = [
    // the war camp: many come together there — Multiplayer
    { mode: 'multiplayer', label: 'settings:multiplayer', at: [0.196, 0.735] },
    // the tournament field below the castle: Single Player
    { mode: 'single', label: 'menu:singlePlayer', at: [0.578, 0.602] },
    { mode: 'tutorial', label: 'menu:tutorial', at: [0.813, 0.747] },
    // the watchtower on the hill left of the middle
    { mode: 'settings', label: 'settings:title', at: [0.307, 0.578], icon: 'ui-settings' },
];

/** smallest window the sites are used in (below it: the panel's buttons) */
const MIN_W = 900;
const MIN_H = 560;
/** as the panel's touch-only About button (menuStyles .m-about-touch) */
const TOUCH_QUERY = '(pointer: coarse)';
/** (one query list, asked every frame) */
const touchMq = typeof matchMedia === 'function' ? matchMedia(TOUCH_QUERY) : null;
/** a sign must keep this far from the window's edges (px) */
const EDGE = 12;


/** would the sites hold the menu in this window (size and pointer — not yet whether every sign
 *  fits)? For what must be laid out before they are up: the intro cover's logo */
export function sitesLikely(): boolean {
    if (window.innerWidth < MIN_W || window.innerHeight < MIN_H) return false;
    return !touchMq?.matches;
}

export interface MenuSites {
    /** the main menu's first screen is up: use the sites if they fit */
    setWanted(on: boolean): void;
    /** a site calls for attention: its place glows softly, breathing (the live scene) */
    setNudge(mode: string, on: boolean): void;
    /** names again (the language changed) */
    relabel(): void;
}

export function createMenuSites(opts: {
    container: HTMLElement;
    backdrop: MenuBackdrop;
    t: (key: string) => string;
    /** a site was picked */
    onPick: (mode: string) => void;
    /** the sites took over the main menu's buttons (true) or gave them back */
    onActive: (on: boolean) => void;
    /** the pointer went onto a site or its sign */
    onHover?: () => void;
}): MenuSites {
    const { container, backdrop, t } = opts;
    const layer = document.createElement('div');
    layer.className = 'm-sites';
    layer.hidden = true;
    container.appendChild(layer);
    const signs = MENU_SITES.map((site) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'm-site-sign';
        b.dataset.siteMode = site.mode;
        const label = document.createElement('span');
        label.className = 'm-site-label';
        b.append(label);
        if (site.icon) {
            b.classList.add('has-icon');
            b.insertAdjacentHTML('beforeend', iconHtml(site.icon, 'm-ico m-site-ico'));
        }
        b.addEventListener('click', () => opts.onPick(site.mode));
        b.addEventListener('pointerenter', () => {
            signHover = true;
            setHover(MENU_SITES.indexOf(site));
        });
        b.addEventListener('pointerleave', () => {
            signHover = false;
            setHover(-1);
        });
        b.addEventListener('focus', () => setHover(MENU_SITES.indexOf(site)));
        b.addEventListener('blur', () => setHover(-1));
        layer.appendChild(b);
        return b;
    });
    const relabel = () => signs.forEach((b, i) => (b.querySelector('.m-site-label')!.textContent = t(MENU_SITES[i]!.label)));
    relabel();

    let signHover = false;
    let wanted = false;
    let active = false;
    let hover = -1;
    let raf = 0;
    const setHover = (i: number) => {
        if (i === hover) return;
        hover = i;
        if (i >= 0) opts.onHover?.();
        backdrop.setHover(i);
        signs.forEach((b, k) => b.classList.toggle('is-hover', k === i));
        document.documentElement.classList.toggle('m-site-pointing', i >= 0);
    };
    const placed: string[] = [];
    /** each sign where its place shows now; false: one of them is off the window */
    const place = (): boolean => {
        const w = window.innerWidth;
        const h = window.innerHeight;
        if (w < MIN_W || h < MIN_H) return false;
        // touch screens keep the panel (its About button is only there on them)
        if (touchMq?.matches) return false;
        for (let i = 0; i < MENU_SITES.length; i++) {
            const p = backdrop.toClient(MENU_SITES[i]!.at[0], MENU_SITES[i]!.at[1]);
            if (!p) return false;
            const b = signs[i]!;
            const half = b.offsetWidth / 2;
            const top = p.y - b.offsetHeight / 2;
            if (p.x - half < EDGE || p.x + half > w - EDGE || top < EDGE || top + b.offsetHeight > h - EDGE) return false;
            // (only when it moved: a style written every frame dirties layout for the next read)
            const tf = `translate(${Math.round(p.x - half)}px, ${Math.round(top)}px)`;
            if (placed[i] !== tf) b.style.transform = placed[i] = tf;
        }
        return true;
    };
    /** its container is out of sight (the loadout over the menu, a match): leave all as is */
    const covered = () => container.getClientRects().length === 0;
    const update = () => {
        raf = 0;
        if (!wanted) return;
        // (laid out while hidden too: the signs' sizes decide whether they fit)
        layer.hidden = false;
        if (covered()) {
            raf = requestAnimationFrame(update);
            return;
        }
        const fits = place();
        layer.classList.toggle('is-off', !fits);
        if (fits !== active) {
            active = fits;
            backdrop.setSitesOn(fits);
            if (!fits) setHover(-1);
            opts.onActive(fits);
        }
        if (active) pointAt();
        // the live scene's camera drifts: the signs follow it every frame
        raf = requestAnimationFrame(update);
    };
    const stop = () => {
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        layer.hidden = true;
        setHover(-1);
        if (active) {
            active = false;
            backdrop.setSitesOn(false);
            opts.onActive(false);
        }
    };

    /** the mouse over the painting (null: off it, or on the menu's UI) — tested again each frame,
     *  as the live scene's camera drifts under a still pointer */
    let pointerAt: { x: number; y: number } | null = null;
    let leaveTimer = 0;
    /** on a site: lit at once; off it: only after a moment (no flicker along an edge) */
    const pointAt = () => {
        if (signHover) return;
        const i = pointerAt ? backdrop.siteAt(pointerAt.x, pointerAt.y) : -1;
        if (i >= 0) {
            window.clearTimeout(leaveTimer);
            leaveTimer = 0;
            setHover(i);
        } else if (hover >= 0 && !leaveTimer) {
            leaveTimer = window.setTimeout(() => {
                leaveTimer = 0;
                if (!signHover && (!pointerAt || backdrop.siteAt(pointerAt.x, pointerAt.y) < 0)) setHover(-1);
            }, 160);
        }
    };
    window.addEventListener(
        'pointermove',
        (e) => {
            if (!active || e.pointerType === 'touch' || covered()) return;
            if (e.target instanceof Element && e.target.closest('.m-site-sign')) return;
            pointerAt = onPainting(e.target) ? { x: e.clientX, y: e.clientY } : null;
            pointAt();
        },
        { passive: true },
    );
    document.documentElement.addEventListener('pointerleave', () => (pointerAt = null));
    window.addEventListener('blur', () => (pointerAt = null));
    window.addEventListener('pointerdown', (e) => {
        if (!active || e.button !== 0 || covered()) return;
        if (!onPainting(e.target)) return;
        const i = backdrop.siteAt(e.clientX, e.clientY);
        if (i >= 0) opts.onPick(MENU_SITES[i]!.mode);
    });

    return {
        setWanted(on: boolean) {
            if (on === wanted) return;
            wanted = on;
            if (on) {
                if (!raf) raf = requestAnimationFrame(update);
            } else stop();
        },
        setNudge(mode: string, on: boolean) {
            const i = MENU_SITES.findIndex((s) => s.mode === mode);
            if (i >= 0) backdrop.setNudge(i, on);
        },
        relabel,
    };
}
