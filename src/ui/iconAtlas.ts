/**
 * Melodan icon atlas — stamped-relief sprites from TexturePacker CLI.
 *
 * Source PNGs: misc/icons/src/<id>.png (local pipeline; not shipped)
 * Pack:        npm run icons:pack  (TexturePacker → icons.json + icons.webp)
 * Atlas:       assets/icons/icons.webp + icons.json
 *
 * Frame keys in JSON include ".png"; callers use bare ids (e.g. "ui-supply").
 *
 * Icons paint from the CSS variable `--icon-atlas`, which {@link preloadIconAtlas} points at the
 * atlas in memory: one download whatever the server's cache headers say, and nothing fetched mid-match.
 */

import atlasJson from '../../assets/icons/icons.json';
import { assetUrl } from '../game/assets';

type AtlasFrame = {
    frame: { x: number; y: number; w: number; h: number };
};

type AtlasJson = {
    frames: Record<string, AtlasFrame>;
    meta: { size: { w: number; h: number } };
};

const atlas = atlasJson as AtlasJson;
const atlasUrl = (): string => assetUrl('icons/icons.webp');
const sheetW = atlas.meta.size.w;
const sheetH = atlas.meta.size.h;

const ATLAS_VAR = '--icon-atlas';
/** Decoded atlas image — used by world sprites that stamp frames onto canvas. */
let atlasImage: HTMLImageElement | null = null;
let preloadPromise: Promise<void> | null = null;

/**
 * `url(...)` that survives every context we paint into.
 *
 * Unquoted breaks on Windows install paths — `new URL()` leaves `(` and `)`
 * literal (`Program Files (x86)`) and those end an unquoted url token. Quoted
 * with `"` breaks the other way, because these snippets are interpolated into
 * `style="..."` attributes, where the first `"` closes the attribute. So:
 * single quotes, with both quote characters percent-encoded, since a folder
 * name may legally contain an apostrophe.
 */
export function cssUrl(url: string): string {
    return `url('${url.replace(/'/g, '%27').replace(/"/g, '%22')}')`;
}

/** The atlas for a CSS paint; the file itself on pages that never preload it. */
const atlasPaint = (): string => `var(${ATLAS_VAR}, ${cssUrl(atlasUrl())})`;

function frameKey(id: string): string {
    return id.endsWith('.png') ? id : `${id}.png`;
}

export function hasIcon(id: string): boolean {
    return frameKey(id) in atlas.frames;
}

/**
 * Load the atlas into memory and paint from a `blob:` address to it. Call during boot before
 * constructing the HUD. (A data URL put the whole picture, as text, into every icon's style —
 * megabytes of string per icon for the style engine to carry; the short address paints the same
 * bytes. Idea from PR #4, Gadgetroch.)
 */
export function preloadIconAtlas(): Promise<void> {
    if (preloadPromise) return preloadPromise;
    const root = document.documentElement.style;
    // icons already on the page wait for this download instead of starting their own
    root.setProperty(ATLAS_VAR, 'none');
    preloadPromise = (async () => {
        const res = await fetch(atlasUrl()).catch((e: unknown) => {
            // Under file:// (Electron) this is the first thing to suspect when
            // icons look wrong — log the URL, since the path is the usual cause.
            console.warn('[iconAtlas] fetch failed, painting from', atlasUrl(), e);
            return null;
        });
        if (!res?.ok) root.removeProperty(ATLAS_VAR);   // CSS can still paint from the plain URL
        if (!res) return;
        if (!res.ok) throw new Error(`icon atlas fetch failed: ${res.status}`);
        const blob = await res.blob();
        // never revoked: the atlas paints for the whole session
        const blobUrl = URL.createObjectURL(blob);
        root.setProperty(ATLAS_VAR, cssUrl(blobUrl));
        // decode so first HUD paint isn't blank, and keep the Image for
        // world-sprite stamping (tech badges over packs, etc.)
        atlasImage = await new Promise<HTMLImageElement>((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('icon atlas decode failed'));
            img.src = blobUrl;
        });
    })();
    return preloadPromise;
}

/**
 * Stamp one atlas frame onto a canvas context (transparent — no plate/border).
 * Returns false if the atlas isn't ready or the id is missing.
 */
export function drawIcon(
    ctx: CanvasRenderingContext2D,
    id: string,
    dx: number,
    dy: number,
    size: number,
    fallbackId = 'ui-unknown',
): boolean {
    if (!atlasImage) return false;
    const frame = iconFrame(id) ?? iconFrame(fallbackId);
    if (!frame) return false;
    ctx.drawImage(atlasImage, frame.x, frame.y, frame.w, frame.h, dx, dy, size, size);
    return true;
}

/** memoised `cursor` values — one canvas + toDataURL per icon, not per frame */
const cursorCss = new Map<string, string>();

