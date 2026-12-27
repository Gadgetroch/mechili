// Re-seat a weapon welded to a hand (glb-attach): turn and move the parts bound wholly to the
// hand bone (whole connected pieces, so no palm vertex goes along) so the weapon runs through the
// fist along the knuckle line — pinky → index, tip on the thumb side — its edge leading with the
// knuckles, its grip between the curled fingers and the thumb (inward). The fingers are read in a clip's
// pose (the fist), the weapon is moved in the bind pose. Edits the shipped (Draco/WebP) GLB.
//
// usage: node scripts/glb-regrip.mjs in.glb out.glb '{"hand":"mixamorig:RightHand","clip":"idle","t":0,"inward":0.6,"tilt":[0,0,0]}'
// tilt: degrees about the hand's own X/Y/Z, after the seat (a grip held a little askew).
// Swordsman (2026-12-27): see assets/data/models/swordsman.jsonc
import { Quaternion, Vector3, Euler, Matrix4 } from 'three';
import { load, pose } from './glb-sample.mjs';

const [inFile, outFile, planJson] = process.argv.slice(2);
const plan = JSON.parse(planJson ?? '{}');
const H = plan.hand ?? 'mixamorig:RightHand';
const { io, doc } = await load(inFile);
const root = doc.getRoot();
const anim = root.listAnimations().find((a) => a.getName() === (plan.clip ?? 'idle'));
const rest = pose(doc, null, 0);
const hp0 = new Vector3(...rest.get(H));
const hq0 = new Quaternion(...rest.rot.get(H));
const toHand = hq0.clone().invert();
// the fist, in the hand's frame
const w = pose(doc, anim, plan.t ?? 0);
const hp = new Vector3(...w.get(H)), hqi = new Quaternion(...w.rot.get(H)).invert();
const f = (n) => new Vector3(...w.get(`${H}${n}`)).sub(hp).applyQuaternion(hqi);
const along = f('Index1').sub(f('Pinky1')).normalize(); // pinky → index
const fingers = ['Index1', 'Middle1', 'Ring1', 'Pinky1'].map(f).reduce((a, v) => a.add(v), new Vector3()).divideScalar(4)
    .add(['Index2', 'Middle2', 'Ring2', 'Pinky2'].map(f).reduce((a, v) => a.add(v), new Vector3()).divideScalar(4)).multiplyScalar(0.5);
const knuckleDir = fingers.clone().normalize(); // where the knuckles point, from the wrist

// the weapon: connected pieces whose every vertex is bound wholly to the hand
const skin = root.listSkins()[0];
const hi = skin.listJoints().findIndex((j) => j.getName() === H);
const prim = root.listMeshes()[0].listPrimitives()[0];
const P = prim.getAttribute('POSITION'), N = prim.getAttribute('NORMAL'), T = prim.getAttribute('TANGENT');
const JA = prim.getAttribute('JOINTS_0'), WA = prim.getAttribute('WEIGHTS_0');
const I = prim.getIndices().getArray();
const n = P.getCount();
const par = new Int32Array(n).map((_, i) => i);
const find = (x) => { while (par[x] !== x) { par[x] = par[par[x]]; x = par[x]; } return x; };
const join = (a, b) => { par[find(b)] = find(a); };
for (let t = 0; t < I.length; t += 3) { join(I[t], I[t + 1]); join(I[t], I[t + 2]); }
const seen = new Map(), p = [0, 0, 0];
for (let i = 0; i < n; i++) {
    const k = P.getElement(i, p).map((v) => Math.round(v * 1e5)).join(',');
    if (seen.has(k)) join(seen.get(k), i); else seen.set(k, i);
}
const j = [0, 0, 0, 0], ww = [0, 0, 0, 0];
const full = (i) => { JA.getElement(i, j); WA.getElement(i, ww); let s = 0; for (let c = 0; c < 4; c++) if (j[c] === hi) s += ww[c]; return s > 0.99; };
const bad = new Set();
for (let i = 0; i < n; i++) if (!full(i)) bad.add(find(i));
const idx = [];
for (let i = 0; i < n; i++) if (full(i) && !bad.has(find(i))) idx.push(i);
if (!idx.length) throw new Error('nothing bound wholly to the hand');
const local = (i) => new Vector3().fromArray(P.getElement(i, p)).sub(hp0).applyQuaternion(toHand);
const pts = idx.map(local);

