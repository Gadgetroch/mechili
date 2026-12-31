/**
 * Running water: streams that come down the mountains in falls and end in a lake. Render only —
 * the ground the game knows (terrainHeight) stays as it is: a bed of rock is laid on it, stepped
 * where it is steep, and the water runs over that.
 */
import {
    BufferAttribute,
    BufferGeometry,
    Color,
    DoubleSide,
    Group,
    IcosahedronGeometry,
    InstancedBufferAttribute,
    InstancedMesh,
    type InterleavedBufferAttribute,
    Matrix4,
    Mesh,
    MeshBasicMaterial,
    MeshLambertMaterial,
    MeshStandardMaterial,
    PlaneGeometry,
    Quaternion,
    RingGeometry,
    Vector3,
} from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from './map';

type Height = (x: number, z: number) => number;
/** the drawn land at a spot down to a height, if it is higher */
type Lower = (x: number, z: number, to: number) => void;

export interface StreamWorld {
    /** the ground outside the board */
    heightAt: Height;
    /** 0..1 how much a spot belongs to a lake */
    lakeAt: Height;
    halfW: number;
    halfH: number;
    /** how far past the board the land goes */
    reach: number;
    waterLevel: number;
    seed: number;
}

/** the grid the way is looked for on */
const CELL = 6;
/** no stream nearer to the board than this: the forest waves camp there */
const CLEAR_OF_BOARD = 62;
/** the way ends as soon as it is this high over the lake */
const SOURCE_HEIGHT = 150;
const LOWEST_SOURCE = 45;
const STREAMS = 2;
/** no plant stands nearer than this to the middle of the stream */
const CLEAR_OF_PLANTS = 18;
/** one ring of vertices every so many units */
const RING = 1.5;
/** steeper than this the water falls from step to step */
const STEEP = 0.38;
/** and steeper than this it falls down the bare face, without steps */
const SHEER = 0.95;
const STEP_LENGTH = 13;
/** the drop of a step takes this share of its length */
const LIP = 0.2;
/** how deep its channel lies in the land, and how deep the water in it */
const CUT = 2.6;
const DEPTH = 0.9;
/** no fall of a cut stream is higher than this */
const HIGHEST_FALL = 10;
/** so many of its steep parts have a step */
const STEP_SHARE = 0.4;
/** the banks of the channel: how steep, and how far out the land may be cut away for them */
const BANK = 1.25;
const BANK_REACH = 15;
/** the last so many rings before the lake: the water has worn the soft ground away there, so it is wider, with flat banks */
const MOUTH = 30;
const MOUTH_WIDER = 0.7;
const MOUTH_BANK = 0.45;
/** from the mountain's foot on it runs through soft ground: a pool where it comes down, then wider and deeper cut in */
const POOL_WIDER = 0.6;
const MEADOW_WIDER = 0.35;
const MEADOW_CUT = 0.8;
/** so many rings out in the lake its water fades into the lake's */
const FADE = 7;
/** the first rings lie inside the mountain: the water comes out of the rock */
const SPRING = 7;
/** the channel's ground is this much wider than the water, on each side */
const BED_MARGIN = 1.2;

interface Ring {
    x: number;
    z: number;
    /** across the stream */
    nx: number;
    nz: number;
    ground: number;
    water: number;
    half: number;
    /** how far the water really goes on its two sides: to where it meets its banks (toBanks) */
    left: number;
    right: number;
    /** 0 = calm, 1 = falling */
    fall: number;
    /** 0 = in its own bed, level across; 1 = down a bare face, lying on it */
    hug: number;
    /** seconds the water needs from the source to here */
    time: number;
    /** the ground of the channel cut for it (cutRings) */
    bottom: number;
    /** 0 up in the mountain, 1 in the soft ground below it and at the lake */
    soft: number;
    /** 1, down to 0 at its end out in the lake */
    fade: number;
}

const smooth = (t: number): number => {
    const k = Math.min(1, Math.max(0, t));
    return k * k * (3 - 2 * k);
};

/**
 * The way the water takes: the whole land drains into the lakes, each cell to its lowest neighbour
 * (hollows filled up to where they spill over), and a stream is where the most of that comes
 * together, followed up into the mountains. So it lies in the valleys the land has.
 */
function findWay(world: StreamWorld, taken: readonly { x: number; z: number }[]): { x: number; z: number }[] | null {
    const halfX = world.halfW + world.reach * 0.8;
    const halfZ = world.halfH + world.reach * 0.8;
    const cols = Math.floor((2 * halfX) / CELL);
    const rows = Math.floor((2 * halfZ) / CELL);
    const count = cols * rows;
    const at = (i: number): { x: number; z: number } => ({ x: -halfX + ((i % cols) + 0.5) * CELL, z: -halfZ + (Math.floor(i / cols) + 0.5) * CELL });
    const around = (i: number): number[] => {
        const [c, r] = [i % cols, Math.floor(i / cols)];
        const out: number[] = [];
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if ((dr || dc) && c + dc >= 0 && c + dc < cols && r + dr >= 0 && r + dr < rows) out.push(i + dr * cols + dc);
        return out;
    };
    const heights = new Float32Array(count);
    const filled = new Float64Array(count).fill(NaN);
    const isLake = new Uint8Array(count);
    const open = new Heap(filled);
    for (let i = 0; i < count; i++) {
        const { x, z } = at(i);
        const past = Math.max(Math.abs(x) - world.halfW, Math.abs(z) - world.halfH);
        const near = taken.some((t) => (t.x - x) ** 2 + (t.z - z) ** 2 < 110 ** 2);
        heights[i] = past < CLEAR_OF_BOARD || near ? NaN : world.heightAt(x, z);
        if (world.lakeAt(x, z) > 0.5 && heights[i]! < world.waterLevel) {
            isLake[i] = 1;
            filled[i] = heights[i]!;
            open.push(i);
        }
    }
    // from the lakes up, always on from the lowest shore: a hollow fills up to where it spills over
    const order: number[] = [];
    for (let i = open.pop(); i >= 0; i = open.pop()) {
        order.push(i);
        for (const j of around(i)) {
            if (Number.isNaN(heights[j]!) || !Number.isNaN(filled[j]!)) continue;
            filled[j] = Math.max(heights[j]!, filled[i]! + 1e-3);
            open.push(j);
        }
    }
    const down = new Int32Array(count).fill(-1);
    const drains = new Float32Array(count).fill(1);
    for (const i of order) {
        if (isLake[i]) continue;
        let steepest = 0;
        for (const j of around(i)) {
            const far = Math.abs(i - j) === 1 || Math.abs(i - j) === cols ? 1 : Math.SQRT2;
            const drop = (filled[i]! - filled[j]!) / far;
            if (drop > steepest) [steepest, down[i]] = [drop, j];
        }
    }
    for (let k = order.length - 1; k >= 0; k--) if (down[order[k]!]! >= 0) drains[down[order[k]!]!]! += drains[order[k]!]!;
    // up from every place where water comes into a lake; the best one gathers much, climbs high and has no long way over the meadow
    let best: number[] | null = null;
    let bestScore = 0;
    for (const mouth of order) {
        if (down[mouth]! < 0 || !isLake[down[mouth]!]) continue;
        const way = [down[mouth]!, mouth];
        for (let i = mouth; way.length < 160 && heights[i]! < world.waterLevel + SOURCE_HEIGHT; ) {
            let next = -1;
            for (const j of around(i)) if (down[j] === i && (next < 0 || drains[j]! > drains[next]!)) next = j;
            if (next < 0) break;
            way.push((i = next));
        }
        const top = heights[way[way.length - 1]!]!;
        const score = Math.min(top, SOURCE_HEIGHT) * Math.log(drains[mouth]!) * Math.min(1, 45 / way.length);
        if (top > LOWEST_SOURCE && score > bestScore) [best, bestScore] = [way, score];
    }
    if (!best) return null;
    const way = best.reverse().map(at);
    // the grid's corners out of it
    return way.map((p, i) => {
        const part = way.slice(Math.max(0, i - 2), i + 3);
        if (i === 0 || i === way.length - 1) return p;
        return { x: part.reduce((n, q) => n + q.x, 0) / part.length, z: part.reduce((n, q) => n + q.z, 0) / part.length };
    });
}

