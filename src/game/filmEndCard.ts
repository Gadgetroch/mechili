/**
 * The end of every replay film: the battle fades into the Melodan
 * picture with the logo, a pulsing line to wishlist it and Steam's logo. Fixed here on purpose,
 * nothing to set in the preview. All sizes are shares of the frame, so it
 * fits the wide film, 2K and an upright Short alike.
 */
import { assetUrl } from './assets';

const TEXT = 'WISHLIST NOW';
/** how long it is on, its fade included (seconds) */
export const END_CARD_SECONDS = 3;
export const END_FADE_SECONDS = 0.6;
/** a moment after the picture the logo slides in from above and Steam from below (share of the height), the line appears where it is */
const FRONT_AFTER = 0.25;
const FRONT_SECONDS = 0.5;
const FRONT_SLIDE = 0.07;
/** the line grows by this much and back, once in PULSE_SECONDS */
const PULSE = 0.07;
const PULSE_SECONDS = 1;
/** the logo's letters and arms in its file, without the empty border */
const LOGO = { x: 99, y: 129, w: 1315, h: 431 };
/** which part of the picture an upright frame keeps, 0 left … 1 right: the castle */
const FOCUS_X = 0.72;
const FONT = 'Marcellus';

async function image(url: string): Promise<HTMLImageElement> {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
}

export interface EndCard {
    canvas: HTMLCanvasElement;
    /** keeps the film's last picture, to fade from; in the task it was drawn in */
    from(last: HTMLCanvasElement): void;
    /** the card `t` seconds in */
    draw(t: number): void;
}

/** loads the pictures and the font first: a film that lacks them fails before it is rendered */
export async function makeEndCard(width: number, height: number): Promise<EndCard> {
    const [back, logo, steam] = await Promise.all([
        image(assetUrl('ui/menu-bg.webp')),
        image(assetUrl('ui/logo.webp')),
        image(assetUrl('marketing/steam-logo-large.webp')),
        document.fonts.load(`40px ${FONT}`, TEXT),
    ]);
    const layer = () => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        return { canvas, g: canvas.getContext('2d', { alpha: false })! };
    };
    // from top to bottom: the logo, the line, Steam — the line the widest
    const textW = Math.min(width * 0.8, height * 0.95);
    const logoW = textW * 0.72, logoH = (logoW * LOGO.h) / LOGO.w;
    const steamW = textW * 0.42, steamH = (steamW * steam.height) / steam.width;
    const card = layer();
    card.g.font = `100px ${FONT}, serif`;
    const size = (100 * textW) / card.g.measureText(TEXT).width;
    // the logo at the top, Steam at the bottom; upright further in: YouTube's app lays its bar over a
    // Short's top (to 0.12) and the channel, title and buttons over its bottom (from 0.75, a long title from 0.7);
    // wide, a player's controls come up over the lowest part
    const upright = height > width;
    const logoY = height * (upright ? 0.15 : 0.08);
    const steamY = height * (upright ? 0.64 : 0.8) - steamH;
    const textY = (logoY + logoH + steamY) / 2;
    {
        const { g } = card;
        g.imageSmoothingQuality = 'high';
        const scale = Math.max(width / back.width, height / back.height);
        const w = back.width * scale, h = back.height * scale;
        g.drawImage(back, Math.min(0, Math.max(width - w, width / 2 - w * (w > width * 1.5 ? FOCUS_X : 0.5))), (height - h) / 2, w, h);
        g.fillStyle = 'rgba(8, 6, 4, 0.5)';
        g.fillRect(0, 0, width, height);
    }
    const last = layer();
    const out = layer();
    return {
        canvas: out.canvas,
        from: (picture) => last.g.drawImage(picture, 0, 0, width, height),
        draw: (t) => {
            const ease = (u: number) => {
                const c = Math.max(0, Math.min(1, u));
                return c * c * (3 - 2 * c);
            };
            out.g.globalAlpha = 1;
            out.g.drawImage(last.canvas, 0, 0);
            out.g.globalAlpha = ease(t / END_FADE_SECONDS);
            out.g.drawImage(card.canvas, 0, 0);
            const { g } = out;
            const shown = ease((t - FRONT_AFTER) / FRONT_SECONDS);
            const slide = FRONT_SLIDE * height * (1 - shown);
            const beat = 0.5 - 0.5 * Math.cos((t / PULSE_SECONDS) * Math.PI * 2);
            g.globalAlpha = shown;
            g.imageSmoothingQuality = 'high';
            g.drawImage(logo, LOGO.x, LOGO.y, LOGO.w, LOGO.h, (width - logoW) / 2, logoY - slide, logoW, logoH);
            g.drawImage(steam, (width - steamW) / 2, steamY + slide, steamW, steamH);
            g.save();
            g.translate(width / 2, textY);
            g.scale(1 + PULSE * beat, 1 + PULSE * beat);
            g.font = `${size}px ${FONT}, serif`;
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillStyle = '#ffffff';
            g.shadowColor = `rgba(255, 255, 255, ${0.15 + 0.5 * beat})`;
            g.shadowBlur = size * 0.45;
            g.fillText(TEXT, 0, 0);
            g.restore();
        },
    };
}

/** the sound under the card runs out: from full at its start to silence at the film's end */
export function fadeOutUnderCard(sound: AudioBuffer): void {
    const from = Math.max(0, Math.round((sound.duration - END_CARD_SECONDS) * sound.sampleRate));
    const n = sound.length - from;
    for (let ch = 0; ch < sound.numberOfChannels; ch++) {
        const data = sound.getChannelData(ch);
        for (let i = 0; i < n; i++) data[from + i]! *= (1 - i / n) ** 2;
    }
}
