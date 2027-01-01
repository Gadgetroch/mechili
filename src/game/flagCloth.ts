import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RGBAFormat, SRGBColorSpace } from 'three';
import { shadeCss } from './colors';

/**
 * The cloth of the flags on the buildings (strongholdFlags.ts), painted once per side and picture:
 * the menu's castle banner (menu/castleBanner.ts) as an old flag. Faded dye, stains, coarse weave,
 * frayed hems, stitching, a torn swallowtail, and the player's picture sewn on in brass thread.
 */
const W = 768;
const H = 384;
/** the pattern below is drawn for a cloth 1024 long */
const UNIT = W / 1024;
/** the swallowtail's notch, as a share of the length */
const NOTCH = 0.13;
/** the picture sewn on: its left edge and size, as shares of the height */
const PATCH = { left: 0.24, size: 0.62 };
/** a banner hangs down from its rod: the same cloth on end, × this wider for its length than a flag; the picture turned upright */
export const BANNER_WIDER = 1.45;

/** smooth noise 0..1, the same on every machine */
function noise(x: number, y: number, seed: number): number {
    const hash = (a: number, b: number): number => {
        let h = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(seed, 2246822519);
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    };
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = x - ix, fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const top = hash(ix, iy) + (hash(ix + 1, iy) - hash(ix, iy)) * sx;
    const low = hash(ix, iy + 1) + (hash(ix + 1, iy + 1) - hash(ix, iy + 1)) * sx;
    return top + (low - top) * sy;
}

const smooth = (from: number, to: number, v: number): number => {
    const t = Math.min(1, Math.max(0, (v - from) / (to - from)));
    return t * t * (3 - 2 * t);
};

/** holes worn through near the free end: x, y, radius (shares of the height; x from the pole) */
const HOLES = [[1.5, 0.24, 0.022], [1.62, 0.69, 0.03], [1.22, 0.86, 0.016]] as const;

type Wear = {
    /** what is left of the cloth: 0 torn off, 1 there */
    there: Float32Array;
    /** bleached by the sun, 0..1 */
    sun: Float32Array;
    /** brown from damp and rust, 0..1 */
    earth: Float32Array;
    /** weave, stains and grime: × the colour */
    dark: Float32Array;
};

/** how the cloth has worn: the same for all flags, worked out once */
let wear: Wear | null = null;
/** works the wear out ahead of time: about a tenth of a second */
export function prepareFlagCloth(): void {
    wornCloth();
}