/** the lowest first */
class Heap {
    private readonly items: number[] = [];
    constructor(private readonly key: Float64Array) {}

    push(i: number): void {
        const { items, key } = this;
        let at = items.push(i) - 1;
        while (at > 0) {
            const up = (at - 1) >> 1;
            if (key[items[up]!]! <= key[i]!) break;
            items[at] = items[up]!;
            at = up;
        }
        items[at] = i;
    }

    /** -1: empty */
    pop(): number {
        const { items, key } = this;
        const first = items[0] ?? -1;
        const last = items.pop();
        if (last === undefined || items.length === 0) return first;
        let at = 0;
        for (;;) {
            let low = 2 * at + 1;
            if (low >= items.length) break;
            if (low + 1 < items.length && key[items[low + 1]!]! < key[items[low]!]!) low++;
            if (key[items[low]!]! >= key[last]!) break;
            items[at] = items[low]!;
            at = low;
        }
        items[at] = last;
        return first;
    }
}

/** corners cut three times, then a point every RING units */
function evenly(way: { x: number; z: number }[]): { x: number; z: number }[] {
    let line = way.filter((_, i) => i % 2 === 0 || i === way.length - 1);
    for (let pass = 0; pass < 3; pass++) {
        const cut = [line[0]!];
        for (let i = 0; i + 1 < line.length; i++) {
            const [a, b] = [line[i]!, line[i + 1]!];
            cut.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 });
        }
        cut.push(line[line.length - 1]!);
        line = cut;
    }
    const out = [line[0]!];
    let left = RING;
    for (let i = 0; i + 1 < line.length; i++) {
        const [a, b] = [line[i]!, line[i + 1]!];
        const length = Math.hypot(b.x - a.x, b.z - a.z);
        let d = left;
        for (; d <= length; d += RING) out.push({ x: a.x + ((b.x - a.x) * d) / length, z: a.z + ((b.z - a.z) * d) / length });
        left = d - length;
    }
    return out;
}

/** On from the shore into the lake, to where it is deep, and a little further: there the stream's water fades into the lake's. */
function intoLake(points: { x: number; z: number }[], world: StreamWorld): void {
    let deep = 0;
    for (let i = 0; i < 60 && deep < FADE; i++) {
        const end = points[points.length - 1]!;
        if (world.heightAt(end.x, end.z) < world.waterLevel - 1) deep++;
        const before = points[Math.max(0, points.length - 6)]!;
        const heading = Math.atan2(end.z - before.z, end.x - before.x);
        let best = end;
        let lowest = Infinity;
        for (let a = -3; a <= 3; a++) {
            const next = { x: end.x + Math.cos(heading + a * 0.2) * RING, z: end.z + Math.sin(heading + a * 0.2) * RING };
            const y = world.heightAt(next.x, next.z) + Math.abs(a) * 0.02;
            if (y < lowest) [best, lowest] = [next, y];
        }
        points.push(best);
    }
}

/** the first ring out in the lake: from there on the water is the lake's */
function shoreOf(ground: number[], waterLevel: number): number {
    const shore = ground.findIndex((y) => y < waterLevel);
    return shore < 0 ? ground.length : shore;
}

/** How deep the stream has cut in, and its falls: in steps where it is steep, each cut into the slope and level up to the next. */
function cutRings(points: { x: number; z: number }[], world: StreamWorld, rng: () => number): Ring[] {
    const n = points.length;
    const ground = points.map((p) => world.heightAt(p.x, p.z));
    const foot = footOf(ground);
    const shore = shoreOf(ground, world.waterLevel);
    const bottom = ground.map((_, i) => {
        const part = ground.slice(Math.max(0, i - 4), i + 5);
        return part.reduce((a, b) => a + b, 0) / part.length - CUT * smooth((i + 4) / 20) - MEADOW_CUT * smooth((i - foot + 4) / 12);
    });
    for (let i = 1; i < n; i++) bottom[i] = Math.min(bottom[i]!, bottom[i - 1]!);
    const fall = new Array<number>(n).fill(0);
    for (let i = 0; i < n - 1; ) {
        let end = Math.min(i < shore ? Math.min(shore, n - 1) : n - 1, i + 8 + Math.floor(rng() * 14));
        while (end > i + 4 && bottom[i]! - bottom[end]! > HIGHEST_FALL) end--;
        const drop = bottom[i]! - bottom[end]!;
        const slope = drop / ((end - i) * RING);
        // not every steep part has a step: the others run down smoothly
        if (slope > STEEP && rng() < STEP_SHARE) {
            const top = bottom[i]!;
            for (let k = i; k < end; k++) {
                const t = (k - i) / (end - i);
                bottom[k] = top - drop * (0.9 * smooth(t / 0.3) + 0.1 * t);
                fall[k] = t < 0.45 ? 1 : 0.25;
            }
        }
        i = end;
    }
    const water = bottom.map((y, i) => (i >= shore ? world.waterLevel + 0.05 : Math.max(world.waterLevel + 0.05, y + DEPTH)));
    const rings = toRings(points, ground, water, fall);
    rings.forEach((r, i) => (r.bottom = Math.max(bottom[i]!, Math.min(ground[i]!, world.waterLevel - 1.6))));
    return rings;
}

/** The water's height along the way: never up again, in steps where the ground is steep. */
function ringsOf(points: { x: number; z: number }[], world: StreamWorld, rng: () => number): Ring[] {
    const n = points.length;
    const ground = points.map((p) => world.heightAt(p.x, p.z));
    const level = ground.map((_, i) => {
        let sum = 0;
        let count = 0;
        for (let k = -4; k <= 4; k++) if (ground[i + k] !== undefined) (sum += ground[i + k]!), count++;
        return sum / count;
    });
    for (let i = 1; i < n; i++) level[i] = Math.min(level[i]!, level[i - 1]!);
    const shore = shoreOf(ground, world.waterLevel);
    const water = level.map((y, i) => (i >= shore ? world.waterLevel + 0.05 : Math.max(world.waterLevel + 0.05, y + 0.35)));
    const fall = new Array<number>(n).fill(0);
    // steps: level, then down over the lip to where the slope has got to meanwhile
    for (let i = 0; i < n - 1; ) {
        const span = Math.max(4, Math.round((STEP_LENGTH * (0.7 + rng() * 0.7)) / RING));
        // no step reaches out over the lake
        const end = Math.min(i < shore ? Math.min(shore, n - 1) : n - 1, i + span);
        const drop = water[i]! - water[end]!;
        const slope = drop / ((end - i) * RING);
        if (slope > SHEER) for (let k = i; k <= end; k++) fall[k] = 0.75 + 0.25 * Math.sin(k * 0.9);
        else if (slope > STEEP) {
            const top = water[i]!;
            const bottom = water[end]!;
            for (let k = i; k < end; k++) {
                const t = (k - i) / (end - i);
                const over = smooth((t - (1 - LIP)) / LIP);
                water[k] = top - drop * (0.12 * t + 0.88 * over);
                fall[k] = Math.max(fall[k]!, Math.sin(Math.PI * Math.min(1, Math.max(0, (t - (1 - LIP * 1.5)) / (LIP * 1.5)))));
            }
            fall[end] = 0.7;
            water[end] = bottom;
        }
        i = end;
    }
    const rings = toRings(points, ground, water, fall);
    // from the slope around it, so that bed and bare face pass into each other
    rings.forEach((r, i) => {
        const [a, b] = [Math.max(0, i - 4), Math.min(n - 1, i + 4)];
        r.hug = smooth(((level[a]! - level[b]!) / ((b - a) * RING) - 0.6) / 0.4);
    });
    return rings;
}

