/**
 * The forest's trees and bushes as small solid meshes built in code, dressed with leaf tufts,
 * needle boughs and bark baked in Blender (one 512 px sheet, forest-tufts.webp). Unlit: occlusion
 * sits in the vertices, season colour and light are worked out per vertex.
 */
import { BufferGeometry, DoubleSide, Float32BufferAttribute, MeshBasicMaterial, SRGBColorSpace, TextureLoader, Vector3, type Texture } from 'three';
import { assetUrl } from './assets';
import { summerDryUniform } from './map';
import { TRANSITION_TAU, type Season } from './weather';
import { attachWindSway } from './wind';

export type ForestKind = 'oak' | 'pine' | 'bushRound' | 'bushTall';

/** local height of each kind, in world units */
export const FOREST_HEIGHTS: Record<ForestKind, number> = { oak: 10, pine: 12, bushRound: 2.4, bushTall: 3.2 };

/** where the plant stands inside its height: foot and top (the sink below the ground counts on it) */
const FOOT = 0.06;
const TOP = 0.935;
/** widest reach of each kind, as a share of its height */
const WIDTH: Record<ForestKind, number> = { oak: 0.94, pine: 0.56, bushRound: 1.02, bushTall: 0.5 };
/** the broadest a tree is drawn, over its plain shape (see placeBillboardInstance) */
export const WIDEST = 1.1;

/** how far a tree of this height can reach from its trunk, at scale 1 */
export function forestReach(kind: ForestKind, height: number): number {
    return (WIDTH[kind] / 2) * height * WIDEST;
}

/** mean leaf colour per season (linear); winter keeps the autumn foliage, snow lies on top */
export const LEAF: Record<ForestKind, Record<Exclude<Season, 'winter'>, readonly [number, number, number]>> = {
    oak: { spring: [0.031, 0.030, 0.014], summer: [0.025, 0.031, 0.010], autumn: [0.066, 0.034, 0.014] },
    pine: { spring: [0.020, 0.031, 0.011], summer: [0.013, 0.021, 0.010], autumn: [0.014, 0.020, 0.012] },
    bushRound: { spring: [0.023, 0.025, 0.011], summer: [0.021, 0.028, 0.009], autumn: [0.060, 0.030, 0.012] },
    bushTall: { spring: [0.023, 0.025, 0.013], summer: [0.023, 0.027, 0.011], autumn: [0.072, 0.025, 0.013] },
};

type V = [number, number, number];
type UV = [number, number];

/** a cell of the sheet (4 across, 3 down): left, bottom, right, top */
type Cell = readonly [number, number, number, number];
const cell = (column: number, row: number): Cell => [column / 4 + 0.004, 1 - (row + 1) / 3 + 0.005, (column + 1) / 4 - 0.004, 1 - row / 3 - 0.005];
const OAK_TUFTS = [cell(0, 0), cell(1, 0), cell(2, 0)];
const BUSH_TUFTS = [cell(3, 0), cell(2, 0)];
const BOUGHS = [cell(0, 1), cell(1, 1), cell(2, 1), cell(3, 1)];
const BARK = cell(0, 2);
/** a texel that is always opaque and plain: the dark cores */
const SOLID: UV = [0.375, 1 / 6];

/** triangles with, per vertex, the outward direction (for the light), shade, bark flag and uv */
class Mesher {
    readonly position: number[] = [];
    readonly normal: number[] = [];
    readonly shade: number[] = [];
    readonly uv: number[] = [];
    /** how much light reaches a point inside the plant's own foliage */
    occlusion: (p: V) => number = () => 1;
    private seed: number;

    constructor(seed: number) {
        this.seed = seed;
    }

