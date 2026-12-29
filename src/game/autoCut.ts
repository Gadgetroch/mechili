/**
 * "Auto cut": a first cut of a battle for a Short, from what a Multi preview measured while it was taken
 * (Game.drawFilmViews): how hard it is fought at each moment, and what each camera sees of it.
 *
 * It picks the strongest part (or keeps the one set), opens close on the first blow, changes the camera
 * every 2–4 seconds — near and far in turn, never in the middle of a big moment —, zooms slowly into the
 * biggest one and ends on the whole field. The result is plain cuts and markers, free to be changed.
 */
import type { AreaTrack, FilmCut, FilmFormat, FilmRange, ShortArea } from './replayFilm';

/** a Multi preview's measurements, one entry per frame of it */
export interface FilmSense {
    /** the harm done in this frame: blows and deaths, bigger units more */
    gain: number[];
    /** per camera: the fighting in its picture (nearer counts more), and where in it, 0…1 from the top left */
    views: { heat: number[]; x: number[]; y: number[] }[];
}

export const newSense = (): FilmSense => ({ gain: [], views: [] });

/** a Short of about 20 seconds with its end card */
const LENGTH = 17;
type Size = 'close' | 'medium' | 'far';
/** the preview's cameras (replayFilm.ts CAMERA_NAMES); "As left" may show anything and is left out */
const CAMERAS: Record<Size, readonly number[]> = { close: [5, 6, 7, 8], medium: [4], far: [0, 1, 2, 3] };
const sizeOf = (cam: number): Size => (cam === 4 ? 'medium' : cam > 4 ? 'close' : 'far');
/** which side of the armies a camera stands on: a cut across swaps left and right */
const SIDE = [1, 2, 3, 1, 1, 1, 1, -1, -1];
/** a view with less fighting in it than this shows nothing worth a cut */
const MIN_HEAT = 0.3;
/** a cut comes this long before a blow (seconds) */
const LEAD = 0.4;
/** the biggest moment: on it this long before and after */
const BIG = { before: 0.9, after: 2.8 };
/** the frame's move over a stretch, at most (share of the picture per second) */
const PAN_PER_SECOND = 0.07;
const SHORTEST = 1.4;

interface Stretch {
    from: number;
    to: number;
    size: Size;
    big?: boolean;
}

/**
 * `step`: seconds between two frames of the preview. `part`: the stretch the viewer picked, null: the best one.
 * `fit`: a frame kept inside the picture in a format. Null: there was no fight to cut.
 */