/** the ring where the mountain ends and the meadow begins: the last steep place */
function footOf(ground: number[]): number {
    for (let i = ground.length - 7; i >= 6; i--) if (ground[i - 6]! - ground[i + 6]! > 0.4 * 12 * RING) return i;
    return 0;
}

function toRings(points: { x: number; z: number }[], ground: number[], water: number[], fall: number[]): Ring[] {
    const n = points.length;
    const rings: Ring[] = [];
    const shore = water.findIndex((y) => y <= water[n - 1]! + 0.1);
    const foot = footOf(ground);
    let time = 0;
    for (let i = 0; i < n; i++) {
        const a = points[Math.max(0, i - 2)]!;
        const b = points[Math.min(n - 1, i + 2)]!;
        const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const slope = i > 0 ? (water[i - 1]! - water[i]!) / RING : 0;
        time += (RING * Math.sqrt(1 + slope * slope)) / (3 + 9 * Math.min(1, slope));
        const grown = i / n;
        const mouth = smooth(1 - (shore - i) / MOUTH);
        const meadow = smooth((i - foot + 4) / 12);
        const pool = Math.exp(-(((i - foot - 5) / 7) ** 2));
        rings.push({
            ...points[i]!,
            nx: -(b.z - a.z) / length,
            nz: (b.x - a.x) / length,
            ground: ground[i]!,
            water: water[i]!,
            half: (2 + 3.2 * grown) * (0.85 + 0.3 * Math.sin(i * 0.11) * Math.sin(i * 0.037 + 1)) * smooth((i + 2) / 8) * (1 + Math.max(MOUTH_WIDER * mouth, MEADOW_WIDER * meadow) + POOL_WIDER * pool),
            soft: Math.max(mouth, meadow),
            fall: Math.max(fall[i]!, smooth((slope - 0.25) / 0.7) * 0.8),
            left: 0,
            right: 0,
            hug: 0,
            time,
            bottom: water[i]!,
            fade: Math.min(1, (n - 1 - i) / FADE),
        });
    }
    return rings;
}

/** the ring where it comes into the lake */
function mouthOf(rings: Ring[]): number {
    return rings.findIndex((r) => r.water <= rings[rings.length - 1]!.water + 0.1);
}

/** 0 = it runs quietly into the lake, 1 = it falls into it */
function impactOf(rings: Ring[]): number {
    const mouth = mouthOf(rings);
    return smooth((rings[Math.max(0, mouth - 7)]!.water - rings[mouth]!.water) / 6);
}

const NOISE = /* glsl */ `
float msHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float msNoise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(msHash(i), msHash(i + vec2(1.0, 0.0)), f.x), mix(msHash(i + vec2(0.0, 1.0)), msHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
`;

export class MountainStreams {
    readonly group = new Group();
    private readonly ways: { x: number; z: number }[][] = [];
    private readonly rings: Ring[][] = [];
    private readonly flow = { value: 0 };
    private readonly freeze = { value: 0 };
    private readonly snow = { value: 0 };

    constructor(private readonly world: StreamWorld) {
        const taken: { x: number; z: number }[] = [];
        for (let i = 0; i < STREAMS; i++) {
            const way = findWay(world, taken);
            if (!way || way.length < 6) break;
            const points = evenly(way);
            this.ways.push(points);
            taken.push(...points.filter((_, k) => k % 8 === 0));
        }
        this.group.name = 'mountain-streams';
    }

    /** discs along the way that the mountains' sculpt has to leave as they are */
    keepOut(): { x: number; z: number; r: number }[] {
        return this.ways.flatMap((way) => way.filter((_, i) => i % 10 === 0).map(({ x, z }) => ({ x, z, r: 14 })));
    }

    /** nothing grows in the water or on its banks */
    covers(x: number, z: number): boolean {
        return this.ways.some((way) => way.some((p) => (p.x - x) ** 2 + (p.z - z) ** 2 < CLEAR_OF_PLANTS ** 2));
    }

    /** Fine land only (ultra): cuts the streams' channels into its vertices. Before {@link build}. */
    carve(position: BufferAttribute | InterleavedBufferAttribute, drawn: Height, lower: Lower): void {
        const rng = mulberry32((this.world.seed ^ 0x57e4a3) >>> 0);
        const near = new Map<string, Ring[]>();
        const key = (x: number, z: number, dx = 0, dz = 0): string => `${Math.floor(x / BANK_REACH) + dx},${Math.floor(z / BANK_REACH) + dz}`;
        for (const way of this.ways) {
            const world = { ...this.world, heightAt: drawn };
            intoLake(way, world);
            const rings = cutRings(way, world, rng);
            this.rings.push(rings);
            // the spring's rings are not cut: the niche ends in a wall behind the first one that is; the lake has its own ground
            for (const r of rings.slice(SPRING, mouthOf(rings) + 1)) {
                const k = key(r.x, r.z);
                near.set(k, [...(near.get(k) ?? []), r]);
            }
        }
        for (let v = 0; v < position.count; v++) {
            const [x, z] = [position.getX(v), position.getZ(v)];
            let nearest: Ring | null = null;
            let far = BANK_REACH;
            const close: [Ring, number][] = [];
            for (let dx = -1; dx <= 1; dx++) {
                for (let dz = -1; dz <= 1; dz++) {
                    for (const r of near.get(key(x, z, dx, dz)) ?? []) {
                        const d = Math.hypot(r.x - x, r.z - z);
                        if (d < BANK_REACH) close.push([r, d]);
                        if (d < far) [nearest, far] = [r, d];
                    }
                }
            }
            if (!nearest) continue;
            const flat = nearest.half + BED_MARGIN;
            const bank = far < flat ? 0.4 * (far / flat) ** 2 : 0.4 + (far - flat) * (BANK + (MOUTH_BANK - BANK) * nearest.soft);
            // at a step the lower side counts, or a corner of the upper one stands in the water
            let bottom = nearest.bottom;
            for (const [r, d] of close) if (d < far + 2) bottom = Math.max(nearest.bottom - 0.8, Math.min(bottom, r.bottom));
            position.setY(v, Math.min(position.getY(v), bottom + bank));
        }
        // the land's cells are wider than a step: none of their slopes may stand in the water between two rings
        for (const rings of this.rings) {
            const mouth = mouthOf(rings);
            for (let i = SPRING; i < rings.length; i++) {
                const [a, b] = [rings[i]!, rings[i + 1] ?? rings[i]!];
                // at the lake a whole bay is opened: no ridge of the shore is left standing in the water
                const bay = (MOUTH_OPEN + 0.5) * atMouth(i, mouth);
                for (const t of [0, 0.5]) {
                    const mix = (from: number, to: number): number => from + (to - from) * t;
                    const half = mix(a.half, b.half) + bay;
                    const steps = Math.ceil(half / 0.7);
                    for (let k = -steps; k <= steps; k++) {
                        const side = (k / steps) * half;
                        lower(mix(a.x, b.x) + a.nx * side, mix(a.z, b.z) + a.nz * side, mix(a.water, b.water) - 0.4);
                    }
                }
            }
        }
    }