    /** its own dice (mulberry32): the scenery's rng must not move */
    roll(min = 0, max = 1): number {
        this.seed = (this.seed + 0x6d2b79f5) | 0;
        let t = Math.imul(this.seed ^ (this.seed >>> 15), 1 | this.seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return min + (max - min) * (((t ^ (t >>> 14)) >>> 0) / 4294967296);
    }

    pick<T>(list: readonly T[]): T {
        return list[Math.floor(this.roll(0, list.length - 0.001))]!;
    }

    tri(points: [V, V, V], out: V, shade: number, bark = 0, uvs: [UV, UV, UV] = [SOLID, SOLID, SOLID]): void {
        const len = Math.hypot(...out) || 1;
        for (let i = 0; i < 3; i++) {
            const p = points[i]!;
            this.position.push(...p);
            this.normal.push(out[0] / len, out[1] / len, out[2] / len);
            this.shade.push(bark ? shade : shade * this.occlusion(p), bark);
            this.uv.push(...uvs[i]!);
        }
    }

    /** a textured quad, corners round the edge from the foot left */
    quad(corners: [V, V, V, V], out: V, shade: number, [left, bottom, right, top]: Cell, bark = 0): void {
        const [a, b, c, d] = corners;
        this.tri([a, b, c], out, shade, bark, [[left, bottom], [right, bottom], [right, top]]);
        this.tri([a, c, d], out, shade, bark, [[left, bottom], [right, top], [left, top]]);
    }

    trunk(radius: number, height: number): void {
        const [left, bottom, right, top] = BARK;
        const step = (right - left) / 3;
        for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2;
            const b = ((i + 1) / 6) * Math.PI * 2;
            const at = (angle: number, r: number, y: number): V => [Math.cos(angle) * r, y, Math.sin(angle) * r];
            const out: V = [Math.cos((a + b) / 2), 0.15, Math.sin((a + b) / 2)];
            const u = left + step * (i % 3);
            const thin = radius * 0.45;
            this.quad([at(a, radius, 0), at(b, radius, 0), at(b, thin, height), at(a, thin, height)], out, 1, [u, bottom, u + step, top], 1);
        }
    }

