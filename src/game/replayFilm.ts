/**
 * Filming a replay's battle into an .mp4 — a special tool for the developer,
 * kept apart from the game: nothing here runs unless "Film Round N" is
 * clicked in a replay (and this module is only loaded then).
 *
 * Not a screen recording: the game is driven by hand, one fixed step per
 * video frame (Game.beginFilm / filmFrame), and each drawn frame goes to the
 * encoder (WebCodecs H.264 through mediabunny). However long a frame takes to
 * draw, the video plays back smooth. The camera is wherever the viewer left
 * it. Only the 3D world is filmed: the HUD is HTML on top and not part of the
 * canvas; no sound. Saved to the downloads.
 *
 * Two kinds ({@link FILM_SPECS}): the film (4K, 60 fps, Ultra graphics) and a
 * quick preview (320p, 10 fps, Minimal graphics: it only picks the part and the
 * frame). The preset is set by main.ts around the take (a rebuild, not saved
 * to the player's settings).
 */

import {
    AudioBufferSource,
    BufferTarget,
    canEncodeVideo,
    getFirstEncodableAudioCodec,
    Mp4OutputFormat,
    Output,
    QUALITY_HIGH,
    QUALITY_MEDIUM,
    VideoSample,
    VideoSampleSource,
} from 'mediabunny';
import { autoCut, type FilmSense } from './autoCut';
import { END_CARD_SECONDS, END_FADE_SECONDS, fadeOutUnderCard, makeEndCard } from './filmEndCard';
import { audio } from './audio';
import type { RigState } from '../engine/cameraRig';
import type { Phase } from '../ui/hud';
import type { GraphicsPreset } from './prefs';
import { loadPreviewState, savePreviewState, type PreviewKind } from './filmMemory';

/** what filming needs of the replay's Game */
export interface FilmGame {
    beginFilm(): boolean;
    filmFrame(dt: number, draw?: boolean): void;
    filmRedraw(): void;
    setFilmSize(size: { width: number; height: number } | null): void;
    setFilmView(view: { aspect: number; x: number; y: number; w: number; h: number } | null): void;
    endFilm(): void;
    readonly filmState: { phase: Phase; matchOver: boolean; ready: boolean };
    skipReplayDeployment(): void;
    readonly filmCameraSamples: readonly number[];
    /** a preview from every camera: their views at this moment, the draw of each after an undrawn frame, and what they flew */
    filmMulti: boolean;
    readonly replayCameraViews: (RigState | null)[];
    readonly replayCameraShots: FilmShot[];
    /** what a multi preview measured, for "Auto cut" */
    readonly filmSense: FilmSense;
    drawFilmViews(views: readonly (RigState | null)[], drawn: (index: number) => void): void;
    /** a film from a preview: which of its cameras is on */
    filmShot: number;
}

/** a film is downloaded (`file`); a preview is handed back to be played on the spot (`video`) */
export type FilmResult =
    | { ok: true; file: string | null; video: Blob | null; seconds: number; sound: FilmSoundParts | null; shots: FilmShot[]; grid: PreviewGrid | null; took: number }
    | { ok: false; reason: string };

/** a camera a preview was taken with: standing still, or its move (Game.filmCameraSamples) */
export type FilmShot = RigState | readonly number[];

/** a preview from every camera: their pictures side by side in one video */
export interface PreviewGrid {
    cols: number;
    rows: number;
    /** each picture's shape */
    aspect: number;
    /** what was measured while it was taken */
    sense?: FilmSense;
}

/** the cameras of a multi preview, as on the replay's keys 1–9, and where the viewer had the camera */
const CAMERA_NAMES = ['Own side', 'Flank right', 'Flank left', 'Field', 'Auto', 'Near left', 'Near right', 'Far left', 'Far right', 'As left'];
/** a camera's key: 1–9, then 0 */
const cameraKey = (cam: number) => String((cam + 1) % 10);
/** the one a multi preview opens on */
const AUTO_CAMERA = 4;
/** each camera's picture in a multi preview, lines — the one knob for its speed against its sharpness */
const MULTI_HEIGHT = 320;

/** a preview's soundtrack apart: the player mixes it live, as the SFX / Music buttons say */
export type FilmSoundParts = { sfx: AudioBuffer; music: AudioBuffer };

/** what the preview player was set to — it opens like that again after a film */
export interface PreviewState {
    range: FilmRange;
    format: FilmFormat;
    /** the cameras by time, each stretch with its frames */
    cuts: FilmCut[];
    mix: FilmSound;
}

/** what the film's first sound track (the one players play) holds; the sounds and the music also come as tracks of their own */
export type FilmSound = { sfx: boolean; music: boolean };

/** wide: the window's shape; short: 9:16 upright (YouTube Shorts) */
export type FilmKind = 'film' | 'short' | '2k' | 'preview';

/** what the preview offers to film */
export type FilmFormat = Exclude<FilmKind, 'preview'>;

/** a short is the window's view narrowed to this shape (the camera keeps its vertical view, so it is the middle strip) */
export const SHORT_ASPECT = 9 / 16;

/** 2K: 16:9 out of the middle of the view, 1080p — what X (Twitter) takes */
export const TWO_K_ASPECT = 16 / 9;

/**
 * Each kind's size, rate and graphics. `aspect` null: the window's shape.
 * `fallbackHeight`: tried when the browser can't encode the full size.
 * `preset` null: the player's own graphics, no rebuild before the take.
 * `maxBitrate`: a cap the upload site sets. `oneSoundTrack`: only the mix, no
 * sounds / music tracks apart (an upload site may refuse several).
 */
export const FILM_SPECS: Record<
    FilmKind,
    { height: number; fallbackHeight?: number; aspect: number | null; fps: number; preset: GraphicsPreset | null; maxBitrate?: number; oneSoundTrack?: boolean }
> = {
    film: { height: 2160, aspect: null, fps: 60, preset: 'ultra' },
    short: { height: 3840, fallbackHeight: 1920, aspect: SHORT_ASPECT, fps: 60, preset: 'ultra' },
    '2k': { height: 1080, aspect: TWO_K_ASPECT, fps: 60, preset: 'ultra', maxBitrate: 12_000_000, oneSoundTrack: true },
    // the preview only picks the part to film: few frames, no sound — quick
    preview: { height: 320, aspect: null, fps: 10, preset: 'minimal', oneSoundTrack: true },
};

/** about 0.1 bits per pixel per frame — crisp for a busy battlefield (4K60: ~50 Mbit/s) */
const BITS_PER_PIXEL_FRAME = 0.1;
/** the battle's longest stretch filmed (a safety stop), seconds */
const MAX_SECONDS = 600;
/** frames run unfilmed while the skipped deployment turns into the battle */
const MAX_LEAD_SECONDS = 20;
/** a soundtrack without a chosen part (the preview of a whole battle) is recorded this long at most */
const MAX_SOUND_SECONDS = 300;
/** how long a freshly built game may take to warm up before filming gives up, ms */
const READY_TIMEOUT_MS = 60_000;

