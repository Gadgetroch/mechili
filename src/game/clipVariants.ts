import { Euler, MathUtils, Matrix4, Quaternion, Vector3, type AnimationClip, type BufferGeometry, type Group, type Object3D, type Skeleton, type SkinnedMesh } from 'three';

/**
 * A second attack and a second death for the units, made at load time from the clips they
 * already have: nothing to download, and the shader only reads another row.
 * Render-only: length, blow and fall direction stay those of the clip itself.
 */
export interface ClipVariant {
    /** the clip these keys were written for (seconds); another one under the same name gets no variant */
    seconds: number;
    /** left and right swapped */
    mirror?: boolean;
    /** mirrored: the hand whose weapon must still lie as in the clip */
    weapon?: 'LeftHand' | 'RightHand' | 'R_Hand';
    /** degrees about the upright axis, + = to the unit's left: `[clip seconds, degrees]` */
    turn?: readonly (readonly [number, number])[];
    /**
     * Turns added to a bone (parents first), in the unit's own frame, degrees:
     * `[clip seconds, lean back, twist left, tilt left]`
     */
    bones?: Readonly<Record<string, readonly (readonly [number, number, number, number])[]>>;
}

export interface ClipVariants {
    fire?: ClipVariant;
    fireWalk?: ClipVariant;
    death?: ClipVariant;
    /** its long idle moves too fast to bake thinner */
    livelyIdle?: boolean;
}

const ARCHER: ClipVariants = {
    fire: {
        seconds: 1.3,
        bones: {
            Spine: [[0, 0, 0, 0], [0.45, 24, 0, 0], [0.8, 0, 0, 0], [1, -10, 0, 0], [1.3, 0, 0, 0]],
            RightArm: [[0.8, 0, 0, 0], [1, 0, -40, 0], [1.3, 0, 0, 0]],
        },
    },
    death: { seconds: 1.4, mirror: true, weapon: 'LeftHand' },
};

const KNIGHT_CUT: ClipVariant = {
    seconds: 1,
    bones: {
        RiderSpine: [[0, 0, 0, 0], [0.35, 0, -16, 0], [0.55, 0, 14, 0], [1, 0, 0, 0]],
        R_UpperArm: [[0, 0, 0, 0], [0.3, 0, 0, -42], [0.45, 0, 0, -42], [0.58, 0, 0, -10], [1, 0, 0, 0]],
    },
};