export function autoCut(
    sense: FilmSense,
    step: number,
    seconds: number,
    part: FilmRange | null,
    fit: (area: ShortArea, format: FilmFormat) => ShortArea,
    random: () => number,
): { range: FilmRange; cuts: FilmCut[] } | null {
    const n = sense.gain.length;
    const snap = (t: number) => Math.round(Math.round(t / step) * step * 1000) / 1000;
    const between = (a: number, b: number) => a + (b - a) * random();
    const at = (t: number) => Math.max(0, Math.min(n - 1, Math.round(t / step)));
    const mean = (list: readonly number[], a: number, b: number) => {
        let sum = 0;
        const i0 = at(a), i1 = Math.max(i0, at(b));
        for (let i = i0; i <= i1; i++) sum += list[i]!;
        return sum / (i1 - i0 + 1);
    };
    if (n < 2 || !sense.gain.some((g) => g > 0)) return null;
    /** how hard it is fought round a moment */
    const force = sense.gain.map((_, i) => mean(sense.gain, i * step - 0.3, i * step + 0.3));
    const peak = (a: number, b: number) => {
        let best = at(a);
        for (let i = best; i <= at(b); i++) if (force[i]! > force[best]!) best = i;
        return best * step;
    };

    // ---- the part: the most fighting, opening on a blow
    let range = part;
    if (!range) {
        const length = Math.min(LENGTH, seconds);
        const starts: { from: number; score: number }[] = [];
        for (let from = 0; from <= seconds - length + 1e-6; from += step * 2) {
            starts.push({ from, score: mean(sense.gain, from, from + length) + 0.35 * mean(sense.gain, from + LEAD, from + LEAD + 0.8) });
        }
        const best = Math.max(...starts.map((s) => s.score));
        // another press may open elsewhere, nearly as good
        const good = starts.filter((s) => s.score > best * 0.93);
        const from = snap(good[Math.floor(random() * good.length)]!.from);
        range = { from, to: snap(Math.min(seconds, from + length)) };
    }
    const { from, to } = range;
    const total = to - from;

    // ---- the stretches: opening, the biggest moment, the end on the whole field, the rest filled in between
    /** `a`…`b` in stretches of 2–4 seconds, shorter where it is fought harder */
    const fill = (a: number, b: number): Stretch[] => {
        if (b - a < step) return [];
        const busy = mean(sense.gain, a, b) / Math.max(1e-6, mean(sense.gain, from, to));
        const target = Math.max(2, Math.min(4, between(2.6, 3.3) / Math.max(0.6, Math.sqrt(busy))));
        const count = Math.max(1, Math.min(Math.floor((b - a) / SHORTEST), Math.max(Math.round((b - a) / target), Math.ceil((b - a) / 3.8))));
        const cuts = [a];
        for (let i = 1; i < count; i++) {
            const even = a + ((b - a) * i) / count;
            // just before the hardest blow near the even spot
            const t = peak(even - 0.5, even + 0.9) - LEAD;
            cuts.push(Math.max(cuts[i - 1]! + SHORTEST, Math.min(b - SHORTEST * (count - i), t)));
        }
        return cuts.map((t, i) => ({ from: t, to: cuts[i + 1] ?? b, size: 'far' }));
    };
    const stretches: Stretch[] = [];
    if (total < 7) stretches.push(...fill(from, to));
    else {
        let open = from + between(1.6, 2.3);
        let end = to - between(2.6, 3.4);
        const big = peak(open + BIG.before, end - BIG.before);
        const a = big - BIG.before;
        let b = Math.min(end, big + BIG.after);
        // no scrap left over that is too short to be a stretch of its own: its neighbours take it
        if (a - open < SHORTEST) open = a;
        if (end - b < SHORTEST / 2) b = end;
        else if (end - b < SHORTEST) end = b;
        stretches.push({ from, to: open, size: 'close' }, ...fill(open, a), { from: a, to: b, size: 'close', big: true }, ...fill(b, end), { from: end, to, size: 'far' });
    }
    stretches.forEach((s, i) => {
        if (s.big || i === 0 || (i === stretches.length - 1 && total >= 7)) return;
        // near and far in turn
        const last = stretches[i - 1]!.size;
        const next = stretches[i + 1]?.big ? 'close' : null;
        s.size = last === 'close' ? (random() < 0.4 ? 'medium' : 'far') : next === 'close' ? (last === 'far' ? 'medium' : 'far') : 'close';
    });
    if (total < 7 && stretches[0]) stretches[0].size = 'close';

    // ---- the camera of each stretch
    const used: number[] = [];
    const pick = (s: Stretch): number => {
        const score = (cam: number) => {
            const heat = sense.views[cam] ? mean(sense.views[cam]!.heat, s.from, s.to) : 0;
            const last = used[used.length - 1];
            if (cam === last) return -1;
            let v = heat * between(0.75, 1.25);
            if (used.slice(-3).includes(cam)) v *= 0.45;
            if (last !== undefined && SIDE[cam] !== SIDE[last] && (sizeOf(last) !== 'far' || sizeOf(cam) !== 'close')) v *= 0.7;
            return v;
        };
        const best = (cams: readonly number[]) => cams.map((cam) => ({ cam, v: score(cam), heat: sense.views[cam] ? mean(sense.views[cam]!.heat, s.from, s.to) : 0 })).sort((a, b) => b.v - a.v)[0]!;
        const order: Size[] = s.size === 'close' ? ['close', 'medium', 'far'] : s.size === 'medium' ? ['medium', 'far', 'close'] : ['far', 'medium', 'close'];
        for (const size of order) {
            const { cam, v, heat } = best(CAMERAS[size]);
            if (v >= 0 && (size === 'far' || heat >= MIN_HEAT)) return cam;
        }
        return used[used.length - 1] === 3 ? 0 : 3;
    };

    // ---- the frames: on the fighting, slowly along with it, and into the biggest moment
    const middle = (cam: number, t: number): { cx: number; cy: number } | null => {
        const view = sense.views[cam];
        if (!view) return null;
        let heat = 0, x = 0, y = 0;
        for (let i = at(t - 0.8); i <= at(t + 0.8); i++) {
            const h = view.heat[i]!;
            heat += h;
            x += view.x[i]! * h;
            y += view.y[i]! * h;
        }
        return heat > 1e-3 ? { cx: x / heat, cy: y / heat } : null;
    };
    const track = (s: Stretch, cam: number, format: FilmFormat): AreaTrack => {
        // upright, a far view is mostly ground and sky: nearer
        const h = format === 'short' && sizeOf(cam) === 'far' ? 0.72 : 1;
        const a = middle(cam, s.from + 0.3) ?? middle(cam, (s.from + s.to) / 2) ?? { cx: 0.5, cy: 0.5 };
        const b = middle(cam, s.to - 0.3) ?? a;
        const first = fit({ ...a, h }, format);
        const last = fit({ ...b, h: s.big ? h * 0.7 : h }, format);
        const far = PAN_PER_SECOND * (s.to - s.from);
        const dx = last.cx - first.cx, dy = last.cy - first.cy;
        const slow = Math.min(1, far / Math.max(1e-6, Math.hypot(dx, dy)));
        const end = fit({ cx: first.cx + dx * slow, cy: first.cy + dy * slow, h: last.h }, format);
        if (!s.big && Math.hypot(end.cx - first.cx, end.cy - first.cy) < 0.04) {
            return { still: fit({ cx: (first.cx + end.cx) / 2, cy: (first.cy + end.cy) / 2, h }, format), keys: [] };
        }
        return { still: first, keys: [{ t: snap(s.from), ...first }, { t: snap(s.to - step), ...end }] };
    };
    const cuts = stretches.map((s, i): FilmCut => {
        const cam = pick(s);
        used.push(cam);
        return { t: i === 0 ? 0 : snap(s.from), cam, areas: { film: track(s, cam, 'film'), short: track(s, cam, 'short'), '2k': track(s, cam, '2k') } };
    });
    return cuts.length > 0 ? { range, cuts } : null;
}
