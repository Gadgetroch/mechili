/**
 * The end of every replay film: the last frame fades into the Melodan
 * picture with the logo and a line to wishlist it. Fixed here on purpose,
 * nothing to set in the preview. All sizes are shares of the frame, so it
 * fits the wide film, 2K and an upright Short alike.
 */
import { assetUrl } from './assets';

const TEXT = ['Wishlist now', 'on Steam'];
/** how long it is on, its fade included (seconds) */
export const END_CARD_SECONDS = 3;
const FADE_SECONDS = 0.5;
/** the logo's letters and arms in its file, without the empty border */
const LOGO = { x: 99, y: 129, w: 1315, h: 431 };
/** which part of the picture an upright frame keeps, 0 left … 1 right: the castle */
const FOCUS_X = 0.72;
const FONT = 'Marcellus';

async function image(path: string): Promise<HTMLImageElement> {
    const img = new Image();
    img.src = assetUrl(path);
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
    const [back, logo] = await Promise.all([image('ui/menu-bg.webp'), image('ui/logo.webp'), document.fonts.load(`40px ${FONT}`, TEXT.join(' '))]);
    const layer = () => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        return { canvas, g: canvas.getContext('2d', { alpha: false })! };
    };
    const card = layer();
    {
        const { g } = card;
        g.imageSmoothingQuality = 'high';
        const scale = Math.max(width / back.width, height / back.height);
        const w = back.width * scale, h = back.height * scale;
        g.drawImage(back, Math.min(0, Math.max(width - w, width / 2 - w * (w > width * 1.5 ? FOCUS_X : 0.5))), (height - h) / 2, w, h);
        g.fillStyle = 'rgba(8, 6, 4, 0.5)';
        g.fillRect(0, 0, width, height);
        const logoW = Math.min(width * 0.84, height * 1.05);
        const logoH = (logoW * LOGO.h) / LOGO.w;
        const size = logoW * 0.1;
        const line = size * 1.25;
        const top = (height - logoH - size * 0.9 - line * TEXT.length) / 2;
        g.drawImage(logo, LOGO.x, LOGO.y, LOGO.w, LOGO.h, (width - logoW) / 2, top, logoW, logoH);
        g.font = `${size}px ${FONT}, serif`;
        g.textAlign = 'center';
        g.textBaseline = 'top';
        g.fillStyle = '#f6e3b0';
        g.shadowColor = 'rgba(0, 0, 0, 0.8)';
        g.shadowBlur = size * 0.25;
        TEXT.forEach((text, i) => g.fillText(text, width / 2, top + logoH + size * 0.9 + i * line));
    }
    const last = layer();
    const out = layer();
    return {
        canvas: out.canvas,
        from: (picture) => last.g.drawImage(picture, 0, 0, width, height),
        draw: (t) => {
            const u = Math.min(1, t / FADE_SECONDS);
            out.g.globalAlpha = 1;
            out.g.drawImage(last.canvas, 0, 0);
            out.g.globalAlpha = u * u * (3 - 2 * u);
            out.g.drawImage(card.canvas, 0, 0);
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
