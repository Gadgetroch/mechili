/**
 * "Auto cut": a first cut of a battle, from what a Multi preview measured while it was taken
 * (Game.drawFilmViews): how hard it is fought at each moment, and what each camera sees of it.
 *
 * It cuts the part it is given, all of it. It is a strategy game: it opens on the whole field, from its
 * left corner, its right one and above, and ends on the whole field, and in between the overview and the nearer cameras take turns, changing every 2–4 seconds, never in
 * the middle of a big moment. When the Komtur's spiders climb walls or towers, that is in it. The result
 * is plain cuts and markers, free to be changed.
 */
import type { AreaTrack, FilmCut, FilmFormat, FilmRange, ShortArea } from './replayFilm';

/** a Multi preview's measurements, one entry per frame of it */
export interface FilmSense {
    /** the harm done in this frame: blows and deaths, bigger units more */
    gain: number[];
    /** per camera: the fighting in its picture (nearer counts more), and where in it, 0…1 from the top left */
    views: {
        heat: number[];
        x: number[];
        y: number[];
        /** the biggest unit in the picture: its height as a share of the picture's */
        biggest: number[];
        /** spiders climbing in its picture (the Komtur's cameras) */
        climb: number[];
    }[];
}

export const newSense = (): FilmSense => ({ gain: [], views: [] });

type Size = 'medium' | 'far';
/** the preview's cameras (replayFilm.ts CAMERA_NAMES); "As left" may show anything and is left out, "Own side" looks
 *  over the castle's back, and the corners with the whole field are the opening's */
const CAMERAS: Record<Size, readonly number[]> = { medium: [4, 5, 6, 7, 8, 12, 13], far: [1, 2, 3] };
/** the Komtur's */
const CAMPS = [12, 13];
/** the opening, quick: the left corner, the right one, then from above (seconds each); in a short cut at most this share of it */
const OPENING = [{ cam: 10, seconds: 2 }, { cam: 11, seconds: 2 }, { cam: 3, seconds: 3 }] as const;
const OPENING_SHARE = 0.4;
const sizeOf = (cam: number): Size => (CAMERAS.medium.includes(cam) ? 'medium' : 'far');
/** which side of the armies a camera stands on: a cut across swaps left and right (none: no matter) */
const SIDE: readonly (number | undefined)[] = [1, 2, 3, 1, 1, 1, 1, -1, -1, undefined, 1, 1];
/** a view with less fighting in it than this shows nothing worth a cut */
const MIN_HEAT = 0.2;
/** a unit this big in the picture (share of its height) is in the way, and one twice that is all there is to see */
const TOO_BIG = 0.28;
/** a cut comes this long before a blow (seconds) */
const LEAD = 0.4;
/** the biggest moment: on it this long before and after */
const BIG = { before: 0.9, after: 2.8 };
/** the frame's move over a stretch, at most (share of the picture per second) */
const PAN_PER_SECOND = 0.07;
const SHORTEST = 1.4;
/** spiders climbing: on them this long, one such stretch per so many seconds of film (one at least), this far apart */
const CLIMB = { seconds: 3.8, every: 30, apart: 12, min: 0.8 };

interface Stretch {
    from: number;
    to: number;
    size: Size;
    big?: boolean;
    /** a climb: on this camera */
    climb?: number;
    /** one of the opening's looks: on this camera */
    opening?: number;
}

/**
 * `step`: seconds between two frames of the preview. The range: the part to cut.
 * `fit`: a frame kept inside the picture in a format. Null: there was no fight to cut.
 */