    /** a clump of leaves: a dark eight-faced core and tufts bristling round it */
    clump(centre: V, radius: number, leaves: number, middle: V, light: number, tufts: readonly Cell[] = OAK_TUFTS): void {
        const from = (p: V): V => [p[0] - middle[0], p[1] - middle[1] + 0.05, p[2] - middle[2]];
        const [x, y, z] = centre;
        const core = radius * 0.38;
        const centreOut = from(centre);
        for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
            const face: [V, V, V] = [[x + sx * core, y, z], [x, y + sy * core, z], [x, y, z + sz * core]];
            this.tri(face, [sx * 0.1 + centreOut[0], sy * 0.1 + centreOut[1], sz * 0.1 + centreOut[2]], light * 0.5);
        }
        const spread = Math.hypot(...centreOut) || 1;
        for (let i = 0; i < leaves; i++) {
            const up = 1 - (2 * (i + 0.5)) / leaves;
            const flat = Math.sqrt(1 - up * up);
            const a = i * 2.39996 + this.roll(0, 1.5);
            const d: V = [Math.cos(a) * flat, up, Math.sin(a) * flat];
            const size = radius * this.roll(0.85, 1.25);
            // lit partly as its clump, partly as the whole crown: each clump gets a lit and a dark side
            const out: V = [d[0] + (0.7 * centreOut[0]) / spread, d[1] + (0.7 * centreOut[1]) / spread, d[2] + (0.7 * centreOut[2]) / spread];
            const turn = this.roll(0, Math.PI);
            this.tuft(centre, d, turn, size, i % 2 === 1, out, light * this.roll(0.85, 1.2), this.pick(tufts));
        }
    }

    /** one tuft of a clump: `facing` outwards (covers from the front), else standing out (the ragged edge) */
    private tuft(centre: V, d: V, turn: number, size: number, facing: boolean, out: V, shade: number, picture: Cell): void {
        const side = perpendicular(d, turn, size * 0.8);
        const rise = perpendicular(d, turn + Math.PI / 2, size * 0.8);
        const corner = (along: number, across: number, upward: number): V => [
            centre[0] + d[0] * along + side[0] * across + rise[0] * upward,
            centre[1] + d[1] * along + side[1] * across + rise[1] * upward,
            centre[2] + d[2] * along + side[2] * across + rise[2] * upward,
        ];
        const corners: [V, V, V, V] = facing
            ? [corner(size * 0.85, -1, -1), corner(size * 0.85, 1, -1), corner(size * 0.85, 1, 1), corner(size * 0.85, -1, 1)]
            : [corner(size * 0.1, -1, 0), corner(size * 0.1, 1, 0), corner(size * 1.5, 1, 0), corner(size * 1.5, -1, 0)];
        this.quad(corners, out, shade, picture);
    }

    /** the dark heart of a pine: a six-sided cone, open below */
    cone(y: number, radius: number, height: number, shade: number): void {
        for (let i = 0; i < 6; i++) {
            const a = (i / 6) * Math.PI * 2;
            const b = ((i + 1) / 6) * Math.PI * 2;
            const at = (angle: number): V => [Math.cos(angle) * radius, y, Math.sin(angle) * radius];
            this.tri([at(a), at(b), [0, y + height, 0]], [Math.cos((a + b) / 2), 0.6, Math.sin((a + b) / 2)], shade);
        }
    }

    /** a drooping pine bough from the trunk outwards: two folded halves of a needle spray */
    bough(y: number, angle: number, reach: number, lift: number, light: number): void {
        const at = (along: number, across: number, drop: number): V => [
            Math.cos(angle) * along - Math.sin(angle) * across,
            y + along * lift - drop,
            Math.sin(angle) * along + Math.cos(angle) * across,
        ];
        const out: V = [Math.cos(angle), 0.8, Math.sin(angle)];
        const wide = reach * 0.46 + 0.016;
        const droop = reach * this.roll(0.22, 0.42);
        const root = at(-0.01, 0, -0.012);
        const tip = at(reach * 1.08, 0, droop);
        const [left, bottom, right, top] = this.pick(BOUGHS);
        const stem = (left + right) / 2;
        for (const side of [-1, 1]) {
            const inner = at(reach * 0.06, side * wide, droop * 0.75);
            const outer = at(reach, side * wide, droop * 1.35);
            const half: Cell = [stem, bottom, side < 0 ? left : right, top];
            this.quad([root, inner, outer, tip], out, light * (side < 0 ? 1.12 : 0.9), half);
        }
    }

    /** stretched to the kind's height and reach, `height` units tall */
    geometry(kind: ForestKind, height: number): BufferGeometry {
        let reach = 0;
        let top = 0;
        for (let v = 0; v < this.position.length / 3; v++) {
            const [x, y, z] = this.position.slice(v * 3, v * 3 + 3) as V;
            // the textured corners stick out past what is drawn
            reach = Math.max(reach, Math.hypot(x, z) * 0.93);
            top = Math.max(top, y * 0.97);
        }
        const wide = (WIDTH[kind] * height) / (2 * reach);
        const position = this.position.map((value, i) => (i % 3 === 1 ? (FOOT + (value / top) * (TOP - FOOT)) * height : value * wide));
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
        geometry.setAttribute('normal', new Float32BufferAttribute(this.normal, 3));
        geometry.setAttribute('leafShade', new Float32BufferAttribute(this.shade, 2));
        geometry.setAttribute('uv', new Float32BufferAttribute(this.uv, 2));
        return geometry;
    }
}

/** a vector of `length` at right angles to the unit vector `d`, turned by `turn` around it */
function perpendicular(d: V, turn: number, length: number): V {
    const flat = Math.hypot(d[0], d[2]) || 1;
    const u: V = [-d[2] / flat, 0, d[0] / flat];
    const v: V = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
    const c = Math.cos(turn) * length;
    const s = Math.sin(turn) * length;
    return [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s];
}

function smooth(from: number, to: number, x: number): number {
    const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
    return t * t * (3 - 2 * t);
}

