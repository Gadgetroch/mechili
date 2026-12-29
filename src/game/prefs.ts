/** Player preferences, persisted in localStorage (not match state). */

import { steam } from 'steam-electron-build/native';

import { detectDeviceLanguage, matchSteamGameLanguage } from '../i18n/detect';
import type { LanguageId } from '../i18n/languages';
import { isLanguageId, LANGUAGE_IDS } from '../i18n/languages';

/** Languages the spoken lines ship in (`assets/audio/<lang>/`; English is the shared base). */
export const VOICE_LANGUAGES = ['en', 'de', 'es', 'ru', 'zh'] as const satisfies readonly LanguageId[];
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];
import { probeHardware, probeMobile, type HardwareProbe } from './hardwareTier';
import { touchFirstDevice } from './inputCapabilities';
import { isUserStorageKey } from './userStorage';

/** Outer world / forests / terrain detail ('off' also disables all weather FX). */
export type SceneryQuality = 'ultra' | 'high' | 'medium' | 'low' | 'off';
/** Battlefield ground texture + sand / blood / scorch wear. */
export type GroundEffectsQuality = 'high' | 'medium' | 'low' | 'off';
/** Combat fire VFX density (visual only — never affects sim). */
export type FireVfxQuality = 'ultra' | 'high' | 'medium' | 'low' | 'off';
/** Blood spray / gib particle volume (visual only; ground stains are groundEffects). */
export type BloodFxQuality = 'off' | 'low' | 'medium' | 'high' | 'ultra';
/**
 * Buildings (visual only; the sim's are the same on every level):
 * - off: they sink into themselves when razed
 * - low: they fall apart in a few large pieces
 * - high: blasts and flames leave holes as well, more pieces; walls and gates fall apart too
 * - ultra: more holes and pieces
 */
export type BuildingDamageQuality = 'off' | 'low' | 'high' | 'ultra';
/** Stuck arrow / ballista shafts left in units & dirt after hits (visual only). */
export type StuckProjectilesQuality = 'off' | 'low' | 'medium' | 'high' | 'ultra';
/** Screen-edge vignette (post-process; visual only). */
export type VignetteQuality = 'off' | 'high' | 'ultra';
/** Selective bloom on bright emissives / fire (post-process; visual only). */
export type BloomQuality = 'off' | 'high' | 'ultra';
/** Screen-space AO — grounds units/buildings on the board (visual only). */
/**
 * The picture's resolution at most, as the height of a 16:9 picture with as many pixels
 * ('native': the screen's own, no cap). See effectiveDpr.
 */
export type MaxResolution = 'native' | '2160' | '1440' | '1080' | '900' | '720' | '540';
/** from the most pixels down */
export const MAX_RESOLUTIONS: readonly MaxResolution[] = ['native', '2160', '1440', '1080', '900', '720', '540'];

/** how many pixels a step allows (16:9 at that height) */
export function maxResolutionPixels(step: MaxResolution): number {
    if (step === 'native') return Infinity;
    const h = Number(step);
    return Math.round((h * 16) / 9) * h;
}

export type AoQuality = 'off' | 'high' | 'ultra';
/**
 * The interface's own animations and particles (coins, sparks, burning cards — uiFx.ts).
 * off: short fades only; low: animations and a few particles; high: everything.
 * The system's "reduce motion" counts as off whatever is set.
 */
export type UiEffectsQuality = 'off' | 'low' | 'high';
export const UI_EFFECTS_LEVELS: readonly UiEffectsQuality[] = ['off', 'low', 'high'];

/**
 * Fire VFX tiers (for tuning):
 *
 * | tier   | tongues (max) | fill rule | extras |
 * |--------|---------------|-----------|--------|
 * | off    | — | tint only | — |
 * | low    | — | particles | light sparks |
 * | medium | 1024 | **1+ tongue per fire cell** (extras if budget allows) | smoke |
 * | high   | 2048 | same, denser extras on small blazes | heavy + smoke |
 *
 * Coverage comes first: every burning hazard cell gets a billboard whenever
 * cell count ≤ maxTongues (typical oil spills fit). Only pathological mega-blazes
 * thin cells, and then tongues widen to close gaps.
 * Sim oil/fire hitboxes are always the same — quality is visual only.
 */

export const CAMERA_SHAKE_LEVELS = ['off', 'subtle', 'normal', 'strong'] as const;
export type CameraShake = (typeof CAMERA_SHAKE_LEVELS)[number];
/** the camera's easing (engine/cameraControls.ts CAMERA_SMOOTHING_TUNING) — off = as direct as before */
export const CAMERA_SMOOTHING_LEVELS = ['off', 'normal', 'strong'] as const;
export type CameraSmoothingLevel = (typeof CAMERA_SMOOTHING_LEVELS)[number];

export const PACK_PICKUPS = ['mixed', 'fast', 'classic'] as const;
export type PackPickup = (typeof PACK_PICKUPS)[number];

