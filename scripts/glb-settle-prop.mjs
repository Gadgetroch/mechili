// Lay a hand-held prop down at the end of a clip (a death): the hand turns by one offset that
// eases in over [from, to] (clip seconds), so at the clip's last frame the prop — the vertices
// bound wholly to the hand, its tip the one furthest from the grip — points along `dir`. Without
// `dir` it lies alongside the body: hips → head, flattened, tipped `down` (default 0.08) toward
// the ground. The wrist may bend any way (the unit is dead). Edits the shipped GLB.
//
// usage: node scripts/glb-settle-prop.mjs in.glb out.glb '{"clip":"death","from":1.0,"to":1.9}'
// Swordsman, hammerer (2026-12-27): see assets/data/models/swordsman.jsonc, hammerer.jsonc
import { Quaternion, Vector3 } from 'three';
import { load, pose, duration } from './glb-sample.mjs';

const [inFile, outFile, planJson] = process.argv.slice(2);
const plan = JSON.parse(planJson);
const H = plan.hand ?? 'mixamorig:RightHand';
const { io, doc } = await load(inFile);
const root = doc.getRoot();
const anim = root.listAnimations().find((a) => a.getName() === (plan.clip ?? 'death'));
if (!anim) throw new Error(`no clip ${plan.clip ?? 'death'}`);
const rest = pose(doc, null, 0);
const hp0 = new Vector3(...rest.get(H));
const hq0 = new Quaternion(...rest.rot.get(H));
const skin = root.listSkins()[0];
const hi = skin.listJoints().findIndex((j) => j.getName() === H);
const prim = root.listMeshes()[0].listPrimitives()[0];
const P = prim.getAttribute('POSITION'), JA = prim.getAttribute('JOINTS_0'), WA = prim.getAttribute('WEIGHTS_0');
let tip = null, far = 0;
const p = [0, 0, 0], j = [0, 0, 0, 0], w = [0, 0, 0, 0];
for (let i = 0; i < P.getCount(); i++) {
    JA.getElement(i, j); WA.getElement(i, w);
    let s = 0;
    for (let c = 0; c < 4; c++) if (j[c] === hi) s += w[c];
    if (s < 0.99) continue;
    const v = new Vector3().fromArray(P.getElement(i, p));
    if (v.distanceTo(hp0) > far) { far = v.distanceTo(hp0); tip = v; }
}
if (!tip) throw new Error('nothing bound wholly to the hand');
const AXIS = tip.clone().sub(hp0).applyQuaternion(hq0.clone().invert()).normalize();

const end = duration(anim);
const we = pose(doc, anim, end);
let want;
if (plan.dir) want = new Vector3(...plan.dir).normalize();
else {
    const body = new Vector3(...we.get('mixamorig:Head')).sub(new Vector3(...we.get('mixamorig:Hips')));
    body.y = 0;
    want = body.normalize();
    want.y = -(plan.down ?? 0.08);
    want.normalize();
}
const hw = new Quaternion(...we.rot.get(H));
const now = AXIS.clone().applyQuaternion(hw);
const delta = hw.clone().invert().multiply(new Quaternion().setFromUnitVectors(now, want)).multiply(hw);
const ch = anim.listChannels().find((c) => c.getTargetNode().getName() === H && c.getTargetPath() === 'rotation');
if (!ch) throw new Error(`${H} has no rotation track in this clip`);
const times = ch.getSampler().getInput().getArray();
const v = ch.getSampler().getOutput().getArray().slice();
const from = plan.from ?? end * 0.4, to = plan.to ?? end * 0.8;
for (let i = 0; i < times.length; i++) {
    const u = Math.min(1, Math.max(0, (times[i] - from) / Math.max(1e-6, to - from)));
    const e = u * u * (3 - 2 * u);
    if (e <= 0) continue;
    const q = new Quaternion().fromArray(v, i * 4).multiply(new Quaternion().slerp(delta, e)).normalize();
    v.set(q.toArray(), i * 4);
}
const own = doc.createAccessor().setType('VEC4').setArray(v).setBuffer(root.listBuffers()[0]);
const old = ch.getSampler().getOutput();
ch.getSampler().setOutput(own);
if (!old.listParents().some((x) => x.propertyType !== 'Root')) old.dispose();
console.log(`  ${anim.getName()}: prop ${now.toArray().map((x) => x.toFixed(2))} → ${want.toArray().map((x) => x.toFixed(2))} (${((now.angleTo(want) * 180) / Math.PI).toFixed(0)}°) over ${from.toFixed(2)}–${to.toFixed(2)} s`);
await io.write(outFile, doc);
