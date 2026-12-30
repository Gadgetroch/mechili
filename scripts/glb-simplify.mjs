// Fewer triangles for a static model with its texture seams kept: only existing vertices are
// used, so the colour and normal maps stay valid (Blender's Decimate, scripts/decimate_glb.py,
// collapses across the seams and smears the texture on flat ground).
//   node scripts/glb-simplify.mjs in.glb out.glb 25000
// Compress afterwards (scripts/compress-glb-draco.sh), then scripts/glb-far-triangles.mjs.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import { MeshoptSimplifier as simplifier } from 'three/examples/jsm/libs/meshopt_simplifier.module.js';

const [, , input, output, triangles] = process.argv;
const NORMAL_WEIGHT = 0.35, UV_WEIGHT = 2;
await simplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
const doc = await io.read(input);
const primitives = doc.getRoot().listMeshes().flatMap((mesh) => mesh.listPrimitives());
if (primitives.length !== 1) throw new Error('one mesh with one material expected');
const [primitive] = primitives;
const positions = Float32Array.from(primitive.getAttribute('POSITION').getArray());
const normals = primitive.getAttribute('NORMAL').getArray(), uvs = primitive.getAttribute('TEXCOORD_0').getArray();
const count = positions.length / 3, extra = new Float32Array(count * 5);
for (let v = 0; v < count; v++) extra.set([...normals.slice(v * 3, v * 3 + 3), ...uvs.slice(v * 2, v * 2 + 2)], v * 5);
const weights = [NORMAL_WEIGHT, NORMAL_WEIGHT, NORMAL_WEIGHT, UV_WEIGHT, UV_WEIGHT];
const [index, error] = simplifier.simplifyWithAttributes(Uint32Array.from(primitive.getIndices().getArray()), positions, 3, extra, 5, weights, null, Number(triangles) * 3, 1);

// drop the vertices nothing uses any more
const slot = new Map();
const packed = index.map((v) => { if (!slot.has(v)) slot.set(v, slot.size); return slot.get(v); });
for (const name of primitive.listSemantics()) {
    const attribute = primitive.getAttribute(name), size = attribute.getElementSize(), from = attribute.getArray();
    const to = new from.constructor(slot.size * size);
    for (const [v, at] of slot) for (let c = 0; c < size; c++) to[at * size + c] = from[v * size + c];
    attribute.setArray(to);
}
primitive.getIndices().setArray(slot.size > 65535 ? Uint32Array.from(packed) : Uint16Array.from(packed));
for (const e of doc.getRoot().listExtensionsUsed()) if (e.extensionName === 'KHR_draco_mesh_compression') e.dispose();
await io.write(output, doc);
console.log(`${index.length / 3} triangles, ${slot.size} vertices, strays ${(error * 100).toFixed(2)} % of its size`);