export interface Prefs {
    /** show the in-match (combat) chat at all: bar, bubbles, messages */
    combatChat: boolean;
    /** the hall may ask "someone is online — up for a game?" and show who waits (steamHall / webHall) */
    hallNotices: boolean;
    /** Master mute — silences sfx, music, and ui. */
    audioMuted: boolean;
    /** replays (and their films): the camera follows the fighting by itself (battleCamera.ts) */
    autoBattleCamera: boolean;
    /** a replay's preview is taken from all its cameras at once, to cut between them (replayFilm.ts) */
    multiCameraPreview: boolean;
    /** camera shake on big hits (stronghold collapse, tower blasts, …) — scales its strength (screenShake.ts) */
    cameraShake: CameraShake;
    /** keys / edge scrolling / Q-E run up and coast, the wheel zoom glides (dragging stays direct) */
    cameraSmoothing: CameraSmoothingLevel;
    /** Master gain 0..1 (applied after mute). */
    masterVolume: number;
    /** Combat / world SFX group gain 0..1. */
    sfxVolume: number;
    /** Music bed group gain 0..1. */
    musicVolume: number;
    /** UI click / confirm group gain 0..1. */
    uiVolume: number;
    /** Spoken unit + commander VO (select, death, pick, win). Off = silence those only. */
    voicesEnabled: boolean;
    /** no sound while the window is in the background (alt-tabbed, minimised, another tab) */
    muteInBackground: boolean;
    /** Steam Controller / Deck: the left trackpad moves the cursor, the right one the camera (default: the other way) */
    swapTrackpads: boolean;
    /** moving a pack: 'fast' — one click selects and picks it up; 'classic' — click to select, click again to pick up;
     *  'mixed' — units fast, buildings (walls, towers, …) classic */
    packPickup: PackPickup;
    /** the same in the scenario editor (its test battles too): by default one click only selects */
    packPickupEditor: PackPickup;
    /** saved since 'mixed' exists: a stored 'fast' without it was only the old default (see prefs()) */
    packPickupMixed: true;
    /** Language of the spoken lines, independent of the UI language (English until the dubs match its variety). */
    voiceLanguage: VoiceLanguage;
    /**
     * Outer world quality. Applies immediately (rebuilds scenery mid-match).
     * - ultra: dense forest + Tripo on the board, dense mountain grid + future cliff sculpt
     * - high: dense forests outside the board + Tripo on the board
     * - medium: billboard forest (no low-poly cones; no tree blob shadows)
     * - low: flat board + flat green world, no decoration
     */
    scenery: SceneryQuality;
    /**
     * Cosmetic ground wear (sand footprints, blood, scorch). Does not gate
     * oil/fire puddles — those are always drawn (gameplay-relevant).
     * - high: footprints + blood + scorch, ~12 Hz mask upload
     * - medium: footprints + scorch, lighter / slower updates
     * - low / off: no wear mask work
     */
    groundEffects: GroundEffectsQuality;
    /** Optional fire VFX on top of always-on oil/fire ground tint (see FireVfxQuality). */
    fireVfx: FireVfxQuality;
    /**
     * Blood spray / gib particle volume (visual only). Ground blood stains are
     * governed by {@link groundEffects}; this only scales the airborne gore.
     * - off: no blood particles
     * - low → ultra: rising particle counts; ultra throws full fountains
     */
    bloodFx: BloodFxQuality;
    /**
     * Arrows / ballista bolts that remain stuck after a hit (visual only).
     * - off: none
     * - low: up to 32
     * - high: up to 128
     */
    stuckProjectiles: StuckProjectilesQuality;
    /** Holes in buildings and how they fall apart (see BuildingDamageQuality). */
    buildingDamage: BuildingDamageQuality;
    /**
     * The 3D picture's resolution at most (see {@link MaxResolution}): a window that has fewer
     * pixels draws at its own; a bigger one (a 4K monitor, full screen) is drawn at this many
     * pixels and scaled up. Not part of the presets — how many pixels a machine manages depends
     * on its screen, not on how pretty the picture is.
     */
    maxResolution: MaxResolution;
    /** In-match debug overlay (FPS, timings, sync state). Was ?debug only. */
    debugOverlay: boolean;
    /** HTML UI zoom multiplier on top of the automatic high-DPI factor (Electron only). */
    uiScale: 0.25 | 0.5 | 0.75 | 1 | 1.25 | 1.5 | 2;
    /**
     * Sun shadow quality (visual only).
     * - off: no shadows
     * - low: blob discs under units (no shadow-map pass)
     * - medium: 1024 PCF map, structures only
     * - high: 2048 soft map, all units
     * - ultra: up to 4096 soft map, all units, wider penumbra, and the board's relief shadows itself
     */
    shadows: ShadowQuality;
    /** When false, dead/wrecked mechs are not drawn (still revive next round). */
    renderDeadUnits: boolean;
    /**
     * MSAA on the 3D canvas. Read once at renderer creation, so a change
     * takes effect with the next match (mobile tile GPUs pay a real cost).
     */
    antialias: boolean;
    /**
     * Soft darkening toward screen edges (post-process). Battle only.
     * - off: skip this pass
     * - high / ultra: stronger rim
     */
    vignette: VignetteQuality;
    /**
     * Selective bloom on bright pixels (fire, magic, sun). Battle only.
     * - off: skip this pass (and the composer when vignette/AO are also off)
     * - high / ultra: tighter → wider glow
     */
    bloom: BloomQuality;
    /**
     * Screen-space ambient occlusion (post-process). Applies in build + battle.
     * Soft contact shading so units/buildings read against the grass.
     */
    ao: AoQuality;
    /** The interface's animations and particles (see {@link UiEffectsQuality}). */
    uiEffects: UiEffectsQuality;
    /**
     * Player-chosen control scheme override.
     * 'auto' follows the live-detected input method (see game/inputCapabilities.ts);
     * the others pin the HUD/camera/placement input language regardless of
     * what device last generated an event.
     */
    controlScheme: ControlScheme;
    /**
     * UI language (also selects the typeface: Marcellus by default; Exo 2 / Noto only when needed).
     * First-run default: Steam game language when available, else device language.
     */
    language: LanguageId;
    /**
     * How Matchmaking / Custom host finds opponents.
     * steam / matchmaking / lan — only that path (fails clearly if unavailable).
     */
    multiplayerTransport: 'steam' | 'matchmaking' | 'lan';
    /**
     * True once the player picks a connection themselves. Until then the boot
     * check is free to move off an unavailable default — a stored value nobody
     * chose is a guess, and stranding someone on "Steam" because Steam was not
     * running at first launch is worse than quietly using what works.
     */
    transportChosen: boolean;
    /**
     * One-shot flag: a touch-first device has had its starting preset chosen
     * (see probeMobile — 'medium' on a modern phone, 'low' on older hardware,
     * which desktop-grade settings can exhaust). Never re-applied, so the
     * player's own choices stick.
     */
    mobileTuned: boolean;
}

export type ControlScheme = 'auto' | 'mouse' | 'touch' | 'gamepad';

