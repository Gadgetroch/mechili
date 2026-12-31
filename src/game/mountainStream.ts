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
    MeshStandardMaterial,
    PlaneGeometry,
    Quaternion,
    Vector3,
} from 'three';
import { mulberry32 } from './map';

type Height = (x: number, z: number) => number;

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
/** from the mountain's foot on it runs through soft ground: a pool where it comes down, then wider and deeper cut in, between strips of gravel */
const POOL_WIDER = 0.6;
const MEADOW_WIDER = 0.35;
const MEADOW_CUT = 0.8;
const GRAVEL = 2.5;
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

/** How deep the stream has cut in, and its falls: in steps where it is steep, each cut into the slope and level up to the next. */
function cutRings(points: { x: number; z: number }[], world: StreamWorld, rng: () => number): Ring[] {
    const n = points.length;
    const ground = points.map((p) => world.heightAt(p.x, p.z));
    const foot = footOf(ground);
    const bottom = ground.map((_, i) => {
        const part = ground.slice(Math.max(0, i - 4), i + 5);
        return part.reduce((a, b) => a + b, 0) / part.length - CUT * smooth((i + 4) / 20) - MEADOW_CUT * smooth((i - foot + 4) / 12);
    });
    for (let i = 1; i < n; i++) bottom[i] = Math.min(bottom[i]!, bottom[i - 1]!);
    const fall = new Array<number>(n).fill(0);
    for (let i = 0; i < n - 1; ) {
        let end = Math.min(n - 1, i + 8 + Math.floor(rng() * 14));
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
    const water = bottom.map((y) => Math.max(world.waterLevel + 0.05, y + DEPTH));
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
    const water = level.map((y) => Math.max(world.waterLevel + 0.05, y + 0.35));
    const fall = new Array<number>(n).fill(0);
    // steps: level, then down over the lip to where the slope has got to meanwhile
    for (let i = 0; i < n - 1; ) {
        const span = Math.max(4, Math.round((STEP_LENGTH * (0.7 + rng() * 0.7)) / RING));
        const end = Math.min(n - 1, i + span);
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
            hug: 0,
            time,
            bottom: water[i]!,
            fade: Math.min(1, (n - 1 - i) / FADE),
        });
    }
    return rings;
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
    carve(position: BufferAttribute | InterleavedBufferAttribute, drawn: Height): void {
        const rng = mulberry32((this.world.seed ^ 0x57e4a3) >>> 0);
        const near = new Map<string, Ring[]>();
        const key = (x: number, z: number, dx = 0, dz = 0): string => `${Math.floor(x / BANK_REACH) + dx},${Math.floor(z / BANK_REACH) + dz}`;
        for (const way of this.ways) {
            const world = { ...this.world, heightAt: drawn };
            intoLake(way, world);
            const rings = cutRings(way, world, rng);
            this.rings.push(rings);
            // the spring's rings are not cut: the niche ends in a wall behind the first one that is
            for (const r of rings.slice(SPRING)) {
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
    }

    /** `drawn`: the land as it is drawn, which on coarse meshes is not quite the real height */
    build(drawn: Height): void {
        const rng = mulberry32((this.world.seed ^ 0x2c9d) >>> 0);
        const bed = this.bedMaterial();
        const water = this.waterMaterial();
        const spray = this.sprayMaterial();
        // on the drawn land, down to where that is under the water
        const world = { ...this.world, heightAt: drawn };
        for (const [w, way] of this.ways.entries()) {
            const cut = this.rings[w];
            if (!cut) intoLake(way, world);
            const rings = cut ?? ringsOf(way, world, rng);
            this.rings[w] = rings;
            for (const r of rings) {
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
            const ground = new Mesh(bedGeometry(rings, drawn, rng), bed);
            ground.receiveShadow = true;
            const surface = new Mesh(waterGeometry(rings, drawn), water);
            surface.receiveShadow = true;
            surface.renderOrder = 2;
            this.group.add(ground, rocksOf(rings, bed, drawn, rng), surface, sprayOf(rings, spray, rng));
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
        const material = new MeshStandardMaterial({ color: 0x2f7391, transparent: true, roughness: 0.16, metalness: 0, side: DoubleSide, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
        material.customProgramCacheKey = () => 'mountain-stream-water2';
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uStreamFlow = this.flow;
            shader.uniforms.uStreamFreeze = this.freeze;
            shader.vertexShader = 'attribute vec4 aStream;\nattribute float aFade;\nvarying vec4 vStream;\nvarying float vFade;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvStream = aStream;\n\tvFade = aFade;');
            // vStream: across (units), across (-1..1), seconds from the source, how much it falls
            shader.fragmentShader = `uniform float uStreamFlow;\nuniform float uStreamFreeze;\nvarying vec4 vStream;\nvarying float vFade;\n${NOISE}` + shader.fragmentShader
                .replace('#include <map_fragment>', `#include <map_fragment>
	float falls = clamp(vStream.w, 0.0, 1.0);
	float run = vStream.z - uStreamFlow;
	float side = abs(vStream.y);
	// long threads that run with the water: finer and faster to the eye where it falls
	float threads = msNoise(vec2(vStream.x * 2.6, run * 2.4)) * 0.6 + msNoise(vec2(vStream.x * 6.0 + 3.0, run * 4.5)) * 0.4;
	float churn = msNoise(vec2(vStream.x * 1.3 + 9.0, run * 5.0));
	float ragged = side + (msNoise(vec2(vStream.y * 2.0 + 5.0, vStream.z * 1.7)) - 0.5) * 0.7 + (churn - 0.5) * 0.3;
	float edge = smoothstep(0.45, 0.9, ragged);
	float foam = smoothstep(0.62, 0.86, threads) * 0.35;
	foam = max(foam, edge * smoothstep(0.35, 0.7, threads) * 0.75);
	foam = max(foam, falls * (0.35 + 0.65 * smoothstep(0.3, 0.62, threads)));
	foam *= 1.0 - 0.6 * uStreamFreeze;
	diffuseColor.rgb = mix(diffuseColor.rgb * (0.7 + 0.5 * threads), vec3(0.9, 0.95, 0.97), foam);
	diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.74, 0.86, 0.93) * (0.85 + 0.2 * threads), uStreamFreeze * 0.85);
	diffuseColor.a = mix(0.7, 0.95, max(foam, uStreamFreeze)) * (1.0 - smoothstep(0.62, 0.95, ragged)) * (1.0 - smoothstep(0.93, 1.0, side)) * vFade;`)
                .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
	roughnessFactor = mix(roughnessFactor, 0.75, max(foam, uStreamFreeze));`)
                .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
	normal = normalize(normal + (viewMatrix * vec4(threads - 0.5, 0.0, churn - 0.5, 0.0)).xyz * 0.55 * (1.0 - uStreamFreeze));`);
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
	diffuseColor.a = 0.16 * pow(max(0.0, 1.0 - dot(vPuff, vPuff)), 1.5) * smoothstep(0.0, 0.2, vLife) * (1.0 - vLife) * (1.0 - uStreamFreeze);`);
        };
        return material;
    }
}

/** spray where falling water lands, most of it at the foot */
function sprayOf(rings: Ring[], material: MeshBasicMaterial, rng: () => number): InstancedMesh {
    const spots: { ring: Ring; big: number }[] = [];
    // where it meets the lake
    const mouth = rings.findIndex((r) => r.water <= rings[rings.length - 1]!.water + 0.1);
    for (let i = 2; i < rings.length; i++) {
        const lands = rings[i - 2]!.fall > 0.45 && rings[i]!.fall < 0.3;
        const foot = i === mouth;
        for (let k = 0; k < (foot ? 26 : lands ? 6 : 0); k++) spots.push({ ring: rings[i]!, big: foot ? 1 : 0.5 });
    }
    const shape = new PlaneGeometry(2, 2);
    const puffs = new Float32Array(spots.length * 4);
    const mesh = new InstancedMesh(shape, material, spots.length);
    spots.forEach(({ ring, big }, i) => {
        const [side, on] = [(rng() * 2 - 1) * ring.half * 1.3, (rng() - 0.3) * 6 * big];
        mesh.setMatrixAt(i, new Matrix4().makeTranslation(ring.x + ring.nx * side + ring.nz * on, ring.water, ring.z + ring.nz * side - ring.nx * on));
        puffs.set([rng(), 2.5 + rng() * 2.5, (3 + rng() * 6) * big, (3 + rng() * 4) * big], i * 4);
    });
    shape.setAttribute('aPuff', new InstancedBufferAttribute(puffs, 4));
    mesh.renderOrder = 3;
    return mesh;
}

/** across the bed: how far out (in half widths, and units besides) and how high over the water */
const BED = [
    [-1, -2.4, -9],
    [-1, -1.1, 0.1],
    [-1, 0.2, 0.05],
    [-0.7, 0, -0.5],
    [0.7, 0, -0.5],
    [1, -0.2, 0.05],
    [1, 1.1, 0.1],
    [1, 2.4, -9],
] as const;

function bedGeometry(rings: Ring[], drawn: Height, rng: () => number): BufferGeometry {
    const across = BED.length;
    const at = new Float32Array(rings.length * across * 3);
    const tint = new Float32Array(rings.length * across * 3);
    const index: number[] = [];
    const [dry, wet, colour] = [new Color(0x7d6c58), new Color(0x3d352c), new Color()];
    rings.forEach((r, i) => {
        BED.forEach(([halves, more, up], k) => {
            const rough = (rng() - 0.5) * (k === 3 || k === 4 ? 0.25 : 0.9);
            const bank = k === 1 || k === 6;
            const out = r.half * halves + more + rough + (k < 2 || k > 5 ? Math.sign(halves) * GRAVEL * r.soft : 0);
            const x = r.x + r.nx * out;
            const z = r.z + r.nz * out;
            const ground = drawn(x, z);
            // the foot goes into the land; the banks stand over the water and never over high ground
            const laid = up < -1 ? Math.min(ground - 1.2, r.water - 1) : r.water + up + (k === 1 || k === 6 ? rough * 0.7 : 0);
            const y = Math.max(laid + (Math.min(laid, ground - 0.6) - laid) * r.hug, bank && r.soft > 0.3 ? ground + 0.08 : -Infinity);
            const v = i * across + k;
            at.set([x, y, z], v * 3);
            colour.copy(k > 1 && k < 6 ? wet : dry).multiplyScalar(0.85 + rng() * 0.3);
            tint.set([colour.r, colour.g, colour.b], v * 3);
            if (i > 0 && k > 0) index.push(v - across - 1, v - 1, v - across, v - across, v - 1, v);
        });
    });
    return finished(at, index).setAttribute('color', new BufferAttribute(tint, 3));
}

function waterGeometry(rings: Ring[], drawn: Height): BufferGeometry {
    const ACROSS = 5;
    const at = new Float32Array(rings.length * ACROSS * 3);
    const stream = new Float32Array(rings.length * ACROSS * 4);
    const fade = new Float32Array(rings.length * ACROSS);
    const index: number[] = [];
    rings.forEach((r, i) => {
        for (let k = 0; k < ACROSS; k++) {
            const side = (k / (ACROSS - 1)) * 2 - 1;
            const v = i * ACROSS + k;
            const [x, z] = [r.x + r.nx * r.half * side, r.z + r.nz * r.half * side];
            const level = r.water + (1 - side * side) * 0.12;
            at.set([x, level + (Math.max(drawn(x, z), drawn(x - r.nx, z - r.nz), drawn(x + r.nx, z + r.nz)) + 0.45 + (1 - side * side) * 0.25 - level) * r.hug, z], v * 3);
            stream.set([r.half * side, side, r.time, r.fall], v * 4);
            fade[v] = r.fade;
            if (i > 0 && k > 0) index.push(v - ACROSS - 1, v - 1, v - ACROSS, v - ACROSS, v - 1, v);
        }
    });
    return finished(at, index).setAttribute('aStream', new BufferAttribute(stream, 4)).setAttribute('aFade', new BufferAttribute(fade, 1));
}

function finished(at: Float32Array, index: number[]): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(at, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    return geometry;
}

/** boulders on both banks, more of them at the falls */
function rocksOf(rings: Ring[], material: MeshStandardMaterial, drawn: Height, rng: () => number): InstancedMesh {
    const spots: Matrix4[] = [];
    const [turn, axis, size, place] = [new Quaternion(), new Vector3(), new Vector3(), new Vector3()];
    for (let i = SPRING; i < rings.length - 2; i++) {
        const r = rings[i]!;
        const steep = (rings[i - 2]!.water - rings[i + 2]!.water) / (4 * RING);
        if (steep > 1 || rng() > 0.4) continue;
        const side = rng() < 0.5 ? -1 : 1;
        const out = side * (r.half + 0.4 + rng() * 2);
        const s = 0.35 + rng() * rng() * 1.3;
        place.set(r.x + r.nx * out, 0, r.z + r.nz * out);
        place.y = Math.max(r.water + 0.1, drawn(place.x, place.z)) + s * 0.1;
        turn.setFromAxisAngle(axis.set(rng() - 0.5, rng() - 0.5, rng() - 0.5).normalize(), rng() * 6.28);
        spots.push(new Matrix4().compose(place, turn, size.set(s * (0.8 + rng() * 0.6), s * (0.6 + rng() * 0.4), s)));
    }
    const shape = new IcosahedronGeometry(1, 1);
    const at = shape.getAttribute('position') as BufferAttribute;
    // the same corner is there once per triangle: moved by its place, so it stays closed
    for (let v = 0; v < at.count; v++) {
        const k = 0.86 + 0.28 * Math.abs(Math.sin(at.getX(v) * 7.1 + at.getY(v) * 3.3 + at.getZ(v) * 5.7));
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
    return rocks;
}