function wornCloth(): Wear {
    if (wear) return wear;
    const layer = (): Float32Array => new Float32Array(W * H);
    const { there, sun, earth, dark } = (wear = { there: layer(), sun: layer(), earth: layer(), dark: layer() });
    for (let row = 0; row < H; row++) {
        const v = row / H, y = row / UNIT;
        // single threads hang out of the free end
        const thread = noise(0, y / 2.2, 3) * 0.022 + noise(0, y / 17, 4) * 0.035;
        const tail = 1 - NOTCH * (1 - Math.abs(v - 0.5) * 2) - thread;
        for (let col = 0; col < W; col++) {
            const u = col / W, at = row * W + col, x = col / UNIT;
            const hem = (noise(x / 5, 0, v < 0.5 ? 5 : 6) * 0.018 + smooth(0.62, 0.9, noise(x / 46, 0, v < 0.5 ? 7 : 8)) * 0.05) * (0.35 + 0.65 * u);
            let left = Math.min((Math.min(v, 1 - v) - hem) * H, (tail - u) * W);
            for (const [hx, hy, r] of HOLES) {
                const d = Math.hypot(((col / H) - hx) * 0.7, v - hy);
                if (d < r * 1.5) left = Math.min(left, (d - r * (0.7 + 0.7 * noise(x / 6, y / 6, 9))) * H);
            }
            there[at] = Math.min(1, Math.max(0, left / 2 + 0.5));

            const wx = x + 46 * noise(x / 60, y / 60, 14), wy = y + 46 * noise(x / 60, y / 60, 15);
            const cloud = noise(wx / 120, wy / 85, 1) * 0.5 + noise(wx / 38, wy / 34, 2) * 0.3 + noise(x / 11, y / 11, 16) * 0.2;
            // more toward the free end
            sun[at] = (0.06 + 0.2 * u) * smooth(0.4, 0.8, cloud);
            const stain = 0.34 * smooth(0.52, 0.8, noise(wx / 70 + 40, wy / 90, 11) * 0.6 + noise(wx / 21, wy / 27, 17) * 0.4);
            // rust has run out of the two rings at the pole
            const ring = Math.max(1 - Math.abs(v - 0.1 - u * 0.12) / 0.09, 1 - Math.abs(v - 0.88 - u * 0.1) / 0.08, 0);
            earth[at] = Math.max(0.75 * ring * smooth(0.26, 0, u) * (0.5 + 0.5 * noise(x / 30, y / 4, 18)), stain * 0.55);
            const grime = 0.32 * smooth(0.8, 1, Math.abs(v - 0.5) * 2 + (cloud - 0.5) * 0.3);
            const weave = 1 + ((col >> 1) & 1 ? 0.045 : -0.045) + ((row >> 1) & 1 ? 0.045 : -0.045) + (noise(x / 1.6, y / 9, 12) - 0.5) * 0.16 + (noise(x / 9, y / 1.6, 13) - 0.5) * 0.16;
            dark[at] = 0.84 * weave * (1 - stain * 0.75) * (1 - grime);
        }
    }
    return wear;
}

