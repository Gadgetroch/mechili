// Re-author a one-handed melee clip as a hand-and-blade path: keyed hand targets and blade
// directions in model space, the arm by two-bone IK (RightArm → RightForeArm → RightHand), the
// torso twisted/leaned on Spine1+Spine2. The blade is aimed by the whole arm, the wrist kept near
// its grip (the wrist at neutralAt of neutralClip, default this clip): per key the elbow's swing round the shoulder→hand
// line and the forearm's roll are searched, the wrist takes what is left up to maxWrist (past it
// the blade gives way, not the grip). Between keys those are interpolated — no flips.
// Everything else keeps the clip it had; the edit blends in from the clip's first frame and back
// out to its last, so loops and cross-fades stay as they were. Edits the shipped (Draco/WebP) GLB.
//
// usage: node scripts/glb-slash-ik.mjs in.glb out.glb '<json plan>'
// plan: { "clip": "fire", "fps": 60, "side": "Right", "pole": [x,y,z],   // which way the elbow bends
//   "maxWrist": 45, "maxRoll": 70, "elbowRange": [-40, 140], "neutralAt": 0, "neutralClip": "idle",   // degrees / clip s
//   "blend": [[0, 0], [0.1, 1], [0.62, 1], [0.72, 0]],      // clip s → share of the edit
//   "keys": [ [t, { "hand": [x,y,z], "blade": [x,y,z], "twist": deg, "lean": deg, "ease": "in"|"out"|"io"|"lin" }], … ] }
// Model space as the GLB faces: +Y up, +Z the unit's front, −X its right. twist: degrees about
// +Y (negative = the right shoulder back); lean: degrees about +X (positive = forward).
// A key's "ease" shapes the stretch from the key before it: "in" speeds up into it (a cut),
// "out" slows into it, "io" both (default), "lin" keeps the pace (keys inside one sweep).
// The hand runs a Catmull-Rom curve through its keys, so a sweep keyed at a few points is round.
// "perp" (plan or key, 0–1): pull a key's blade toward square to the shoulder → hand line — a fist
// holds the blade across the forearm, so aims along the arm are out of reach. A key without
// "blade" holds the arm of the key before. NATURAL=1 prints, per key, where the blade points for
// a grid of elbow swings / forearm rolls with the wrist at its grip (to pick reachable aims).
// Swordsman (2026-12-27): see assets/data/models/swordsman.jsonc
import { Object3D, Quaternion, Vector3 } from 'three';
import { load } from './glb-sample.mjs';

const [inFile, outFile, planJson] = process.argv.slice(2);
const plan = JSON.parse(planJson);
const side = plan.side ?? 'Right';
const J = (n) => `mixamorig:${n}`;
const { io, doc } = await load(inFile);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const anim = root.listAnimations().find((a) => a.getName() === plan.clip);
if (!anim) throw new Error(`no clip ${plan.clip}`);

// ---- a three.js copy of the node tree, posed by sampling the clip ----
const obj = new Map();
const build = (n, parent) => {
    const o = new Object3D();
    o.name = n.getName();
    o.position.fromArray(n.getTranslation());
    o.quaternion.fromArray(n.getRotation());
    o.scale.fromArray(n.getScale());
    o.userData.rest = { t: o.position.clone(), r: o.quaternion.clone(), s: o.scale.clone() };
    parent.add(o);
    obj.set(o.name, o);
    for (const c of n.listChildren()) build(c, o);
};
const world = new Object3D();
for (const s of root.listScenes()) for (const n of s.listChildren()) build(n, world);

