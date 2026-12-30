/**
 * The players' flags on their Stronghold, their towers, gates and the free ends of their walls: an old cloth in the side's
 * colour with the profile picture (flagCloth.ts) on a wooden pole, waving in the wind the grass
 * leans in. When the building falls, its flag goes down with the roof. High and Ultra scenery only.
 * Render-only: one draw for the poles, one per picture for the cloths.
 */
import {
    Box3,
    BufferGeometry,
    Color,
    ConeGeometry,
    CylinderGeometry,
    DoubleSide,
    Float32BufferAttribute,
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
import { makeFlagTexture, prepareFlagCloth } from './flagCloth';
import { worldHeightAt } from './map';
import { prefs } from './prefs';
import { seatIdsOf, type SeatDef, type SeatId } from './seats';
import { attackNodeWorld, getUnitFlagNodeLocal, getUnitVisualHeight } from './unitModels';
import type { BuildingBreakup } from './buildingBreakup';
import type { Unit } from './units';
import { flagTowersOf } from './wallJoins';
import { WIND, WIND_CACHE_KEY, WIND_GLSL, windStrengthUniform, windTimeUniform } from './wind';

/** where the pole stands (the model's own space, before meshScale) and the flag's size */
const SPOTS: Readonly<Record<string, Spot>> = {
    stronghold: { x: 0.04, y: 4.86, z: 0.98, size: 1.2 },
};
/**
 * The tower bought at the walls (× the model's height): in the middle of its top, between the archers;
 * a wall ballista stands there itself, then on a corner of the parapet.
 */
const TOWER_SPOTS = { middle: { x: 0, y: 0.86, z: 0 }, corner: { x: 0.27, y: 0.98, z: 0.27 }, size: 0.6, tall: 1.3 };
/** on the end towers of a line of walls and beside a gate (WallJoins says which) */
const WALL_SIZE = 0.4;

/** `tall`: × the pole's height, the cloth as large as without */
type Spot = { x: number; y: number; z: number; size: number; tall?: number };

function spotOf(unit: Unit, units: readonly Unit[]): Spot | undefined {
    const id = unit.type.modelId ?? unit.type.id;
    if (id !== 'tower') return SPOTS[id];
    const h = getUnitVisualHeight(id);
    // (a fallen ballista counts too: the pole doesn't move during a battle)
    const { x, y, z } = units.some((u) => u.hostUnitId === unit.id && u.type.postAs) ? TOWER_SPOTS.corner : TOWER_SPOTS.middle;
    return { x: x * h, y: y * h, z: z * h, size: TOWER_SPOTS.size, tall: TOWER_SPOTS.tall };
}

/** wu, at size 1 */
const POLE = { height: 9, radius: 0.17, foot: 1 };
const CLOTH = { length: 7.4, height: 3.7, taper: 0.2, alongSteps: 40, acrossSteps: 10 };
/** from the pole's top down to the cloth */
const TOP = 0.35;
/** two players on one Stronghold: both cloths on its pole, smaller */
const SHARED = 0.66;
/** flags on towers, gates and walls at most, both sides together (the Strongholds' come on top) */
const LIMIT = { high: 10, ultra: 20 };
const CAPACITY = 32;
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

/** the cloth's place at (along 0..1, across -0.5..0.5): waves run out from the pole and grow on the way */
const CLOTH_GLSL = /* glsl */ `
uniform float uWindTime;
uniform float uFlagTime;
${WIND_GLSL}
vec3 clothAt( float s, float v, float wind, float phase, vec3 down ) {
	float a = s * 6.2 + v * 0.9 - uFlagTime * 3.4 + phase;
	float b = s * 11.5 - v * 1.5 - uFlagTime * 5.3 + phase * 1.7;
	float c = s * 2.6 - uFlagTime * 1.3 + phase * 0.6;
	float grow = s * ( 1.35 - 0.35 * s );
	float swing = sin( a ) + 0.38 * sin( b ) * ( 0.4 + 0.6 * s ) + 0.8 * sin( c );
	float hang = 1.0 - wind;
	return vec3(
		${CLOTH.length.toFixed(2)} * s * ( 0.95 - 0.09 * hang * s ) + 0.16 * ( 1.0 - 4.0 * v * v ) * pow( 1.0 - s, 8.0 ),
		${CLOTH.height.toFixed(2)} * v * ( 1.0 - ${CLOTH.taper.toFixed(2)} * s ) + s * ( 0.2 * sin( c + 1.0 ) + ( 0.2 + 0.22 * wind ) * sin( a - 0.8 ) ),
		${CLOTH.length.toFixed(2)} * ( 0.06 + 0.075 * wind ) * grow * swing + 0.5 * hang * s * sin( v * 5.0 + s * 3.0 + phase )
			+ 0.055 * sin( s * 24.0 + v * 7.0 - uFlagTime * 2.1 ) * smoothstep( 0.0, 0.3, s ) + 0.05 * sin( v * 17.0 + s * 9.0 + phase )
	) + down * ( ${CLOTH.length.toFixed(2)} * s * s * ( 0.03 + 0.3 * hang ) );
}
void clothPose( vec2 at, out vec3 p, out vec3 n ) {
	vec2 base = instanceMatrix[ 3 ].xz;
	float phase = dot( base, vec2( 0.7, 1.3 ) );
	// never limp: the picture on it stays readable in still air
	float wind = clamp( 0.45 + windLean( base, uWindTime ), 0.45, 1.0 );
	// a fallen pole: the cloth hangs down from it, out of the wind
	vec3 down = -vec3( instanceMatrix[ 0 ].y, instanceMatrix[ 1 ].y, instanceMatrix[ 2 ].y ) / length( instanceMatrix[ 1 ].xyz );
	wind *= smoothstep( 0.2, 0.9, -down.y );
	p = clothAt( at.x, at.y, wind, phase, down );
	n = normalize( cross( clothAt( at.x + 0.01, at.y, wind, phase, down ) - p, clothAt( at.x, at.y + 0.02, wind, phase, down ) - p ) );
}
`;

/** one clock for all cloths: a stronger wind makes it run faster, without a jump */
const flagTimeUniform = { value: 0 };

function wave(material: Material): void {
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uWindTime = windTimeUniform;
        shader.uniforms.uWindStrength = windStrengthUniform;
        shader.uniforms.uFlagTime = flagTimeUniform;
        shader.vertexShader = CLOTH_GLSL + shader.vertexShader
            .replace('void main() {', 'void main() {\n\tvec3 clothP, clothN;\n\tclothPose( position.xy, clothP, clothN );')
            .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = clothN;')
            .replace('#include <begin_vertex>', 'vec3 transformed = clothP;');
    };
    material.customProgramCacheKey = () => `flag-${WIND_CACHE_KEY}`;
}

