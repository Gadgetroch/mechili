/**
 * What a replay's film tools remember in this browser, over reloads and for every replay alike:
 * how the preview was set (cuts, markers, part, format, mix), and the views kept on camera keys.
 */
import type { RigState } from '../engine/cameraRig';
import type { PreviewState } from './replayFilm';

/** a preview from every camera and one from a single camera: a cut's camera means something else in each */
export type PreviewKind = 'multi' | 'single';

const PREVIEW = (kind: PreviewKind) => `mechili-film-preview-v1-${kind}`;
const VIEWS = 'mechili-film-views-v1';

function read(key: string): unknown {
    try {
        return JSON.parse(localStorage.getItem(key) ?? 'null');
    } catch {
        return null;
    }
}

function write(key: string, json: string): void {
    try {
        localStorage.setItem(key, json);
    } catch {
        /* storage full or off: it is remembered until the preview closes, as before */
    }
}

export const savePreviewState = (kind: PreviewKind, json: string): void => write(PREVIEW(kind), json);

/**
 * The preview as it was last set, cut to a battle of `last` seconds (its last frame) and `cameras`
 * cameras: what lies after its end is left out. Null: nothing usable is stored.
 */
export function loadPreviewState(kind: PreviewKind, seconds: number, last: number, cameras: number): PreviewState | null {
    const state = read(PREVIEW(kind)) as PreviewState | null;
    try {
        if (!state) return null;
        const cuts = state.cuts.filter((c, i) => i === 0 || c.t < last);
        if (cuts.length === 0 || cuts[0]!.t !== 0 || cuts.some((c) => !(c.cam >= 0 && c.cam < cameras))) return null;
        for (const cut of cuts) {
            for (const format of ['film', 'short', '2k'] as const) {
                const track = cut.areas[format];
                const keys = track.keys.filter((k) => k.t <= last);
                // every marker of it lies after the end: the frame stands where the first one had it
                if (keys.length === 0 && track.keys[0]) track.still = { cx: track.keys[0].cx, cy: track.keys[0].cy, h: track.keys[0].h };
                track.keys = keys;
                if (![track.still.cx, track.still.cy, track.still.h].every(Number.isFinite)) return null;
            }
        }
        // a part that hardly fits this battle: all of it
        const to = Math.min(state.range.to, seconds);
        const range = state.range.from >= 0 && to - state.range.from >= 0.5 ? { from: state.range.from, to } : { from: 0, to: seconds };
        const format = state.format === 'short' || state.format === '2k' ? state.format : 'film';
        return { range, format, cuts, mix: { sfx: !!state.mix.sfx, music: !!state.mix.music } };
    } catch {
        return null; // stored by another version
    }
}

/** the views kept on camera keys (seen from the watched side, see Game.replayCameraPose) */
export function loadKeptViews(): Map<number, RigState> {
    const list = read(VIEWS);
    const out = new Map<number, RigState>();
    if (!Array.isArray(list)) return out;
    for (const [key, v] of list as [number, RigState][]) {
        if (v && [key, v.x, v.z, v.zoom, v.heading, v.pitch].every(Number.isFinite)) out.set(key, v);
    }
    return out;
}

export const saveKeptViews = (views: ReadonlyMap<number, RigState>): void => write(VIEWS, JSON.stringify([...views]));