    /** `drawn`: the land as it is drawn, which on coarse meshes is not quite the real height */
    build(drawn: Height): void {
        const rng = mulberry32((this.world.seed ^ 0x2c9d) >>> 0);
        const stone = this.bedMaterial();
        const bed = this.bedMaterial();
        bed.transparent = true;
        // it still hides the lake's surface that lies under the stream at its mouth
        bed.alphaTest = 0.02;
        const water = this.waterMaterial();
        const spray = this.sprayMaterial();
        const drops = this.dropMaterial();
        const foam = this.foamMaterial();
        const wake = this.wakeMaterial();
        // on the drawn land, down to where that is under the water
        const world = { ...this.world, heightAt: drawn };
        for (const [w, way] of this.ways.entries()) {
            const cut = this.rings[w];
            if (!cut) intoLake(way, world);
            const rings = cut ?? ringsOf(way, world, rng);
            this.rings[w] = rings;
            const shore = shoreOf(rings.map((r) => drawn(r.x, r.z)), world.waterLevel);
            for (const r of rings.slice(0, shore)) {
                // over the drawn land all the way across, or the slope covers the water's edge — in a channel its banks may
                const floor = Math.max(...(cut ? [0] : [-1, 0, 1]).map((k) => drawn(r.x + r.nx * r.half * k, r.z + r.nz * r.half * k)));
                r.water = Math.max(r.water, floor + 0.3);
            }
            for (let i = rings.length - 2; i >= 0; i--) rings[i]!.water = Math.max(rings[i]!.water, rings[i + 1]!.water);
            const out = rings[Math.min(SPRING, rings.length - 1)]!;
            rings.slice(0, SPRING).forEach((r, i) => {
                r.water = Math.min(r.water, out.water) - 0.8 * (1 - i / SPRING);
                r.hug = 0;
                r.fall = 0;
            });
            toBanks(rings, drawn);
            const ground = new Mesh(bedGeometry(rings.slice(0, mouthOf(rings) + 3), drawn, rng), bed);
            ground.receiveShadow = true;
            // before the lake
            ground.renderOrder = -0.5;
            const surface = new Mesh(waterGeometry(rings, drawn), water);
            surface.receiveShadow = true;
            surface.renderOrder = 2;
            const { rocks, stones } = rocksOf(rings, stone, drawn, rng);
            this.group.add(ground, rocks, surface, foamOf(rings, foam, drawn), sprayOf(rings, spray, drawn, rng), dropsOf(rings, drops, stones, drawn, rng), wakesOf(rings, wake, stones, rng));
        }
    }

    update(dt: number, freeze: number, snow: number): void {
        this.flow.value += dt * (1 - freeze);
        this.freeze.value = freeze;
        this.snow.value = snow;
    }