/** Sun shadow map quality (visual only). */
export type ShadowQuality = 'off' | 'low' | 'medium' | 'high' | 'ultra';

/**
 * One-click graphics bundles: Minimal → Ultra.
 * Post FX (vignette / bloom / AO) start at High; Ultra is never auto-picked.
 */
export type GraphicsPreset = 'minimal' | 'low' | 'medium' | 'high' | 'ultra';

export const GRAPHICS_PRESET_IDS: readonly GraphicsPreset[] = [
    'minimal',
    'low',
    'medium',
    'high',
    'ultra',
] as const;

export type GraphicsPresetValues = Pick<
    Prefs,
    | 'scenery'
    | 'groundEffects'
    | 'fireVfx'
    | 'bloodFx'
    | 'stuckProjectiles'
    | 'buildingDamage'
    | 'shadows'
    | 'renderDeadUnits'
    | 'antialias'
    | 'vignette'
    | 'bloom'
    | 'ao'
    | 'uiEffects'
>;

// Each preset's settings follow its name: 'medium' is medium scenery, medium ground effects and
// so on (where a setting has no such level, the nearest one below). The presets used to sit one
// step up from their names — 'medium' was high scenery — so picking Medium changed nothing a
// player could see in the scenery list.
export const GRAPHICS_PRESETS: Record<GraphicsPreset, GraphicsPresetValues> = {
    // the floor for weak / software GPUs
    minimal: {
        scenery: 'low',
        groundEffects: 'off',
        fireVfx: 'off',
        bloodFx: 'off',
        stuckProjectiles: 'off',
        buildingDamage: 'off',
        shadows: 'off',
        renderDeadUnits: false,
        antialias: false,
        vignette: 'off',
        bloom: 'off',
        ao: 'off',
        uiEffects: 'off',
    },
    low: {
        scenery: 'low',
        groundEffects: 'low',
        fireVfx: 'low',
        bloodFx: 'low',
        stuckProjectiles: 'off',
        buildingDamage: 'off',
        shadows: 'low',
        renderDeadUnits: false,
        antialias: false,
        vignette: 'off',
        bloom: 'off',
        ao: 'off',
        uiEffects: 'low',
    },
    medium: {
        scenery: 'medium',
        groundEffects: 'medium',
        fireVfx: 'medium',
        bloodFx: 'medium',
        stuckProjectiles: 'low',
        buildingDamage: 'off',
        shadows: 'medium',
        renderDeadUnits: true,
        antialias: true,
        vignette: 'off',
        bloom: 'off',
        ao: 'off',
        uiEffects: 'high',
    },
    // with the cinematic post (vignette / bloom / quarter-res AO)
    high: {
        scenery: 'high',
        groundEffects: 'high',
        fireVfx: 'high',
        bloodFx: 'high',
        stuckProjectiles: 'medium',
        buildingDamage: 'high',
        shadows: 'high',
        renderDeadUnits: true,
        antialias: true,
        vignette: 'high',
        bloom: 'high',
        // quarter-resolution AO: grounding at a fraction of the medium cost
        ao: 'high',
        uiEffects: 'high',
    },
    ultra: {
        scenery: 'ultra',
        groundEffects: 'high',
        fireVfx: 'ultra',
        bloodFx: 'ultra',
        stuckProjectiles: 'high',
        buildingDamage: 'ultra',
        shadows: 'ultra',
        renderDeadUnits: true,
        antialias: true,
        vignette: 'ultra',
        bloom: 'ultra',
        ao: 'ultra',
        uiEffects: 'high',
    },
};

/** Returns the matching preset, or null when the user has mixed custom values. */
export function detectGraphicsPreset(p: Prefs = prefs()): GraphicsPreset | null {
    for (const id of GRAPHICS_PRESET_IDS) {
        const v = GRAPHICS_PRESETS[id];
        if (
            p.scenery === v.scenery &&
            p.groundEffects === v.groundEffects &&
            p.fireVfx === v.fireVfx &&
            p.bloodFx === v.bloodFx &&
            p.stuckProjectiles === v.stuckProjectiles &&
            p.buildingDamage === v.buildingDamage &&
            p.shadows === v.shadows &&
            p.renderDeadUnits === v.renderDeadUnits &&
            p.antialias === v.antialias &&
            p.vignette === v.vignette &&
            p.bloom === v.bloom &&
            p.ao === v.ao &&
            p.uiEffects === v.uiEffects
        ) {
            return id;
        }
    }
    return null;
}

/** Max stuck bolt instances for the current graphics setting. */
export function stuckProjectileCap(
    quality: StuckProjectilesQuality = prefs().stuckProjectiles,
): number {
    if (quality === 'ultra') return 16384;
    if (quality === 'high') return 1024;
    if (quality === 'medium') return 512;
    if (quality === 'low') return 32;
    return 0;
}

/**
 * The render resolution a device starts on, by the preset its hardware probe chose — only at a
 * first launch (and Reset): the presets themselves leave the resolution alone. How many pixels a
 * machine can draw depends on its screen and window, not on how pretty the picture is (Ultra at
 * 50 % on a 4K monitor is a fair choice).
 */
export const PRESET_MAX_RESOLUTION: Record<GraphicsPreset, MaxResolution> = {
    minimal: '720',
    low: '900',
    medium: '1080',
    high: '1080',
    ultra: 'native',
};

/** the probe's preset and its starting resolution (first launch, Reset) */
function probedGraphics(preset: GraphicsPreset): Partial<Prefs> {
    return { ...GRAPHICS_PRESETS[preset], maxResolution: PRESET_MAX_RESOLUTION[preset] };
}

export function applyGraphicsPreset(preset: GraphicsPreset): Promise<void> {
    return updatePrefs(GRAPHICS_PRESETS[preset]);
}

const KEY = 'mechili-prefs';

/** What the first-run probe decided, or null when prefs were already stored.
 *  Surfaced for the debug overlay and for answering "why does it look like
 *  that on my machine". */
let lastHardwareProbe: HardwareProbe | null = null;
export function hardwareProbe(): HardwareProbe | null {
    return lastHardwareProbe;
}