// its axes by PCA: long (pommel → tip) and width (edge)
const mean = pts.reduce((a, v) => a.add(v), new Vector3()).divideScalar(pts.length);
const pca = (deflate) => {
    let v = new Vector3(0.3, 1, 0.2);
    for (let it = 0; it < 100; it++) {
        if (deflate) v.sub(deflate.clone().multiplyScalar(v.dot(deflate)));
        const o = new Vector3();
        for (const q of pts) { const d = q.clone().sub(mean); o.add(d.multiplyScalar(d.dot(v))); }
        v = o.normalize();
    }
    return v;
};
const ax = pca();
const proj = pts.map((q) => q.clone().sub(mean).dot(ax));
if (Math.max(...proj) < -Math.min(...proj)) ax.negate(); // the tip is the long end
const edge = pca(ax);
// the grip point: where the axis passes the fist now (kept along the axis, so the hilt stays in hand)
const grip = mean.clone().add(ax.clone().multiplyScalar(fingers.clone().sub(mean).dot(ax)));

// the turn: axis onto the knuckle line, edge leading with the knuckles
const frame = (x, y) => { const yy = y.clone().sub(x.clone().multiplyScalar(y.dot(x))).normalize(); const z = x.clone().cross(yy); return [x, yy, z]; };
const [a0, b0, c0] = frame(ax, edge);
const kd = knuckleDir.clone();
const [a1, b1fwd, c1] = frame(along, kd);
const basis = (a, b, c) => [a.x, b.x, c.x, a.y, b.y, c.y, a.z, b.z, c.z];
const m0 = basis(a0, b0, c0), m1 = basis(a1, b1fwd, c1);
// R = M1 · M0ᵀ
const R9 = [0, 1, 2].flatMap((r) => [0, 1, 2].map((c) => m1[r * 3] * m0[c * 3] + m1[r * 3 + 1] * m0[c * 3 + 1] + m1[r * 3 + 2] * m0[c * 3 + 2]));
const M = new Matrix4().set(R9[0], R9[1], R9[2], 0, R9[3], R9[4], R9[5], 0, R9[6], R9[7], R9[8], 0, 0, 0, 0, 1);
let R = new Quaternion().setFromRotationMatrix(M);
// the edge two-way: take the turn that is smaller
const R2 = new Quaternion().setFromAxisAngle(along, Math.PI).multiply(R);
if (2 * Math.acos(Math.min(1, Math.abs(R2.w))) < 2 * Math.acos(Math.min(1, Math.abs(R.w)))) R = R2;
if (plan.tilt) R = new Quaternion().setFromEuler(new Euler(...plan.tilt.map((d) => (d * Math.PI) / 180))).multiply(R);
// the grip lands in the fist: from the curled fingers toward the thumb, by `inward` (0 = on the
// fingers, 1 = at the thumb) — square to the blade only, so the hilt keeps its place along it
const thumb = f('Thumb1').add(f('Thumb2')).multiplyScalar(0.5);
const toThumb = thumb.clone().sub(fingers);
toThumb.sub(along.clone().multiplyScalar(toThumb.dot(along)));
const seat = fingers.clone().add(toThumb.multiplyScalar(plan.inward ?? 0));

const back = hq0;
const nv = [0, 0, 0];
for (const i of idx) {
    const v = local(i).sub(grip).applyQuaternion(R).add(seat).applyQuaternion(back).add(hp0);
    P.setElement(i, v.toArray());
    if (N) { const q = new Vector3().fromArray(N.getElement(i, nv)).applyQuaternion(toHand).applyQuaternion(R).applyQuaternion(back); N.setElement(i, q.toArray()); }
    if (T) { const t4 = T.getElement(i, [0, 0, 0, 0]); const q = new Vector3(t4[0], t4[1], t4[2]).applyQuaternion(toHand).applyQuaternion(R).applyQuaternion(back); T.setElement(i, [q.x, q.y, q.z, t4[3]]); }
}
const deg = (2 * Math.acos(Math.min(1, Math.abs(R.w))) * 180) / Math.PI;
console.log(`  ${idx.length} verts re-seated: turned ${deg.toFixed(0)}°, axis ${ax.toArray().map((v) => v.toFixed(2))} → ${along.toArray().map((v) => v.toFixed(2))}, grip moved ${(grip.distanceTo(seat) * 100).toFixed(1)} cm (${(toThumb.length() * 100).toFixed(1)} of it toward the thumb)`);
await io.write(outFile, doc);