export const CLIP_VARIANTS: Readonly<Record<string, ClipVariants>> = {
    archer: ARCHER,
    wallArcher: ARCHER,
    swordsman: {
        fire: {
            seconds: 0.72,
            bones: {
                Spine: [[0, 0, 0, 0], [0.35, 0, -15, 0], [0.6, 0, 15, 0], [0.72, 0, 0, 0]],
                RightArm: [[0, 0, 0, 0], [0.3, 0, 0, -50], [0.5, 0, 0, -50], [0.6, 0, 0, -10], [0.72, 0, 0, 0]],
            },
        },
        death: { seconds: 2.4, mirror: true, weapon: 'RightHand', turn: [[0.3, 0], [1.5, -70]] },
    },
    goblin: {
        fire: {
            seconds: 1.5,
            bones: {
                Spine: [[0, 0, 0, 0], [0.6, 0, -20, 0], [1, 0, 20, 0], [1.5, 0, 0, 0]],
                RightArm: [[0.1, 0, 0, 0], [0.6, 0, 0, -55], [1.05, 0, 0, -55], [1.5, 0, 0, 0]],
            },
        },
        death: { seconds: 2.3, mirror: true, weapon: 'RightHand', turn: [[0.3, 0], [1.5, -77]] },
    },
    dwarf: {
        fire: {
            seconds: 1.45,
            bones: {
                Spine: [[0, 0, 0, 0], [0.6, 0, -20, 0], [1, 0, 25, 0], [1.45, 0, 0, 0]],
                RightArm: [[0.1, 0, 0, 0], [0.6, 0, 0, -45], [1.05, 0, 0, -45], [1.45, 0, 0, 0]],
            },
        },
        death: { seconds: 2.5, mirror: true, turn: [[0.2, 0], [1.6, 144]] },
    },
    farmer: {
        fire: {
            seconds: 1.38,
            mirror: true,
            weapon: 'LeftHand',
        },
        death: { seconds: 1.6, mirror: true, weapon: 'LeftHand', turn: [[0.1, 0], [1.2, 180]] },
    },
    // hewn across instead of down, standing and at the gallop alike
    knight: { fire: KNIGHT_CUT, fireWalk: KNIGHT_CUT, death: { seconds: 1.6, mirror: true } },
    komtur: { fire: { seconds: 0.8, mirror: true }, death: { seconds: 1.4, mirror: true } },
    ogre: {
        fire: {
            seconds: 2.36,
            bones: {
                Waist: [[0, 0, 0, 0], [1.1, 0, -15, 0], [1.85, 0, 12, 0], [2.36, 0, 0, 0]],
                R_Upperarm: [[0.3, 0, 0, 0], [1.1, 0, 0, -40], [1.7, 0, 0, -40], [2.36, 0, 0, 0]],
            },
        },
        death: { seconds: 3, mirror: true, weapon: 'R_Hand', turn: [[0.3, 0], [2, 180]] },
    },
    hammerer: {
        fire: { seconds: 1.2, bones: { Spine: [[0, 0, 0, 0], [0.35, 6, 0, -20], [0.56, -6, 0, 18], [1.2, 0, 0, 0]] } },
        death: { seconds: 2.4, mirror: true, weapon: 'RightHand', turn: [[0.3, 0], [1.5, -70]] },
    },
    teutonic: {
        livelyIdle: true,
        fire: { seconds: 1.1, bones: { Spine: [[0, 0, 0, 0], [0.4, 0, -18, -24], [0.6, 0, 14, -8], [1.1, 0, 0, 0]] } },
        death: { seconds: 1.5, mirror: true, weapon: 'RightHand', turn: [[0.1, 0], [0.9, 180]] },
    },
    // the shot itself stays: only the kick after it throws him further back
    teutonicRifleman: {
        fire: { seconds: 1.8, bones: { Spine: [[0.5, 0, 0, 0], [0.62, 12, -8, 0], [1.1, 3, 0, 0], [1.8, 0, 0, 0]] } },
        death: { seconds: 1.5, mirror: true, weapon: 'RightHand', turn: [[0.1, 0], [0.9, 180]] },
    },
    monk: { death: { seconds: 1.7, mirror: true, turn: [[0.1, 0], [1.1, 138]] } },
    // no second death: his cape hangs from one arm and tears when the sides are swapped
    wizard: {
        fire: { seconds: 1, bones: { Spine: [[0.25, 0, 0, 0], [0.45, -8, 24, 0], [1, 0, 0, 0]], RightArm: [[0.25, 0, 0, 0], [0.5, 0, 0, -30], [1, 0, 0, 0]] } },
    },
    crowRider: {
        fire: { seconds: 0.8, bones: { tripoHead_0: [[0, 0, 0, 0], [0.2, 0, 32, 0], [0.36, 0, -10, 0], [0.8, 0, 0, 0]] } },
        death: { seconds: 1.2, mirror: true },
    },
    spider: { fire: { seconds: 0.8, mirror: true, turn: [[0, 0], [0.28, 16], [0.5, -6], [0.8, 0]] }, death: { seconds: 1.1, mirror: true } },
    bat: {
        fire: { seconds: 0.4, bones: { Root: [[0, 0, 0, 0], [0.16, 0, 0, 32], [0.4, 0, 0, 0]] } },
        death: { seconds: 0.8, mirror: true },
    },
    dragon: { death: { seconds: 1.2, mirror: true } },
    dragonWhelp: {
        fire: { seconds: 0.6, bones: { Head: [[0, 0, 0, 0], [0.14, 8, 32, 0], [0.27, 0, -8, 0], [0.6, 0, 0, 0]] } },
        death: { seconds: 1.2, mirror: true },
    },
    oliphant: { fire: { seconds: 1.2, mirror: true }, death: { seconds: 2.2, mirror: true } },
    brazenBull: { death: { seconds: 1.8, mirror: true } },
};

type Key = readonly number[];

function keyed(keys: readonly Key[], t: number, column: number): number {
    if (t <= keys[0]![0]!) return keys[0]![column]!;
    for (let i = 1; i < keys.length; i++) {
        const a = keys[i - 1]!, b = keys[i]!;
        if (t <= b[0]!) return MathUtils.lerp(a[column]!, b[column]!, MathUtils.smoothstep(t, a[0]!, b[0]!));
    }
    return keys[keys.length - 1]![column]!;
}