function paintPicture(g: CanvasRenderingContext2D, picture: HTMLImageElement | null, banner: boolean): void {
    const size = PATCH.size * H;
    let x = PATCH.left * H;
    let y = (H - size) / 2;
    g.save();
    if (banner) {
        // its up is toward the rod, and it stays square on the wider cloth
        g.translate(x + (size * BANNER_WIDER) / 2, H / 2);
        g.scale(BANNER_WIDER, 1);
        g.rotate(-Math.PI / 2);
        x = y = -size / 2;
    }
    g.save();
    g.shadowColor = 'rgba(0, 0, 0, 0.6)';
    g.shadowBlur = 14 * UNIT;
    g.shadowOffsetY = 4 * UNIT;
    g.fillStyle = picture ? '#1d150d' : 'rgba(20, 13, 8, 0.62)';
    g.fillRect(x, y, size, size);
    g.restore();
    if (picture) {
        const scale = Math.max(size / picture.width, size / picture.height);
        const w = picture.width * scale, h = picture.height * scale;
        g.save();
        g.beginPath();
        g.rect(x, y, size, size);
        g.clip();
        g.imageSmoothingQuality = 'high';
        g.drawImage(picture, x + (size - w) / 2, y + (size - h) / 2, w, h);
        g.restore();
    } else {
        // no picture: a plain brass device, as in the menu
        const cx = x + size / 2, cy = y + size / 2;
        g.fillStyle = '#c9a05a';
        g.beginPath();
        g.arc(cx, cy, size * 0.17, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = '#c9a05a';
        g.lineWidth = size * 0.045;
        g.beginPath();
        g.arc(cx, cy, size * 0.3, 0, Math.PI * 2);
        g.stroke();
    }
    // the rim: brass thread, stitch by stitch
    g.lineWidth = 15 * UNIT;
    g.strokeStyle = '#6d5229';
    g.strokeRect(x, y, size, size);
    g.lineWidth = 11 * UNIT;
    g.strokeStyle = '#c39a55';
    g.setLineDash([5 * UNIT, 2.5 * UNIT]);
    g.strokeRect(x, y, size, size);
    g.setLineDash([]);
    g.restore();
}

function paint(data: Uint8Array, hex: number, picture: HTMLImageElement | null, banner: boolean): void {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext('2d', { willReadFrequently: true })!;
    g.fillStyle = shadeCss(hex, -0.16);
    g.fillRect(0, 0, W, H);
    // a dark band by the pole and one across the free end, dyed in
    g.fillStyle = 'rgba(18, 12, 8, 0.5)';
    g.fillRect(0, 0, H * 0.1, H);
    g.fillRect(W * 0.735, 0, H * 0.075, H);
    g.fillRect(W * 0.79, 0, H * 0.02, H);
    // the hems, and their stitching
    g.fillStyle = 'rgba(18, 12, 8, 0.26)';
    g.fillRect(0, 0, W, H * 0.075);
    g.fillRect(0, H * 0.925, W, H * 0.075);
    g.strokeStyle = 'rgba(232, 212, 170, 0.6)';
    g.lineWidth = 2.5 * UNIT;
    g.setLineDash([11 * UNIT, 8 * UNIT]);
    for (const y of [H * 0.082, H * 0.918]) {
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(W, y);
        g.stroke();
    }
    g.setLineDash([]);
    // mended once, with another piece of the same cloth
    g.save();
    g.translate(W * 0.63, H * 0.7);
    g.rotate(-0.13);
    g.scale(UNIT, UNIT);
    g.fillStyle = 'rgba(22, 15, 9, 0.3)';
    g.fillRect(-46, -38, 92, 76);
    g.strokeStyle = 'rgba(226, 204, 160, 0.75)';
    g.lineWidth = 3;
    g.setLineDash([9, 7]);
    g.strokeRect(-41, -33, 82, 66);
    g.restore();
    paintPicture(g, picture, banner);

    const from = g.getImageData(0, 0, W, H).data;
    const { there, sun, earth, dark } = wornCloth();
    const patch = { x0: PATCH.left * H - 8 * UNIT, x1: (PATCH.left + PATCH.size * (banner ? BANNER_WIDER : 1)) * H + 8 * UNIT, y0: ((1 - PATCH.size) / 2) * H - 8 * UNIT, y1: ((1 + PATCH.size) / 2) * H + 8 * UNIT };
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const at = y * W + x, i = at * 4;
            // the picture has worn less than the cloth it is sewn on
            const sewn = x > patch.x0 && x < patch.x1 && y > patch.y0 && y < patch.y1;
            const worn = sewn ? 0.35 : 1;
            const fade = sewn ? 0.14 : 0.36;
            const bleach = sun[at]! * worn, brown = earth[at]! * worn, shade = sewn ? 0.3 + 0.7 * dark[at]! : dark[at]!;
            const r = from[i]!, gr = from[i + 1]!, b = from[i + 2]!;
            const grey = r * 0.3 + gr * 0.59 + b * 0.11;
            const old = (v: number, to: number, light: number, soil: number): number => {
                const c = v + (to - v) * fade + (light - v) * bleach;
                return Math.min(255, (c + (soil - c) * brown) * shade);
            };
            data[i] = old(r, grey * 1.1, 196, 104);
            data[i + 1] = old(gr, grey * 0.96, 178, 62);
            data[i + 2] = old(b, grey * 0.76, 142, 34);
            data[i + 3] = there[at]! * 255;
        }
    }
}

/** `picture`: a data URL, or '' for none; it is drawn in as soon as it is decoded */
export function makeFlagTexture(hex: number, picture: string, banner = false): DataTexture {
    const data = new Uint8Array(W * H * 4);
    const texture = new DataTexture(data, W, H, RGBAFormat);
    texture.colorSpace = SRGBColorSpace;
    texture.magFilter = LinearFilter;
    texture.minFilter = LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 8;
    paint(data, hex, null, banner);
    texture.needsUpdate = true;
    if (picture) {
        const image = new Image();
        image.onload = () => {
            paint(data, hex, image, banner);
            texture.needsUpdate = true;
        };
        image.src = picture;
    }
    return texture;
}