const tracks = anim.listChannels().map((c) => ({
    name: c.getTargetNode().getName(),
    path: c.getTargetPath(),
    times: c.getSampler().getInput().getArray(),
    vals: c.getSampler().getOutput().getArray(),
    channel: c,
}));
const duration = Math.max(...tracks.map((k) => k.times[k.times.length - 1]));
function sample(k, t) {
    const n = k.path === 'rotation' ? 4 : 3;
    const { times, vals } = k;
    const last = times.length - 1;
    let i = 0;
    if (t >= times[last]) i = last;
    else while (i < last && times[i + 1] < t) i++;
    if (t <= times[0] || i === last) return Array.from(vals.slice(i * n, i * n + n));
    const a = (t - times[i]) / (times[i + 1] - times[i]);
    if (n === 4) {
        const q0 = new Quaternion().fromArray(vals, i * 4);
        const q1 = new Quaternion().fromArray(vals, (i + 1) * 4);
        return q0.slerp(q1, a).toArray();
    }
    return [0, 1, 2].map((c) => vals[i * 3 + c] * (1 - a) + vals[(i + 1) * 3 + c] * a);
}
function poseAt(t) {
    for (const o of obj.values()) {
        o.position.copy(o.userData.rest.t);
        o.quaternion.copy(o.userData.rest.r);
        o.scale.copy(o.userData.rest.s);
    }
    for (const k of tracks) {
        const o = obj.get(k.name);
        const v = sample(k, t);
        if (k.path === 'rotation') o.quaternion.fromArray(v);
        else if (k.path === 'translation') o.position.fromArray(v);
        else if (k.path === 'scale') o.scale.fromArray(v);
    }
    world.updateMatrixWorld(true);
}
const wpos = (o) => new Vector3().setFromMatrixPosition(o.matrixWorld);
const wquat = (o) => o.getWorldQuaternion(new Quaternion());
/** turn `o` by the world rotation `r` about its own pivot */
function turnWorld(o, r) {
    const pw = o.parent.getWorldQuaternion(new Quaternion());
    const ow = wquat(o);
    o.quaternion.copy(pw.clone().invert().multiply(r).multiply(ow)).normalize();
    o.updateMatrixWorld(true);
}

// ---- the blade in the hand's frame: its long axis (pommel → tip), by PCA ----
const hand = obj.get(J(`${side}Hand`));
const arm = obj.get(J(`${side}Arm`));
const fore = obj.get(J(`${side}ForeArm`));
const spines = [obj.get(J('Spine1')), obj.get(J('Spine2'))];
const skin = root.listSkins()[0];
const hi = skin.listJoints().findIndex((j) => j.getName() === J(`${side}Hand`));
const prim = root.listMeshes()[0].listPrimitives()[0];
const P = prim.getAttribute('POSITION'), JA = prim.getAttribute('JOINTS_0'), WA = prim.getAttribute('WEIGHTS_0');
// rest = bind pose
for (const o of obj.values()) { o.position.copy(o.userData.rest.t); o.quaternion.copy(o.userData.rest.r); o.scale.copy(o.userData.rest.s); }
world.updateMatrixWorld(true);
const pts = [];
const p = [0, 0, 0], jj = [0, 0, 0, 0], ww = [0, 0, 0, 0];
for (let i = 0; i < P.getCount(); i++) {
    JA.getElement(i, jj); WA.getElement(i, ww);
    let s = 0;
    for (let c = 0; c < 4; c++) if (jj[c] === hi) s += ww[c];
    if (s > 0.99) pts.push(new Vector3().fromArray(P.getElement(i, p)));
}
const mean = pts.reduce((a, v) => a.add(v), new Vector3()).divideScalar(pts.length);
const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
for (const v of pts) {
    const d = v.clone().sub(mean).toArray();
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) cov[a][b] += d[a] * d[b];
}
const powerIt = (m, deflate) => {
    let v = new Vector3(1, 0.3, 0.2);
    for (let it = 0; it < 200; it++) {
        if (deflate) v.sub(deflate.clone().multiplyScalar(v.dot(deflate)));
        v = new Vector3(...[0, 1, 2].map((a) => m[a][0] * v.x + m[a][1] * v.y + m[a][2] * v.z)).normalize();
    }
    return v;
};
const axisW = powerIt(cov);
const handRest = wpos(hand);
// the tip is the end further from the grip
const ends = pts.map((v) => v.clone().sub(mean).dot(axisW));
const far = pts[ends.indexOf(Math.max(...ends))], near = pts[ends.indexOf(Math.min(...ends))];
if (far.distanceTo(handRest) < near.distanceTo(handRest)) axisW.negate();
const edgeW = powerIt(cov, axisW);
const hq0inv = wquat(hand).invert();
const AXIS = axisW.clone().applyQuaternion(hq0inv).normalize();
const EDGE = edgeW.clone().applyQuaternion(hq0inv).normalize();
console.log(`  blade: ${pts.length} verts, axis ${axisW.toArray().map((v) => v.toFixed(2))} edge ${edgeW.toArray().map((v) => v.toFixed(2))}`);