/** x: 0 at the pole, 1 at the free end; y: -0.5..0.5; the shader gives it its size and shape */
function clothGeometry(): BufferGeometry {
    const geometry = new PlaneGeometry(1, 1, CLOTH.alongSteps, CLOTH.acrossSteps).translate(0.5, 0, 0);
    // the texture's first row is the top
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
    return geometry;
}

/** weathered wood, an iron shoe where it stands on the roof, rings for the cloth, a spearhead on top */
function poleGeometry(tall: number): BufferGeometry {
    const paint = (geometry: BufferGeometry, hex: number): BufferGeometry => {
        const colour = new Color(hex);
        const count = geometry.getAttribute('position').count;
        geometry.setAttribute('color', new Float32BufferAttribute(Array.from({ length: count }, () => colour.toArray()).flat(), 3));
        return geometry;
    };
    const { radius, foot } = POLE;
    const height = POLE.height * tall;
    const wood = 0x4a3420, iron = 0x4d4a47;
    const parts = [
        paint(new CylinderGeometry(radius * 0.72, radius, height + foot, 8, 1).translate(0, (height - foot) / 2, 0), wood),
        paint(new CylinderGeometry(radius * 1.5, radius * 1.9, 0.5, 8).translate(0, 0.12, 0), iron),
        paint(new CylinderGeometry(radius * 1.15, radius * 1.15, 0.28, 8).translate(0, height + 0.05, 0), iron),
        paint(new ConeGeometry(radius * 1.9, 0.95, 4).scale(1, 1, 0.45).translate(0, height + 0.75, 0), iron),
        paint(new ConeGeometry(radius * 1.9, 0.26, 4).rotateX(Math.PI).scale(1, 1, 0.45).translate(0, height + 0.2, 0), iron),
        ...[TOP + 0.25, TOP + CLOTH.height - 0.25].map((down) => paint(new TorusGeometry(radius * 1.15, 0.05, 5, 10).rotateX(Math.PI / 2).translate(0, height - down, 0), iron)),
    ];
    return mergeGeometries(parts)!;
}

