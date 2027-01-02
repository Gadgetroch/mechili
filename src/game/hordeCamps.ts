import { detCos, detSin } from './detMath';
import { outerHeightAt } from './map';

/**
 * Where a horde wave comes out of the woods: one camp past the board edge, on
 * the left and the right in turn and swung toward whoever leads, its packs
 * lined up along the edge — clear of the lakes. Deterministic (det trig, the caller's seeded rng), so every
 * client spawns the same wave. Game spawns the packs (spawnHordeWave).
 */

/** the board's half extents — all the camp maths needs of the map */
interface BoardExtent {
    halfW: number;
    halfH: number;
}

/** one wave's camp and the maths behind it (mechiliHorde() reads it back) */
export interface HordeWave {
    leaderSign: number;
    ahead: number;
    spread: number;
    base: number;
    out: number;
    /** which side of the board it comes from: -1 the -x side, 1 the +x side */
    side: number;
    camp: { x: number; z: number };
}

/**
 * A camp sits this far past the board edge: already inside the tree line (the
 * belt ramps up from 8), and nearer than the closest lake (~66, see
 * scenery.ts), so a wave walks in out of the woods, arrives soon, and has no
 * water to wade through.
 */
const HORDE_CAMP_NEAR = 24;
const HORDE_CAMP_FAR = 32;
/** the packs stand within this band past the edge */
const HORDE_PACK_NEAR = 18;
const HORDE_PACK_FAR = 58; // (scenery.ts LAKE_CLEAR_OUT keeps every lake past this band — change them together)
/**
 * Where the camp stands, as an angle off the direction the leader's half lies
 * in (seen from the middle of the board). Even standing puts it at a right
 * angle — pure left or right, the same walk for both players; a growing lead
 * swings it toward the leader until it comes out of the woods behind their
 * keep, never closer to the middle than the minimum.
 */
const HORDE_CAMP_SPREAD_EVEN = Math.PI / 2;
const HORDE_CAMP_SPREAD_MIN = (20 * Math.PI) / 180;
/** the packs stand shoulder to shoulder: room between two of them, beside and behind */
const HORDE_LINE_GAP = 0;
const HORDE_LINE_DEPTH = 9;
/** the army stands in one block, about this many times as wide (along the edge) as it is deep */
const HORDE_BLOCK_ASPECT = 2.5;
/** lines at most, so the block stays inside the band; past it, it grows wider */
const HORDE_LINES_MAX = 5;
/** nudges tried when a camp spot would start in (or walk through) water */
const HORDE_CAMP_RETRIES = 12;

/**
 * A point `out` world units past the board's edge, seen from the middle of the
 * board along `angle` (0 = +z, growing toward +x). "Past the edge" is the same
 * metric the forest belt and the lakes use: how far outside the rectangle the
 * point lies, so a camp is as deep in the woods on a diagonal as head-on.
 */
function hordeSpotOnRay(
    angle: number,
    out: number,
    halfW: number,
    halfH: number,
): { x: number; z: number } {
    const dx = detSin(angle);
    const dz = detCos(angle);
    const lx = Math.abs(dx) > 1e-6 ? (halfW + out) / Math.abs(dx) : Infinity;
    const lz = Math.abs(dz) > 1e-6 ? (halfH + out) / Math.abs(dz) : Infinity;
    const len = Math.min(lx, lz);
    return { x: dx * len, z: dz * len };
}

/** ring starts this far past the board edge (world units) — well into the
 *  treeline (medium quality's forest belt already ramps up by 25 past the
 *  edge), so the wave visibly emerges from the woods instead of appearing
 *  right at the board's doorstep */
export const HORDE_RING_NEAR = 45;
/** ring extends this much further past HORDE_RING_NEAR */
export const HORDE_RING_SPAN = 80;
/** points sampled along that straight walk (besides the spawn point itself) */
const HORDE_PATH_SAMPLES = 8;
/** worldHeightAt below this reads as deep water (per HORDE_MODE_NOTES.md) */
const HORDE_LAKE_HEIGHT = -0.5;

/**
 * The camp of one wave, on the `side` given. Its angle off the leader's
 * direction (see {@link HORDE_CAMP_SPREAD_EVEN}) is turned into a point by
 * walking out from the middle until the spot sits `HORDE_CAMP_NEAR..FAR`
 * past the board edge.
 */
export function hordeCampSpot(
    map: BoardExtent,
    rng: () => number,
    leaderSign: number,
    ahead: number,
    /** -1 or 1, see {@link HordeWave.side} */
    side: number,
): HordeWave {
    const lead = Math.min(1, Math.abs(ahead));
    const spread = HORDE_CAMP_SPREAD_MIN + (HORDE_CAMP_SPREAD_EVEN - HORDE_CAMP_SPREAD_MIN) * (1 - lead);
    // 0 points along +z; the leader's half decides which way that is
    const base = leaderSign >= 0 ? 0 : Math.PI;
    const out = HORDE_CAMP_NEAR + rng() * (HORDE_CAMP_FAR - HORDE_CAMP_NEAR);
    // (seen from the far half, +x lies the other way round)
    const camp = hordeCampAt(map, base + spread * side * (leaderSign >= 0 ? 1 : -1), out);
    return { leaderSign, ahead, spread, base, out, side, camp };
}