const plainName = (name: string) => name.replace(/^mixamorig:?/, '');

/** the bones the variant turns, in its order; null when this rig (a level's own model) lacks one */
export function variantBones(variant: ClipVariant, clip: AnimationClip, skeleton: Skeleton): Object3D[] | null {
    if (Math.abs(clip.duration - variant.seconds) > 0.02) return null;
    if (variant.weapon && !skeleton.bones.some((b) => plainName(b.name) === variant.weapon)) return null;
    const bones = Object.keys(variant.bones ?? {}).map((name) => skeleton.bones.find((b) => plainName(b.name) === name));
    return bones.every((b) => b) ? (bones as Object3D[]) : null;
}

const _root = new Quaternion();
const _parent = new Quaternion();
const _turn = new Quaternion();
const _euler = new Euler();

/** Adds the variant's turns to the pose the mixer just set; returns what puts the pose back. */
export function poseVariant(root: Group, bones: readonly Object3D[], variant: ClipVariant, t: number): () => void {
    const rest = bones.map((b) => b.quaternion.clone());
    root.getWorldQuaternion(_root).invert();
    Object.values(variant.bones ?? {}).forEach((keys, i) => {
        const bone = bones[i]!;
        const rad = [1, 2, 3].map((c) => MathUtils.degToRad(keyed(keys, t, c)));
        _turn.setFromEuler(_euler.set(rad[0]!, rad[1]!, rad[2]!, 'YXZ'));
        bone.parent!.getWorldQuaternion(_parent).premultiply(_root);
        // about the unit's axes, not the bone's own: parent⁻¹ · turn · parent
        bone.quaternion.premultiply(_turn.multiply(_parent)).premultiply(_parent.invert());
        bone.updateMatrixWorld(true);
    });
    return () => bones.forEach((b, i) => b.quaternion.copy(rest[i]!));
}

const _swap = new Matrix4();
const _bind = new Matrix4();
const _m = new Matrix4();
const _inv = new Matrix4();

/** the bones that carry weapons and shields: they don't count as the body lying on the ground */
const HELD = /(ForeArm|Forearm|Hand|BowString|Arrow|Lance)/;
/** at most this many body vertices are looked at, and one row in LOW_STEP: a height between two is a mix */
const LOW_SAMPLES = 400;
const LOW_STEP = 4;
const LOW_SHARE = 0.03;

/** the same bone on the other side: Left/Right, L_/R_, FL_/FR_, L1_/R1_, ArmL/ArmR, 0_Left_Limb… */
function otherSide(name: string): string {
    if (/Left|Right/.test(name)) return name.replace(/Left|Right/, (side) => (side === 'Left' ? 'Right' : 'Left'));
    return name.replace(/^([FH]?)([LR])(?=[_\d])|([LR])$/, (all: string) => (all.endsWith('L') ? all.slice(0, -1) + 'R' : all.slice(0, -1) + 'L'));
}

interface Rig {
    names: string[];
    parents: number[];
    /** per bone: the one on the other side, itself in the middle, −1 when it has none */
    partners: number[];
    /** each bone's joint in the bind pose, geometry space */
    joints: Vector3[];
    /** vertices of the body alone */
    body: number[];
    /** the hips' place across the body, bind space seen from the root */
    middle: number;
}

/** a weapon's own mirror plane in the bind pose (through its length and its width), and its grip */
interface Weapon {
    bone: number;
    flip: Matrix4;
    grip: Vector3;
}

function heaviest(mesh: SkinnedMesh, i: number): number {
    const idx = mesh.geometry.getAttribute('skinIndex'), wts = mesh.geometry.getAttribute('skinWeight');
    let best = 0;
    for (let k = 1; k < 4; k++) if (wts.getComponent(i, k) > wts.getComponent(i, best)) best = k;
    return idx.getComponent(i, best);
}

