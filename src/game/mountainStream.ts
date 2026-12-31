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
const CLEAR_OF_PLANTS = 7.5;
/** one ring of vertices every so many units */
const RING = 1.5;
/** steeper than this the water falls from step to step */
const STEEP = 0.38;
/** and steeper than this it falls down the bare face, without steps */
const SHEER = 0.95;
const STEP_LENGTH = 13;
/** the drop of a step takes this share of its length */
const LIP = 0.2;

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
}

const smooth = (t: number): number => {
    const k = Math.min(1, Math.max(0, t));
    return k * k * (3 - 2 * k);
};

/** The way the water takes, from high up down to a lake: searched from the shore up, climbing all the time. */
function findWay(world: StreamWorld, taken: readonly { x: number; z: number }[], rng: () => number): { x: number; z: number }[] | null {
    const halfX = world.halfW + world.reach * 0.8;
    const halfZ = world.halfH + world.reach * 0.8;
    const cols = Math.floor((2 * halfX) / CELL);
    const rows = Math.floor((2 * halfZ) / CELL);
    const at = (i: number): { x: number; z: number } => ({ x: -halfX + ((i % cols) + 0.5) * CELL, z: -halfZ + (Math.floor(i / cols) + 0.5) * CELL });
    const heights = new Float32Array(cols * rows);
    const lakes = new Float32Array(cols * rows);
    const cost = new Float32Array(cols * rows).fill(Infinity);
    const from = new Int32Array(cols * rows).fill(-1);
    /** each cell a little easier or harder: the way winds */
    const ease = new Float32Array(cols * rows);
    const buckets: number[][] = [];
    const push = (i: number, c: number): void => void (buckets[Math.floor(c / 4)] ??= []).push(i);
    for (let i = 0; i < cols * rows; i++) {
        const { x, z } = at(i);
        heights[i] = world.heightAt(x, z);
        lakes[i] = world.lakeAt(x, z);
        ease[i] = 0.5 + rng() * 1.6;
        const past = Math.max(Math.abs(x) - world.halfW, Math.abs(z) - world.halfH);
        const near = taken.some((t) => (t.x - x) ** 2 + (t.z - z) ** 2 < 110 ** 2);
        if (past < CLEAR_OF_BOARD || near) heights[i] = NaN;
        else if (lakes[i]! > 0.5 && lakes[i]! < 0.95 && heights[i]! < world.waterLevel) push(i, (cost[i] = 0));
    }
    for (let b = 0; b < buckets.length; b++) {
        for (const i of buckets[b] ?? []) {
            if (Math.floor(cost[i]! / 4) !== b) continue;
            if (heights[i]! > world.waterLevel + SOURCE_HEIGHT) return walk(i);
            const c = i % cols;
            const r = Math.floor(i / cols);
            for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                    if ((!dr && !dc) || c + dc < 0 || c + dc >= cols || r + dr < 0 || r + dr >= rows) continue;
                    const j = i + dr * cols + dc;
                    if (Number.isNaN(heights[j]!) || lakes[j]! > 0.5) continue;
                    const back = Math.max(0, heights[i]! - heights[j]!);
                    const next = cost[i]! + CELL * Math.sqrt(dr * dr + dc * dc) * ease[j]! + back * 60;
                    if (next >= cost[j]! - 1e-3) continue;
                    cost[j] = next;
                    from[j] = i;
                    push(j, next);
                }
            }
        }
    }
    let best = -1;
    for (let i = 0; i < cols * rows; i++) if (cost[i]! < Infinity && heights[i]! > LOWEST_SOURCE && (best < 0 || heights[i]! > heights[best]!)) best = i;
    return best < 0 ? null : walk(best);

    function walk(i: number): { x: number; z: number }[] {
        const way: { x: number; z: number }[] = [];
        for (let k = i; k >= 0; k = from[k]!) way.push(at(k));
        return way;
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

/** On from the shore into the lake, to where its ground is well under the water. */
function intoLake(points: { x: number; z: number }[], world: StreamWorld): void {
    for (let i = 0; i < 40; i++) {
        const end = points[points.length - 1]!;
        if (world.heightAt(end.x, end.z) < world.waterLevel - 1) return;
        let best = end;
        for (let a = 0; a < 16; a++) {
            const next = { x: end.x + Math.cos((a * Math.PI) / 8) * RING, z: end.z + Math.sin((a * Math.PI) / 8) * RING };
            if (world.heightAt(next.x, next.z) < world.heightAt(best.x, best.z)) best = next;
        }
        if (best === end) return;
        points.push(best);
    }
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
    const water = level.map((y) => Math.max(world.waterLevel - 0.25, y + 0.35));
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
    const rings: Ring[] = [];
    let time = 0;
    for (let i = 0; i < n; i++) {
        const a = points[Math.max(0, i - 2)]!;
        const b = points[Math.min(n - 1, i + 2)]!;
        const length = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const slope = i > 0 ? (water[i - 1]! - water[i]!) / RING : 0;
        time += (RING * Math.sqrt(1 + slope * slope)) / (3 + 9 * Math.min(1, slope));
        const grown = i / n;
        rings.push({
            ...points[i]!,
            nx: -(b.z - a.z) / length,
            nz: (b.x - a.x) / length,
            ground: ground[i]!,
            water: water[i]!,
            half: (2 + 3.2 * grown) * (0.85 + 0.3 * Math.sin(i * 0.11) * Math.sin(i * 0.037 + 1)) * smooth((i + 2) / 8),
            fall: Math.max(fall[i]!, smooth((slope - 0.25) / 0.7) * 0.8),
            hug: 0,
            time,
        });
    }
    // from the slope around it, so that bed and bare face pass into each other
    rings.forEach((r, i) => {
        const [a, b] = [Math.max(0, i - 4), Math.min(n - 1, i + 4)];
        r.hug = smooth(((level[a]! - level[b]!) / ((b - a) * RING) - 0.6) / 0.4);
    });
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
        const rng = mulberry32((world.seed ^ 0x57e4a3) >>> 0);
        const taken: { x: number; z: number }[] = [];
        for (let i = 0; i < STREAMS; i++) {
            const way = findWay(world, taken, rng);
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

    /** `drawn`: the land as it is drawn, which on coarse meshes is not quite the real height */
    build(drawn: Height): void {
        const rng = mulberry32((this.world.seed ^ 0x2c9d) >>> 0);
        const bed = this.bedMaterial();
        const water = this.waterMaterial();
        const spray = this.sprayMaterial();
        // on the drawn land, down to where that is under the water
        const world = { ...this.world, heightAt: drawn };
        for (const way of this.ways) {
            intoLake(way, world);
            const rings = ringsOf(way, world, rng);
            this.rings.push(rings);
            for (const r of rings) {
                // over the drawn land all the way across, or the slope covers the water's edge
                const floor = Math.max(...[-1, 0, 1].map((k) => drawn(r.x + r.nx * r.half * k, r.z + r.nz * r.half * k)));
                r.water = Math.max(r.water, floor + 0.3);
            }
            for (let i = rings.length - 2; i >= 0; i--) rings[i]!.water = Math.max(rings[i]!.water, rings[i + 1]!.water);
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
        material.customProgramCacheKey = () => 'mountain-stream-water1';
        material.onBeforeCompile = (shader) => {
            shader.uniforms.uStreamFlow = this.flow;
            shader.uniforms.uStreamFreeze = this.freeze;
            shader.vertexShader = 'attribute vec4 aStream;\nvarying vec4 vStream;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\tvStream = aStream;');
            // vStream: across (units), across (-1..1), seconds from the source, how much it falls
            shader.fragmentShader = `uniform float uStreamFlow;\nuniform float uStreamFreeze;\nvarying vec4 vStream;\n${NOISE}` + shader.fragmentShader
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
	diffuseColor.a = mix(0.7, 0.95, max(foam, uStreamFreeze)) * (1.0 - smoothstep(0.62, 0.95, ragged)) * (1.0 - smoothstep(0.93, 1.0, side));`)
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
    for (let i = 2; i < rings.length; i++) {
        const lands = rings[i - 2]!.fall > 0.45 && rings[i]!.fall < 0.3;
        const foot = i === rings.length - 1;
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
            const out = r.half * halves + more + rough;
            const x = r.x + r.nx * out;
            const z = r.z + r.nz * out;
            const ground = drawn(x, z);
            // the foot goes into the land; the banks stand over the water and never over high ground
            const laid = up < -1 ? Math.min(ground - 1.2, r.water - 1) : r.water + up + (k === 1 || k === 6 ? rough * 0.7 : 0);
            const y = laid + (Math.min(laid, ground - 0.6) - laid) * r.hug;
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
    const index: number[] = [];
    rings.forEach((r, i) => {
        for (let k = 0; k < ACROSS; k++) {
            const side = (k / (ACROSS - 1)) * 2 - 1;
            const v = i * ACROSS + k;
            const [x, z] = [r.x + r.nx * r.half * side, r.z + r.nz * r.half * side];
            const level = r.water + (1 - side * side) * 0.12;
            at.set([x, level + (Math.max(drawn(x, z), drawn(x - r.nx, z - r.nz), drawn(x + r.nx, z + r.nz)) + 0.45 + (1 - side * side) * 0.25 - level) * r.hug, z], v * 3);
            stream.set([r.half * side, side, r.time, r.fall], v * 4);
            if (i > 0 && k > 0) index.push(v - ACROSS - 1, v - 1, v - ACROSS, v - ACROSS, v - 1, v);
        }
    });
    return finished(at, index).setAttribute('aStream', new BufferAttribute(stream, 4));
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
    for (let i = 2; i < rings.length - 2; i++) {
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