/**
 * One camp: the point `out` past the board edge along `angle`. Water is
 * avoided where it can be; a wave that cannot find dry ground still comes
 * (wet boots beat a round with no horde in it).
 */
function hordeCampAt(map: BoardExtent, angle: number, out: number): { x: number; z: number } {
    let fallback: { x: number; z: number } | null = null;
    for (let attempt = 0; attempt < HORDE_CAMP_RETRIES; attempt++) {
        // first pull the camp nearer (never past the lakes), then fan out sideways
        const pull = Math.min(attempt, 3) * 6;
        const swing = attempt < 4 ? 0 : (((attempt - 3) >> 1) * (attempt % 2 === 0 ? 1 : -1) * 7 * Math.PI) / 180;
        const spot = hordeSpotOnRay(angle + swing, Math.max(HORDE_PACK_NEAR, out - pull), map.halfW, map.halfH);
        fallback ??= spot;
        if (!hordePathCrossesWater(spot.x, spot.z)) return spot;
    }
    return fallback ?? hordeSpotOnRay(angle, out, map.halfW, map.halfH);
}

/** where a pack stands; `rotated`: its front runs along z (a quarter turn), as the edge left and right of the board does */
export interface HordeSpot {
    x: number;
    z: number;
    rotated: boolean;
}

/**
 * Where the packs of a wave stand: one tight block round the camp, its lines
 * along the board's edge (round the corner where one reaches it), the packs in
 * random order. `widths`: each pack's front.
 */
export function hordeLineSpots(
    map: BoardExtent,
    rng: () => number,
    camp: { x: number; z: number },
    widths: readonly number[],
): HordeSpot[] {
    const order = widths.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
        const k = Math.floor(rng() * (i + 1));
        [order[i], order[k]] = [order[k]!, order[i]!];
    }
    const full = widths.reduce((sum, w) => sum + w + HORDE_LINE_GAP, 0);
    const lines = Math.min(HORDE_LINES_MAX, Math.max(1, Math.round(Math.sqrt(full / (HORDE_BLOCK_ASPECT * HORDE_LINE_DEPTH)))));
    const campOut = Math.max(Math.abs(camp.x) - map.halfW, Math.abs(camp.z) - map.halfH);
    // the lines lie round the camp's own distance, all of them inside the band
    const reach = ((lines - 1) * HORDE_LINE_DEPTH) / 2;
    const middle = Math.min(HORDE_PACK_FAR - 3 - reach, Math.max(HORDE_PACK_NEAR + 3 + reach, campOut));
    const spots: HordeSpot[] = [];
    for (let line = 0; line < lines; line++) {
        const row = order.filter((_, n) => n % lines === line);
        const length = row.reduce((sum, i) => sum + widths[i]! + HORDE_LINE_GAP, 0);
        let along = -length / 2;
        for (const i of row) {
            const step = widths[i]! + HORDE_LINE_GAP;
            const at = along + step / 2;
            along += step;
            // not drawn with a ruler
            const out = middle - reach + line * HORDE_LINE_DEPTH + (rng() - 0.5) * 2;
            let spot = edgeSpot(map, camp, at, out);
            // the lakes lie past the band: nearer the edge is drier
            for (let pull = 6; pull <= 36 && hordePathCrossesWater(spot.x, spot.z); pull += 6) {
                spot = edgeSpot(map, camp, at, Math.max(HORDE_PACK_NEAR, out - pull));
            }
            spots[i] = spot;
        }
    }
    return spots;
}

/** the point `along` the board's edge from where `camp` lies, `out` past it (round one corner at most) */
function edgeSpot(map: BoardExtent, camp: { x: number; z: number }, along: number, out: number): HordeSpot {
    const w = map.halfW + out;
    const h = map.halfH + out;
    const sx = camp.x < 0 ? -1 : 1;
    const sz = camp.z < 0 ? -1 : 1;
    // whichever edge the camp lies behind, `u` runs along it and `limit` is its corner
    const beside = Math.abs(camp.x) - map.halfW >= Math.abs(camp.z) - map.halfH;
    const limit = beside ? h : w;
    const u = (beside ? camp.z : camp.x) + along;
    const over = Math.abs(u) - limit;
    const held = over > 0 ? (u < 0 ? -limit : limit) : u;
    const inward = over > 0 ? over : 0;
    const x = beside ? sx * (w - inward) : held;
    const z = beside ? held : sz * (h - inward);
    // past the corner it stands behind the other edge
    return { x, z, rotated: beside === (over <= 0) };
}

/** deep water at the spawn point itself, or anywhere along the straight
 *  line to board center (0,0) — sampled at a handful of points along it */
function hordePathCrossesWater(x: number, z: number): boolean {
    // outer height only: the lakes are all out there, and a Big Meteor crater on the board
    // (floor -1) is not water — with the board relief added it read as a lake on the way
    if (outerHeightAt(x, z) < HORDE_LAKE_HEIGHT) return true;
    for (let s = 1; s <= HORDE_PATH_SAMPLES; s++) {
        const t = s / (HORDE_PATH_SAMPLES + 1);
        if (outerHeightAt(x * (1 - t), z * (1 - t)) < HORDE_LAKE_HEIGHT) return true;
    }
    return false;
}