/**
 * True when the loaded prefs JSON already had a `language` field.
 * Used so Steam game language only fills a missing first-run default —
 * never overwrites a player (or cloud-restored) choice.
 */
let storedHadLanguage = false;
const DEFAULTS: Prefs = {
    combatChat: true,
    hallNotices: true,
    audioMuted: false,
    autoBattleCamera: true,
    multiCameraPreview: false,
    cameraShake: 'normal',
    cameraSmoothing: 'normal',
    masterVolume: 1,
    sfxVolume: 1,
    musicVolume: 0.7,
    uiVolume: 1,
    voicesEnabled: true,
    muteInBackground: true,
    swapTrackpads: false,
    packPickup: 'mixed',
    packPickupEditor: 'classic',
    packPickupMixed: true,
    voiceLanguage: 'en',
    ...GRAPHICS_PRESETS.medium,
    maxResolution: '1080',
    controlScheme: 'auto',
    language: detectDeviceLanguage(),
    uiScale: 1,
    debugOverlay: false,
    // Steam builds default to Steam lobbies, the browser to the web backend.
    // Read once at load: the preload defines window.steam before any renderer
    // code runs, and resolveMultiplayerTransport never silently falls back, so
    // a wrong default here strands the player rather than degrading.
    multiplayerTransport: steam.isAvailable() ? 'steam' : 'matchmaking',
    transportChosen: false,
    mobileTuned: false,
};

let cached: Prefs | null = null;
const listeners: (() => void | Promise<void>)[] = [];

function migrateScenery(raw: unknown): SceneryQuality {
    if (raw === 'ultra' || raw === 'high' || raw === 'medium' || raw === 'low' || raw === 'off') {
        return raw;
    }
    if (raw === 'full') return 'medium'; // former default look
    if (raw === 'minimal') return 'low';
    return DEFAULTS.scenery;
}

function migrateGroundEffects(raw: unknown): GroundEffectsQuality {
    if (raw === 'high' || raw === 'medium' || raw === 'low' || raw === 'off') return raw;
    if (raw === 'ultra' || raw === 'full') return 'high'; // former top tier names
    return DEFAULTS.groundEffects;
}

function migrateFireVfx(raw: unknown): FireVfxQuality {
    if (raw === 'ultra' || raw === 'high' || raw === 'medium' || raw === 'low' || raw === 'off') return raw;
    return DEFAULTS.fireVfx;
}

/** the level the presets give buildings along with this fire */
export function buildingDamageBeside(fire: FireVfxQuality): BuildingDamageQuality {
    return fire === 'ultra' || fire === 'high' ? fire : 'off';
}

function migrateBloodFx(raw: unknown): BloodFxQuality {
    if (raw === 'off' || raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'ultra') {
        return raw;
    }
    return DEFAULTS.bloodFx;
}

function migrateShadowQuality(raw: unknown): ShadowQuality {
    if (raw === 'off' || raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'ultra') {
        return raw;
    }
    if (raw === 'structures') return 'low';
    if (raw === 'all') return 'high';
    return DEFAULTS.shadows;
}

/** Collapse former low/medium tiers onto high (current ladder: off / high / ultra). */
function migratePostTier(raw: unknown, fallback: VignetteQuality | BloomQuality): VignetteQuality | BloomQuality {
    if (raw === 'off' || raw === 'high' || raw === 'ultra') return raw;
    if (raw === 'low' || raw === 'medium') return 'high';
    return fallback;
}

function migrateVignette(raw: unknown): VignetteQuality {
    return migratePostTier(raw, DEFAULTS.vignette) as VignetteQuality;
}

function migrateBloom(raw: unknown): BloomQuality {
    return migratePostTier(raw, DEFAULTS.bloom) as BloomQuality;
}

function migrateAo(raw: unknown): AoQuality {
    if (raw === 'off' || raw === 'high' || raw === 'ultra') return raw;
    // the former low (quarter size, the high preset's) and medium steps: now high
    if (raw === 'low' || raw === 'medium') return 'high';
    return DEFAULTS.ao;
}

