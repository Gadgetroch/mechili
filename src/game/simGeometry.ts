import measured from '../../assets/data/modelGeometry.json';

/**
 * What the sim knows about the units' models: how tall and wide they are, where a shot leaves
 * them, where men stand on them. Read from `assets/data/modelGeometry.json`, never from the model
 * that is drawn — so a model that failed to load, or another one shown in its place, changes
 * nothing in a battle.
 *
 *   npm run models:measure      after changing a model or its data (check:content tells when)
 *
 * A level that brings its own models has them measured as they load ({@link setLevelGeometry}).
 * All lengths are local: × meshScale → world.
 */
export interface Point {
    x: number;
    y: number;
    z: number;
}

export interface ModelGeometry {
    /** the procedural height the model is sized to */
    sizedTo: number;
    height: number;
    /** widest horizontal half-extent; absent without a model */
    halfWidth?: number;
    /** the AttackNode in its fire pose */
    attack?: Point;
    /** the standing spots `Unit1`, `Unit2`, … */
    slots?: Point[];
    /** a body that sits on the slope (ModelSpec.groundConform): GLB units → local */
    rootPerModel?: number;
}

const BASE = measured as Record<string, ModelGeometry>;
/** measured here because the level's model is not the base game's */
const level = new Map<string, ModelGeometry>();

const geometryOf = (id: string): ModelGeometry | undefined => level.get(id) ?? BASE[id];

/** what the base game's own model measures, or null */
export function baseGeometry(id: string): ModelGeometry | null {
    return BASE[id] ?? null;
}

export function setLevelGeometry(id: string, geometry: ModelGeometry | null): void {
    if (geometry) level.set(id, geometry);
    else level.delete(id);
}

/** Local height; 1 when nothing is known. */
export function simModelHeight(id: string): number {
    return geometryOf(id)?.height ?? 1;
}

/** Local half-width on the widest horizontal axis; 0 = unknown (the caller falls back). */
export function simModelHalfWidth(id: string): number {
    return geometryOf(id)?.halfWidth ?? 0;
}

/** Rest-local AttackNode, or null without one. */
export function simAttackNode(id: string): Point | null {
    return geometryOf(id)?.attack ?? null;
}

/** One standing spot, 1-based to match the `Unit1`… node names. */
export function simSlot(id: string, slot: number): Point | null {
    return geometryOf(id)?.slots?.[slot - 1] ?? null;
}

/** GLB units → local for a body that sits on the slope, or null for one that doesn't. */
export function simRootPerModel(id: string): number | null {
    return geometryOf(id)?.rootPerModel ?? null;
}

/** All of it by id, sorted — for the state hash and a desync report. */
export function simGeometrySnapshot(): Record<string, ModelGeometry> {
    const ids = [...new Set([...Object.keys(BASE), ...level.keys()])].sort();
    return Object.fromEntries(ids.map((id) => [id, geometryOf(id)!]));
}

/**
 * Fingerprint of the above for the battle-start state hash. The base game's numbers are the same
 * for everyone (the content hash covers the file), but a level's are measured on each client: one
 * whose model failed to load is caught here instead of a round later.
 */
export function simGeometryFingerprint(): number {
    let h = 0x811c9dc5;
    const buffer = new DataView(new ArrayBuffer(8));
    const mix = (v: number) => {
        buffer.setFloat64(0, v);
        h = Math.imul(h ^ buffer.getUint32(0), 0x9e3779b1);
        h = Math.imul(h ^ buffer.getUint32(4), 0x9e3779b1);
    };
    const name = (id: string) => {
        for (let i = 0; i < id.length; i++) mix(id.charCodeAt(i));
    };
    const point = (p: Point) => {
        mix(p.x);
        mix(p.y);
        mix(p.z);
    };
    // (this order is what it always was: a stored replay's battle results are only taken when the
    // state hash matches, see battleCarry.ts — another order makes every older one fight again)
    const all = Object.entries(simGeometrySnapshot());
    for (const [id, g] of all) {
        name(id);
        mix(g.height);
    }
    for (const [id, g] of all) {
        if (g.halfWidth === undefined) continue;
        name(id);
        mix(g.halfWidth);
    }
    for (const [id, g] of all) {
        if (!g.slots) continue;
        name(id);
        mix(g.slots.length);
        g.slots.forEach(point);
    }
    for (const [id, g] of all) {
        if (!g.attack) continue;
        name(id);
        point(g.attack);
    }
    for (const id of [...level.keys()].sort()) mix(level.get(id)!.rootPerModel ?? 0);
    return h >>> 0;
}