// ---- the keyed path ----
const keys = plan.keys;
const shape = (u, e) => (e === 'in' ? u * u * u : e === 'out' ? 1 - (1 - u) ** 3 : e === 'lin' ? u : u * u * (3 - 2 * u));
/** Catmull-Rom through the hand keys: a round path, not straight legs between them */
function handCurve(i, u) {
    const P = (j) => keys[Math.max(0, Math.min(keys.length - 1, j))][1].hand;
    const p0 = P(i - 2), p1 = P(i - 1), p2 = P(i), p3 = P(i + 1);
    const u2 = u * u, u3 = u2 * u;
    return [0, 1, 2].map((c) => 0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * u + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * u2 + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * u3));
}
function pathAt(t) {
    if (t <= keys[0][0]) return { ...keys[0][1], i: 0, u: 0 };
    for (let i = 1; i < keys.length; i++) {
        if (t > keys[i][0]) continue;
        const [t0, a] = keys[i - 1], [t1, b] = keys[i];
        const u = shape((t - t0) / (t1 - t0), b.ease ?? 'io');
        // blade: slerp the direction (keeps it at full length through the arc)
        const da = new Vector3(...a.blade).normalize(), db = new Vector3(...b.blade).normalize();
        const q = new Quaternion().setFromUnitVectors(da, db);
        const blade = da.clone().applyQuaternion(new Quaternion().slerp(q, u));
        return {
            hand: handCurve(i, u), blade: blade.toArray(),
            twist: (a.twist ?? 0) + ((b.twist ?? 0) - (a.twist ?? 0)) * u,
            lean: (a.lean ?? 0) + ((b.lean ?? 0) - (a.lean ?? 0)) * u,
        };
    }
    return { ...keys[keys.length - 1][1] };
}
const blendAt = (t) => {
    const e = plan.blend;
    if (t <= e[0][0]) return e[0][1];
    for (let i = 1; i < e.length; i++) if (t <= e[i][0]) {
        const a = (t - e[i - 1][0]) / (e[i][0] - e[i - 1][0]);
        return e[i - 1][1] + (e[i][1] - e[i - 1][1]) * a * a * (3 - 2 * a);
    }
    return e[e.length - 1][1];
};

const upper = wpos(fore).distanceTo(wpos(arm));
const lower = wpos(hand).distanceTo(wpos(fore));
const pole = new Vector3(...(plan.pole ?? [-1, -0.3, -0.3])).normalize();
/** hand-local rotation of the grip: the clip's own wrist at plan.neutralAt (default its first frame) */
let NEUTRAL;
if (plan.neutralClip) {
    // another clip's wrist (an idle's grip): read straight from its track
    const na = root.listAnimations().find((a) => a.getName() === plan.neutralClip);
    const ch = na.listChannels().find((c) => c.getTargetNode().getName() === hand.name && c.getTargetPath() === 'rotation');
    NEUTRAL = new Quaternion().fromArray(sample({ path: 'rotation', times: ch.getSampler().getInput().getArray(), vals: ch.getSampler().getOutput().getArray() }, plan.neutralAt ?? 0));
} else {
    poseAt(plan.neutralAt ?? 0);
    NEUTRAL = hand.quaternion.clone();
}
/** the forearm's line (the hand's offset from it), in the forearm's frame */
const FORE_AXIS = hand.position.clone().normalize();
const MAX_ROLL = ((plan.maxRoll ?? 110) * Math.PI) / 180;
const MAX_WRIST = ((plan.maxWrist ?? 50) * Math.PI) / 180;
const edited = [...spines, arm, fore, hand];
const D2R = Math.PI / 180;
/**
 * Pose the clip at t, then torso (twist/lean), the arm by IK to `handAt` with the elbow swung
 * `theta` round the shoulder→hand line, the forearm rolled `roll`, the wrist at NEUTRAL·L.
 */