/** 202611111924_replay_round2.mp4 (…_preview.mp4) */
function filenameFor(round: number, kind: FilmKind): string {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const when = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}`;
    return `${when}_replay_round${round}${kind === 'film' ? '' : `_${kind}`}.mp4`;
}

function download(data: ArrayBuffer, filename: string): void {
    const url = URL.createObjectURL(new Blob([data], { type: 'video/mp4' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** lets the page breathe (paint the progress, run the encoder's callbacks) */
const breathe = () => new Promise<void>((r) => window.setTimeout(r, 0));

/** a note after filming (saved where, or why not); goes away by itself or on a click */
export function showFilmNote(parent: HTMLElement, text: string): void {
    const el = document.createElement('div');
    el.className = 'mechili-film-note';
    el.textContent = text;
    el.addEventListener('click', () => el.remove());
    parent.appendChild(el);
    window.setTimeout(() => el.remove(), 8000);
}

/** a stretch of the battle, in seconds from its start */
export interface FilmRange {
    from: number;
    to: number;
}

/**
 * A Short's area of the wide view, 9:16 upright: its middle (0…1 of the
 * view's width / height) and its height as a part of the view's (1: the
 * full height; smaller: closer, drawn at full resolution all the same).
 */
export interface ShortArea {
    cx: number;
    cy: number;
    h: number;
}

/** the smallest area, as a part of the view's height */
const MIN_SHORT_H = 0.2;

/** a format's frame shape: a Short 9:16, 2K 16:9, the wide film the view's own (null) */
function frameAspectOf(format: FilmFormat | FilmKind): number | null {
    return format === 'short' ? SHORT_ASPECT : format === '2k' ? TWO_K_ASPECT : null;
}

/**
 * A frame's rectangle in the view (0…1, from the top left), kept inside it: `aspect` wide
 * (null: the view's own), `area.h` of the tallest such frame the view holds (1: as high or as
 * wide as the view allows; smaller: closer, filmed at full resolution all the same).
 */
function areaRect(area: ShortArea, viewAspect: number, aspect: number | null): { x: number; y: number; w: number; h: number } {
    const a = aspect ?? viewAspect;
    const hMax = Math.min(1, viewAspect / a);
    const h = Math.max(MIN_SHORT_H, Math.min(1, area.h)) * hMax;
    const w = Math.min(1, (h * a) / viewAspect);
    const x = Math.max(0, Math.min(1 - w, area.cx - w / 2));
    const y = Math.max(0, Math.min(1 - h, area.cy - h / 2));
    return { x, y, w, h };
}

const FULL_AREA: ShortArea = { cx: 0.5, cy: 0.5, h: 1 };

/** a marker: the frame at one moment (seconds from the battle's start) */
export interface AreaKey extends ShortArea {
    t: number;
}

/** a format's frame over the film: without markers it stands (`still`), with them it moves from one to the next */
export interface AreaTrack {
    still: ShortArea;
    /** sorted by time, at least {@link KEY_STEP} apart */
    keys: AreaKey[];
}

/** markers sit on this grid — the preview's own frames */
const KEY_STEP = 1 / FILM_SPECS.preview.fps;
/** two markers this close are a cut: the frame jumps instead of moving */
const CUT_GAP = KEY_STEP * 1.5;

/**
 * The frame at `t`: before the first marker as there, after the last as there, between
 * two a smooth move — through a marker without stopping when it goes on the same way,
 * never past what a marker says (monotone cubic; the zoom by its ratio).
 */
function areaAt(track: AreaTrack, t: number): ShortArea {
    const { keys } = track;
    if (keys.length === 0) return track.still;
    const last = keys.length - 1;
    if (t <= keys[0]!.t) return keys[0]!;
    if (t >= keys[last]!.t) return keys[last]!;
    let i = 0;
    while (keys[i + 1]!.t <= t) i++;
    const a = keys[i]!;
    const b = keys[i + 1]!;
    const gap = b.t - a.t;
    if (gap <= CUT_GAP) return a;
    const u = (t - a.t) / gap;
    const ease = (of: (k: AreaKey) => number): number => {
        /** how fast it runs through marker `j`: still at the ends, at a cut and where it turns round */
        const speed = (j: number): number => {
            if (j <= 0 || j >= last) return 0;
            const before = keys[j]!.t - keys[j - 1]!.t;
            const after = keys[j + 1]!.t - keys[j]!.t;
            if (before <= CUT_GAP || after <= CUT_GAP) return 0;
            const d0 = (of(keys[j]!) - of(keys[j - 1]!)) / before;
            const d1 = (of(keys[j + 1]!) - of(keys[j]!)) / after;
            return d0 * d1 <= 0 ? 0 : (2 * d0 * d1) / (d0 + d1);
        };
        const u2 = u * u;
        const u3 = u2 * u;
        return (
            of(a) * (2 * u3 - 3 * u2 + 1) +
            of(b) * (3 * u2 - 2 * u3) +
            speed(i) * gap * (u3 - 2 * u2 + u) +
            speed(i + 1) * gap * (u3 - u2)
        );
    };
    return { cx: ease((k) => k.cx), cy: ease((k) => k.cy), h: Math.exp(ease((k) => Math.log(k.h))) };
}

/** a stretch of the film on one camera, from `t` to the next cut: each format's frame, and how it moves */
export interface FilmCut {
    t: number;
    /** index of the preview's camera */
    cam: number;
    areas: Record<FilmFormat, AreaTrack>;
}

/** a film's cut dissolves this long: from one camera to the next, or where two markers make the frame jump (seconds) */
const DISSOLVE_SECONDS = 0.25;

/** what a film shows: a camera, and its part of the view */
interface FilmTake {
    cam: number;
    area: ShortArea;
}

/** the take at `t` and, shortly after a cut (one past `start`), the one before it with how far the new one is in (0…1) */
function takesAt(cuts: readonly FilmCut[], format: FilmFormat, t: number, start: number): { on: FilmTake; before: FilmTake | null; share: number } {
    const i = cutIndexAt(cuts, t);
    const cut = cuts[i]!;
    const { keys } = cut.areas[format];
    const on = { cam: cut.cam, area: areaAt(cut.areas[format], t) };
    const since = (at: number, next: number) => (at > start + 1e-3 ? (t - at) / Math.min(DISSOLVE_SECONDS, next - at) : 1);
    let share = 1;
    let before: FilmTake | null = null;
    const prev = cuts[i - 1];
    if (prev) {
        share = since(cut.t, cuts[i + 1]?.t ?? Infinity);
        before = { cam: prev.cam, area: areaAt(prev.areas[format], t) };
    }
    for (let k = 1; k < keys.length; k++) {
        const at = keys[k]!.t;
        if (at > t + 1e-3 || at - keys[k - 1]!.t > CUT_GAP) continue;
        const u = since(at, keys[k + 1]?.t ?? Infinity);
        if (u < share) {
            share = u;
            before = { cam: cut.cam, area: keys[k - 1]! };
        }
    }
    if (!before || share >= 1) return { on, before: null, share: 1 };
    const u = Math.max(0, share);
    return { on, before, share: u * u * (3 - 2 * u) };
}

const FORMATS: readonly FilmFormat[] = ['film', 'short', '2k'];

/** which cut is on at `t` (the first starts at 0) */
function cutIndexAt(cuts: readonly FilmCut[], t: number): number {
    let i = 0;
    while (i + 1 < cuts.length && cuts[i + 1]!.t <= t + 1e-3) i++;
    return i;
}

const copyTrack = (track: AreaTrack): AreaTrack => ({ still: { ...track.still }, keys: track.keys.map((k) => ({ ...k })) });

/** the shortest stretch the handles allow, seconds */
const MIN_RANGE = 0.5;

const fmt = (t: number) => `${t.toFixed(1)} s`;

/**
 * A preview played on the spot, over the game. Wide | Short switches the
 * format: a short shows the preview's middle 9:16 strip, which is exactly
 * what the upright film will hold. Under the video a bar with two handles
 * picks the part to keep (left: start, right: end); the video loops just
 * that part. The film button takes the real film of that part only, in the
 * chosen format, from the same shot.
 *
 * The frame can move over the film: "+ Marker" keeps it for the shown moment, and
 * from then on moving or sizing it elsewhere sets a marker there ({@link areaAt}).
 */
export function showPreviewPlayer(
    parent: HTMLElement,
    video: Blob,
    round: number,
    seconds: number,
    /** its sound apart (null: the file's own track, if any) */
    sound: FilmSoundParts | null,
    onFilm: (state: PreviewState) => void,
    /** opened again after a film: as it was set then (null: as the last preview was set, filmMemory.ts) */
    state: PreviewState | null = null,
    /** taken from every camera at once: how their pictures lie in the video */
    grid: PreviewGrid | null = null,
    /** how long taking it lasted, seconds */
    took = 0,
): void {
    const url = URL.createObjectURL(video);
    const memory: PreviewKind = grid ? 'multi' : 'single';
    const initial = state ?? loadPreviewState(memory, Math.max(MIN_RANGE, seconds), seconds - KEY_STEP, grid ? CAMERA_NAMES.length : 1);
    // the game behind holds its sounds and music while the preview plays (its own mix plays)
    audio.setQuiet(true);
    const overlay = document.createElement('div');
    overlay.className = 'mechili-film-preview';
    overlay.innerHTML =
        `<div class="fp-box">` +
        `<div class="fp-head-row"><div class="fp-title">Preview of round ${round}${took > 0 ? ` <span class="fp-took">taken in ${took.toFixed(0)} s</span>` : ''}</div>` +
        `<div class="fp-format"><button type="button" data-format="film" class="is-on">Wide</button>` +
        `<button type="button" data-format="short">Short</button>` +
        `<button type="button" data-format="2k" title="1080p, 16:9 from the middle — small enough for X">2K</button></div></div>` +
        `<div class="fp-frame"><div class="fp-stage"><video class="fp-video" autoplay playsinline></video>` +
        `<div class="fp-area" hidden><div class="fp-area-size" title="Drag: bigger / smaller"></div></div></div></div>` +
        (grid
            ? `<div class="fp-cams">${CAMERA_NAMES.map(
                  (name, i) => `<button type="button" data-cam="${i}" title="Cut to this camera here (key ${cameraKey(i)})"><canvas width="160" height="${Math.round(160 / grid.aspect)}"></canvas>${cameraKey(i)} ${name}</button>`,
              ).join('')}</div>`
            : '') +
        `<div class="fp-bar"><div class="fp-sel"></div><div class="fp-head"><span></span></div>` +
        `<div class="fp-handle from" title="Start"></div><div class="fp-handle to" title="End"></div></div>` +
        `<div class="fp-info"></div>` +
        `<div class="fp-actions">` +
        `<button type="button" data-act="play">Pause</button>` +
        `<button type="button" data-act="all">Whole battle</button>` +
        `<button type="button" data-act="key"></button>` +
        `<button type="button" data-act="reset" title="Every cut and marker goes">Reset</button>` +
        (grid?.sense ? `<button type="button" data-act="auto" title="Cuts, cameras and frames set by the fighting — again: another version">✂ Auto cut</button>` : '') +
        `<button type="button" data-act="undo" title="Back to before the last Auto cut or Reset" hidden>Undo</button>` +
        `<button type="button" data-act="mix" data-part="sfx" class="fp-mix is-on" title="The battle's sounds in the film's sound (a film also has them as a track of their own) — the preview is silent">🔊 SFX</button>` +
        `<button type="button" data-act="mix" data-part="music" class="fp-mix" title="The match's music in the film's sound (a film also has it as a track of its own) — the preview is silent">♪ Music</button>` +
        `<span class="fp-gap"></span>` +
        `<button type="button" data-act="close">Close</button>` +
        `<button type="button" class="primary" data-act="film"></button>` +
        `</div></div>`;
    const videoEl = overlay.querySelector<HTMLVideoElement>('video')!;
    const bar = overlay.querySelector<HTMLDivElement>('.fp-bar')!;
    const sel = overlay.querySelector<HTMLDivElement>('.fp-sel')!;
    const head = overlay.querySelector<HTMLDivElement>('.fp-head')!;
    const fromEl = overlay.querySelector<HTMLDivElement>('.fp-handle.from')!;
    const toEl = overlay.querySelector<HTMLDivElement>('.fp-handle.to')!;
    const info = overlay.querySelector<HTMLDivElement>('.fp-info')!;
    const playBtn = overlay.querySelector<HTMLButtonElement>('[data-act="play"]')!;
    const filmBtn = overlay.querySelector<HTMLButtonElement>('[data-act="film"]')!;
    const frame = overlay.querySelector<HTMLDivElement>('.fp-frame')!;
    const stage = overlay.querySelector<HTMLDivElement>('.fp-stage')!;
    const areaEl = overlay.querySelector<HTMLDivElement>('.fp-area')!;
    videoEl.src = url;
    let format: FilmFormat = initial?.format ?? 'film';
    // a frame per format (Wide, Short, 2K), each moved and sized on its own; a film reopened keeps its own
    const newTrack = (): AreaTrack => ({ still: { ...FULL_AREA }, keys: [] });
    const newAreas = (): Record<FilmFormat, AreaTrack> => ({ film: newTrack(), short: newTrack(), '2k': newTrack() });
    const cuts: FilmCut[] = initial
        ? initial.cuts.map((c) => ({ ...c, areas: { film: copyTrack(c.areas.film), short: copyTrack(c.areas.short), '2k': copyTrack(c.areas['2k']) } }))
        : [];
    const startOver = () => cuts.splice(0, cuts.length, { t: 0, cam: grid ? AUTO_CAMERA : 0, areas: newAreas() });
    if (cuts.length === 0) startOver();
    if (grid) {
        // the video holds every camera: the stage shows one picture of it, whole
        stage.style.display = 'block';
        stage.style.width = `min(932px, calc(92vw - 28px), calc(48vh * ${grid.aspect}))`;
        stage.style.aspectRatio = String(grid.aspect);
        Object.assign(videoEl.style, {
            position: 'absolute',
            maxWidth: 'none',
            maxHeight: 'none',
            width: `${grid.cols * 100}%`,
            height: `${grid.rows * 100}%`,
            objectFit: 'fill',
        });
    }
    const mix: FilmSound = initial ? { ...initial.mix } : { sfx: true, music: false };
    overlay.querySelectorAll<HTMLButtonElement>('.fp-mix').forEach((b) => b.classList.toggle('is-on', mix[b.dataset.part as keyof FilmSound]));

    // the sound: both parts played along with the video in a context of the player's own — heard
    // whatever the game's mute or volumes, and the SFX / Music buttons switch them live
    const listen = sound ? new AudioContext() : null;
    const partGain = listen
        ? { sfx: listen.createGain(), music: listen.createGain() }
        : null;
    if (listen && partGain) {
        partGain.sfx.connect(listen.destination);
        partGain.music.connect(listen.destination);
        videoEl.muted = true;
    }
    const applyMix = () => {
        if (!partGain) return;
        partGain.sfx.gain.value = mix.sfx ? 1 : 0;
        partGain.music.gain.value = mix.music ? 1 : 0;
    };
    applyMix();
    let playing: AudioBufferSourceNode[] = [];
    /** where the sound was started (context time) and from which video time */
    let soundAt = { ctx: 0, video: 0 };
    const stopSound = () => {
        for (const src of playing) {
            try {
                src.stop();
            } catch {
                /* not started */
            }
            src.disconnect();
        }
        playing = [];
    };
    const startSound = () => {
        stopSound();
        if (!listen || !partGain || !sound || videoEl.paused) return;
        void listen.resume();
        const from = videoEl.currentTime;
        for (const part of ['sfx', 'music'] as const) {
            const src = listen.createBufferSource();
            src.buffer = sound[part];
            src.connect(partGain[part]);
            src.start(0, Math.min(from, sound[part].duration));
            playing.push(src);
        }
        soundAt = { ctx: listen.currentTime, video: from };
    };
    videoEl.addEventListener('playing', startSound);
    videoEl.addEventListener('seeked', startSound);
    videoEl.addEventListener('pause', stopSound);
    const videoAspect = () => (grid ? grid.aspect : videoEl.videoWidth > 0 ? videoEl.videoWidth / videoEl.videoHeight : 16 / 9);
    const keyBtn = overlay.querySelector<HTMLButtonElement>('[data-act="key"]')!;
    const snap = (t: number) => Math.round(Math.round(t / KEY_STEP) * KEY_STEP * 1000) / 1000;
    /** the last frame's moment */
    const lastFrame = () => Math.max(0, snap(total) - KEY_STEP);
    /** the shown moment: paused, the start of the frame on screen (the markers' grid) */
    const now = () =>
        videoEl.paused ? snap(Math.min(lastFrame(), Math.floor(videoEl.currentTime / KEY_STEP + 0.05) * KEY_STEP)) : videoEl.currentTime;
    /** pauses at a moment (a hair into its frame, so that one is shown) */
    const goTo = (t: number) => {
        videoEl.pause();
        videoEl.currentTime = Math.max(0, Math.min(lastFrame(), t)) + 0.01;
    };
    /** the frame of the camera on at `t` */
    const trackAt = (t: number): AreaTrack => cuts[cutIndexAt(cuts, t)]!.areas[format];
    const keyIndexAt = (t: number) => trackAt(t).keys.findIndex((k) => Math.abs(k.t - t) < KEY_STEP / 2);
    /** the frame kept inside the view, its middle where it really is */
    const inView = (area: ShortArea, of: FilmFormat = format): ShortArea => {
        const h = Math.max(MIN_SHORT_H, Math.min(1, area.h));
        const r = areaRect({ ...area, h }, videoAspect(), frameAspectOf(of));
        return { cx: r.x + r.w / 2, cy: r.y + r.h / 2, h };
    };
    /** the frame moved or sized at `t`: the marker there (a new one if there are others), or the standing frame */
    const setArea = (t: number, area: ShortArea, forceKey = false) => {
        const track = trackAt(t);
        const next = inView(area);
        if (track.keys.length === 0 && !forceKey) {
            track.still = next;
            return;
        }
        const i = keyIndexAt(t);
        if (i >= 0) Object.assign(track.keys[i]!, next);
        else {
            track.keys.push({ t: snap(t), ...next });
            track.keys.sort((a, b) => a.t - b.t);
        }
    };
    const removeKey = (track: AreaTrack, i: number) => {
        const [gone] = track.keys.splice(i, 1);
        // the last one gone: the frame stands where it was
        if (gone && track.keys.length === 0) track.still = { cx: gone.cx, cy: gone.cy, h: gone.h };
    };
    /** moving the frame of a film with markers or cuts happens at one moment: the video stops there */
    const holdForKeys = () => {
        if (cuts.length > 1 || trackAt(now()).keys.length > 0) videoEl.pause();
    };
    // the markers, in a lane under the bar: a click goes there, a drag moves it in time, a right click removes it
    const keyEls: HTMLDivElement[] = [];
    /** every camera stretch's markers, in time */
    const allKeys = () => cuts.flatMap((c) => c.areas[format].keys.map((key, i) => ({ track: c.areas[format], i, key })));
    /** the cut clicked on: the − button and Delete take it, while the video stands on it */
    let pickedCut: FilmCut | null = null;
    const cutPicked = (): number => {
        const i = pickedCut && videoEl.paused ? cuts.indexOf(pickedCut) : -1;
        return i > 0 && Math.abs(cuts[i]!.t - now()) < KEY_STEP / 2 ? i : -1;
    };
    /** the picked cut, else the marker at the shown moment, goes; false: neither is there */
    const removePicked = (): boolean => {
        const c = cutPicked();
        const t = now();
        const i = keyIndexAt(t);
        if (c > 0) cuts.splice(c, 1);
        else if (i >= 0) removeKey(trackAt(t), i);
        else return false;
        pickedCut = null;
        return true;
    };
    /** a marker or a cut dragged in time, between `min` and `max` */
    let timeDrag: { item: { t: number }; min: number; max: number } | null = null;
    const startTimeDrag = (item: { t: number }, min: number, max: number) => {
        goTo(item.t);
        timeDrag = { item, min: Math.max(0, min), max: Math.min(lastFrame(), max) };
    };
    const paintKeys = () => {
        const keys = allKeys();
        while (keyEls.length > keys.length) keyEls.pop()!.remove();
        while (keyEls.length < keys.length) {
            const n = keyEls.length;
            const el = document.createElement('div');
            el.className = 'fp-key';
            el.addEventListener('pointerdown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const at = allKeys()[n];
                if (e.button !== 0 || !at) return;
                pickedCut = null;
                // between its neighbours, one step off them at least, and inside its camera's stretch
                const c = cuts.findIndex((cut) => cut.areas[format] === at.track);
                const before = at.track.keys[at.i - 1];
                const after = at.track.keys[at.i + 1] ?? cuts[c + 1];
                startTimeDrag(at.key, before ? before.t + KEY_STEP : cuts[c]!.t, after ? after.t - KEY_STEP : Infinity);
            });
            el.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                e.stopPropagation();
                timeDrag = null;
                const at = allKeys()[n];
                if (at) removeKey(at.track, at.i);
            });
            bar.appendChild(el);
            keyEls.push(el);
        }
        const t = now();
        keys.forEach(({ key }, n) => {
            keyEls[n]!.style.left = pct(key.t);
            keyEls[n]!.classList.toggle('is-on', Math.abs(key.t - t) < KEY_STEP / 2);
            keyEls[n]!.title = `${fmt(key.t)} — drag: move in time, right-click: remove`;
        });
        keyBtn.textContent = cutPicked() > 0 ? '− Cut' : keyIndexAt(t) >= 0 && videoEl.paused ? '− Marker' : '+ Marker';
    };
    const onTimeMove = (e: PointerEvent) => {
        if (!timeDrag) return;
        const t = snap(Math.max(timeDrag.min, Math.min(timeDrag.max, timeAt(e.clientX))));
        if (t === timeDrag.item.t) return;
        timeDrag.item.t = t;
        goTo(t);
    };
    const onTimeUp = () => (timeDrag = null);
    window.addEventListener('pointermove', onTimeMove);
    window.addEventListener('pointerup', onTimeUp);

    // ---- the cameras (a multi preview): a cut from one to another, live or paused
    /** the frames a camera starts a stretch with: as it was last left before cut `before`, else whole */
    const areasFor = (cam: number, before: number): Record<FilmFormat, AreaTrack> => {
        const out = newAreas();
        for (let i = before; i >= 0; i--) {
            if (cuts[i]!.cam !== cam) continue;
            for (const f of FORMATS) {
                const { cx, cy, h } = areaAt(cuts[i]!.areas[f], Infinity);
                out[f].still = { cx, cy, h };
            }
            break;
        }
        return out;
    };
    /** a stretch now ends at `t`: its markers from there on go, its move up to there stays */
    const endTracksAt = (cut: FilmCut, t: number) => {
        for (const f of FORMATS) {
            const track = cut.areas[f];
            if (!track.keys.some((k) => k.t >= t - 1e-3)) continue;
            const end = snap(t - KEY_STEP);
            const { cx, cy, h } = areaAt(track, end);
            track.keys = track.keys.filter((k) => k.t < end - 1e-3);
            track.keys.push({ t: end, cx, cy, h });
        }
    };
    const pickCamera = (cam: number) => {
        if (!grid || cam < 0 || cam >= CAMERA_NAMES.length) return;
        const t = snap(Math.min(lastFrame(), Math.floor(videoEl.currentTime / KEY_STEP + 0.05) * KEY_STEP));
        const i = cutIndexAt(cuts, t);
        const cut = cuts[i]!;
        if (cut.cam === cam) return;
        if (Math.abs(cut.t - t) < KEY_STEP / 2) {
            // back to the camera before: the cut goes
            if (i > 0 && cuts[i - 1]!.cam === cam) cuts.splice(i, 1);
            else {
                cut.cam = cam;
                cut.areas = areasFor(cam, i - 1);
            }
            return;
        }
        const areas = areasFor(cam, i);
        endTracksAt(cut, t);
        cuts.splice(i + 1, 0, { t, cam, areas });
    };
    const cutEls: HTMLDivElement[] = [];
    const camBtns = [...overlay.querySelectorAll<HTMLButtonElement>('[data-cam]')];
    const thumbs = camBtns.map((b) => b.querySelector('canvas')!.getContext('2d')!);
    const paintCameras = () => {
        if (!grid) return;
        const cam = cuts[cutIndexAt(cuts, now())]!.cam;
        videoEl.style.left = `${-(cam % grid.cols) * 100}%`;
        videoEl.style.top = `${-Math.floor(cam / grid.cols) * 100}%`;
        camBtns.forEach((b, i) => b.classList.toggle('is-on', i === cam));
        if (videoEl.readyState >= 2) {
            const w = videoEl.videoWidth / grid.cols;
            const h = videoEl.videoHeight / grid.rows;
            thumbs.forEach((g, i) => g.drawImage(videoEl, (i % grid.cols) * w, Math.floor(i / grid.cols) * h, w, h, 0, 0, g.canvas.width, g.canvas.height));
        }
        while (cutEls.length > cuts.length) cutEls.pop()!.remove();
        while (cutEls.length < cuts.length) {
            const n = cutEls.length;
            const el = document.createElement('div');
            el.className = 'fp-cut';
            el.addEventListener('pointerdown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (e.button !== 0 || !cuts[n]) return;
                pickedCut = cuts[n]!;
                if (n === 0) return goTo(0);
                // no marker of either side is passed
                const last = Math.max(cuts[n - 1]!.t, ...FORMATS.flatMap((f) => cuts[n - 1]!.areas[f].keys.map((k) => k.t)));
                const first = Math.min((cuts[n + 1]?.t ?? Infinity) - KEY_STEP, ...FORMATS.flatMap((f) => cuts[n]!.areas[f].keys.map((k) => k.t)));
                startTimeDrag(cuts[n]!, last + KEY_STEP, first);
            });
            el.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                e.stopPropagation();
                timeDrag = null;
                if (n > 0) cuts.splice(n, 1);
            });
            bar.appendChild(el);
            cutEls.push(el);
        }
        const on = cutPicked();
        cuts.forEach((c, n) => {
            cutEls[n]!.style.left = pct(c.t);
            cutEls[n]!.classList.toggle('is-on', n === on);
            cutEls[n]!.textContent = cameraKey(c.cam);
            cutEls[n]!.title = `${CAMERA_NAMES[c.cam]} from ${fmt(c.t)}${n > 0 ? ' — drag: move in time, right-click: remove' : ''}`;
        });
    };
    const paintArea = () => {
        // every format has its frame: Wide the view's shape, Short 9:16, 2K 16:9 — moved and sized alike
        const area = areaAt(trackAt(now()), now());
        areaEl.hidden = false;
        areaEl.classList.remove('fixed');
        const r = areaRect(area, videoAspect(), frameAspectOf(format));
        areaEl.style.left = `${r.x * 100}%`;
        areaEl.style.top = `${r.y * 100}%`;
        areaEl.style.width = `${r.w * 100}%`;
        areaEl.style.height = `${r.h * 100}%`;
    };
    // moving the frame (drag inside) or sizing it (drag its corner, or the wheel)
    let areaDrag: { mode: 'move' | 'size'; x: number; y: number; t: number; start: ShortArea } | null = null;
    areaEl.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const mode = (e.target as HTMLElement).classList.contains('fp-area-size') ? 'size' : 'move';
        holdForKeys();
        const t = now();
        areaDrag = { mode, x: e.clientX, y: e.clientY, t, start: { ...areaAt(trackAt(t), t) } };
    });
    const onAreaMove = (e: PointerEvent) => {
        if (!areaDrag) return;
        const box = stage.getBoundingClientRect();
        const dx = (e.clientX - areaDrag.x) / Math.max(1, box.width);
        const dy = (e.clientY - areaDrag.y) / Math.max(1, box.height);
        if (dx === 0 && dy === 0) return;
        const area = { ...areaDrag.start };
        if (areaDrag.mode === 'move') {
            area.cx = areaDrag.start.cx + dx;
            area.cy = areaDrag.start.cy + dy;
        } else {
            // the corner pulled down/right grows the frame (from its middle)
            const aspect = frameAspectOf(format) ?? videoAspect();
            area.h = Math.max(MIN_SHORT_H, Math.min(1, areaDrag.start.h + Math.max(dy, (dx * videoAspect()) / aspect) * 2));
        }
        setArea(areaDrag.t, area);
        paintArea();
    };
    const onAreaUp = () => (areaDrag = null);
    stage.addEventListener(
        'wheel',
        (e) => {
            e.preventDefault();
            if (areaDrag || e.deltaY === 0) return;
            holdForKeys();
            const area = areaAt(trackAt(now()), now());
            setArea(now(), { ...area, h: area.h * (e.deltaY > 0 ? 1.08 : 1 / 1.08) });
            paintArea();
        },
        { passive: false },
    );
    window.addEventListener('pointermove', onAreaMove);
    window.addEventListener('pointerup', onAreaUp);

    let total = Math.max(MIN_RANGE, seconds);
    const range: FilmRange = initial ? { ...initial.range } : { from: 0, to: total };
    const pct = (t: number) => `${(Math.max(0, Math.min(total, t)) / total) * 100}%`;
    const paint = () => {
        sel.style.left = pct(range.from);
        sel.style.width = `${((range.to - range.from) / total) * 100}%`;
        fromEl.style.left = pct(range.from);
        toEl.style.left = pct(range.to);
        head.style.left = pct(videoEl.currentTime);
        head.firstElementChild!.textContent = fmt(now());
        const whole = range.from <= 0.01 && range.to >= total - 0.01;
        info.textContent = whole ? `The whole battle: ${fmt(total)}` : `From ${fmt(range.from)} to ${fmt(range.to)} — ${fmt(range.to - range.from)}`;
        const what = format === 'short' ? 'as Short' : format === '2k' ? 'in 2K' : 'in 4K';
        filmBtn.textContent = whole ? `🎬 Film ${what}` : `🎬 Film ${fmt(range.to - range.from)} ${what}`;
        frame.classList.toggle('short', format === 'short');
        paintCameras();
        paintArea();
        paintKeys();
        overlay.querySelectorAll<HTMLButtonElement>('[data-format]').forEach((b) => b.classList.toggle('is-on', b.dataset.format === format));
        playBtn.textContent = videoEl.paused ? 'Play' : 'Pause';
    };
    videoEl.addEventListener('loadedmetadata', () => {
        // the file's own length is the truth (the encoder may round the last frame)
        if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
            total = videoEl.duration;
            range.to = Math.min(range.to, total) || total;
            range.from = Math.min(range.from, Math.max(0, range.to - MIN_RANGE));
        }
        if (range.from > 0) videoEl.currentTime = range.from;
        paint();
    });
    // the loop over the chosen part, checked every frame (timeupdate is too coarse)
    let raf = 0;
    const watch = () => {
        if (!videoEl.paused && (videoEl.currentTime >= range.to || videoEl.currentTime < range.from - 0.05)) {
            videoEl.currentTime = range.from;
        }
        // the sound kept with the picture (a stall, a dropped frame): restarted where the video is
        if (playing.length && listen && !videoEl.paused && !videoEl.seeking) {
            const heard = soundAt.video + (listen.currentTime - soundAt.ctx);
            if (Math.abs(heard - videoEl.currentTime) > 0.12) startSound();
        }
        paint();
        raf = requestAnimationFrame(watch);
    };
    raf = requestAnimationFrame(watch);

    // dragging a handle moves that end (the video shows the frame there); a click on the bar seeks
    const timeAt = (clientX: number) => {
        const r = bar.getBoundingClientRect();
        return Math.max(0, Math.min(total, ((clientX - r.left) / Math.max(1, r.width)) * total));
    };
    let dragging: 'from' | 'to' | null = null;
    let wasPlaying = false;
    const onMove = (e: PointerEvent) => {
        if (!dragging) return;
        const t = timeAt(e.clientX);
        if (dragging === 'from') range.from = Math.min(t, range.to - MIN_RANGE);
        else range.to = Math.max(t, range.from + MIN_RANGE);
        range.from = Math.max(0, range.from);
        range.to = Math.min(total, range.to);
        videoEl.currentTime = dragging === 'from' ? range.from : range.to;
    };
    const onUp = () => {
        if (!dragging) return;
        dragging = null;
        videoEl.currentTime = range.from;
        if (wasPlaying) void videoEl.play();
    };
    const grab = (which: 'from' | 'to') => (e: PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        dragging = which;
        wasPlaying = !videoEl.paused;
        videoEl.pause();
    };
    fromEl.addEventListener('pointerdown', grab('from'));
    toEl.addEventListener('pointerdown', grab('to'));
    bar.addEventListener('pointerdown', (e) => {
        if (dragging) return;
        pickedCut = null;
        videoEl.currentTime = Math.max(range.from, Math.min(range.to - 0.05, timeAt(e.clientX)));
    });
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);

    // before an Auto cut or a Reset: how it was, for Undo
    const undo: string[] = [];
    const undoBtn = overlay.querySelector<HTMLButtonElement>('[data-act="undo"]')!;
    /** the part Auto cut picked itself: pressed again it may pick another */
    let autoPart: FilmRange | null = null;
    const remember = () => {
        undo.push(JSON.stringify({ cuts, range, autoPart }));
        undoBtn.hidden = false;
    };

    // remembered as it is set, a reload loses nothing
    let saved = '';
    const save = () => {
        // a part up to the battle's end stays that in a longer one
        const part = { from: range.from, to: range.to >= total - 0.01 ? Number.MAX_SAFE_INTEGER : range.to };
        const json = JSON.stringify({ range: part, format, cuts, mix } satisfies PreviewState);
        if (json !== saved) savePreviewState(memory, (saved = json));
    };
    const saving = window.setInterval(save, 500);

    const close = () => {
        window.clearInterval(saving);
        save();
        cancelAnimationFrame(raf);
        window.removeEventListener('keydown', onKey, true);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointermove', onAreaMove);
        window.removeEventListener('pointerup', onAreaUp);
        window.removeEventListener('pointermove', onTimeMove);
        window.removeEventListener('pointerup', onTimeUp);
        videoEl.pause();
        stopSound();
        void listen?.close().catch(() => undefined);
        overlay.remove();
        URL.revokeObjectURL(url);
        audio.setQuiet(false);
    };
    // Escape closes, Space plays/pauses; no key reaches the game behind it (camera keys, speed digits)
    const onKey = (e: KeyboardEvent) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
        if (grid && e.code.startsWith('Digit') && !e.repeat) pickCamera((Number(e.code.slice(5)) + 9) % 10);
        if ((e.key === 'Delete' || e.key === 'Backspace') && !e.repeat) {
            e.preventDefault();
            if (videoEl.paused) removePicked();
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            videoEl.pause();
            goTo(Math.max(0, now() + (e.key === 'ArrowLeft' ? -KEY_STEP : KEY_STEP)));
        }
        if (e.key === ' ') {
            e.preventDefault();
            if (videoEl.paused) void videoEl.play();
            else videoEl.pause();
        }
    };
    window.addEventListener('keydown', onKey, true);
    // closes on a click beside the box — not when a drag (a marker, the frame, a handle) ends out there
    let pressedBeside = false;
    overlay.addEventListener('pointerdown', (e) => (pressedBeside = e.target === overlay), true);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
            if (pressedBeside) close();
            return;
        }
        const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button');
        const picked = button?.dataset.format;
        if (picked) format = picked === 'short' || picked === '2k' ? picked : 'film';
        if (button?.dataset.cam) pickCamera(Number(button.dataset.cam));
        const act = button?.dataset.act;
        if (act === 'close') close();
        if (act === 'play') {
            if (videoEl.paused) void videoEl.play();
            else videoEl.pause();
        }
        if (act === 'mix') {
            const part = button!.dataset.part as keyof FilmSound;
            mix[part] = !mix[part];
            button!.classList.toggle('is-on', mix[part]);
            applyMix();
        }
        if (act === 'key') {
            const paused = videoEl.paused;
            videoEl.pause();
            const t = now();
            if (paused ? !removePicked() : keyIndexAt(t) < 0) setArea(t, areaAt(trackAt(t), t), true);
        }
        if (act === 'auto' && grid?.sense) {
            // a part the viewer set stays; the whole battle, or one picked here before: the best part
            const own = range.to - range.from < total - 0.02 && !(autoPart && autoPart.from === range.from && autoPart.to === range.to);
            const made = autoCut(grid.sense, KEY_STEP, total, own ? { ...range } : null, inView, Math.random);
            if (made) {
                remember();
                pickedCut = null;
                cuts.splice(0, cuts.length, ...made.cuts);
                Object.assign(range, made.range);
                autoPart = own ? null : { ...made.range };
                videoEl.currentTime = range.from + 0.01;
                void videoEl.play();
            }
        }
        if (act === 'undo') {
            const back = undo.pop();
            undoBtn.hidden = undo.length === 0;
            if (back) {
                pickedCut = null;
                const was = JSON.parse(back) as { cuts: FilmCut[]; range: FilmRange; autoPart: FilmRange | null };
                cuts.splice(0, cuts.length, ...was.cuts);
                Object.assign(range, was.range);
                autoPart = was.autoPart;
            }
        }
        if (act === 'reset') {
            remember();
            pickedCut = null;
            startOver();
            range.from = 0;
            range.to = total;
        }
        if (act === 'all') {
            range.from = 0;
            range.to = total;
        }
        if (act === 'film') {
            const chosen = { ...range };
            close();
            onFilm({ range: chosen, format, cuts, mix: { ...mix } });
        }
    });
    parent.appendChild(overlay);
    paint();
}

/** the progress line while filming, with a Cancel */
function progressOverlay(parent: HTMLElement): { set(text: string): void; cancelled(): boolean; remove(): void } {
    const el = document.createElement('div');
    el.className = 'mechili-replay-loader mechili-film-progress';
    el.innerHTML = `<div class="rl-spin"></div><div class="rl-text"></div><button type="button">Cancel</button>`;
    let cancelled = false;
    el.querySelector('button')!.addEventListener('click', () => (cancelled = true));
    parent.appendChild(el);
    return {
        set: (text) => (el.querySelector('.rl-text')!.textContent = text),
        cancelled: () => cancelled,
        remove: () => el.remove(),
    };
}

/** the sounds and the music summed as `mix` asks (left out: silent) */
function mixOf(parts: { sfx: AudioBuffer; music: AudioBuffer }, mix: FilmSound): AudioBuffer {
    const { length, sampleRate } = parts.sfx;
    const out = new AudioBuffer({ length, numberOfChannels: 2, sampleRate });
    for (let ch = 0; ch < 2; ch++) {
        const o = out.getChannelData(ch);
        const a = parts.sfx.getChannelData(ch);
        const b = parts.music.getChannelData(ch);
        for (let i = 0; i < length; i++) o[i] = (mix.sfx ? a[i]! : 0) + (mix.music ? b[i]! : 0);
    }
    return out;
}

/**
 * Films the battle of the round the replay stands at: its deployment
 * skipped, then the battle and its soul drain, frame by frame — into the
 * downloads as e.g. 202611111924_replay_round2.mp4.
 */
export async function filmBattle(
    game: FilmGame,
    canvas: HTMLCanvasElement,
    parent: HTMLElement,
    round: number,
    kind: FilmKind,
    /** only this stretch of the battle (seconds from its start); null: all of it */
    range: FilmRange | null = null,
    /** a film: its cameras by time, and the part of each one's view it holds, moving with its markers */
    cuts: readonly FilmCut[] | null = null,
    /** what the mix (the first sound track) holds */
    mix: FilmSound = { sfx: true, music: true },
    /** a preview from every replay camera at once */
    multi = false,
): Promise<FilmResult> {
    if (typeof VideoEncoder === 'undefined') return { ok: false, reason: 'This browser cannot encode video (no WebCodecs).' };
    const spec = FILM_SPECS[kind];
    const { fps } = spec;
    const dt = 1 / fps;
    let frames = 0;
    // the spec's shape (else the window's) at its lines, even sides as H.264 wants; the fallback
    // size when the full one can't be encoded here
    const viewAspect = Math.max(0.5, Math.min(4, canvas.clientWidth / Math.max(1, canvas.clientHeight)));
    const aspect = spec.aspect ?? viewAspect;
    const sizeAt = (h: number) => {
        const height = h - (h % 2);
        const width = Math.round((height * aspect) / 2) * 2;
        const bitrate = Math.max(1_500_000, Math.round(width * height * fps * BITS_PER_PIXEL_FRAME));
        return { width, height, bitrate: Math.min(bitrate, spec.maxBitrate ?? Infinity) };
    };
    // every camera's picture in one video: always in step, and one file to encode
    const every = multi && kind === 'preview';
    const grid: PreviewGrid | null = every ? { cols: 4, rows: Math.ceil(CAMERA_NAMES.length / 4), aspect: viewAspect } : null;
    const tile = sizeAt(every ? MULTI_HEIGHT : spec.height);
    const sheet = grid ? document.createElement('canvas') : null;
    const sheetCtx = sheet?.getContext('2d', { alpha: false }) ?? null;
    let size = tile;
    if (grid && sheet) {
        size = { width: tile.width * grid.cols, height: tile.height * grid.rows, bitrate: 9_000_000 };
        sheet.width = size.width;
        sheet.height = size.height;
        grid.aspect = tile.width / tile.height;
    }
    if (!(await canEncodeVideo('avc', size)) && spec.fallbackHeight) size = sizeAt(spec.fallbackHeight);
    const { width, height, bitrate } = size;
    if (!(await canEncodeVideo('avc', size))) {
        return { ok: false, reason: `This browser cannot encode H.264 at ${width}×${height}.` };
    }
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target });
    const source = new VideoSampleSource({ codec: 'avc', bitrate, keyFrameInterval: 2 });
    /** the picture as it is now, as the next frame (call it in the task the picture was drawn in) */
    const addFrame = async (picture: HTMLCanvasElement) => {
        const sample = new VideoSample(picture, { timestamp: frames * dt, duration: dt });
        frames++;
        try {
            await source.add(sample);
        } finally {
            sample.close();
        }
    };
    output.addVideoTrack(source, { frameRate: fps });
    // the battle's sound, rendered along with the frames (audio.ts filmAudio*); none where nothing encodes it.
    // Track 1 is the mix players play; a film also carries the sounds and the music apart, for a video editor.
    const soundCodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48_000 });
    const quality = kind === 'preview' ? QUALITY_MEDIUM : QUALITY_HIGH;
    const track = (name: string, primary: boolean) => {
        const src = new AudioBufferSource({ codec: soundCodec!, quality });
        output.addAudioTrack(src, { name, disposition: { default: primary, primary } });
        return src;
    };
    // the preview has no sound at all (it only picks the part): rendering the soundtrack slowed it down
    const sound =
        kind === 'preview'
            ? null
            : soundCodec
              ? {
                    mix: track('Mix', true),
                    apart: spec.oneSoundTrack ? null : { sfx: track('Sounds', false), music: track('Music', false) },
                }
              : null;
    let previewSound: FilmSoundParts | null = null;

    const progress = progressOverlay(parent);
    // a freshly built game draws nothing until its warm-up is done — a film started before
    // would record one frozen frame forever
    progress.set('Preparing…');
    // every sound decoded up front: one decoded mid-film would sound late
    if (sound) await audio.preload().catch(() => undefined);
    const readyBy = performance.now() + READY_TIMEOUT_MS;
    while (!game.filmState.ready && performance.now() < readyBy && !progress.cancelled()) await new Promise((r) => window.setTimeout(r, 50));
    if (!game.filmState.ready || progress.cancelled() || !game.beginFilm()) {
        progress.remove();
        return { ok: false, reason: progress.cancelled() ? 'Cancelled.' : 'The replay was not ready to film.' };
    }
    let finished = false;
    const startedAt = performance.now();
    /** a framed take: the frame of battle second `t` */
    let viewAt: ((t: number) => void) | null = null;
    /** the frame just drawn for battle second `t`, shortly after a cut mixed with the camera before it */
    let dissolved: (t: number) => HTMLCanvasElement = () => canvas;
    try {
        // the speakers stay silent (a silent preview too); from the chosen part on, every sound goes to the soundtrack
        audio.filmAudioBegin();
        game.filmMulti = every;
        game.setFilmSize(every ? { width: tile.width, height: tile.height } : { width, height });
        // a Short draws its area of the window's view (sharp at full size), not a squeezed view
        // a framed take (Wide, Short, 2K) draws its frame's part of the window's view, sharp at full size
        if (kind === 'short' || kind === '2k' || (kind === 'film' && cuts)) {
            const show = ({ cam, area }: FilmTake) => {
                game.filmShot = cam;
                game.setFilmView({ aspect: viewAspect, ...areaRect(area, viewAspect, frameAspectOf(kind)) });
            };
            viewAt = (t) => show(cuts ? takesAt(cuts, kind, t, Infinity).on : { cam: 0, area: FULL_AREA });
            viewAt(range?.from ?? 0);
            if (cuts) {
                const layer = () => {
                    const c = document.createElement('canvas');
                    c.width = width;
                    c.height = height;
                    return { c, g: c.getContext('2d', { alpha: false })! };
                };
                let layers: { next: ReturnType<typeof layer>; both: ReturnType<typeof layer> } | null = null;
                dissolved = (t) => {
                    // half a frame in: the first one after the cut already shows a little of the new camera
                    const { on, before, share } = takesAt(cuts, kind, t + dt / 2, range?.from ?? 0);
                    if (!before) return canvas;
                    const { next, both } = (layers ??= { next: layer(), both: layer() });
                    next.g.drawImage(canvas, 0, 0, width, height);
                    show(before);
                    game.filmRedraw();
                    both.g.globalAlpha = 1;
                    both.g.drawImage(canvas, 0, 0, width, height);
                    both.g.globalAlpha = share;
                    both.g.drawImage(next.c, 0, 0);
                    show(on);
                    return both.c;
                };
            }
        }
        const endCard = kind === 'preview' ? null : await makeEndCard(width, height);
        await output.start();
        // the rest of the deployment at once; frames run (unfilmed) until the battle is on
        game.skipReplayDeployment();
        for (let lead = 0; lead < MAX_LEAD_SECONDS * fps && game.filmState.phase !== 'battle' && !game.filmState.matchOver; lead++) {
            game.filmFrame(dt);
        }
        if (game.filmState.phase !== 'battle') throw new Error(`the battle of round ${round} did not start`);
        // the battle's own bed is asked for now (the deployment had another): decoded before it is needed
        if (sound) await audio.filmAudioPrepare().catch(() => undefined);
        const filming = () => {
            const { phase, matchOver } = game.filmState;
            return (phase === 'battle' || phase === 'hpDraw') && !matchOver;
        };
        // battle time by frame; before the chosen part the battle only runs on (no drawing, no frame kept)
        const from = range ? Math.round(range.from * fps) : 0;
        const to = range ? Math.round(range.to * fps) : MAX_SECONDS * fps;
        for (let step = 0; filming() && step < to && step < MAX_SECONDS * fps && !progress.cancelled(); step++) {
            if (step < from) {
                game.filmFrame(dt, false);
                if (step % 30 === 0) {
                    progress.set(`Running to ${(from * dt).toFixed(1)} s… ${(step * dt).toFixed(1)} s`);
                    await breathe();
                }
                continue;
            }
            if (frames === 0 && sound) audio.filmAudioStart((range ? range.to - range.from : MAX_SOUND_SECONDS) + END_CARD_SECONDS, step * dt);
            viewAt?.(step * dt);
            game.filmFrame(dt, !every);
            if (grid && sheetCtx) {
                game.drawFilmViews(game.replayCameraViews, (i) =>
                    sheetCtx.drawImage(canvas, (i % grid.cols) * tile.width, Math.floor(i / grid.cols) * tile.height, tile.width, tile.height),
                );
            }
            await addFrame(sheet ?? dissolved(step * dt));
            // the frame's sounds started at its time; the soundtrack renders on to the next
            if (sound) await audio.filmAudioStep(dt);
            if (frames % 10 === 0) {
                const of = range ? ` of ${((to - from) * dt).toFixed(1)} s` : ' of battle';
                progress.set(`${kind === 'preview' ? 'Preview of' : kind === 'short' ? 'Short of' : kind === '2k' ? '2K of' : 'Filming'} round ${round}… ${(frames * dt).toFixed(1)} s${of}`);
                await breathe();
            }
        }
        if (frames === 0 && !progress.cancelled()) throw new Error('the chosen part lies after the battle ended');
        if (progress.cancelled()) {
            await output.cancel();
            return { ok: false, reason: 'Cancelled.' };
        }
        if (endCard) {
            // the picture to fade from: the battle going on under the card, or how it ended
            const t0 = (from + frames) * dt;
            if (!filming()) {
                game.filmRedraw();
                endCard.from(canvas);
            }
            for (let i = 1; i <= END_CARD_SECONDS * fps; i++) {
                if (i <= END_FADE_SECONDS * fps && filming()) {
                    const t = t0 + (i - 1) * dt;
                    viewAt?.(t);
                    game.filmFrame(dt);
                    endCard.from(dissolved(t));
                }
                endCard.draw(i * dt);
                await addFrame(endCard.canvas);
                if (sound) await audio.filmAudioStep(dt);
            }
        }
        if (sound) {
            progress.set('Adding the sound…');
            const parts = await audio.filmAudioFinish(frames * dt);
            if (parts && endCard) for (const part of [parts.sfx, parts.music]) fadeOutUnderCard(part);
            if (parts && kind === 'preview') previewSound = parts;
            if (parts && sound.mix) {
                await sound.mix.add(mixOf(parts, mix));
                if (sound.apart) {
                    await sound.apart.sfx.add(parts.sfx);
                    await sound.apart.music.add(parts.music);
                }
            }
        }
        progress.set('Writing the file…');
        await output.finalize();
        finished = true;
        if (grid) grid.sense = game.filmSense;
        if (kind === 'preview') {
            return { ok: true, file: null, video: new Blob([target.buffer!], { type: 'video/mp4' }), seconds: frames * dt, sound: previewSound, shots: every ? game.replayCameraShots : [game.filmCameraSamples], grid, took: (performance.now() - startedAt) / 1000 };
        }
        const file = filenameFor(round, kind);
        download(target.buffer!, file);
        return { ok: true, file, video: null, seconds: frames * dt, sound: null, shots: [], grid: null, took: 0 };
    } catch (err) {
        if (!finished) await output.cancel().catch(() => undefined);
        return { ok: false, reason: err instanceof Error ? err.message : String(err) };
    } finally {
        progress.remove();
        audio.filmAudioEnd();
        game.endFilm();
    }
}
