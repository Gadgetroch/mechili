/**
 * The players' flags: an old cloth in the side's colour with the profile picture (flagCloth.ts),
 * moving in the wind the grass leans in. On the Stronghold and on towers with a ballista a banner
 * hangs down the wall from a rod; towers with archers, gates and the free ends of walls carry a pole.
 * Fire, acid, frost and blows show on the cloth (flagHarm.ts). When the building falls, its flag
 * goes down with it. High and Ultra scenery only.
 * Render-only: one draw for the poles, one for the rods, one per picture for the cloths.
 */
import {
    Box3,
    BufferGeometry,
    Color,
    ConeGeometry,
    CylinderGeometry,
    DoubleSide,
    DynamicDrawUsage,
    Float32BufferAttribute,
    InstancedBufferAttribute,
    InstancedMesh,
    Matrix4,
    MeshDepthMaterial,
    MeshStandardMaterial,
    PlaneGeometry,
    Quaternion,
    Raycaster,
    RGBADepthPacking,
    TorusGeometry,
    Vector3,
    type Bone,
    type BufferAttribute,
    type DataTexture,
    type Material,
    type Mesh,
    type Object3D,
    type Scene,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { colorForBattleTeam } from './colors';
import { BANNER_WIDER, makeFlagTexture, prepareFlagCloth } from './flagCloth';
import { FlagHarm, HARM_FRAGMENT, HARM_FRAGMENT_HEAD, HARM_GLOW, HARM_VERTEX, HARM_VERTEX_HEAD, type FlagPlace } from './flagHarm';
import { addFlagWall, clearFlagWalls } from './flagWall';
import { worldHeightAt } from './map';
import { prefs } from './prefs';
import { seatIdsOf, type SeatDef, type SeatId } from './seats';
import { attackNodeWorld, getUnitFlagNodeLocal, getUnitVisualHeight } from './unitModels';
import type { BuildingBreakup } from './buildingBreakup';
import type { Actor, SimEvent } from './sim';
import type { Unit } from './units';
import { flagTowersOf } from './wallJoins';
import { WIND, WIND_CACHE_KEY, WIND_GLSL, windStrengthUniform, windTimeUniform } from './wind';

/**
 * Banners: the rod's middle on the front wall (the model's own space, before meshScale: front is −z),
 * `size` × the cloth. The Stronghold's hangs over the red one of its model. Its own side sees the
 * back, so each hangs there too.
 */
const HANGING: Readonly<Record<string, Spot>> = {
    stronghold: { x: 0, y: 2.24, z: 2.16, size: 1 },
};
/** the red banner of the Stronghold's model: two corners of the box round it (the same space) */
const RED = [{ x: -0.48, y: 1.36, z: -2.26 }, { x: 0.48, y: 2.36, z: -2.075 }] as const;
/** the tower bought at the walls (× the model's height): a pole between its archers; with a ballista up there, banners */
const TOWER = { pole: { x: 0, y: 0.86, z: 0, size: 0.6, tall: 1.3 }, hanging: { x: 0, y: 0.915, z: 0.345, size: 0.82 } };
/** on the end towers of a line of walls and beside a gate (WallJoins says which) */
const WALL_SIZE = 0.4;

/** `tall`: × the pole's height, the cloth as large as without */
type Spot = { x: number; y: number; z: number; size: number; tall?: number };

function spotOf(unit: Unit, units: readonly Unit[]): { spot: Spot; hangs: boolean } | undefined {
    const id = unit.type.modelId ?? unit.type.id;
    if (id !== 'tower') return HANGING[id] && { spot: HANGING[id], hangs: true };
    const h = getUnitVisualHeight(id);
    // (a fallen ballista counts too: the flag doesn't change during a battle)
    const hangs = units.some((u) => u.hostUnitId === unit.id && u.type.postAs);
    const { x, y, z, size, tall } = hangs ? { ...TOWER.hanging, tall: undefined } : TOWER.pole;
    return { spot: { x: x * h, y: y * h, z: z * h, size, tall }, hangs };
}

/** wu, at size 1 */
const POLE = { height: 9, radius: 0.17, foot: 1 };
const CLOTH = { length: 7.4, height: 3.7, taper: 0.2, alongSteps: 40, acrossSteps: 10 };
/** hanging: length down from the rod, width along it */
const BANNER = { length: 5.4, width: (5.4 * BANNER_WIDER) / 2 };
/** from the pole's top down to the cloth */
const TOP = 0.35;
/** two players on one Stronghold: their banners side by side, smaller */
const SHARED = 0.66;
/** towers, gates and walls with flags at most, both sides together (the Strongholds' come on top) */
const LIMIT = { high: 10, ultra: 20 };
const CAPACITY = 48;
/** seconds the pole takes to go down with a building that doesn't fall apart */
const FALL_SECONDS = 0.7;

const _flagWorld = new Vector3();
const _box = new Box3();
const _ray = new Raycaster();
const _down = new Vector3(0, -1, 0);

/** Prefer the live GLB `Flag` empty; fall back to baked local + roof top. */
export function strongholdFlagAnchorWorld(unit: Unit): { x: number; y: number; z: number } {
    const member = unit.members[0];
    if (member && !member.mesh.userData.dead) {
        member.mesh.updateWorldMatrix(true, false);
        const live = member.mesh.getObjectByName('Flag');
        if (live) {
            live.getWorldPosition(_flagWorld);
            return { x: _flagWorld.x, y: _flagWorld.y, z: _flagWorld.z };
        }
    }

    const modelId = unit.type.modelId ?? unit.type.id;
    const local = getUnitFlagNodeLocal(modelId);
    if (local) {
        const footY = worldHeightAt(unit.world.x, unit.world.z) + unit.memberBaseY();
        return attackNodeWorld(
            local,
            unit.world.x,
            footY,
            unit.world.z,
            unit.facing,
            unit.visualMeshScale(),
        );
    }

    const meshTop = getUnitVisualHeight(modelId) * unit.visualMeshScale();
    return {
        x: unit.world.x,
        y: worldHeightAt(unit.world.x, unit.world.z) + unit.memberBaseY() + meshTop,
        z: unit.world.z,
    };
}

const f = (v: number): string => v.toFixed(3);

/** the cloth's place at (along 0..1, across -0.5..0.5): waves run out from the pole and grow on the way */
const CLOTH_GLSL = /* glsl */ `
${HARM_VERTEX_HEAD}
attribute float aGround;
uniform float uWindTime;
${WIND_GLSL}
vec3 clothAt( float s, float v, float wind, float phase, vec3 down ) {
	float time = aLife.x;
	float a = s * 6.2 + v * 0.9 - time * 3.4 + phase;
	float b = s * 11.5 - v * 1.5 - time * 5.3 + phase * 1.7;
	float c = s * 2.6 - time * 1.3 + phase * 0.6;
	float grow = s * ( 1.35 - 0.35 * s );
	float swing = sin( a ) + 0.38 * sin( b ) * ( 0.4 + 0.6 * s ) + 0.8 * sin( c );
	float hang = 1.0 - wind;
	return vec3(
		${CLOTH.length.toFixed(2)} * s * ( 0.95 - 0.09 * hang * s ) + 0.16 * ( 1.0 - 4.0 * v * v ) * pow( 1.0 - s, 8.0 ),
		${CLOTH.height.toFixed(2)} * v * ( 1.0 - ${CLOTH.taper.toFixed(2)} * s ) + s * ( 0.2 * sin( c + 1.0 ) + ( 0.2 + 0.22 * wind ) * sin( a - 0.8 ) ),
		${CLOTH.length.toFixed(2)} * ( 0.06 + 0.075 * wind ) * grow * swing + 0.5 * hang * s * sin( v * 5.0 + s * 3.0 + phase )
			+ 0.055 * sin( s * 24.0 + v * 7.0 - time * 2.1 ) * smoothstep( 0.0, 0.3, s ) + 0.05 * sin( v * 17.0 + s * 9.0 + phase )
	) + down * ( ${CLOTH.length.toFixed(2)} * s * s * ( 0.03 + 0.3 * hang ) );
}
/** a banner: held along its rod, it swings off the wall and never into it; ripples run down it */
vec3 bannerAt( float s, float v, float wind, float phase ) {
	float time = aLife.x;
	float a = s * 5.0 + v * 1.6 - time * 2.1 + phase;
	float b = s * 9.0 - v * 3.0 - time * 3.3 + phase * 1.7;
	float sway = 0.5 + 0.5 * sin( time * 0.9 + phase );
	return vec3(
		${f(BANNER.length)} * s * ( 1.0 - 0.02 * wind ),
		${f(BANNER.width)} * v * ( 1.0 - 0.05 * s ) + 0.16 * s * sin( time * 0.7 + phase * 1.3 ) * wind,
		0.12 + s * ( 0.25 + 1.1 * wind * sway ) + s * ( 0.1 + 0.26 * wind ) * ( 1.0 + sin( a ) + 0.35 * sin( b ) )
			+ 0.07 * ( 1.0 + sin( v * 15.0 + s * 2.0 + phase ) ) * ( 0.4 + 0.6 * s )
	);
}
void clothPose( vec2 at, out vec3 p, out vec3 n ) {
	vec2 base = instanceMatrix[ 3 ].xz;
	float phase = aLife.z * 6.283;
	// never limp: the picture on it stays readable in still air
	float wind = clamp( 0.45 + windLean( base, uWindTime ), 0.45, 1.0 );
	// a fallen pole: the cloth hangs down from it, out of the wind
	vec3 down = -vec3( instanceMatrix[ 0 ].y, instanceMatrix[ 1 ].y, instanceMatrix[ 2 ].y ) / length( instanceMatrix[ 1 ].xyz );
	wind *= smoothstep( 0.2, 0.9, -down.y );
#ifdef FLAG_BANNER
	wind = clamp( 0.25 + windLean( base, uWindTime ), 0.25, 1.0 ) * smoothstep( 0.5, 0.9, down.x );
	p = bannerAt( at.x, at.y, wind, phase );
	n = normalize( cross( bannerAt( at.x + 0.01, at.y, wind, phase ) - p, bannerAt( at.x, at.y + 0.02, wind, phase ) - p ) );
#else
	p = clothAt( at.x, at.y, wind, phase, down );
	n = normalize( cross( clothAt( at.x + 0.01, at.y, wind, phase, down ) - p, clothAt( at.x, at.y + 0.02, wind, phase, down ) - p ) );
#endif
	// a broken one lies on the ground, not in it
	float under = aGround + 0.1 + 0.12 * sin( at.x * 9.0 + at.y * 5.0 + phase ) * at.x - ( instanceMatrix * vec4( p, 1.0 ) ).y;
	p -= down * max( 0.0, under ) / length( instanceMatrix[ 1 ].xyz );
}
`;

function wave(material: Material, banner: boolean): void {
    material.defines = { ...material.defines, ...(banner ? { FLAG_BANNER: 1 } : {}) };
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uWindTime = windTimeUniform;
        shader.uniforms.uWindStrength = windStrengthUniform;
        shader.vertexShader = CLOTH_GLSL + shader.vertexShader
            .replace('void main() {', `void main() {\n\tvec3 clothP, clothN;\n\tclothPose( position.xy, clothP, clothN );${HARM_VERTEX}`)
            .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = clothN;')
            .replace('#include <begin_vertex>', 'vec3 transformed = clothP;');
        shader.fragmentShader = HARM_FRAGMENT_HEAD + shader.fragmentShader
            .replace('#include <map_fragment>', `#include <map_fragment>${HARM_FRAGMENT}`)
            .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>${HARM_GLOW}`);
    };
    material.customProgramCacheKey = () => `flag-${banner ? 'banner-' : ''}${WIND_CACHE_KEY}`;
}

/** x: 0 at the pole, 1 at the free end; y: -0.5..0.5; the shader gives it its size and shape */
function clothGeometry(): BufferGeometry {
    const geometry = new PlaneGeometry(1, 1, CLOTH.alongSteps, CLOTH.acrossSteps).translate(0.5, 0, 0);
    // the texture's first row is the top
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
    return geometry;
}

function painted(geometry: BufferGeometry, hex: number): BufferGeometry {
    const colour = new Color(hex);
    const count = geometry.getAttribute('position').count;
    geometry.setAttribute('color', new Float32BufferAttribute(Array.from({ length: count }, () => colour.toArray()).flat(), 3));
    return geometry;
}
const WOOD = 0x4a3420, IRON = 0x4d4a47;

/** a banner's: wood with iron knobs, on two hooks in the wall (along y; the wall is on the −z side) */
function rodGeometry(): BufferGeometry {
    const half = BANNER.width / 2 + 0.3, radius = POLE.radius * 0.8;
    const ends = [-1, 1].flatMap((side) => [
        painted(new ConeGeometry(radius * 1.9, 0.5, 6).rotateX(side < 0 ? Math.PI : 0).translate(0, side * (half + 0.2), 0), IRON),
        painted(new CylinderGeometry(0.07, 0.07, 0.8, 5).rotateX(Math.PI / 2).translate(0, side * half * 0.72, -0.4), IRON),
        painted(new TorusGeometry(radius * 1.25, 0.06, 5, 10).rotateX(Math.PI / 2).translate(0, side * half * 0.72, 0), IRON),
    ]);
    return mergeGeometries([painted(new CylinderGeometry(radius, radius, half * 2, 8, 1), WOOD), ...ends])!;
}

/** weathered wood, an iron shoe where it stands on the roof, rings for the cloth, a spearhead on top */
function poleGeometry(tall: number): BufferGeometry {
    const { radius, foot } = POLE;
    const height = POLE.height * tall;
    const parts = [
        painted(new CylinderGeometry(radius * 0.72, radius, height + foot, 8, 1).translate(0, (height - foot) / 2, 0), WOOD),
        painted(new CylinderGeometry(radius * 1.5, radius * 1.9, 0.5, 8).translate(0, 0.12, 0), IRON),
        painted(new CylinderGeometry(radius * 1.15, radius * 1.15, 0.28, 8).translate(0, height + 0.05, 0), IRON),
        painted(new ConeGeometry(radius * 1.9, 0.95, 4).scale(1, 1, 0.45).translate(0, height + 0.75, 0), IRON),
        painted(new ConeGeometry(radius * 1.9, 0.26, 4).rotateX(Math.PI).scale(1, 1, 0.45).translate(0, height + 0.2, 0), IRON),
        ...[TOP + 0.25, TOP + CLOTH.height - 0.25].map((down) => painted(new TorusGeometry(radius * 1.15, 0.05, 5, 10).rotateX(Math.PI / 2).translate(0, height - down, 0), IRON)),
    ];
    return mergeGeometries(parts)!;
}

/** a flag on something bought: a tower's (`spot`), a wall's or gate's (`tower`) */
interface Candidate {
    unit: Unit;
    key: number;
    spot?: Spot;
    hangs?: boolean;
    tower?: Object3D;
    /** 0 first: towers and gates; then the ends of walls */
    rank: number;
    /** the how manieth of its side's in that rank */
    turn: number;
}

/** the first `limit`: by rank, the sides taking turns, the oldest first. Fallen ones keep their place: none hops over in a battle */
function chosen(all: Candidate[], limit: number): Candidate[] {
    if (all.length <= limit) return all;
    all.sort((a, b) => a.key - b.key);
    const turns = new Map<string, number>();
    for (const c of all) {
        const side = `${c.unit.team}${c.rank}`;
        c.turn = turns.get(side) ?? 0;
        turns.set(side, c.turn + 1);
    }
    return all.sort((a, b) => a.rank - b.rank || a.turn - b.turn || a.key - b.key).slice(0, limit);
}

function flagsShown(): boolean {
    const { scenery } = prefs();
    return scenery === 'high' || scenery === 'ultra';
}

/** the cloths of one side and picture, and what each has been through (flagHarm.ts) */
interface Cloths {
    mesh: InstancedMesh;
    harm: InstancedBufferAttribute;
    life: InstancedBufferAttribute;
    ground: InstancedBufferAttribute;
}

/** a flag's state between two frames; `rest`: how it stood last */
interface Standing {
    harm: FlagHarm;
    rest: Matrix4;
}

export class StrongholdFlags {
    /** by how tall they are; 0: a banner's rod */
    private readonly poles = new Map<number, InstancedMesh>();
    private readonly cloths = new Map<string, Cloths>();
    private clothShape: BufferGeometry | null = null;
    /** squashed instead: when its flag began to go down (seconds) */
    private readonly fallenAt = new Map<number, number>();
    /** fallen apart: the piece of roof each flag stands on, and the pole's place on it */
    private readonly ruins = new Map<number, { breakup: BuildingBreakup; bone: Bone; local: Matrix4 }>();
    /** the top of a wall's end tower, worked out again only when it moved or was laid anew */
    private readonly wallTops = new Map<number, { state: number; at: Vector3 }>();
    private readonly standing = new Map<number, Standing>();
    private blasts: Extract<SimEvent, { kind: 'explosion' }>[] = [];
    /** this battle's buildings by unit id */
    private fighters: { from: readonly Actor[]; byUnit: Map<number, Actor> } | null = null;
    private lastTime = 0;
    private dt = 0;

    private readonly foot = new Vector3();
    private readonly size = new Vector3();
    private readonly lean = new Quaternion();
    private readonly axis = new Vector3();
    private readonly upright = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.atan2(WIND.dir[1], WIND.dir[0]));
    private readonly hanging = new Quaternion();
    private readonly basis = new Matrix4();
    private readonly across = new Vector3();
    private readonly stand = new Matrix4();
    private readonly hang = new Matrix4();
    private readonly place: FlagPlace = { at: new Vector3(), middle: new Vector3(), reach: 0, out: new Vector3(), edge: 0, clear: 0, banner: false };

    /** `flame`: a tongue of fire leaves a burning cloth at (x, y, z), leaning toward (nx, nz) */
    constructor(private readonly flame: (x: number, y: number, z: number, nx: number, nz: number, heat: number) => void) {
        // behind the loading screen, not in the first frame
        if (flagsShown()) prepareFlagCloth();
    }

    /** the battle's events: heavy blows break flags off */
    struck(events: readonly SimEvent[]): void {
        for (const e of events) if (e.kind === 'explosion') this.blasts.push(e);
    }

    /** the buildings are whole again, and so are their flags */
    mend(): void {
        this.standing.clear();
        this.blasts.length = 0;
        this.fighters = null;
    }

    update(time: number, units: readonly Unit[], seats: readonly SeatDef[], scene: Scene, actors?: readonly Actor[]): void {
        this.dt = Math.min(0.1, Math.max(0, time - this.lastTime));
        // back in time (a replay): what had fallen may stand again
        if (time < this.lastTime) {
            this.fallenAt.clear();
            this.standing.clear();
        }
        this.lastTime = time;
        if (actors && this.fighters?.from !== actors) {
            const byUnit = new Map<number, Actor>();
            for (const a of actors) if (a.unit.type.structure) byUnit.set(a.unit.id, a);
            this.fighters = { from: actors, byUnit };
        }

        for (const mesh of this.meshes()) mesh.count = 0;
        clearFlagWalls();
        if (flagsShown()) {
            const bought: Candidate[] = [];
            for (const unit of units) {
                if (unit.team === 'horde' || !unit.view.visible) continue;
                const mesh = unit.members[0]?.mesh;
                if (unit.type.wall) {
                    if (mesh) flagTowersOf.get(mesh)?.forEach(({ tower, gate }, i) => bought.push({ unit, key: unit.id * 8 + i, tower, rank: gate ? 0 : 1, turn: 0 }));
                    continue;
                }
                const found = spotOf(unit, units);
                if (!found) continue;
                if (unit.type.extra) bought.push({ unit, key: unit.id * 8, ...found, rank: 0, turn: 0 });
                else {
                    addFlagWall(this.worldOf(unit, RED[0]), this.worldOf(unit, RED[1]));
                    // shared by two players it carries both banners
                    this.onWalls(unit, found.spot, seatIdsOf(seats, unit.team).slice(0, 2), seats, time, scene);
                }
            }
            for (const c of chosen(bought, LIMIT[prefs().scenery === 'ultra' ? 'ultra' : 'high'])) {
                if (c.tower) this.onWall(c.unit, c.key, c.tower, seats, time, scene);
                else if (c.hangs) this.onWalls(c.unit, c.spot!, [c.unit.seat], seats, time, scene);
                else this.onRoof(c.unit, c.key, c.spot!, seats, time, scene);
            }
        }
        this.blasts.length = 0;
        for (const mesh of this.meshes()) {
            mesh.visible = mesh.count > 0;
            mesh.instanceMatrix.needsUpdate = true;
        }
        for (const { mesh, harm, life, ground } of this.cloths.values()) if (mesh.count > 0) harm.needsUpdate = life.needsUpdate = ground.needsUpdate = true;
    }

    private *meshes(): Generator<InstancedMesh> {
        yield* this.poles.values();
        for (const { mesh } of this.cloths.values()) yield mesh;
    }

    /** a world point of the building's own space, as attackNodeWorld turns it */
    private worldOf(unit: Unit, spot: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
        return attackNodeWorld(spot, unit.world.x, worldHeightAt(unit.world.x, unit.world.z) + unit.memberBaseY(), unit.world.z, unit.facing, unit.visualMeshScale());
    }

    /** banners down the front and the back wall */
    private onWalls(unit: Unit, spot: Spot, owners: readonly SeatId[], seats: readonly SeatDef[], time: number, scene: Scene): void {
        const size = spot.size * (owners.length > 1 ? SHARED : 1);
        for (const [face, side] of [-1, 1].entries()) {
            const { x, y, z } = this.worldOf(unit, { ...spot, z: spot.z * side });
            const middle = this.worldOf(unit, { ...spot, z: 0 });
            const out = this.place.out.set(x - middle.x, 0, z - middle.z).normalize();
            // x hangs down, y runs along the wall, z leads off it
            this.across.set(out.z, 0, -out.x);
            this.hanging.setFromRotationMatrix(this.basis.makeBasis(_down, this.across, out));
            owners.forEach((seat, i) => {
                const aside = (i - (owners.length - 1) / 2) * BANNER.width * size * 1.2;
                this.foot.set(x + this.across.x * aside, y, z + this.across.z * aside);
                this.place.out.set(out.x, 0, out.z);
                this.place.edge = 0.5;
                this.place.clear = 2.5;
                this.show(unit, unit.id * 8 + i * 2 + face, this.hanging, size, 0, seat, seats, time, scene);
            });
        }
    }

    private onRoof(unit: Unit, key: number, spot: Spot, seats: readonly SeatDef[], time: number, scene: Scene): void {
        const { x, y, z } = this.worldOf(unit, spot);
        this.foot.set(x, y, z);
        // over one of its four sides
        const way = unit.facing + (key % 32) * (Math.PI / 16);
        this.place.out.set(Math.round(Math.sin(way)), 0, 0);
        if (this.place.out.x === 0) this.place.out.z = Math.cos(way) < 0 ? -1 : 1;
        const half = getUnitVisualHeight(unit.type.modelId ?? unit.type.id) * unit.visualMeshScale() * TOWER.hanging.z;
        this.place.edge = half;
        this.place.clear = half + 2.5;
        this.show(unit, key, this.upright, spot.size, spot.tall ?? 1, unit.seat, seats, time, scene);
    }

    private onWall(unit: Unit, key: number, tower: Object3D, seats: readonly SeatDef[], time: number, scene: Scene): void {
        // (fallen: from where it stood last)
        const top = unit.destroyed ? this.wallTops.get(key)?.at : this.topOf(key, tower);
        if (!top) return;
        this.foot.copy(top);
        const front = this.worldOf(unit, { x: 0, y: 0, z: -1 });
        this.place.out.set(front.x - unit.world.x, 0, front.z - unit.world.z).normalize();
        this.place.edge = 1.6;
        this.place.clear = 3.2;
        this.show(unit, key, this.upright, WALL_SIZE, 1, unit.seat, seats, time, scene);
    }

    /** one flag with its foot (or rod) at `foot`: what befell it since the last frame, then its pole and cloth. `tall` 0: a banner */
    private show(unit: Unit, key: number, turned: Quaternion, size: number, tall: number, seat: SeatId, seats: readonly SeatDef[], time: number, scene: Scene): void {
        let state = this.standing.get(key);
        if (!state) this.standing.set(key, (state = { harm: new FlagHarm(), rest: new Matrix4() }));
        const { harm, rest } = state;
        const banner = tall === 0;
        const { place, stand, hang } = this;
        if (!harm.broken) {
            if (!this.raise(unit, key, turned, size, time)) return;
            rest.copy(stand);
        }
        // the cloth's own place on its pole
        hang.identity();
        if (!banner) hang.setPosition(POLE.radius, POLE.height * tall - TOP - CLOTH.height / 2, 0);
        const long = banner ? BANNER.length : CLOTH.length;
        place.at.setFromMatrixPosition(rest);
        place.middle.set(long / 2, 0, 0).applyMatrix4(hang).applyMatrix4(rest);
        place.reach = (long / 2) * size;
        place.banner = banner;
        const actor = this.fighters?.byUnit.get(unit.id);
        const weak = actor ? 1 - Math.max(0, Math.min(1, actor.hp / Math.max(1, actor.maxHp))) : 0;
        const clothDt = this.dt * (1 + 0.4 * Math.min(2.5, windStrengthUniform.value));
        const flames = harm.step(this.dt, clothDt, place, unit.destroyed ? [] : this.blasts, weak);
        if (harm.broken) {
            stand.copy(rest);
            harm.applyFall(stand);
        }

        let poles = this.poles.get(tall);
        if (!poles) this.poles.set(tall, (poles = this.createPoles(tall, scene)));
        if (poles.count < CAPACITY) poles.setMatrixAt(poles.count++, stand);
        if (harm.gone) return;
        const cloth = this.clothOf(colorForBattleTeam(unit.team).hex, seats[seat], banner, scene);
        const i = cloth.mesh.count;
        if (i >= CAPACITY) return;
        cloth.mesh.setMatrixAt(i, hang.premultiply(stand));
        cloth.mesh.count++;
        cloth.harm.setXYZW(i, harm.burn, harm.acid, harm.frost, harm.torn);
        cloth.life.setXYZ(i, harm.clock, harm.heat, (key * 0.6180339) % 1);
        cloth.ground.setX(i, harm.broken ? worldHeightAt(stand.elements[12]!, stand.elements[14]!) : -1e4);
        if (flames) {
            const { x, y, z } = this.axis.set(long * Math.max(0.1, 0.95 - harm.burn), (Math.random() - 0.5) * CLOTH.height * 0.7, 0).applyMatrix4(hang);
            this.flame(x, y, z, place.out.x, place.out.z, 0.7);
        }
    }

    /** the middle of a tower's top, in the world */
    private topOf(key: number, tower: Object3D): Vector3 {
        const e = tower.matrixWorld.elements;
        const laid = (tower as Mesh).geometry?.getAttribute('position') as BufferAttribute | undefined;
        const state = (laid?.version ?? 0) * 1e4 + e[0]! * 17 + e[2]! * 23 + e[5]! * 31 + e[12]! * 7.1 + e[13]! * 13.3 + e[14]! * 3.7;
        let top = this.wallTops.get(key);
        if (top?.state !== state) {
            _box.setFromObject(tower);
            const at = _box.getCenter(new Vector3());
            at.y = _box.max.y;
            _ray.set(_flagWorld.set(at.x, at.y + 1, at.z), _down);
            // (the walls' own meshes lie on a layer of their own)
            _ray.layers.enableAll();
            const hit = _ray.intersectObject(tower, true)[0];
            if (hit) at.y = hit.point.y;
            this.wallTops.set(key, (top = { state, at }));
        }
        return top.at;
    }

    /** the pole's matrix into `stand`, its foot at `foot`; false: no flag (any more). `key`: which flag */
    private raise(unit: Unit, key: number, turned: Quaternion, size: number, time: number): boolean {
        const ground = worldHeightAt(this.foot.x, this.foot.z);
        this.lean.identity();
        const breakup = unit.members[0]?.mesh.userData.breakup as BuildingBreakup | undefined;
        if (!unit.destroyed) {
            this.fallenAt.delete(key);
            this.ruins.delete(key);
        } else if (!breakup) {
            if (!this.fallenAt.has(key)) this.fallenAt.set(key, time);
            const t = (time - this.fallenAt.get(key)!) / FALL_SECONDS;
            if (t > 1) return false;
            // it drops with the roof and tips over, each its own way
            const way = key * 2.4;
            this.axis.set(Math.cos(way), 0, Math.sin(way));
            this.lean.setFromAxisAngle(this.axis, 1.75 * t * t);
            this.foot.y += (ground - 1.5 - this.foot.y) * t * t;
        }
        this.size.setScalar(size);
        this.stand.compose(this.foot, this.lean.multiply(turned), this.size);
        if (unit.destroyed && breakup) {
            let ruin = this.ruins.get(key);
            if (ruin?.breakup !== breakup) {
                const piece = breakup.pieceAt(this.foot);
                const { x, y, z } = piece.home;
                this.ruins.set(key, (ruin = { breakup, bone: piece.bone, local: new Matrix4().makeTranslation(-x, -y, -z).multiply(this.stand) }));
            }
            ruin!.bone.updateWorldMatrix(true, false);
            this.stand.multiplyMatrices(ruin!.bone.matrixWorld, ruin!.local);
        }
        return true;
    }

    private createPoles(tall: number, scene: Scene): InstancedMesh {
        const material = new MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0.1 });
        const mesh = new InstancedMesh(tall === 0 ? rodGeometry() : poleGeometry(tall), material, CAPACITY);
        mesh.count = 0;
        mesh.name = 'flag-poles';
        mesh.castShadow = true;
        mesh.frustumCulled = false;
        scene.add(mesh);
        return mesh;
    }

    private clothOf(hex: number, seat: SeatDef | undefined, banner: boolean, scene: Scene): Cloths {
        const picture = seat?.avatar?.startsWith('data:image/') ? seat.avatar : '';
        const key = `${banner ? 'banner' : 'flag'}|${hex}|${picture}`;
        let cloths = this.cloths.get(key);
        if (!cloths) {
            const map = makeFlagTexture(hex, picture, banner);
            const material = new MeshStandardMaterial({ map, alphaTest: 0.5, side: DoubleSide, roughness: 0.95, metalness: 0 });
            wave(material, banner);
            const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, map, alphaTest: 0.5, side: DoubleSide });
            wave(depth, banner);
            const each = (size: number): InstancedBufferAttribute => new InstancedBufferAttribute(new Float32Array(CAPACITY * size), size).setUsage(DynamicDrawUsage);
            const harm = each(4), life = each(3), ground = each(1);
            // the shape is shared, what each has been through is not
            const shape = (this.clothShape ??= clothGeometry());
            const geometry = new BufferGeometry().setIndex(shape.index);
            for (const [name, attribute] of Object.entries({ ...shape.attributes, aHarm: harm, aLife: life, aGround: ground })) geometry.setAttribute(name, attribute);
            const mesh = new InstancedMesh(geometry, material, CAPACITY);
            mesh.name = 'flag-cloth';
            mesh.customDepthMaterial = depth;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.frustumCulled = false;
            mesh.count = 0;
            this.cloths.set(key, (cloths = { mesh, harm, life, ground }));
            scene.add(mesh);
        }
        return cloths;
    }

    dispose(): void {
        clearFlagWalls();
        for (const { mesh } of this.cloths.values()) {
            const material = mesh.material as MeshStandardMaterial;
            (material.map as DataTexture).dispose();
            material.dispose();
            mesh.customDepthMaterial!.dispose();
            mesh.geometry.dispose();
            mesh.removeFromParent();
            mesh.dispose();
        }
        this.cloths.clear();
        this.clothShape?.dispose();
        this.clothShape = null;
        for (const mesh of this.poles.values()) {
            mesh.geometry.dispose();
            (mesh.material as Material).dispose();
            mesh.removeFromParent();
            mesh.dispose();
        }
        this.poles.clear();
    }
}