const rigs = new WeakMap<SkinnedMesh, Rig>();
function rigOf(mesh: SkinnedMesh, rest: Matrix4): Rig {
    let rig = rigs.get(mesh);
    if (rig) return rig;
    const { bones } = mesh.skeleton;
    const names = bones.map((b) => plainName(b.name));
    const parents = bones.map((b) => bones.indexOf(b.parent as (typeof bones)[number]));
    const bound = bones.map((_, i) => jointOf(mesh, i));
    const joints = bound.map((j) => j.clone().applyMatrix4(rest));
    const middle = joints[0]!.x;
    const span = joints.reduce((m, a) => Math.max(m, a.distanceTo(joints[0]!)), 0);
    const near = (a: Vector3, b: Vector3) => Math.hypot(a.x + b.x - 2 * middle, a.y - b.y, a.z - b.z) < span * 0.12;
    const partners = names.map((name, i) => {
        const other = names.indexOf(otherSide(name));
        if (other >= 0 && other !== i) return other;
        // no side in the name: where its joint lies tells
        if (near(joints[i]!, joints[i]!)) return i;
        return joints.findIndex((a, k) => k !== i && near(a, joints[i]!) && names.indexOf(otherSide(names[k]!)) === k);
    });
    let body: number[] = [];
    for (let i = 0; i < mesh.geometry.getAttribute('position').count; i++) if (!HELD.test(names[heaviest(mesh, i)]!)) body.push(i);
    const step = Math.max(1, Math.floor(body.length / LOW_SAMPLES));
    body = body.filter((_, i) => i % step === 0);
    rig = { names, parents, partners, joints: bound, body, middle };
    rigs.set(mesh, rig);
    return rig;
}

/** a joint in the bind pose, geometry space */
function jointOf(mesh: SkinnedMesh, bone: number): Vector3 {
    return new Vector3().setFromMatrixPosition(new Matrix4().multiplyMatrices(mesh.skeleton.boneInverses[bone]!, mesh.bindMatrix).invert());
}

const weapons = new WeakMap<SkinnedMesh, Weapon>();
function weaponOf(mesh: SkinnedMesh, bone: number): Weapon {
    let weapon = weapons.get(mesh);
    if (weapon) return weapon;
    const pos = mesh.geometry.getAttribute('position');
    const grip = jointOf(mesh, bone);
    const points: Vector3[] = [];
    for (let i = 0; i < pos.count; i++) if (heaviest(mesh, i) === bone) points.push(new Vector3().fromBufferAttribute(pos, i).sub(grip));
    const far = (score: (v: Vector3) => number) => points.reduce((a, b) => (score(b) > score(a) ? b : a), points[0] ?? new Vector3(0, 1, 0));
    const tip = far((v) => v.lengthSq());
    const length = tip.clone().sub(far((v) => v.distanceToSquared(tip))).normalize();
    const side = (v: Vector3) => v.clone().addScaledVector(length, -v.dot(length));
    const n = side(far((v) => side(v).lengthSq())).cross(length).normalize();
    // the reflection I − 2·n·nᵀ about the plane through the grip
    const flip = new Matrix4().set(
        1 - 2 * n.x * n.x, -2 * n.x * n.y, -2 * n.x * n.z, 0,
        -2 * n.x * n.y, 1 - 2 * n.y * n.y, -2 * n.y * n.z, 0,
        -2 * n.x * n.z, -2 * n.y * n.z, 1 - 2 * n.z * n.z, 0,
        0, 0, 0, 1,
    );
    flip.multiply(_m.makeTranslation(-grip.x, -grip.y, -grip.z)).premultiply(_m.makeTranslation(grip.x, grip.y, grip.z));
    weapon = { bone, flip, grip };
    weapons.set(mesh, weapon);
    return weapon;
}