export function autoCut(
    sense: FilmSense,
    step: number,
    { from, to }: FilmRange,
    fit: (area: ShortArea, format: FilmFormat) => ShortArea,
    random: () => number,
): FilmCut[] | null {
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

    const total = to - from;

    // ---- the stretches: the field, the climbs, the biggest moment, the field again, the rest filled in between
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
    const whole = total >= 10;
    const pace = Math.min(1, (total * OPENING_SHARE) / OPENING.reduce((sum, o) => sum + o.seconds, 0));
    const looks: Stretch[] = [];
    for (const o of whole ? OPENING : []) {
        const a = looks[looks.length - 1]?.to ?? from;
        looks.push({ from: a, to: a + o.seconds * pace, size: 'far', opening: o.cam });
    }
    const open = looks[looks.length - 1]?.to ?? from;
    const end = whole ? to - between(2.6, 3.4) : to;
    /** the moments that must be in it, none over another */
    const fixed: Stretch[] = [];
    const free = (a: number, b: number, apart = 0) => fixed.every((s) => b + apart <= s.from || a - apart >= s.to);
    const climbFor = Math.min(CLIMB.seconds, end - open);
    for (let left = 1 + Math.floor(total / CLIMB.every); left > 0; left--) {
        let best: Stretch | null = null;
        let most = CLIMB.min;
        for (const cam of CAMPS) {
            const climb = sense.views[cam]?.climb;
            for (let a = open; climb && a + climbFor <= end + 1e-6; a += step * 2) {
                const much = mean(climb, a, a + climbFor);
                if (much <= most || !free(a, a + climbFor, CLIMB.apart)) continue;
                most = much;
                best = { from: a, to: a + climbFor, size: 'medium', climb: cam };
            }
        }
        if (!best) break;
        fixed.push(best);
    }
    if (whole) {
        const big = peak(open + BIG.before, end - BIG.before);
        const a = big - BIG.before;
        const b = Math.min(end, big + BIG.after);
        if (free(a, b)) fixed.push({ from: a, to: b, size: 'medium', big: true });
    }
    fixed.sort((a, b) => a.from - b.from);
    const stretches: Stretch[] = [...looks];
    for (const s of [...fixed, whole ? { from: end, to, size: 'far' as const } : null]) {
        const last = stretches[stretches.length - 1];
        const a = last?.to ?? from;
        const b = s?.from ?? to;
        // a scrap too short to be a stretch of its own: its neighbour takes it
        if (b - a >= SHORTEST) stretches.push(...fill(a, b));
        else if (last) last.to = b;
        else if (s) s.from = a;
        if (s) stretches.push(s);
    }
    stretches.forEach((s, i) => {
        if (s.big || s.climb !== undefined || s.opening !== undefined || (whole && i === stretches.length - 1)) return;
        // the overview and nearer in turn, now and then twice nearer
        const last = stretches[i - 1]?.size ?? 'medium';
        const before = stretches[i - 2]?.size ?? 'far';
        s.size = last === 'far' || (before === 'far' && random() < 0.35) ? 'medium' : 'far';
    });

    // ---- the camera of each stretch
    const used: number[] = [];
    const pick = (s: Stretch, next: number | undefined): number => {
        const set = s.climb ?? s.opening;
        if (set !== undefined) return set;
        const heatOf = (cam: number) => (sense.views[cam] ? mean(sense.views[cam]!.heat, s.from, s.to) : 0);
        const last = used[used.length - 1];
        const score = (cam: number) => {
            const view = sense.views[cam];
            if (!view || cam === last) return -1;
            let v = (heatOf(cam) + 1e-3) * between(0.75, 1.25);
            if (used.slice(-3).includes(cam)) v *= 0.45;
            const side = SIDE[cam], was = last === undefined ? undefined : SIDE[last];
            if (side !== undefined && was !== undefined && side !== was && (sizeOf(last!) !== 'far' || sizeOf(cam) !== 'medium')) v *= 0.7;
            // someone's back in front of the lens
            const biggest = mean(view.biggest, s.from, s.to);
            if (biggest > TOO_BIG) v *= Math.max(0.02, 1 - (biggest - TOO_BIG) / TOO_BIG);
            return v;
        };
        const best = (cams: readonly number[]) => cams.map((cam) => ({ cam, v: score(cam) })).sort((a, b) => b.v - a.v)[0]!;
        for (const size of s.size === 'medium' ? (['medium', 'far'] as const) : (['far', 'medium'] as const)) {
            const cams = CAMERAS[size].filter((c) => c !== last && c !== next && (size === 'far' || heatOf(c) >= MIN_HEAT));
            if (cams.length > 0) return best(cams).cam;
        }
        return last === 3 ? 1 : 3;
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
        // upright, a far view is mostly ground and sky: nearer — but not the opening, that is there for the whole field
        const h = format === 'short' && sizeOf(cam) === 'far' && s.opening === undefined ? 0.72 : 1;
        // a climb is what its camera aims at, blows or not
        if (s.climb !== undefined) return { still: fit({ cx: 0.5, cy: 0.45, h: 1 }, format), keys: [] };
        const a = middle(cam, s.from + 0.3) ?? middle(cam, (s.from + s.to) / 2) ?? { cx: 0.5, cy: 0.5 };
        const b = middle(cam, s.to - 0.3) ?? a;
        const first = fit({ ...a, h }, format);
        const last = fit({ ...b, h: s.big ? h * 0.85 : h }, format);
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
        // not the camera the climb after it is on: that would be no cut
        const cam = pick(s, stretches[i + 1]?.climb);
        used.push(cam);
        const of = (format: FilmFormat) => track(s, cam, format);
        return { t: i === 0 ? 0 : snap(s.from), cam, areas: { film: of('film'), short: of('short'), '2k': of('2k') } };
    });
    return cuts.length > 0 ? cuts : null;
}