/** a flag on something bought: a tower's (`spot`), a wall's or gate's (`tower`) */
interface Candidate {
    unit: Unit;
    key: number;
    spot?: Spot;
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

export class StrongholdFlags {
    /** by how tall they are */
    private readonly poles = new Map<number, InstancedMesh>();
    private readonly cloths = new Map<string, InstancedMesh>();
    private clothShape: BufferGeometry | null = null;
    /** squashed instead: when its flag began to go down (seconds) */
    private readonly fallenAt = new Map<number, number>();
    /** fallen apart: the piece of roof each flag stands on, and the pole's place on it */
    private readonly ruins = new Map<number, { breakup: BuildingBreakup; bone: Bone; local: Matrix4 }>();
    /** the top of a wall's end tower, worked out again only when it moved or was laid anew */
    private readonly wallTops = new Map<number, { state: number; at: Vector3 }>();
    private lastTime = 0;

    private readonly foot = new Vector3();
    private readonly size = new Vector3();
    private readonly lean = new Quaternion();
    private readonly axis = new Vector3();
    private readonly turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.atan2(WIND.dir[1], WIND.dir[0]));
    private readonly stand = new Matrix4();
    private readonly hang = new Matrix4();

    constructor() {
        // behind the loading screen, not in the first frame
        if (flagsShown()) prepareFlagCloth();
    }

    update(time: number, units: readonly Unit[], seats: readonly SeatDef[], scene: Scene): void {
        const dt = Math.min(0.1, Math.max(0, time - this.lastTime));
        // back in time (a replay): what had fallen may stand again
        if (time < this.lastTime) this.fallenAt.clear();
        this.lastTime = time;
        flagTimeUniform.value += dt * (1 + 0.4 * Math.min(2.5, windStrengthUniform.value));

        for (const mesh of [...this.poles.values(), ...this.cloths.values()]) mesh.count = 0;
        if (flagsShown()) {
            const bought: Candidate[] = [];
            for (const unit of units) {
                if (unit.team === 'horde' || !unit.view.visible) continue;
                const mesh = unit.members[0]?.mesh;
                if (unit.type.wall) {
                    if (mesh) flagTowersOf.get(mesh)?.forEach(({ tower, gate }, i) => bought.push({ unit, key: unit.id * 3 + 1 + i, tower, rank: gate ? 0 : 1, turn: 0 }));
                    continue;
                }
                const spot = spotOf(unit, units);
                if (!spot) continue;
                if (unit.type.extra) bought.push({ unit, key: unit.id * 3, spot, rank: 0, turn: 0 });
                // a Stronghold shared by two players carries both flags
                else this.onRoof(unit, spot, seatIdsOf(seats, unit.team).slice(0, 2), seats, time, scene);
            }
            for (const c of chosen(bought, LIMIT[prefs().scenery === 'ultra' ? 'ultra' : 'high'])) {
                if (c.spot) this.onRoof(c.unit, c.spot, [c.unit.seat], seats, time, scene);
                else this.onWall(c.unit, c.key, c.tower!, seats, time, scene);
            }
        }
        for (const mesh of [...this.poles.values(), ...this.cloths.values()]) {
            mesh.visible = mesh.count > 0;
            mesh.instanceMatrix.needsUpdate = true;
        }
    }

