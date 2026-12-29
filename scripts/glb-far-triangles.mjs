// Writes assets/models/units/far-triangles.bin: for every heavy model, lighter triangle lists over
// the SAME vertices, drawn when a unit is small on the screen (src/game/farTriangles.ts).
//   node scripts/glb-far-triangles.mjs            # after changing, adding or recompressing a model
// The .glb files are not touched. A list belongs to one exact triangle order: a model that changed
// and is missing here is simply drawn in full.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { MeshoptSimplifier as simplifier } from 'three/examples/jsm/libs/meshopt_simplifier.module.js';
import { load } from './glb-sample.mjs';

const DIR = 'assets/models/units';
const MIN_TRIANGLES = 500;
const SHARES = [0.35, 0.12];
/** a level must drop at least this share of the one before */
const WORTH = 0.8;
const NORMAL_WEIGHT = 0.35, UV_WEIGHT = 0.6, JOINT_WEIGHT = 1;

await simplifier.ready;

function invert(m) {
    // a rigid-with-scale 4×4 (column major): only the origin of its inverse is needed
    const [a, b, c, , d, e, f, , g, h, i, , x, y, z] = m;
    const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
    const inv = [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det, (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det, (d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det];
    return [-(inv[0] * x + inv[3] * y + inv[6] * z), -(inv[1] * x + inv[4] * y + inv[7] * z), -(inv[2] * x + inv[5] * y + inv[8] * z)];
}

/** normal, uv and where the vertex's bones sit: what must not drift when corners are merged */
function attributes(primitive, skin, extent) {
    const get = (name) => primitive.getAttribute(name);
    const count = get('POSITION').getCount(), out = new Float32Array(count * 8);
    const binds = skin?.getInverseBindMatrices();
    const joints = skin ? skin.listJoints().map((_, j) => invert(binds.getElement(j, []))) : [];
    for (let v = 0; v < count; v++) {
        out.set(get('NORMAL')?.getElement(v, []) ?? [0, 1, 0], v * 8);
        out.set((get('TEXCOORD_0')?.getElement(v, []) ?? [0, 0]).slice(0, 2), v * 8 + 3);
        if (!skin) continue;
        const ids = get('JOINTS_0').getElement(v, []), weights = get('WEIGHTS_0').getElement(v, []);
        for (let k = 0; k < 4; k++) for (let axis = 0; axis < 3; axis++) out[v * 8 + 5 + axis] += (weights[k] * joints[ids[k]][axis]) / extent;
    }
    return out;
}

function hash(index) {
    let h = 0x811c9dc5;
    for (const i of index) h = Math.imul(h ^ i, 0x01000193) >>> 0;
    return h;
}

const bytes = [];
const u32 = (n) => bytes.push(n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24);
const varint = (n) => { while (n > 127) { bytes.push((n & 127) | 128); n >>>= 7; } bytes.push(n); };
const f32 = (x) => bytes.push(...new Uint8Array(new Float32Array([x]).buffer));

// the models the game's data names, not the spare ones beside them
const DATA = 'assets/data/models';
const used = new Set(readdirSync(DATA).map((f) => readFileSync(`${DATA}/${f}`, 'utf8').match(/"file"\s*:\s*"models\/units\/([^"]+)"/)?.[1]));
used.delete(undefined);

for (const file of [...used].sort()) {
    const { doc } = await load(`${DIR}/${file}`);
    const primitives = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives());
    if (primitives.length !== 1) continue;
    const [primitive] = primitives;
    const index = Uint32Array.from(primitive.getIndices().getArray());
    if (index.length / 3 < MIN_TRIANGLES) continue;
    const positions = Float32Array.from(primitive.getAttribute('POSITION').getArray());
    const extent = simplifier.getScale(positions, 3);
    const extra = attributes(primitive, doc.getRoot().listSkins()[0], extent);
    const weights = [...Array(3).fill(NORMAL_WEIGHT), ...Array(2).fill(UV_WEIGHT), ...Array(3).fill(JOINT_WEIGHT)];
    const levels = [];
    let last = index.length;
    for (const share of SHARES) {
        const target = Math.floor((index.length * share) / 3) * 3;
        const [lighter, error] = simplifier.simplifyWithAttributes(index, positions, 3, extra, 8, weights, null, target, 1, ['Prune', 'Permissive']);
        if (lighter.length > last * WORTH) continue;
        last = lighter.length;
        levels.push({ lighter, error });
    }
    if (!levels.length) continue;
    u32(hash(index)); varint(positions.length / 3); varint(levels.length);
    for (const { lighter, error } of levels) {
        f32(error); varint(lighter.length);
        let before = 0;
        for (const i of lighter) { const step = i - before; varint(step >= 0 ? step * 2 : -step * 2 - 1); before = i; }
    }
    console.log(file.padEnd(24), String(index.length / 3).padStart(5), '->', levels.map((l) => `${l.lighter.length / 3} (${(l.error * 100).toFixed(1)}%)`).join(', '));
}
const small = deflateRawSync(Uint8Array.from(bytes), { level: 9 });
writeFileSync(`${DIR}/far-triangles.bin`, small);
console.log(`${(small.length / 1024).toFixed(0)} KB`);