function normalizePrefs(p: Prefs & { unitShadows?: unknown }): Prefs {
    p.scenery = migrateScenery(p.scenery);
    p.groundEffects = migrateGroundEffects(p.groundEffects);
    p.fireVfx = migrateFireVfx(p.fireVfx);
    p.bloodFx = migrateBloodFx(p.bloodFx);
    p.vignette = migrateVignette(p.vignette);
    p.bloom = migrateBloom(p.bloom);
    p.ao = migrateAo(p.ao);
    if (
        p.stuckProjectiles !== 'off' &&
        p.stuckProjectiles !== 'low' &&
        p.stuckProjectiles !== 'medium' &&
        p.stuckProjectiles !== 'high' &&
        p.stuckProjectiles !== 'ultra'
    ) {
        p.stuckProjectiles = DEFAULTS.stuckProjectiles;
    }
    if (!['off', 'low', 'high', 'ultra'].includes(p.buildingDamage)) p.buildingDamage = DEFAULTS.buildingDamage;
    if (p.shadows === undefined && p.unitShadows !== undefined) {
        p.shadows = migrateShadowQuality(p.unitShadows);
    }
    p.shadows = migrateShadowQuality(p.shadows);
    delete p.unitShadows;
    if (
        p.fireVfx !== 'ultra' &&
        p.fireVfx !== 'high' &&
        p.fireVfx !== 'medium' &&
        p.fireVfx !== 'low' &&
        p.fireVfx !== 'off'
    ) {
        p.fireVfx = DEFAULTS.fireVfx;
    }
    if (!MAX_RESOLUTIONS.includes(p.maxResolution)) p.maxResolution = DEFAULTS.maxResolution;
    if (![0.25, 0.5, 0.75, 1, 1.25, 1.5, 2].includes(p.uiScale)) p.uiScale = DEFAULTS.uiScale;
    if (typeof p.debugOverlay !== 'boolean') p.debugOverlay = DEFAULTS.debugOverlay;
    if (typeof p.transportChosen !== 'boolean') p.transportChosen = DEFAULTS.transportChosen;
    if (
        p.shadows !== 'off' &&
        p.shadows !== 'low' &&
        p.shadows !== 'medium' &&
        p.shadows !== 'high' &&
        p.shadows !== 'ultra'
    ) {
        p.shadows = DEFAULTS.shadows;
    }
    if (typeof p.renderDeadUnits !== 'boolean') p.renderDeadUnits = true;
    if (typeof p.antialias !== 'boolean') p.antialias = DEFAULTS.antialias;
    if (p.vignette !== 'off' && p.vignette !== 'high' && p.vignette !== 'ultra') {
        p.vignette = DEFAULTS.vignette;
    }
    if (p.bloom !== 'off' && p.bloom !== 'high' && p.bloom !== 'ultra') {
        p.bloom = DEFAULTS.bloom;
    }
    if (p.ao !== 'off' && p.ao !== 'high' && p.ao !== 'ultra') {
        p.ao = DEFAULTS.ao;
    }
    if (typeof p.mobileTuned !== 'boolean') p.mobileTuned = false;
    if (
        p.controlScheme !== 'auto' &&
        p.controlScheme !== 'mouse' &&
        p.controlScheme !== 'touch' &&
        p.controlScheme !== 'gamepad'
    ) {
        p.controlScheme = DEFAULTS.controlScheme;
    }
    // Font picker retired — language owns the typeface. Drop legacy uiFont.
    const legacy = p as Prefs & { uiFont?: unknown };
    delete legacy.uiFont;
    if (!isLanguageId(p.language)) {
        p.language = detectDeviceLanguage();
    }
    // Former 'auto' pref → concrete Web path (no silent transport picking).
    if ((p.multiplayerTransport as string) === 'auto') {
        p.multiplayerTransport = 'matchmaking';
    }
    if (
        p.multiplayerTransport !== 'steam' &&
        p.multiplayerTransport !== 'matchmaking' &&
        p.multiplayerTransport !== 'lan'
    ) {
        p.multiplayerTransport = DEFAULTS.multiplayerTransport;
    }
    return p;
}

/** True when mountains / forests / textured ground are enabled. */
export function sceneryDetailed(quality: SceneryQuality = prefs().scenery): boolean {
    return quality !== 'low' && quality !== 'off';
}

/**
 * Multiplier on blood-particle counts for the current setting. 0 = off (no
 * blood particles). Ultra throws full fountains; low keeps it sparse.
 */
export function bloodParticleScale(quality: BloodFxQuality = prefs().bloodFx): number {
    switch (quality) {
        case 'off':
            return 0;
        case 'low':
            return 0.4;
        case 'medium':
            return 0.75;
        case 'high':
            return 1.3;
        case 'ultra':
            return 4.8;
    }
}

/**
 * Energy multiplier on blood spray — scales launch speed, upward throw, and
 * random spread together. Lower tiers keep blood low and tight (a subdued
 * spatter); high and ultra let it fountain up and fan out.
 */
export function bloodIntensityScale(quality: BloodFxQuality = prefs().bloodFx): number {
    switch (quality) {
        case 'off':
        case 'low':
            return 0.45;
        case 'medium':
            return 0.7;
        case 'high':
        case 'ultra':
            return 1;
    }
}

/** True when the weather system runs (fog, clouds, rain, stars, day/night). */
export function sceneryWeatherFx(quality: SceneryQuality = prefs().scenery): boolean {
    return quality !== 'off';
}

/** Shadow-map edge length for the current scenery tier (upper cap for shadows). */
export function sceneryShadowMapSize(quality: SceneryQuality = prefs().scenery): number {
    if (quality === 'ultra' || quality === 'high') return 4096;
    if (quality === 'medium') return 2048;
    return 1024;
}

/** Effective sun shadow-map resolution for a shadow tier + scenery cap. */
export function shadowMapSize(
    tier: ShadowQuality = prefs().shadows,
    scenery: SceneryQuality = prefs().scenery,
): number {
    const cap = sceneryShadowMapSize(scenery);
    switch (tier) {
        case 'medium':
            return Math.min(1024, cap);
        case 'high':
            return Math.min(2048, cap);
        case 'ultra':
            return cap;
        default:
            return 512;
    }
}

/** True when units get cheap ground discs (low: all units; medium: units the
 *  shadow map skips — only structures cast there). */
export function shadowUsesBlobs(tier: ShadowQuality = prefs().shadows): boolean {
    return tier === 'low' || tier === 'medium';
}

/** True when the directional-light shadow map is rendered. */
export function shadowUsesMap(tier: ShadowQuality = prefs().shadows): boolean {
    return tier === 'medium' || tier === 'high' || tier === 'ultra';
}

/** PCF soft penumbra radius (high / ultra only). */
export function shadowSoftRadius(tier: ShadowQuality = prefs().shadows): number {
    return tier === 'ultra' ? 4 : 2;
}

/**
 * Shadow-map refresh stride. Always 1: the sun direction lerps every frame
 * (weather), so a stale map vs live lighting made structures flicker. Medium
 * is a 1024 hard map with structure casters only — cheap enough to refresh
 * every frame.
 */
export function shadowUpdateStride(_tier: ShadowQuality = prefs().shadows): number {
    return 1;
}

/**
 * Camera far plane — outer ground covers the mountain ring plus a short
 * skirt; high/ultra must see the ring without hard clip.
 */
export function sceneryCameraFar(quality: SceneryQuality = prefs().scenery): number {
    if (quality === 'ultra' || quality === 'high') return 4800;
    if (quality === 'medium') return 2800;
    return 1400;
}

/**
 * Multiplier on weather fog distances so high/ultra haze doesn't eat mountains.
 */
export function sceneryFogScale(quality: SceneryQuality = prefs().scenery): number {
    if (quality === 'ultra' || quality === 'high') return 1.9;
    if (quality === 'medium') return 1.2;
    return 1;
}