/** dark heart and dark underside, bright outer shell and top */
function crownOcclusion(centre: number, halfWide: number, halfTall: number): (p: V) => number {
    return ([x, y, z]) => {
        const out = Math.hypot(x / halfWide, (y - centre) / halfTall, z / halfWide);
        return (0.45 + 0.65 * smooth(0.45, 1.3, out)) * (0.65 + 0.5 * smooth(-1, 1, (y - centre) / halfTall));
    };
}

/** clumps spread evenly over a bumpy oval crown */
function crown(m: Mesher, centre: number, halfWide: number, halfTall: number, clumps: number, radius: number, leaves: number, tufts?: readonly Cell[]): void {
    const middle: V = [0, centre, 0];
    m.occlusion = crownOcclusion(centre, halfWide, halfTall);
    m.clump(middle, halfWide * 0.55, 0, middle, 1);
    for (let i = 0; i < clumps; i++) {
        const up = 1 - (2 * (i + 0.5)) / clumps;
        const flat = Math.sqrt(1 - up * up);
        const a = i * 2.39996;
        const out = m.roll(0.72, 1.12);
        const at: V = [Math.cos(a) * flat * halfWide * out, centre + up * halfTall * out, Math.sin(a) * flat * halfWide * out];
        m.clump(at, radius * m.roll(0.8, 1.2), leaves, middle, m.roll(0.85, 1.2), tufts);
    }
}

const pineReach = (y: number) => 0.285 * (1 - Math.min(1, Math.max(0, (y - 0.13) / 0.855))) ** 0.82 + 0.03;

/** clumps of a crown, tufts per clump and their size; a pine's boughs per tier and the step between tiers */
interface Detail {
    clumps: number;
    leaves: number;
    radius: number;
    boughs: number;
    step: number;
}
/** the trees at the board's rim, the lighter ones behind them and those on the horizon (same pictures, fewer and larger) */
const NEAR: Detail = { clumps: 1, leaves: 1, radius: 1, boughs: 1, step: 0.064 };
const FAR: Detail = { clumps: 0.45, leaves: 0.6, radius: 1.45, boughs: 0.65, step: 0.1 };
const HORIZON: Detail = { clumps: 0.3, leaves: 0.45, radius: 1.9, boughs: 0.5, step: 0.17 };

const SHAPES: Record<ForestKind, (m: Mesher, d: Detail) => void> = {
    oak(m, d) {
        m.trunk(0.048, 0.6);
        crown(m, 0.665, 0.33, 0.25, Math.round(22 * d.clumps), 0.098 * d.radius, Math.round(9 * d.leaves));
    },
    pine(m, d) {
        m.trunk(0.036, 0.95);
        m.occlusion = ([x, y, z]) => (0.4 + 0.75 * smooth(0.15, 1.05, Math.hypot(x, z) / pineReach(y))) * (0.8 + 0.35 * y);
        for (let y = 0.14, tier = 0; y < 0.95; tier++) {
            const t = (y - 0.13) / 0.855;
            const reach = pineReach(y);
            const boughs = Math.round((8 - 3 * t) * d.boughs);
            for (let i = 0; i < boughs; i++) {
                const angle = ((i + m.roll(-0.35, 0.35)) / boughs) * Math.PI * 2 + tier * 2.4;
                m.bough(y + m.roll(-0.028, 0.028), angle, reach * m.roll(0.75, 1.2), 0.1 + 0.5 * t, m.roll(0.8, 1.2));
            }
            if (tier % 2 === 0) m.cone(y - 0.03, reach * 0.5, 0.17, 0.6);
            y += d.step * (1 - t * 0.4);
        }
        m.clump([0, 0.95, 0], 0.028, Math.round(6 * d.leaves), [0, 0.9, 0], 1.2, BUSH_TUFTS);
    },
    bushRound(m, d) {
        crown(m, 0.46, 0.38, 0.33, Math.round(14 * d.clumps), 0.13 * d.radius, Math.round(8 * d.leaves), BUSH_TUFTS);
    },
    bushTall(m, d) {
        m.occlusion = ([x, y, z]) => (0.55 + 0.55 * smooth(0.02, 0.2, Math.hypot(x, z))) * (0.65 + 0.55 * y);
        const clumps = Math.round(14 * d.clumps);
        for (let i = 0; i < clumps; i++) {
            const y = 0.1 + 0.82 * (i / clumps);
            const a = i * 2.4 + m.roll(-0.4, 0.4);
            const r = 0.2 * (1 - y) ** 0.6 * m.roll(0.55, 1);
            m.clump([Math.cos(a) * r, y, Math.sin(a) * r], (0.05 + 0.075 * (1 - y)) * d.radius, Math.round(7 * d.leaves), [0, y * 0.8, 0], m.roll(0.85, 1.2), BUSH_TUFTS);
        }
    },
};

