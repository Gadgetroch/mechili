/**
 * The shop's unit portraits, kept on the device: a match start painted all of them again,
 * always the same ones. Kept per build (version, content and code), so a new model or unit
 * file paints them anew; never on a dev server, where the painting code itself may change.
 */
import type { WebGLRenderer } from 'three';
import { activeLevelRef } from '../game/level';
import { BASE_CONTENT_HASH, GAME_VERSION } from '../game/net';
import { hasAnimatedModel } from '../game/unitAnimated';
import { hasUnitModel } from '../game/unitModels';
import type { UnitType } from '../game/units';
import { renderAllUnitIcons as paint } from './unitIcons';

const CACHE = 'melodan-portraits';
/** the built script's name carries a hash of the code: a change to the painting paints anew too */
const CODE = new URL(import.meta.url).pathname.split('/').pop();
const KEY = `./portraits-${GAME_VERSION}-${BASE_CONTENT_HASH}-${CODE}`;
const canKeep = import.meta.env.PROD && 'caches' in globalThis && location.protocol !== 'file:';
const known = new Map<string, string>();

async function load(): Promise<void> {
    const saved = await (await caches.open(CACHE)).match(KEY);
    if (!saved) return;
    for (const [id, icon] of (await saved.json()) as [string, string][]) if (!known.has(id)) known.set(id, icon);
}

async function save(): Promise<void> {
    const cache = await caches.open(CACHE);
    const own = new URL(KEY, location.href).href;
    for (const old of await cache.keys()) if (old.url !== own) await cache.delete(old);
    await cache.put(KEY, new Response(JSON.stringify([...known])));
}

const warn = (error: unknown): void => console.warn('[portraits] not kept', error);
if (canKeep) void load().catch(warn);

/** a model that failed to load leaves the procedural stand-in: good for this match, not to keep */
const isFinal = ({ id, modelId }: UnitType): boolean => hasUnitModel(modelId ?? id) || hasAnimatedModel(modelId ?? id);

/** As unitIcons' own; a level can bring its own models, so with one nothing is kept or reused. */
export function renderAllUnitIcons(renderer: WebGLRenderer, roster: readonly UnitType[]): Map<string, string> {
    if (!canKeep || activeLevelRef()) return paint(renderer, roster);
    const missing = roster.filter(({ id }) => !known.has(id));
    const painted = missing.length > 0 ? paint(renderer, missing) : new Map<string, string>();
    const icons = new Map(roster.map(({ id }) => [id, known.get(id) ?? painted.get(id)!]));
    const fresh = missing.filter(isFinal);
    for (const { id } of fresh) known.set(id, painted.get(id)!);
    if (fresh.length > 0) void save().catch(warn);
    return icons;
}