function armAt(t, k, theta, roll, L) {
    poseAt(t);
    const base = new Map(edited.map((o) => [o.name, o.quaternion.clone()]));
    const r = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), (k.twist ?? 0) * D2R / 2)
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), (k.lean ?? 0) * D2R / 2));
    for (const s of spines) turnWorld(s, r);
    const S = wpos(arm);
    const d = new Vector3(...k.hand).sub(S);
    const dist = Math.min(d.length(), (upper + lower) * 0.995);
    d.normalize();
    const cosA = (upper * upper + dist * dist - lower * lower) / (2 * upper * dist);
    const along = upper * cosA, outw = upper * Math.sqrt(Math.max(0, 1 - cosA * cosA));
    const pl = pole.clone().applyAxisAngle(d, theta);
    const side2 = pl.sub(d.clone().multiplyScalar(pl.dot(d))).normalize();
    const E = S.clone().add(d.clone().multiplyScalar(along)).add(side2.multiplyScalar(outw));
    turnWorld(arm, new Quaternion().setFromUnitVectors(wpos(fore).sub(S).normalize(), E.clone().sub(S).normalize()));
    const Tc = S.clone().add(d.clone().multiplyScalar(dist));
    turnWorld(fore, new Quaternion().setFromUnitVectors(wpos(hand).sub(wpos(fore)).normalize(), Tc.clone().sub(wpos(fore)).normalize()));
    fore.quaternion.multiply(new Quaternion().setFromAxisAngle(FORE_AXIS, roll));
    fore.updateMatrixWorld(true);
    hand.quaternion.copy(NEUTRAL).multiply(L ?? new Quaternion());
    hand.updateMatrixWorld(true);
    return base;
}
const bladeNow = () => AXIS.clone().applyQuaternion(wquat(hand));