/**
 * Strength of the ground-mist height fog (0 disables it entirely) and of the
 * forest fog cards.
 */
export function sceneryHeightFog(quality: SceneryQuality = prefs().scenery): number {
    if (quality === 'ultra') return 1.15;
    if (quality === 'high') return 1;
    if (quality === 'medium') return 0.55;
    return 0;
}

/**
 * Preset whose pre-post / pre-antialias fields match — for stored prefs that
 * predate those keys. Medium and High share the same world bundle (post differs
 * only), so Medium wins first and missing post keys stay off — the safer guess.
 */
function legacyPresetOf(p: Prefs): GraphicsPreset | null {
    for (const id of GRAPHICS_PRESET_IDS) {
        const v = GRAPHICS_PRESETS[id];
        if (
            p.scenery === v.scenery &&
            p.groundEffects === v.groundEffects &&
            p.fireVfx === v.fireVfx &&
            p.bloodFx === v.bloodFx &&
            p.stuckProjectiles === v.stuckProjectiles &&
            p.shadows === v.shadows &&
            p.renderDeadUnits === v.renderDeadUnits
        ) {
            return id;
        }
    }
    return null;
}

/**
 * Per-key sanitising for whatever the save file happens to contain.
 *
 * Deliberately LENIENT: the goal is that a setting is never lost to a
 * recoverable difference, and never crashes the game either way. A number that
 * arrived as a string is still that number; a value from a build with finer
 * steps than this one clamps to the nearest step we do have, rather than
 * snapping back to the default and throwing the player's choice away. Only a
 * genuinely unusable value — null, NaN, an object where a scalar belongs, a
 * word matching no option — falls back.
 *
 * Returning `undefined` means "keep the default". A key with no entry here is
 * ignored entirely, so forgetting to add one for a NEW setting fails safe:
 * the default stands instead of an unchecked value being adopted.
 *
 * Runs AFTER the migrations below, on their output — validating first would
 * discard the very shapes they exist to rescue.
 */
type Sanitizer = (v: unknown) => unknown;

function asBool(v: unknown): boolean | undefined {
    if (typeof v === 'boolean') return v;
    // tolerate the shapes JSON round-trips and hand-edits produce
    if (v === 'true' || v === 1) return true;
    if (v === 'false' || v === 0) return false;
    return undefined;
}

/** nearest allowed number — a finer step from a newer build lands next door */
function asNearest(allowed: readonly number[]): Sanitizer {
    return (v) => {
        const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
        if (!Number.isFinite(n)) return undefined;
        return allowed.reduce((best, o) => (Math.abs(o - n) < Math.abs(best - n) ? o : best));
    };
}

/** one of a fixed set of words, matched loosely (case, stray whitespace) */
function asWord(allowed: readonly string[]): Sanitizer {
    return (v) => {
        if (typeof v !== 'string') return undefined;
        const want = v.trim().toLowerCase();
        return allowed.find((o) => o.toLowerCase() === want);
    };
}

const QUALITY_5 = ['off', 'low', 'medium', 'high', 'ultra'] as const;
const QUALITY_4 = ['off', 'low', 'medium', 'high'] as const;

/** clamp a 0..1 slider; reject garbage */
function asUnitInterval(): Sanitizer {
    return (v) => {
        const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
        if (!Number.isFinite(n)) return undefined;
        return Math.max(0, Math.min(1, n));
    };
}

const SANITIZERS: Partial<Record<keyof Prefs, Sanitizer>> = {
    combatChat: asBool,
    hallNotices: asBool,
    audioMuted: asBool,
    autoBattleCamera: asBool,
    multiCameraPreview: asBool,
    cameraShake: asWord(CAMERA_SHAKE_LEVELS),
    cameraSmoothing: asWord(CAMERA_SMOOTHING_LEVELS),
    masterVolume: asUnitInterval(),
    sfxVolume: asUnitInterval(),
    musicVolume: asUnitInterval(),
    uiVolume: asUnitInterval(),
    voicesEnabled: asBool,
    muteInBackground: asBool,
    swapTrackpads: asBool,
    packPickup: asWord(PACK_PICKUPS),
    packPickupEditor: asWord(PACK_PICKUPS),
    voiceLanguage: asWord(VOICE_LANGUAGES),
    debugOverlay: asBool,
    renderDeadUnits: asBool,
    antialias: asBool,
    vignette: asWord(['off', 'high', 'ultra']),
    bloom: asWord(['off', 'high', 'ultra']),
    // low/medium: former steps, migrateAo turns them into high
    ao: asWord(['off', 'low', 'medium', 'high', 'ultra']),
    uiEffects: asWord(UI_EFFECTS_LEVELS),
    transportChosen: asBool,
    mobileTuned: asBool,
    maxResolution: asWord(MAX_RESOLUTIONS),
    uiScale: asNearest([0.25, 0.5, 0.75, 1, 1.25, 1.5, 2]),
    scenery: asWord(['ultra', 'high', 'medium', 'low', 'off']),
    groundEffects: asWord(QUALITY_4),
    fireVfx: asWord(QUALITY_5),
    bloodFx: asWord(QUALITY_5),
    stuckProjectiles: asWord(['off', 'low', 'medium', 'high', 'ultra']),
    buildingDamage: asWord(['off', 'low', 'high', 'ultra']),
    shadows: asWord(QUALITY_5),
    controlScheme: asWord(['auto', 'mouse', 'touch', 'gamepad']),
    language: asWord(LANGUAGE_IDS),
    multiplayerTransport: asWord(['steam', 'matchmaking', 'lan']),
};

/** Copy `candidate` over `into`, one key at a time, keeping the existing value
 *  wherever the stored one cannot be made sense of. */
function applySanitized(into: Prefs, candidate: Record<string, unknown>): void {
    for (const [key, raw] of Object.entries(candidate)) {
        const check = SANITIZERS[key as keyof Prefs];
        if (!check) continue;               // unknown / unvalidated key: ignore
        const ok = check(raw);
        if (ok !== undefined) (into as unknown as Record<string, unknown>)[key] = ok;
    }
}