/**
 * `cursor` value that paints one atlas icon as the pointer, centred on the
 * hotspot, so an armed spell reads as "carried" rather than as a generic aim
 * cursor.
 *
 * Always ends in `, crosshair`: browsers drop the whole declaration if the
 * image exceeds their cursor size cap (128px in Chrome), and the atlas may not
 * have decoded yet on the first call — either way the old behaviour is the
 * fallback rather than no cursor at all.
 */
export function iconCursorCss(id: string, size = 28, fallbackId = 'ui-unknown'): string {
    if (!atlasImage) return 'crosshair';
    const key = `${id}:${size}`;
    let url = cursorCss.get(key);
    if (url === undefined) {
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        url = ctx && drawIcon(ctx, id, 0, 0, size, fallbackId) ? canvas.toDataURL('image/png') : '';
        cursorCss.set(key, url);
    }
    if (!url) return 'crosshair';
    const hot = Math.round(size / 2);
    return `${cssUrl(url)} ${hot} ${hot}, crosshair`;
}

/** CSS background snippet for an HTML icon element (fills the element's box). */
export function iconCss(id: string, fallbackId = 'ui-unknown'): string {
    const key = hasIcon(id) ? frameKey(id) : frameKey(fallbackId);
    const f = atlas.frames[key];
    if (!f) return '';
    const { x, y, w, h } = f.frame;
    // Percentage position uses (area - image) * pct — NOT -x/w. See MDN background-position.
    const posX = sheetW === w ? 0 : (x / (sheetW - w)) * 100;
    const posY = sheetH === h ? 0 : (y / (sheetH - h)) * 100;
    return [
        `background-image:${atlasPaint()}`,
        `background-repeat:no-repeat`,
        `background-size:${(sheetW / w) * 100}% ${(sheetH / h) * 100}%`,
        `background-position:${posX}% ${posY}%`,
    ].join(';');
}

/** CSS mask snippet that tints the icon with `currentColor` (white sprite alpha). */
export function iconMaskCss(id: string, fallbackId = 'ui-unknown'): string {
    const key = hasIcon(id) ? frameKey(id) : frameKey(fallbackId);
    const f = atlas.frames[key];
    if (!f) return '';
    const { x, y, w, h } = f.frame;
    const posX = sheetW === w ? 0 : (x / (sheetW - w)) * 100;
    const posY = sheetH === h ? 0 : (y / (sheetH - h)) * 100;
    return [
        `-webkit-mask-image:${atlasPaint()}`,
        `-webkit-mask-repeat:no-repeat`,
        `-webkit-mask-size:${(sheetW / w) * 100}% ${(sheetH / h) * 100}%`,
        `-webkit-mask-position:${posX}% ${posY}%`,
        `mask-image:${atlasPaint()}`,
        `mask-repeat:no-repeat`,
        `mask-size:${(sheetW / w) * 100}% ${(sheetH / h) * 100}%`,
        `mask-position:${posX}% ${posY}%`,
        // Use button text color as tint.
        `background-color:currentColor`,
        // icon spans often force `color:transparent`; override so currentColor works.
        `color:inherit`,
        `background-repeat:no-repeat`,
    ].join(';');
}

/** Empty span that shows an atlas icon (pair with `.m-icon` size rules in theme). */
export function iconHtml(id: string, className = 'i', fallbackId = 'ui-unknown'): string {
    const classes = className.includes('m-icon') ? className : `${className} m-icon`;
    const useMask = className.includes('mask-ico');
    const style = useMask ? iconMaskCss(id, fallbackId) : iconCss(id, fallbackId);
    return `<span class="${classes}" style="${style}" role="img" aria-hidden="true"></span>`;
}

/** Coin mark for supply/money amounts (full-color atlas frame, not mask-tinted). */
export function moneyIconHtml(className = 'money-ico'): string {
    return iconHtml('ui-btc', className);
}

/** Coin + amount for price / balance chips. */
export function moneyHtml(amount: number | string, className = 'money-ico'): string {
    return `${moneyIconHtml(className)}${amount}`;
}

/** Apply atlas background to an existing element (keeps its classes/size). */
export function applyIcon(el: HTMLElement, id: string, fallbackId = 'ui-unknown'): void {
    el.classList.add('m-icon');
    el.replaceChildren();
    const key = hasIcon(id) ? frameKey(id) : frameKey(fallbackId);
    const f = atlas.frames[key];
    if (!f) return;
    const { x, y, w, h } = f.frame;
    const posX = sheetW === w ? 0 : (x / (sheetW - w)) * 100;
    const posY = sheetH === h ? 0 : (y / (sheetH - h)) * 100;
    el.style.backgroundImage = atlasPaint();
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundSize = `${(sheetW / w) * 100}% ${(sheetH / h) * 100}%`;
    el.style.backgroundPosition = `${posX}% ${posY}%`;
}

export function iconFrame(id: string): AtlasFrame['frame'] | null {
    const f = atlas.frames[frameKey(id)] ?? atlas.frames[frameKey('ui-unknown')];
    return f?.frame ?? null;
}