/** shared by every forest material, driven by the scenery */
export const forestSnowUniform = { value: 0 };
/** the scene's light relative to clear midday (see updateBillboardLight) */
export const forestLightUniform = { value: new Vector3(1, 1, 1) };

const leafColour = new Map<ForestKind, { now: Vector3; next: Vector3 }>();
let forestSeason: Season = 'spring';

function seasonLeaf(kind: ForestKind): readonly [number, number, number] {
    return LEAF[kind][forestSeason === 'winter' ? 'autumn' : forestSeason];
}

function colourOf(kind: ForestKind): { now: Vector3; next: Vector3 } {
    let colour = leafColour.get(kind);
    if (!colour) {
        const now = new Vector3(...seasonLeaf(kind));
        colour = { now, next: now.clone() };
        leafColour.set(kind, colour);
    }
    return colour;
}

export function setForestSeason(season: Season, immediate: boolean): void {
    forestSeason = season;
    for (const [kind, colour] of leafColour) {
        colour.next.set(...seasonLeaf(kind));
        if (immediate) colour.now.copy(colour.next);
    }
}

export function updateForestSeason(dtSeconds: number): void {
    const k = Math.min(1, dtSeconds / TRANSITION_TAU);
    for (const colour of leafColour.values()) colour.now.lerp(colour.next, k);
}

let sheet: Promise<Texture> | null = null;

/** the baked tufts, boughs and bark (asked again after a failed load) */
export function loadForestSheet(): Promise<Texture> {
    sheet ??= new TextureLoader().loadAsync(assetUrl('textures/scenery/forest-tufts.webp')).then(
        (texture) => {
            texture.colorSpace = SRGBColorSpace;
            texture.anisotropy = 4;   // slanted tufts keep their leaves
            return texture;
        },
        (error: unknown) => {
            sheet = null;
            throw error;
        },
    );
    return sheet;
}

/** colour and light are worked out per vertex: the pixels only look up the sheet */
const VERTEX_PARS = /* glsl */ `
attribute vec2 leafShade;
uniform vec3 uLeaf;
uniform vec3 uSceneLight;
uniform float uDryGrass;
uniform float uSnowCover;
varying vec3 vForest;
// where the pixel is seen from; w: 1 on bark
varying vec4 vSeen;
`;