/** Swaps left and right in one baked row. `rest`: bind-pose vertex → normalized root. */
function mirrorRow(data: Float32Array, offset: number, mesh: SkinnedMesh, rest: Matrix4, held: string | undefined): void {
    const { names, parents, partners, joints, middle } = rigOf(mesh, rest);
    // (found before the scratch matrices are in use)
    const weapon = held === undefined ? null : weaponOf(mesh, names.indexOf(held));
    const source = data.slice(offset, offset + names.length * 16);
    _swap.makeScale(-1, 1, 1).setPosition(2 * middle, 0, 0);
    _bind.copy(rest).invert().multiply(_swap).multiply(rest);
    names.forEach((name, i) => {
        const from = partners[i]!;
        const inHand = held !== undefined && name !== held && name.startsWith(held);
        if (!inHand && (from >= 0 || parents[i]! < 0)) {
            _m.fromArray(source, Math.max(from, 0) * 16).premultiply(_swap).multiply(_bind);
        } else {
            // on one side only (a bowstring, the fingers on the grip): its own motion on the bone that carries it
            const parent = parents[i]! * 16;
            _m.fromArray(source, i * 16).premultiply(_inv.fromArray(source, parent).invert()).premultiply(_inv.fromArray(data, offset + parent));
        }
        if (parents[i]! >= 0) {
            // the two sides of a rig are never quite alike: a joint that was closed stays closed
            const parent = parents[i]! * 16, joint = joints[i]!;
            const open = joint.clone().applyMatrix4(_inv.fromArray(source, i * 16)).distanceTo(joint.clone().applyMatrix4(_inv.fromArray(source, parent)));
            if (open < 1e-3) {
                const gap = joint.clone().applyMatrix4(_inv.fromArray(data, offset + parent)).sub(joint.clone().applyMatrix4(_m));
                _m.premultiply(_inv.makeTranslation(gap.x, gap.y, gap.z));
            }
        }
        if (weapon && name === held) {
            const { flip, grip } = weapon;
            // the weapon lies as in the clip, mirrored, in the hand's new place
            const at = grip.clone().applyMatrix4(_m);
            _m.fromArray(source, i * 16).premultiply(_swap).multiply(flip);
            at.sub(grip.clone().applyMatrix4(_m));
            _m.premultiply(_inv.makeTranslation(at.x, at.y, at.z));
        }
        data.set(_m.elements, offset + i * 16);
    });
}

/** how low the body lies in one baked row: under all but LOW_SHARE of its vertices (a hem may hang lower) */
function lowest(data: Float32Array, offset: number, geometry: BufferGeometry, body: readonly number[]): number {
    const pos = geometry.getAttribute('position'), idx = geometry.getAttribute('skinIndex'), wts = geometry.getAttribute('skinWeight');
    const heights = new Float32Array(body.length);
    for (const [n, i] of body.entries()) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        let h = 0;
        for (let k = 0; k < 4; k++) {
            const w = wts.getComponent(i, k);
            if (w <= 0) continue;
            const o = offset + idx.getComponent(i, k) * 16;
            h += w * (data[o + 1]! * x + data[o + 5]! * y + data[o + 9]! * z + data[o + 13]!);
        }
        heights[n] = h;
    }
    return heights.sort()[Math.floor(body.length * LOW_SHARE)] ?? 0;
}

/** Mirror and turn the baked rows of a variant, then set each down as low as the source pose lies. */
export function finishVariant(
    data: Float32Array,
    /** first number of the variant's rows, of the clip's own, and numbers per row */
    offset: number,
    sourceOffset: number,
    row: number,
    frames: number,
    duration: number,
    variant: ClipVariant,
    mesh: SkinnedMesh,
    rest: Matrix4,
): void {
    for (let f = 0; f < frames; f++) {
        const u = f / (frames - 1), at = offset + f * row;
        if (variant.mirror) mirrorRow(data, at, mesh, rest, variant.weapon);
        const yaw = variant.turn ? MathUtils.degToRad(keyed(variant.turn, u * duration, 1)) : 0;
        _swap.makeRotationY(yaw);
        for (let o = at; yaw !== 0 && o < at + row; o += 16) data.set(_m.fromArray(data, o).premultiply(_swap).elements, o);
    }
    // turns of the upper body leave the feet where they are
    if (!variant.mirror) return;
    const { body } = rigOf(mesh, rest);
    const riseAt = (f: number) => lowest(data, sourceOffset + f * row, mesh.geometry, body) - lowest(data, offset + f * row, mesh.geometry, body);
    let from = riseAt(0);
    for (let f = 0; f < frames - 1; ) {
        const next = Math.min(f + LOW_STEP, frames - 1), to = riseAt(next);
        const last = next === frames - 1 ? next + 1 : next;
        for (let k = f; k < last; k++) {
            const rise = MathUtils.lerp(from, to, (k - f) / (next - f));
            for (let o = offset + k * row; o < offset + (k + 1) * row; o += 16) data[o + 13] = data[o + 13]! + rise;
        }
        f = next;
        from = to;
    }
}