    private bedMaterial(): MeshStandardMaterial {
        const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
        material.customProgramCacheKey = () => 'mountain-stream-bed1';
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uStreamSnow = this.snow;
            shader.vertexShader = 'varying vec3 vStreamAt;\n' + shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
	vec4 streamAt = vec4(transformed, 1.0);
	#ifdef USE_INSTANCING
	streamAt = instanceMatrix * streamAt;
	#endif
	vStreamAt = (modelMatrix * streamAt).xyz;`);
            shader.fragmentShader = `uniform float uStreamSnow;\nvarying vec3 vStreamAt;\n${NOISE}` + shader.fragmentShader
                .replace('#include <color_fragment>', `#include <color_fragment>
	float grain = msNoise(vStreamAt.xz * 0.9 + vStreamAt.y * 0.7) * 0.6 + msNoise(vStreamAt.zy * 2.7 + vStreamAt.x) * 0.4;
	diffuseColor.rgb *= 0.62 + 0.62 * grain;`)
                .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
	vec3 upView = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
	float lies = smoothstep(0.35, 0.75, dot(normal, upView) + (grain - 0.5) * 0.4) * uStreamSnow;
	diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.93, 0.97), lies);`);
        };
        return material;
    }

    private waterMaterial(): MeshStandardMaterial {
        const material = new MeshStandardMaterial({ color: 0x1f5a82, transparent: true, roughness: 0.16, metalness: 0, side: DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
        material.customProgramCacheKey = () => 'mountain-stream-water8';
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uStreamFlow = this.flow;
            shader.uniforms.uStreamFreeze = this.freeze;
            shader.vertexShader = 'attribute vec4 aStream;\nattribute vec4 aFade;\nvarying vec4 vStream;\nvarying vec4 vFade;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvStream = aStream;\n\tvFade = aFade;');
            // vStream: across (units), across (-1..1), seconds from the source, how much it falls; vFade: how much of it shows, how churned it is by the last fall, how soft the ground, how deep the water
            shader.fragmentShader = `uniform float uStreamFlow;\nuniform float uStreamFreeze;\nvarying vec4 vStream;\nvarying vec4 vFade;\n${NOISE}` + shader.fragmentShader
                .replace('#include <map_fragment>', `#include <map_fragment>
	float falls = clamp(vStream.w, 0.0, 1.0);
	float run = vStream.z - uStreamFlow;
	float side = abs(vStream.y);
	// quiet water: fine lines along the flow instead of white water
	float calm = mix(0.75, 1.0, vFade.z) * (1.0 - falls) * (1.0 - vFade.y);
	// long threads that run with the water: finer and faster to the eye where it falls
	float across = vStream.x + (msNoise(vec2(vStream.x * 0.8, run * 2.2)) - 0.5) * 1.3;
	float threads = msNoise(vec2(across * 2.6, run * 2.4)) * 0.6 + msNoise(vec2(across * 6.0 + 3.0, run * 4.5)) * 0.4;
	// whole gushes that come down one after the other, and the bubbles where they land
	float gush = msNoise(vec2(across * 0.7 + 4.0, run * 3.2)) * 0.6 + msNoise(vec2(across * 1.9, run * 7.5)) * 0.4;
	float bubbles = msNoise(vec2(across * 3.6, run * 10.0)) * 0.5 + msNoise(vec2(across * 8.0 + 7.0, run * 23.0)) * 0.5;
	float churn = msNoise(vec2(vStream.x * 1.3 + 9.0, run * 5.0));
	// where the water gets shallow at its bank
	float shore = 1.0 - smoothstep(0.05, 0.6, vFade.w + (churn - 0.5) * 0.3);
	float foam = smoothstep(0.62, 0.86, threads) * 0.35;
	float bend = msNoise(vec2(vStream.x * 0.35, run * 0.7)) * 1.6;
	float line = 1.0 - abs(2.0 * msNoise(vec2(vStream.x * 1.5 + bend, run * 0.9)) - 1.0);
	float finer = msNoise(vec2(vStream.x * 4.0 + bend * 2.0, run * 2.6));
	float lines = smoothstep(0.9, 1.0, line) * smoothstep(0.35, 0.75, finer) * 0.22;
	foam = mix(foam, lines, calm);
	// a thin broken line of foam along the bank
	foam = max(foam, shore * smoothstep(0.42, 0.7, bubbles) * mix(0.75, 0.4, calm));
	foam = max(foam, falls * (0.4 + 0.6 * smoothstep(0.32, 0.58, threads * 0.45 + gush * 0.55)));
	foam = max(foam, vFade.y * smoothstep(0.62 - 0.4 * vFade.y, 0.8 - 0.25 * vFade.y, bubbles));
	// falling water is not one white sheet: strands, with bluish shade between them
	float strands = msNoise(vec2(across * 7.0 + 2.0, run * 3.6)) * 0.55 + msNoise(vec2(across * 3.1 + 11.0, run * 6.5)) * 0.45;
	vec3 white = mix(vec3(0.9, 0.95, 0.97), mix(vec3(0.42, 0.62, 0.74), vec3(0.93, 0.97, 0.99), smoothstep(0.28, 0.62, strands)), falls);
	foam *= 1.0 - 0.6 * uStreamFreeze;
	// shallow at the banks: clear and light; deep in the middle: dark
	float deep = 1.0 - smoothstep(0.15, 0.9, side + (finer - 0.5) * 0.12);
	vec3 body = mix(diffuseColor.rgb * (0.7 + 0.5 * threads), mix(vec3(0.06, 0.17, 0.23), vec3(0.007, 0.045, 0.1), deep), calm);
	diffuseColor.rgb = mix(body, white, foam);
	diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.74, 0.86, 0.93) * (0.85 + 0.2 * threads), uStreamFreeze * 0.85);
	diffuseColor.a = mix(mix(0.7, mix(0.35, 0.88, deep), calm), 0.95, max(foam, uStreamFreeze))
		// it thins out on its bank; at a fall its sides are a little torn
		* smoothstep(0.0, 0.25, vFade.w + (churn - 0.5) * 0.08) * (1.0 - smoothstep(0.9, 1.0, side + falls * (gush - 0.5) * 0.35)) * vFade.x;`)
                .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
	roughnessFactor = mix(roughnessFactor, 0.75, max(foam, uStreamFreeze));`)
                .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
	normal = normalize(normal + (viewMatrix * vec4(mix(threads, finer, calm) - 0.5, 0.0, churn - 0.5, 0.0)).xyz * mix(0.55, 0.22, calm) * (1.0 - uStreamFreeze));`);
        };
        return material;
    }

    /** soft puffs that rise, spread and fade, all in the shader */
    private sprayMaterial(): MeshBasicMaterial {
        const material = new MeshBasicMaterial({ color: 0xe9f1f5, transparent: true, depthWrite: false });
        material.customProgramCacheKey = () => 'mountain-stream-spray1';
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uStreamFlow = this.flow;
            shader.uniforms.uStreamFreeze = this.freeze;
            shader.vertexShader = 'uniform float uStreamFlow;\nattribute vec4 aPuff;\nvarying vec2 vPuff;\nvarying float vLife;\n' + shader.vertexShader.replace('#include <project_vertex>', `
	// aPuff: phase, seconds it lives, how high it rises, how wide it gets
	vLife = fract(uStreamFlow / aPuff.y + aPuff.x);
	vPuff = position.xy;
	vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(0.0, vLife * aPuff.z, 0.0, 1.0);
	mvPosition.xy += position.xy * aPuff.w * (0.4 + 0.6 * vLife);
	gl_Position = projectionMatrix * mvPosition;`);
            shader.fragmentShader = 'uniform float uStreamFreeze;\nvarying vec2 vPuff;\nvarying float vLife;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
	diffuseColor.a = 0.22 * pow(max(0.0, 1.0 - dot(vPuff, vPuff)), 1.5) * smoothstep(0.0, 0.2, vLife) * (1.0 - vLife) * (1.0 - uStreamFreeze);`);
        };
        return material;
    }

    /** drops thrown up where water lands: each flies its arc again and again, in the shader */
    private dropMaterial(): MeshLambertMaterial {
        const material = new MeshLambertMaterial({ color: 0xeef6fa, transparent: true, depthWrite: false });
        material.customProgramCacheKey = () => 'mountain-stream-drops1';
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uStreamFlow = this.flow;
            shader.uniforms.uStreamFreeze = this.freeze;
            shader.vertexShader = 'uniform float uStreamFlow;\nattribute vec4 aThrow;\nattribute vec2 aDrop;\nvarying vec2 vPuff;\nvarying float vLife;\n' + shader.vertexShader.replace('#include <project_vertex>', `
	// aThrow: which way and how fast, size; aDrop: phase, seconds it flies
	vLife = fract(uStreamFlow / aDrop.y + aDrop.x);
	float flown = vLife * aDrop.y;
	vPuff = position.xy;
	vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(aThrow.xyz * flown - vec3(0.0, 6.0 * flown * flown, 0.0), 1.0);
	mvPosition.xy += position.xy * aThrow.w * (1.0 - 0.4 * vLife);
	gl_Position = projectionMatrix * mvPosition;`);
            shader.fragmentShader = 'uniform float uStreamFreeze;\nvarying vec2 vPuff;\nvarying float vLife;\n' + shader.fragmentShader.replace('#include <map_fragment>', `
	diffuseColor.a = 0.85 * smoothstep(1.0, 0.35, dot(vPuff, vPuff)) * (1.0 - smoothstep(0.75, 1.0, vLife)) * (1.0 - uStreamFreeze);`);
        };
        return material;
    }

    /** white water at the stones (wakesOf) */
    private wakeMaterial(): MeshLambertMaterial {
        const material = new MeshLambertMaterial({ color: 0xeef6fa, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
        material.customProgramCacheKey = () => 'mountain-stream-wake1';
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uStreamFlow = this.flow;
            shader.uniforms.uStreamFreeze = this.freeze;
            shader.vertexShader = 'attribute vec2 aWake;\nattribute float aSeed;\nvarying vec3 vWake;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvWake = vec3(aWake, aSeed);');
            shader.fragmentShader = `uniform float uStreamFlow;\nuniform float uStreamFreeze;\nvarying vec3 vWake;\n${NOISE}` + shader.fragmentShader.replace('#include <map_fragment>', `
	vec2 at = vWake.xy;
	vec2 p = at + vWake.z - vec2(0.0, uStreamFlow * 3.2);
	float bubbles = msNoise(p * vec2(2.6, 1.7)) * 0.55 + msNoise(p * vec2(6.0, 4.2) + 7.0) * 0.45;
	float far = length(at) + (msNoise(p * 1.3 + 3.0) - 0.5) * 0.7;
	// piled up at the upper side, thin at the lower one
	float collar = (1.0 - smoothstep(1.0, 1.7, far)) * (1.0 - 0.6 * smoothstep(-0.3, 1.0, at.y));
	// two arms that open behind it, broken water between them
	float open = 0.75 + 0.22 * max(at.y, 0.0);
	float arms = 1.0 - smoothstep(0.1, 0.5, abs(abs(at.x) - open) + (bubbles - 0.5) * 0.5);
	float between = (1.0 - smoothstep(open - 0.3, open + 0.1, abs(at.x))) * 0.8;
	float wake = max(arms, between) * smoothstep(0.0, 0.6, at.y) * (1.0 - smoothstep(1.5, 4.6, at.y));
	float foam = max(collar * smoothstep(0.2, 0.5, bubbles), wake * smoothstep(0.4, 0.68, bubbles));
	diffuseColor.a = 0.88 * foam * (1.0 - uStreamFreeze);`);
        };
        return material;
    }

    /** foam and rings on the lake round the place where the stream comes in */
    private foamMaterial(): MeshLambertMaterial {
        const material = new MeshLambertMaterial({ color: 0xe9f3f7, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
        material.customProgramCacheKey = () => 'mountain-stream-foam3';
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uStreamFlow = this.flow;
            shader.uniforms.uStreamFreeze = this.freeze;
            shader.vertexShader = 'attribute vec4 aFoam;\nattribute float aRoom;\nvarying vec4 vFoam;\nvarying float vRoom;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvFoam = aFoam;\n\tvRoom = aRoom;');
            // vFoam: units across and out into the lake, how far it reaches, how hard the water lands; vRoom: 0 at the shore and under the stream
            shader.fragmentShader = `uniform float uStreamFlow;\nuniform float uStreamFreeze;\nvarying vec4 vFoam;\nvarying float vRoom;\n${NOISE}` + shader.fragmentShader.replace('#include <map_fragment>', `
	vec2 at = vFoam.xy;
	float hard = vFoam.w;
	vec2 drift = vec2(0.0, uStreamFlow * 0.9);
	// froth: fine bubbles in patches, a little bent so that no grid shows
	vec2 bend = vec2(msNoise(at * 0.4 + 3.0 - drift * 0.3), msNoise(at * 0.4 + 17.0 + drift * 0.2)) * 1.2;
	vec2 p = at - drift + bend;
	float fine = msNoise(mat2(0.8, 0.6, -0.6, 0.8) * p * 2.3 + 5.0) * 0.55 + msNoise(mat2(0.28, 0.96, -0.96, 0.28) * p * 5.2 + 11.0 + uStreamFlow * 0.6) * 0.45;
	float turb = msNoise(p * 0.9) * 0.45 + fine * 0.55;
	float far = length(at) / vFoam.z + (msNoise(at * 0.5 + uStreamFlow * 0.15) - 0.5) * 0.3;
	// thickest where the water goes in, torn further out, gone at the rim
	float need = mix(0.66 - 0.24 * hard, 0.95, smoothstep(0.1, 0.85, far));
	float boil = smoothstep(need - 0.1, need + 0.16, turb) * (1.0 - smoothstep(0.55, 0.95, far));
	float waves = smoothstep(0.65, 1.0, sin(length(at + bend * 0.4) * 2.1 - uStreamFlow * 2.8)) * smoothstep(0.35, 0.6, far) * (1.0 - smoothstep(0.6, 1.0, far)) * fine;
	diffuseColor.rgb *= mix(vec3(0.68, 0.82, 0.89), vec3(1.0), smoothstep(0.3, 0.62, fine));
	diffuseColor.a = max(boil * (0.4 + 0.4 * hard), waves * (0.1 + 0.2 * hard)) * smoothstep(0.0, 1.0, vRoom + (fine - 0.5) * 0.5 * step(0.01, vRoom)) * (1.0 - uStreamFreeze);`);
        };
        return material;
    }
}

/** spray where falling water lands, most of it at the foot, and veils that come down with a high fall */
function sprayOf(rings: Ring[], material: MeshBasicMaterial, drawn: Height, rng: () => number): InstancedMesh {
    const mouth = mouthOf(rings);
    const spots: { i: number; on: number; rise: number; wide: number }[] = [];
    for (let i = SPRING; i <= mouth; i++) {
        const steep = steepAt(rings, i);
        const lands = landsAt(rings, i);
        if (i === mouth) {
            // most of it hangs low, over the line where the water goes in
            for (let k = 0; k < Math.round(6 + 44 * impactOf(rings)); k++) spots.push({ i, on: (rng() - 0.3) * 6, rise: (3 + rng() * 6) * (rng() < 0.6 ? 0.3 : 1), wide: 3 + rng() * 4 });
        } else for (let k = 0; k < Math.round(30 * lands); k++) spots.push({ i, on: (rng() - 0.25) * 4, rise: (1 + rng() * 4) * (0.5 + lands), wide: (1.2 + rng() * 2.2) * (0.6 + 0.6 * lands) });
        if (steep > 0.9) for (let k = 0; k < Math.round(3 * Math.min(2, steep)); k++) spots.push({ i, on: 0.4 + rng(), rise: -(1 + rng() * 2) * Math.min(2, steep), wide: 0.8 + rng() * 1.4 });
    }
    const shape = new PlaneGeometry(2, 2);
    const puffs = new Float32Array(spots.length * 4);
    const mesh = new InstancedMesh(shape, material, spots.length);
    spots.forEach(({ i, on, rise, wide }, n) => {
        const ring = rings[i]!;
        const side = (rng() * 2 - 1) * (i === mouth ? 1.3 : 1);
        const y = surfaceAt(rings, i, Math.max(-1, Math.min(1, side)), mouth, drawn).y;
        const out = side * ring.half;
        mesh.setMatrixAt(n, new Matrix4().makeTranslation(ring.x + ring.nx * out + ring.nz * on, y + 0.3, ring.z + ring.nz * out - ring.nx * on));
        puffs.set([rng(), (2.5 + rng() * 2.5) * (rise < 0 ? 0.35 : 1), rise, wide], n * 4);
    });
    shape.setAttribute('aPuff', new InstancedBufferAttribute(puffs, 4));
    mesh.renderOrder = 3;
    return mesh;
}

/** 0..1 how hard falling water lands at a ring, 0 where none does */
function landsAt(rings: Ring[], i: number): number {
    const lands = rings[i - 2]!.fall > 0.45 && rings[i]!.fall < 0.3;
    return lands ? smooth((rings[Math.max(0, i - 5)]!.water - rings[i]!.water) / 6) : 0;
}

/** Drops where falling water lands (the harder, the more and the higher), drops that leap down a steep fall, and splashes at the stones. */
function dropsOf(rings: Ring[], material: MeshLambertMaterial, stones: Stone[], drawn: Height, rng: () => number): InstancedMesh {
    const mouth = mouthOf(rings);
    const drops: { x: number; y: number; z: number; ring: Ring; sideways: number; on: number; up: number; size: number; time: number }[] = [];
    const from = (i: number, side: number): { x: number; y: number; z: number; ring: Ring } => ({ ...surfaceAt(rings, i, side, mouth, drawn), ring: rings[i]! });
    for (let i = SPRING; i <= mouth; i++) {
        const hard = i === mouth ? impactOf(rings) : landsAt(rings, i);
        for (let k = 0; k < Math.round((i === mouth ? 110 : 90) * hard); k++) {
            const up = (2.5 + rng() * 4.5) * (0.5 + 0.5 * hard);
            // up and down again to where it started
            drops.push({ ...from(i, (rng() * 2 - 1) * 0.95), sideways: (rng() - 0.5) * 3.5, on: (rng() - 0.25) * 3.5, up, size: 0.06 + rng() * rng() * 0.2, time: up / 6 });
        }
        const steep = Math.min(2.5, steepAt(rings, i));
        if (steep > 0.9) {
            for (let k = 0; k < Math.round(9 * steep); k++) {
                // off the face and down along it, to about where it meets the water again
                const [up, on] = [0.4 + rng() * 1.8, 2 + rng() * 2.5];
                drops.push({ ...from(i, (rng() * 2 - 1) * 0.95), sideways: (rng() - 0.5) * 1.6, on, up, size: 0.05 + rng() * rng() * 0.16, time: Math.min(1.1, (up + on * steep) / 6) });
            }
        }
    }
    for (const { x, y, z, s, ring } of stones) {
        for (let k = 0; k < 5 + Math.round(5 * s); k++) {
            // against its upper side, and round it
            const turn = (rng() - 0.5) * 2.6;
            const [side, back] = [Math.sin(turn) * s * 0.9, -Math.cos(turn) * s * 0.9];
            const up = 1.2 + rng() * 1.8;
            drops.push({ x: x + ring.nx * side + ring.nz * back, y, z: z + ring.nz * side - ring.nx * back, ring, sideways: Math.sin(turn) * (0.5 + rng()), on: rng() * 1.2 - 0.3, up, size: 0.035 + rng() * rng() * 0.09, time: up / 6 });
        }
    }
    const shape = new PlaneGeometry(2, 2);
    // lit as if they faced the sky, whatever way they are seen
    const normal = shape.getAttribute('normal') as BufferAttribute;
    for (let v = 0; v < normal.count; v++) normal.setXYZ(v, 0, 1, 0);
    const thrown = new Float32Array(drops.length * 4);
    const drop = new Float32Array(drops.length * 2);
    const mesh = new InstancedMesh(shape, material, drops.length);
    drops.forEach(({ x, y, z, ring, sideways, on, up, size, time }, i) => {
        mesh.setMatrixAt(i, new Matrix4().makeTranslation(x, y + 0.1, z));
        // (nz, -nx): on with the stream
        thrown.set([ring.nx * sideways + ring.nz * on, up, ring.nz * sideways - ring.nx * on, size], i * 4);
        drop.set([rng(), time], i * 2);
    });
    shape.setAttribute('aThrow', new InstancedBufferAttribute(thrown, 4));
    shape.setAttribute('aDrop', new InstancedBufferAttribute(drop, 2));
    mesh.renderOrder = 4;
    // they fly out of the box their places make
    mesh.frustumCulled = false;
    return mesh;
}

/** the white water round the stones: a collar at the upper side and a wake behind, lying on the water */
function wakesOf(rings: Ring[], material: MeshLambertMaterial, stones: Stone[], rng: () => number): InstancedMesh {
    const shape = new PlaneGeometry(1, 1);
    const normal = shape.getAttribute('normal') as BufferAttribute;
    // its x across, its y on with the stream, in stone sizes
    const wake = new Float32Array(8);
    const at = shape.getAttribute('position') as BufferAttribute;
    for (let v = 0; v < 4; v++) {
        const [across, on] = [at.getX(v) * 5, 1.5 + at.getY(v) * 7];
        at.setXYZ(v, across, on, 0);
        normal.setXYZ(v, 0, 0, 1);
        wake.set([across, on], v * 2);
    }
    shape.setAttribute('aWake', new BufferAttribute(wake, 2));
    const seeds = new Float32Array(stones.length);
    const mesh = new InstancedMesh(shape, material, stones.length);
    const [across, on, up] = [new Vector3(), new Vector3(), new Vector3()];
    stones.forEach(({ x, y, z, s, ring }, i) => {
        const k = rings.indexOf(ring);
        const next = rings[Math.min(rings.length - 1, k + 2)]!;
        across.set(ring.nx, 0, ring.nz);
        on.set(ring.nz * 2 * RING, next.water - ring.water, -ring.nx * 2 * RING).normalize();
        up.crossVectors(across, on);
        // the way round that shows its face to the sky
        if (up.y < 0) (up.negate(), across.negate());
        mesh.setMatrixAt(i, new Matrix4().makeBasis(across, on, up).scale(new Vector3(s, s, s)).setPosition(x, y + 0.06, z));
        seeds[i] = rng() * 50;
    });
    shape.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 1));
    mesh.renderOrder = 3;
    return mesh;
}

/** a flat disc on the lake, where the stream comes in */
function foamOf(rings: Ring[], material: MeshLambertMaterial, drawn: Height): Mesh {
    const ring = rings[mouthOf(rings)]!;
    const hard = impactOf(rings);
    const reach = ring.half * 1.35 + 4 + 5 * hard;
    // its middle under the bow the water comes in with (surfaceAt)
    const bow = ring.half * 0.35;
    const shape = new RingGeometry(0.01, reach, 48, 16);
    const at = shape.getAttribute('position') as BufferAttribute;
    const normal = shape.getAttribute('normal') as BufferAttribute;
    const foam = new Float32Array(at.count * 4);
    const room = new Float32Array(at.count);
    const lake = rings[rings.length - 1]!.water;
    for (let v = 0; v < at.count; v++) {
        const [across, out] = [at.getX(v), at.getY(v)];
        foam.set([across, out, reach, hard], v * 4);
        const [x, z] = [ring.x + ring.nx * across + ring.nz * (out + bow), ring.z + ring.nz * across - ring.nx * (out + bow)];
        at.setXYZ(v, x, lake + 0.06, z);
        // it thins out to the shore, and does not go on under the water that comes in (its front is the bow)
        const front = Math.max(0, 1 - (across / ring.half) ** 2) * ring.half * 0.5;
        room[v] = smooth((lake - drawn(x, z) - 0.05) / 0.9) * smooth((out + bow - front + 2) / 2);
        normal.setXYZ(v, 0, 1, 0);
    }
    shape.setAttribute('aFoam', new BufferAttribute(foam, 4));
    shape.setAttribute('aRoom', new BufferAttribute(room, 1));
    shape.computeBoundingSphere();
    const mesh = new Mesh(shape, material);
    mesh.renderOrder = 3;
    return mesh;
}

/** how steeply the water comes down around a ring: 1 = 45 degrees */
function steepAt(rings: Ring[], i: number): number {
    const at = (k: number): number => rings[Math.max(0, Math.min(rings.length - 1, k))]!.water;
    return Math.max(0, at(i - 2) - at(i - 1), at(i - 1) - at(i), at(i) - at(i + 1)) / RING;
}

/** The water goes on to each side until the land stands over it, so its edge is the edge of its channel; where the land falls away it keeps its width. */
function toBanks(rings: Ring[], drawn: Height): void {
    const mouth = mouthOf(rings);
    for (const [side, key] of [[-1, 'left'], [1, 'right']] as const) {
        const meets = rings.map((r, i) => {
            if (r.hug > 0) return r.half;
            const open = atMouth(i, mouth);
            if (open === 1) return r.half + MOUTH_OPEN;
            for (let d = r.half * 0.6; d <= r.half + WIDEST + (MOUTH_OPEN - WIDEST) * open; d += 0.25) {
                if (drawn(r.x + r.nx * d * side, r.z + r.nz * d * side) > r.water) return d + 0.35;
            }
            return r.half + MOUTH_OPEN * open;
        });
        // even along the way, but never short of the bank: what is too wide lies under the land
        const most = meets.map((_, i) => Math.max(...meets.slice(Math.max(0, i - 1), i + 2)));
        rings.forEach((r, i) => {
            const part = most.slice(Math.max(0, i - 2), i + 3);
            r[key] = Math.max(meets[i]!, part.reduce((a, b) => a + b, 0) / part.length);
        });
    }
}

/** The water's surface at a ring, `side` -1..1 across it. */
function surfaceAt(rings: Ring[], i: number, side: number, mouth: number, drawn: Height): { x: number; y: number; z: number } {
    const r = rings[i]!;
    // it runs out into the lake in a bow, the middle first
    const bow = (1 - side * side) * r.half * 0.5 * smooth(1 - Math.abs(i - mouth) / 9);
    const out = side * (side < 0 ? r.left : r.right);
    const x = r.x + r.nx * out + r.nz * bow;
    const z = r.z + r.nz * out - r.nx * bow;
    // it tips over the edge of a step here sooner, there later: no straight line across (at the banks as they do)
    const late = r.hug > 0 || i < SPRING ? 0 : (0.65 + 0.65 * Math.sin(side * 8.4 + i * 0.35)) * (1 - side ** 4) * Math.min(1, 0.5 / Math.max(0.01, steepAt(rings, i)));
    const [from, to] = [rings[Math.max(0, i - Math.ceil(late))]!, rings[Math.max(0, i - Math.floor(late))]!];
    const level = to.water + (from.water - to.water) * (late % 1) + (1 - side * side) * 0.12;
    const land = drawn(x, z);
    // down a bare face it lies on it; else its sides come down to the land where that is lower: it never stands over it like a shelf
    const lying = Math.max(land, drawn(x - r.nx, z - r.nz), drawn(x + r.nx, z + r.nz)) + 0.45 + (1 - side * side) * 0.25;
    const sides = i > mouth ? 0 : Math.min(0, land + 0.12 - level) * Math.abs(side) ** 3;
    return { x, y: level + sides + (lying - level - sides) * r.hug, z };
}

/** how solid the blue bed is under calm water, and under falling water: the rock shows through */
const BED_SOLID = 0.7;
const BED_SOLID_FALL = 0.2;
/** at the lake the water is this much wider on each side, in a bay cut for it */
const MOUTH_OPEN = 1.5;
/** 0 up the stream, 1 from its mouth on */
const atMouth = (i: number, mouth: number): number => smooth((i - mouth + 8) / 6);
/** the water goes at most this much further than planned to meet its bank */
const WIDEST = 4;
/** corners across the water and its bed */
const ACROSS = 13;

/** The bed has the water's own corners, only lower: so it can never come through it, however steep it falls. */
function bedGeometry(rings: Ring[], drawn: Height, rng: () => number): BufferGeometry {
    const at = new Float32Array(rings.length * ACROSS * 3);
    const tint = new Float32Array(rings.length * ACROSS * 4);
    const index: number[] = [];
    // the water's own colour, darker: where the water is thin no brown shows through
    const [wet, colour] = [new Color(0x103a56), new Color()];
    const mouth = mouthOf(rings);
    rings.forEach((r, i) => {
        const steep = steepAt(rings, i);
        for (let k = 0; k < ACROSS; k++) {
            const side = (k / (ACROSS - 1)) * 2 - 1;
            const { x, y: surface, z } = surfaceAt(rings, i, side, mouth, drawn);
            const ground = drawn(x, z);
            // down a fall the same distance from the water needs more height
            const deep = (0.14 + (1 - Math.abs(side)) * (0.4 + 0.6 * r.soft)) * (1 + 0.6 * steep);
            const laid = surface - deep;
            // it thins out where the water gets shallow, so it has no edge of its own
            const shows = smooth((surface - ground) / 0.8) * smooth((1 - Math.abs(side)) / 0.25);
            const own = laid + (Math.min(laid, ground - 0.6) - laid) * r.hug;
            // at the lake it goes under the land: the lake has its own ground
            const y = i >= mouth ? Math.min(own, ground - 0.3 - 0.5 * (i - mouth)) : own;
            const v = i * ACROSS + k;
            at.set([x, y, z], v * 3);
            colour.copy(wet).multiplyScalar(0.92 + rng() * 0.16);
            tint.set([colour.r, colour.g, colour.b, shows * (BED_SOLID + (BED_SOLID_FALL - BED_SOLID) * Math.min(1, Math.max(r.fall, steep)))], v * 4);
            if (i > 0 && k > 0) index.push(v - ACROSS - 1, v - ACROSS, v - 1, v - ACROSS, v, v - 1);
        }
    });
    return finished(at, index).setAttribute('color', new BufferAttribute(tint, 4));
}

function waterGeometry(rings: Ring[], drawn: Height): BufferGeometry {
    const at = new Float32Array(rings.length * ACROSS * 3);
    const stream = new Float32Array(rings.length * ACROSS * 4);
    const fade = new Float32Array(rings.length * ACROSS * 4);
    const mouth = mouthOf(rings);
    const hard = impactOf(rings);
    const index: number[] = [];
    let churned = 0;
    rings.forEach((r, i) => {
        // all white where it goes into the lake's foam
        churned = Math.max(r.fall, churned - 0.16, smooth(1 - Math.abs(i - mouth) / 4) * (0.35 + 0.65 * hard));
        for (let k = 0; k < ACROSS; k++) {
            const side = (k / (ACROSS - 1)) * 2 - 1;
            const v = i * ACROSS + k;
            const { x, y, z } = surfaceAt(rings, i, side, mouth, drawn);
            at.set([x, y, z], v * 3);
            stream.set([side * (side < 0 ? r.left : r.right), side, r.time, r.fall], v * 4);
            // out in the lake it has no shore
            fade.set([r.fade, churned, r.soft, i > mouth ? 2 : y - drawn(x, z)], v * 4);
            if (i > 0 && k > 0) index.push(v - ACROSS - 1, v - ACROSS, v - 1, v - ACROSS, v, v - 1);
        }
    });
    return finished(at, index).setAttribute('aStream', new BufferAttribute(stream, 4)).setAttribute('aFade', new BufferAttribute(fade, 4));
}

function finished(at: Float32Array, index: number[]): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(at, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    return geometry;
}

/** a boulder that stands in the water, where the water's surface meets it */
interface Stone {
    x: number;
    y: number;
    z: number;
    /** its size, about its radius */
    s: number;
    ring: Ring;
}

/** boulders in the water, at its edges and beside it, up in the mountains; `stones`: those in the water */
function rocksOf(rings: Ring[], material: MeshStandardMaterial, drawn: Height, rng: () => number): { rocks: InstancedMesh; stones: Stone[] } {
    const spots: Matrix4[] = [];
    const stones: Stone[] = [];
    const [turn, axis, size, place] = [new Quaternion(), new Vector3(), new Vector3(), new Vector3()];
    const mouth = mouthOf(rings);
    const laid: { x: number; z: number; s: number }[] = [];
    for (let i = SPRING; i < mouth - 2; i++) {
        const r = rings[i]!;
        const steep = (rings[i - 2]!.water - rings[i + 2]!.water) / (4 * RING);
        if (steep > 1) continue;
        // none in the meadow
        if (r.soft > 0.05 || rng() > 0.45) continue;
        const s = 0.35 + rng() * rng() * 1.3;
        const where = rng();
        const bank = rng() < 0.5 ? -1 : 1;
        // a third in the middle, a third at the edge, the rest outside
        const share = where < 0.33 ? (rng() - 0.5) * 1.1 : bank * (where < 0.67 ? 0.7 + rng() * 0.25 : 1 + (0.4 + rng() * 2) / r.half);
        let water: number | null = null;
        if (Math.abs(share) < 1) {
            // it stands in the stream and looks out of it
            const { x, y, z } = surfaceAt(rings, i, share, mouth, drawn);
            water = y;
            place.set(x, Math.max(y - s * 0.2, drawn(x, z)), z);
        } else {
            const out = share < 0 ? share * r.half + r.half - r.left : share * r.half - r.half + r.right;
            place.set(r.x + r.nx * out, 0, r.z + r.nz * out);
            place.y = drawn(place.x, place.z) - s * 0.1;
        }
        if (laid.some((o) => Math.hypot(o.x - place.x, o.z - place.z) < (o.s + s) * 1.1)) continue;
        laid.push({ x: place.x, z: place.z, s });
        if (water !== null) stones.push({ x: place.x, y: water, z: place.z, s, ring: r });
        turn.setFromAxisAngle(axis.set(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize(), rng() * 6.28);
        spots.push(new Matrix4().compose(place, turn, size.set(s * (0.8 + rng() * 0.6), s * (0.6 + rng() * 0.4), s)));
    }
    // each corner once, so that the stones are round and not cut like gems
    const ball = new IcosahedronGeometry(1, 2);
    ball.deleteAttribute('normal');
    ball.deleteAttribute('uv');
    const shape = mergeVertices(ball);
    const at = shape.getAttribute('position') as BufferAttribute;
    for (let v = 0; v < at.count; v++) {
        const k = 0.88 + 0.12 * Math.sin(at.getX(v) * 2.9 + at.getY(v) * 1.7 + 0.4) + 0.09 * Math.sin(at.getZ(v) * 4.3 - at.getX(v) * 3.1) + 0.06 * Math.sin(at.getY(v) * 9.1 + at.getZ(v) * 7.7);
        at.setXYZ(v, at.getX(v) * k, at.getY(v) * k, at.getZ(v) * k);
    }
    shape.computeVertexNormals();
    const tint = new Float32Array(at.count * 3);
    const stone = new Color(0x75675a);
    for (let v = 0; v < at.count; v++) tint.set([stone.r, stone.g, stone.b], v * 3);
    shape.setAttribute('color', new BufferAttribute(tint, 3));
    const rocks = new InstancedMesh(shape, material, spots.length);
    spots.forEach((m, i) => rocks.setMatrixAt(i, m));
    rocks.castShadow = rocks.receiveShadow = true;
    return { rocks, stones };
}