const VERTEX_COLOUR = /* glsl */ `
#ifdef USE_INSTANCING
  mat4 treeMatrix = instanceMatrix;
#else
  mat4 treeMatrix = mat4( 1.0 );
#endif
  vec3 treeBase = treeMatrix[ 3 ].xyz;
  vec3 facing = normalize( mat3( treeMatrix ) * normal );
  // leaves shiver on top of the tree's own sway (attachWindSway), each tuft in its own time
  if ( leafShade.y < 0.5 ) {
    vec2 shiver = sin( uWindTime * vec2( 3.1, 4.3 ) + dot( position, vec3( 2.1, 1.3, 2.7 ) ) + treeBase.xz * 0.5 );
    transformed += vec3( shiver.x, shiver.y * 0.6, -shiver.x * 0.7 ) * 0.045 * min( uWindStrength, 2.0 );
  }
  float sun = max( dot( facing, vec3( -0.32, 0.72, 0.62 ) ), 0.0 );
  vec3 light = mix( vec3( 0.32, 0.37, 0.4 ), vec3( 0.72, 0.82, 0.98 ), facing.y * 0.5 + 0.5 ) + vec3( 1.4, 1.28, 0.98 ) * sun;
  vec3 albedo = leafShade.y > 0.5 ? vec3( 0.048, 0.033, 0.022 ) : uLeaf;
  vForest = albedo * leafShade.x * light;
  float grain = fract( sin( dot( position.xz + treeBase.xz, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
  float snowLine = mix( 220.0, -15.0, uSnowCover );
  float snow = max( smoothstep( 170.0, 235.0, treeBase.y ), smoothstep( snowLine - 40.0, snowLine + 15.0, treeBase.y ) );
  vec3 white = vec3( 0.5, 0.565, 0.63 ) * ( 0.45 + 0.33 * light.g );
  vForest = mix( vForest, white, snow * smoothstep( 0.3, 1.0, facing.y + grain * 0.65 ) * 0.92 );
  vForest *= mix( vec3( 1.0 ), vec3( 2.2, 2.1, 1.6 ), uDryGrass * 1.39 ) * uSceneLight;
`;

/** far mip levels average the gaps between leaves away: thicken them so distant trees stay dense */
const KEEP_COVER = /* glsl */ `
  vec2 span = fwidth( vMapUv * vec2( 512.0, 384.0 ) );
  // a tuft seen edge-on would show as a plank: it thins out and goes (not the bark, not the plain cores)
  float edgeOn = abs( dot( normalize( cross( dFdx( vSeen.xyz ), dFdy( vSeen.xyz ) ) ), normalize( vSeen.xyz ) ) );
  float leafy = step( vSeen.w, 0.5 ) * step( 1e-6, span.x + span.y );
  diffuseColor.a *= 1.0 + 0.25 * max( 0.0, log2( max( span.x, span.y ) ) ) * mix( 1.0, edgeOn, leafy );
  diffuseColor.a *= mix( 1.0, smoothstep( 0.22, 0.62, edgeOn ), leafy );
`;

/** the sheet's mean brightness is scaled back to 1 */
export const SHEET_GAIN = '3.9';

export interface ForestTree {
    /** near, far, on the horizon */
    geometries: readonly [BufferGeometry, BufferGeometry, BufferGeometry];
    material: MeshBasicMaterial;
}

function shape(kind: ForestKind, height: number, detail: Detail): BufferGeometry {
    const mesher = new Mesher(kind.length * 977 + kind.charCodeAt(kind.length - 1));
    SHAPES[kind](mesher, detail);
    return mesher.geometry(kind, height);
}

/** one tree or bush of `height` units, standing at y = 0 */
export function makeForestTree(kind: ForestKind, height: number, map: Texture): ForestTree {
    // a hard cut-out, no blending: hidden leaves cost no second pass
    const material = new MeshBasicMaterial({ side: DoubleSide, map, alphaTest: 0.4 });
    const leaf = colourOf(kind).now;
    material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, { uLeaf: { value: leaf }, uSceneLight: forestLightUniform, uDryGrass: summerDryUniform, uSnowCover: forestSnowUniform });
        shader.vertexShader = VERTEX_PARS + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>\n${VERTEX_COLOUR}`)
            .replace('#include <project_vertex>', '#include <project_vertex>\n  vSeen = vec4( mvPosition.xyz, leafShade.y );');
        shader.fragmentShader =
            'varying vec3 vForest;\nvarying vec4 vSeen;\n' +
            shader.fragmentShader
                .replace('#include <map_fragment>', `#include <map_fragment>\n${KEEP_COVER}`)
                .replace('#include <color_fragment>', `#include <color_fragment>\n  diffuseColor.rgb *= vForest * ${SHEET_GAIN};`);
    };
    attachWindSway(material, height);
    material.customProgramCacheKey = () => 'forest-tree';
    return { geometries: [shape(kind, height, NEAR), shape(kind, height, FAR), shape(kind, height, HORIZON)], material };
}