export function prefs(): Prefs {
    if (!cached) {
        cached = { ...DEFAULTS };
        let hadStoredPrefs = false;
        try {
            const raw = localStorage.getItem(KEY);
            hadStoredPrefs = !!raw;
            if (raw) {
                const stored = JSON.parse(raw) as Partial<Prefs> & {
                    muteChat?: boolean;
                    scenery?: unknown;
                    unitShadows?: unknown;
                };
                storedHadLanguage = isLanguageId(stored.language);
                // Migrations first, sanitising second. They rescue shapes the
                // sanitisers would rightly reject ('full' scenery, unitShadows,
                // muteChat), so running them the other way round would discard
                // exactly the data they exist to carry forward.
                const candidate: Record<string, unknown> = { ...stored };
                // the former resolution settings (a cap on devicePixelRatio, then a fraction of
                // the screen): as many pixels as they gave on this screen
                if (candidate.maxResolution === undefined) {
                    const former = candidate as { dprCap?: unknown; renderScale?: unknown };
                    const scale = Number(former.renderScale);
                    const cap = Number(former.dprCap);
                    if (Number.isFinite(scale) && scale > 0) candidate.maxResolution = maxResolutionLike(scale);
                    else if (Number.isFinite(cap) && cap > 0) {
                        candidate.maxResolution = maxResolutionLike(cap >= 2 ? 1 : cap >= 1.5 ? 0.75 : cap >= 0.75 ? 0.5 : 0.33);
                    }
                }
                candidate.scenery = migrateScenery(stored.scenery);
                candidate.groundEffects = migrateGroundEffects(stored.groundEffects);
                candidate.fireVfx = migrateFireVfx(stored.fireVfx);
                // newer than the stored prefs: as the presets pair it with the fire
                candidate.buildingDamage ??= buildingDamageBeside(migrateFireVfx(stored.fireVfx));
                if (stored.vignette !== undefined) {
                    candidate.vignette = migrateVignette(stored.vignette);
                }
                if (stored.bloom !== undefined) {
                    candidate.bloom = migrateBloom(stored.bloom);
                }
                if (stored.ao !== undefined) {
                    candidate.ao = migrateAo(stored.ao);
                }
                if (stored.shadows === undefined && stored.unitShadows !== undefined) {
                    candidate.shadows = migrateShadowQuality(stored.unitShadows);
                }
                // migrate the old "mute opponent chat" flag
                if (stored.muteChat !== undefined && stored.combatChat === undefined) {
                    candidate.combatChat = !stored.muteChat;
                }
                // 'fast' was the default, saved along with any other setting: on to the new default
                if (stored.packPickup === 'fast' && !stored.packPickupMixed) delete candidate.packPickup;
                // the one gate into `cached`: anything unusable leaves the
                // default in place instead of being adopted
                applySanitized(cached, candidate);
                // prefs saved before the antialias field: keep the user's
                // preset intact if they were on one, otherwise stay smooth.
                // Last, because it reads the finished `cached`.
                if (stored.antialias === undefined) {
                    const legacy = legacyPresetOf(cached);
                    if (legacy) cached.antialias = GRAPHICS_PRESETS[legacy].antialias;
                }
                // Post passes (vignette / bloom / AO): DEFAULTS is medium (post
                // off). A pref file that predates the keys must not inherit High
                // post from a later default — recognisable world bundles map via
                // legacyPresetOf (Medium before High → off); custom → off.
                if (stored.vignette === undefined) {
                    const legacy = legacyPresetOf(cached);
                    cached.vignette = legacy ? GRAPHICS_PRESETS[legacy].vignette : 'off';
                }
                if (stored.bloom === undefined) {
                    const legacy = legacyPresetOf(cached);
                    cached.bloom = legacy ? GRAPHICS_PRESETS[legacy].bloom : 'off';
                }
                if (stored.ao === undefined) {
                    const legacy = legacyPresetOf(cached);
                    cached.ao = legacy ? GRAPHICS_PRESETS[legacy].ao : 'off';
                }
                // older than the UI effects: as the preset they were on pairs them (custom: all)
                if (stored.uiEffects === undefined) {
                    const legacy = legacyPresetOf(cached);
                    cached.uiEffects = legacy ? GRAPHICS_PRESETS[legacy].uiEffects : 'high';
                }
            }
        } catch {
            /* private browsing */
        }
        // phones/tablets get a probed preset once — first run, and also for
        // prefs stored back when only desktop-grade settings existed
        if (touchFirstDevice() && !cached.mobileTuned) {
            // Modern phones land on Low (former Medium); older on Minimal.
            const probe = probeMobile();
            Object.assign(cached, probedGraphics(probe.preset));
            cached.mobileTuned = true;
            lastHardwareProbe = probe;
        } else if (!hadStoredPrefs) {
            // Fresh profile only — a first launch, or straight after Reset.
            // Gated on "nothing was stored" rather than a flag so it can never
            // overrule a preference that already exists: the moment prefs are
            // saved, this stops running. It also means Reset re-probes, which
            // is what someone asking for defaults back would expect.
            const probe = probeHardware();
            Object.assign(cached, probedGraphics(probe.preset));
            lastHardwareProbe = probe;
        }
        normalizePrefs(cached);
    }
    return cached;
}

/**
 * `patch` in effect for a while, NOT saved (the stored settings stay the
 * player's): a replay film draws at Ultra. Returns the undo, which puts the
 * previous values back (and stores those, should anything have saved the
 * patched ones meanwhile).
 */
export function overridePrefs(patch: Partial<Prefs>): () => void {
    const p = prefs();
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, p[k as keyof Prefs]])) as Partial<Prefs>;
    Object.assign(p, patch);
    normalizePrefs(p);
    for (const listener of [...listeners]) listener();
    return () => updatePrefs(before);
}