// ---- solve each key: elbow swing + forearm roll that point the blade with the wrist near its
// grip; what is left goes to the wrist, capped (past the cap the blade gives way, not the grip).
// Between keys these are interpolated, so the arm moves smoothly and never flips.
const solved = [];
let prev = null;
for (const [tk, k] of keys) {
    if (!k.blade) {
        // no aim: the arm holds the key before's elbow, roll and wrist; the blade goes where that takes it
        const keep = { ...prev, L: prev.L.clone(), bend: 0 };
        armAt(tk, k, keep.theta, keep.roll, keep.L);
        k.blade = bladeNow().toArray();
        solved.push(keep);
        console.log(`  key ${tk.toFixed(3)}: held — blade ${k.blade.map((v) => v.toFixed(2))}`);
        continue;
    }
    let want = new Vector3(...k.blade).normalize();
    if (plan.perp) {
        // a fist holds the blade across the forearm: pull the keyed blade toward the plane square
        // to the shoulder → hand line, by this share (the key's own aim stays the direction in it)
        armAt(tk, k, 0, 0, null);
        const line = new Vector3(...k.hand).sub(wpos(arm)).normalize();
        const flat = want.clone().sub(line.clone().multiplyScalar(want.dot(line))).normalize();
        want = want.clone().lerp(flat, k.perp ?? plan.perp).normalize();
        k.blade = want.toArray(); // the in-between frames follow the pulled keys
    }
    const [lo, hi2] = plan.elbowRange ?? [-60, 120];
    let best = null;
    for (let e = lo; e <= hi2; e += 5) for (let rr = -MAX_ROLL / D2R; rr <= MAX_ROLL / D2R; rr += 5) {
        armAt(tk, k, e * D2R, rr * D2R, null);
        const bend = bladeNow().angleTo(want);
        const cost = 3 * Math.max(0, bend - MAX_WRIST) + (plan.wristWeight ?? 1) * bend + 0.1 * Math.abs(e * D2R)
            + (prev ? (plan.elbowStick ?? 0.3) * Math.abs(e * D2R - prev.theta) + (plan.rollStick ?? 0.3) * Math.abs(rr * D2R - prev.roll) : 0);
        if (!best || cost < best.cost) best = { cost, theta: e * D2R, roll: rr * D2R, bend };
    }
    if (process.env.NATURAL) {
        const row = [];
        for (const e of [-60, 0, 60, 120]) for (const rr of [-90, -45, 0, 45, 90]) {
            armAt(tk, k, e * D2R, rr * D2R, null);
            row.push(`${e}/${rr}:${bladeNow().toArray().map((v) => v.toFixed(1)).join(',')}(${(bladeNow().angleTo(want) / D2R).toFixed(0)})`);
        }
        console.log(`  natural ${tk}: ${row.join(' ')}`);
    }
    // the wrist: the shortest turn of the blade onto `want`, capped, in the hand's frame
    armAt(tk, k, best.theta, best.roll, null);
    const bw = bladeNow();
    let dq = new Quaternion().setFromUnitVectors(bw, want);
    if (best.bend > MAX_WRIST) dq = new Quaternion().slerp(dq, MAX_WRIST / best.bend);
    const hw = wquat(hand);
    best.L = hw.clone().invert().multiply(dq).multiply(hw);
    solved.push(best);
    prev = best;
    console.log(`  key ${tk.toFixed(3)}: elbow ${(best.theta / D2R).toFixed(0)}° roll ${(best.roll / D2R).toFixed(0)}° wrist ${(Math.min(best.bend, MAX_WRIST) / D2R).toFixed(0)}°${best.bend > MAX_WRIST ? ` (blade ${((best.bend - MAX_WRIST) / D2R).toFixed(0)}° short)` : ''}`);
}
function ctrlAt(t) {
    if (t <= keys[0][0]) return solved[0];
    for (let i = 1; i < keys.length; i++) {
        if (t > keys[i][0]) continue;
        const u = shape((t - keys[i - 1][0]) / (keys[i][0] - keys[i - 1][0]), keys[i][1].ease ?? 'io');
        const a = solved[i - 1], b = solved[i];
        return { theta: a.theta + (b.theta - a.theta) * u, roll: a.roll + (b.roll - a.roll) * u, L: a.L.clone().slerp(b.L, u) };
    }
    return solved[solved.length - 1];
}

const fps = plan.fps ?? 60;
const frames = Math.round(duration * fps) + 1;
const times = new Float32Array(frames).map((_, f) => (f / (frames - 1)) * duration);
const out = new Map(edited.map((o) => [o.name, new Float32Array(frames * 4)]));
for (let f = 0; f < frames; f++) {
    const t = times[f];
    const c = ctrlAt(t);
    const base = armAt(t, pathAt(t), c.theta, c.roll, c.L);
    // blend with the clip's own pose
    const w = blendAt(t);
    for (const o of edited) {
        const q = base.get(o.name).clone().slerp(o.quaternion, w);
        out.get(o.name).set(q.toArray(), f * 4);
    }
}

const input = doc.createAccessor().setType('SCALAR').setArray(times).setBuffer(buffer);
for (const o of edited) {
    const k = tracks.find((x) => x.name === o.name && x.path === 'rotation');
    const output = doc.createAccessor().setType('VEC4').setArray(out.get(o.name)).setBuffer(buffer);
    const sampler = doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation('LINEAR');
    anim.addSampler(sampler);
    if (k) {
        const old = k.channel.getSampler();
        k.channel.setSampler(sampler);
        old.getOutput().dispose();
        old.dispose();
    } else {
        anim.addChannel(doc.createAnimationChannel().setTargetNode(root.listNodes().find((n) => n.getName() === o.name)).setTargetPath('rotation').setSampler(sampler));
    }
}
await io.write(outFile, doc);
console.log(`  wrote ${outFile}: ${frames} frames over ${duration.toFixed(2)} s`);