    /** a pole at `stand`, and its owners' cloths */
    private raise(unit: Unit, owners: readonly SeatId[], seats: readonly SeatDef[], tall: number, scene: Scene): void {
        let poles = this.poles.get(tall);
        if (!poles) this.poles.set(tall, (poles = this.createPoles(tall, scene)));
        if (poles.count >= CAPACITY) return;
        poles.setMatrixAt(poles.count++, this.stand);
        const scale = owners.length > 1 ? SHARED : 1;
        owners.forEach((seat, i) => {
            const cloth = this.clothOf(colorForBattleTeam(unit.team).hex, seats[seat], scene);
            if (cloth.count >= CAPACITY) return;
            this.hang.makeScale(scale, scale, scale).setPosition(POLE.radius, POLE.height * tall - TOP - CLOTH.height * scale * (i * 1.08 + 0.5), 0);
            cloth.setMatrixAt(cloth.count++, this.hang.premultiply(this.stand));
        });
    }

    private onRoof(unit: Unit, spot: Spot, owners: readonly SeatId[], seats: readonly SeatDef[], time: number, scene: Scene): void {
        const { x, y, z } = attackNodeWorld(spot, unit.world.x, worldHeightAt(unit.world.x, unit.world.z) + unit.memberBaseY(), unit.world.z, unit.facing, unit.visualMeshScale());
        if (this.place(unit, unit.id * 3, this.foot.set(x, y, z), spot.size, time)) this.raise(unit, owners, seats, spot.tall ?? 1, scene);
    }

    private onWall(unit: Unit, key: number, tower: Object3D, seats: readonly SeatDef[], time: number, scene: Scene): void {
        // (fallen: from where it stood last)
        const top = unit.destroyed ? this.wallTops.get(key)?.at : this.topOf(key, tower);
        if (top && this.place(unit, key, this.foot.copy(top), WALL_SIZE, time)) this.raise(unit, [unit.seat], seats, 1, scene);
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

    /** the pole's matrix into `stand`, its foot at `at` (this.foot); false: no flag (any more). `key`: which flag */
    private place(unit: Unit, key: number, at: Vector3, size: number, time: number): boolean {
        const ground = worldHeightAt(at.x, at.z);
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
            this.foot.y += (ground - 1.5 - at.y) * t * t;
        }
        this.size.setScalar(size);
        this.stand.compose(this.foot, this.lean.multiply(this.turn), this.size);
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
        const mesh = new InstancedMesh(poleGeometry(tall), material, CAPACITY);
        mesh.count = 0;
        mesh.name = 'flag-poles';
        mesh.castShadow = true;
        mesh.frustumCulled = false;
        scene.add(mesh);
        return mesh;
    }

    private clothOf(hex: number, seat: SeatDef | undefined, scene: Scene): InstancedMesh {
        const picture = seat?.avatar?.startsWith('data:image/') ? seat.avatar : '';
        const key = `${hex}|${picture}`;
        let mesh = this.cloths.get(key);
        if (!mesh) {
            const map = makeFlagTexture(hex, picture);
            const material = new MeshStandardMaterial({ map, alphaTest: 0.5, side: DoubleSide, roughness: 0.95, metalness: 0 });
            wave(material);
            const depth = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, map, alphaTest: 0.5, side: DoubleSide });
            wave(depth);
            mesh = new InstancedMesh((this.clothShape ??= clothGeometry()), material, CAPACITY);
            mesh.name = 'flag-cloth';
            mesh.customDepthMaterial = depth;
            mesh.castShadow = true;
            mesh.receiveShadow = true;
            mesh.frustumCulled = false;
            mesh.count = 0;
            this.cloths.set(key, mesh);
            scene.add(mesh);
        }
        return mesh;
    }

    dispose(): void {
        for (const mesh of this.cloths.values()) {
            const material = mesh.material as MeshStandardMaterial;
            (material.map as DataTexture).dispose();
            material.dispose();
            mesh.customDepthMaterial!.dispose();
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