/** Settles once every listener is done with the change (a running match rebuilds its scenery). */
export function updatePrefs(patch: Partial<Prefs>): Promise<void> {
    Object.assign(prefs(), patch);
    normalizePrefs(prefs());
    if (patch.language !== undefined && isLanguageId(prefs().language)) {
        storedHadLanguage = true;
    }
    try {
        localStorage.setItem(KEY, JSON.stringify(prefs()));
    } catch {
        /* ignore */
    }
    return Promise.all([...listeners].map((listener) => listener())).then(() => {});
}

/**
 * First-run only: prefer Steam's game language over navigator when Steam is
 * available and no language was stored yet (including after cloud mirror).
 * Web / no-Steam builds keep detectDeviceLanguage(). Never overrides a saved
 * Settings choice.
 */
export async function applySteamLanguageDefault(): Promise<LanguageId> {
    const p = prefs();
    if (storedHadLanguage) return p.language;
    if (!steam.isAvailable() || typeof steam.getCurrentGameLanguage !== 'function') {
        return p.language;
    }
    try {
        const steamName = await steam.getCurrentGameLanguage();
        const mapped = matchSteamGameLanguage(steamName);
        if (mapped) {
            updatePrefs({ language: mapped });
            return mapped;
        }
    } catch {
        /* Steam API missing / failed — keep navigator default */
    }
    return p.language;
}

/**
 * Wipe settings localStorage (prefs + other mechili-* keys) and restore defaults.
 * Keeps identity in user.sav (`mechili-user-*`) and the open-track auth token.
 */
/** `melodan-` keys that are settings, cleared by "Reset all settings" (see seatChips.ts, matchSettings.ts PRACTICE_KEY) */
const SETTINGS_KEYS_MELODAN: readonly string[] = ['melodan-seat-chips', 'melodan-practice'];

export function resetSettingsStorage(): void {
    try {
        const doomed: string[] = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && key.startsWith('mechili-') && !isUserStorageKey(key) && key !== 'mechili-open-auth') {
                doomed.push(key);
            }
            // newer settings under the game's new name — the lobby's remembered seat chips
            // (AI strength / style, army) and the Practice room; progress, levels and editor
            // work under the same prefix stay
            if (key && SETTINGS_KEYS_MELODAN.includes(key)) doomed.push(key);
        }
        for (const key of doomed) localStorage.removeItem(key);
    } catch {
        /* private browsing */
    }
    cached = { ...DEFAULTS };
    storedHadLanguage = false;
    if (touchFirstDevice()) {
        const probe = probeMobile();
        Object.assign(cached, probedGraphics(probe.preset));
        cached.mobileTuned = true;
        lastHardwareProbe = probe;
    } else {
        const probe = probeHardware();
        Object.assign(cached, probedGraphics(probe.preset));
        lastHardwareProbe = probe;
    }
    normalizePrefs(cached);
    try {
        localStorage.setItem(KEY, JSON.stringify(cached));
    } catch {
        /* ignore */
    }
    for (const listener of [...listeners]) listener();
}

/** notified after every change; returns the unsubscribe function */
export function onPrefsChange(listener: () => void | Promise<void>): () => void {
    listeners.push(listener);
    return () => {
        const i = listeners.indexOf(listener);
        if (i >= 0) listeners.splice(i, 1);
    };
}

/**
 * True when the in-match debug overlay should show. ?debug stays as an override
 * so a build can be inspected without touching (and persisting) the setting.
 */
export function debugEnabled(): boolean {
    if (prefs().debugOverlay) return true;
    try {
        return new URLSearchParams(location.search).has('debug');
    } catch {
        return false;
    }
}

/**
 * Dev/test: every horde wave is the full army — every type at its cap, every
 * level bought — from its first wave on, to see how it stands at its biggest.
 * Opt-in via `?hordeFull` only. Local only: a peer without it fields another wave.
 */
export function hordeFullTest(): boolean {
    try {
        return new URLSearchParams(location.search).has('hordeFull');
    } catch {
        return false;
    }
}

/**
 * Dev/test: offer every playable commander at the starter pick instead of four.
 * Opt-in via `?allCommanders` only (not debug overlay / `?debug`).
 */
export function offerAllCommanders(): boolean {
    try {
        return new URLSearchParams(location.search).has('allCommanders');
    } catch {
        return false;
    }
}

/**
 * Effective WebGL pixel ratio: the display's own, lowered as far as the window's pixels exceed
 * the maxResolution budget (a 4K monitor in full screen at "Full HD": half; a small window on it:
 * its own). By pixel count, so a wide or tall window gets the same number of pixels.
 */
export function effectiveDpr(width = window.innerWidth, height = window.innerHeight): number {
    const dpr = window.devicePixelRatio || 1;
    const budget = maxResolutionPixels(prefs().maxResolution);
    const pixels = Math.max(1, width * height) * dpr * dpr;
    return pixels <= budget ? dpr : dpr * Math.sqrt(budget / pixels);
}

/** a former renderScale (a fraction of the screen) as the step nearest below its pixels on this screen */
function maxResolutionLike(scale: number): MaxResolution {
    if (scale >= 1) return 'native';
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const w = typeof screen !== 'undefined' ? screen.width : 1920;
    const h = typeof screen !== 'undefined' ? screen.height : 1080;
    const pixels = w * h * dpr * dpr * scale * scale;
    for (const step of MAX_RESOLUTIONS) {
        if (step !== 'native' && maxResolutionPixels(step) <= pixels * 1.05) return step;
    }
    return '540';
}


/**
 * The settings' "battle marks" (one choice for three): blood at that level, the stuck shafts one
 * step below, the fallen shown from medium on — as the presets set them.
 */
export function battleMarksPrefs(level: BloodFxQuality): Pick<Prefs, 'bloodFx' | 'stuckProjectiles' | 'renderDeadUnits'> {
    const below: Record<BloodFxQuality, StuckProjectilesQuality> = { off: 'off', low: 'off', medium: 'low', high: 'medium', ultra: 'high' };
    return { bloodFx: level, stuckProjectiles: below[level], renderDeadUnits: level !== 'off' && level !== 'low' };
}
