// Writes assets/data/modelGeometry.json: what the sim knows about the units' models — height,
// width, where a shot leaves them, where men stand on them (src/game/simGeometry.ts).
//
//   npm run models:measure                      after changing a model or assets/data/models
//   node scripts/measure-models.mjs --check     exit 1 if the file is stale (check:content does it too)
//
// Measured by the game's own code (unitModels.ts), so it is what the game would measure.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from './glb-sample.mjs';

const FILE = 'assets/data/modelGeometry.json';

/** the GLB for three's loader in node: unpacked, and without its pictures (no browser to decode them) */
async function plainGlb(file) {
    const { io, doc } = await load(file);
    for (const texture of doc.getRoot().listTextures()) texture.dispose();
    for (const e of doc.getRoot().listExtensionsUsed()) {
        if (/draco|webp|basisu|avif/i.test(e.extensionName)) e.dispose();
    }
    return withBoundsOf(readFileSync(file), Buffer.from(await io.writeBinary(doc)));
}

const jsonOf = (glb) => JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));

/**
 * `glb` with the bounds `original` names for its meshes: three takes a mesh's box from there, not
 * from its vertices, and packing moved those a little (writing the file anew measures them again).
 */
function withBoundsOf(original, glb) {
    const from = jsonOf(original), to = jsonOf(glb);
    if (from.meshes.length !== to.meshes.length) throw new Error('meshes got lost while unpacking');
    from.meshes.forEach((mesh, m) =>
        mesh.primitives.forEach((primitive, p) => {
            const { min, max } = from.accessors[primitive.attributes.POSITION];
            Object.assign(to.accessors[to.meshes[m].primitives[p].attributes.POSITION], { min, max });
        }),
    );
    const text = Buffer.from(JSON.stringify(to));
    const json = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, ' ')]);
    const rest = glb.subarray(20 + glb.readUInt32LE(12));
    const head = Buffer.alloc(20);
    glb.copy(head, 0, 0, 20);
    head.writeUInt32LE(20 + json.length + rest.length, 8);
    head.writeUInt32LE(json.length, 12);
    const out = Buffer.concat([head, json, rest]);
    return out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
}

/** `server`: a Vite server whose ssrLoadModule can load the game's modules */
export async function measureModels(server) {
    // the walls' stone asks for its pictures: they never arrive, which doesn't change its shape
    globalThis.document.createElementNS ??= () => ({ addEventListener() {}, removeEventListener() {}, style: {} });
    const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
    const units = await server.ssrLoadModule('/src/game/units.ts');
    const models = await server.ssrLoadModule('/src/game/unitModels.ts');
    const { BASE_PACK } = await server.ssrLoadModule('/src/game/content/basePack.ts');
    const heights = units.proceduralHeightsOf(units.BASE_TYPES);
    const out = {};
    for (const id of [...new Set([...Object.keys(heights), ...Object.keys(BASE_PACK.models)])].sort()) {
        const file = BASE_PACK.models[id] && join('assets', BASE_PACK.models[id].file);
        if (!file || !existsSync(file)) {
            // drawn procedurally
            if (id in heights) out[id] = { sizedTo: heights[id], height: Math.max(heights[id], 0.05) };
            continue;
        }
        const gltf = await new GLTFLoader().parseAsync(await plainGlb(file), '');
        out[id] = models.measureModelFile(id, gltf.scene, gltf.animations, heights[id]);
    }
    return out;
}

/** ids whose numbers in the file are not (nearly) the measured ones */
export function staleModels(measured) {
    let saved = {};
    try {
        saved = JSON.parse(readFileSync(FILE, 'utf8'));
    } catch { /* none yet */ }
    const same = (a, b) => {
        if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-6;
        if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return a === b;
        const keys = Object.keys(a);
        return keys.length === Object.keys(b).length && keys.every((k) => same(a[k], b[k]));
    };
    // (through JSON: an undefined field is no field)
    const now = JSON.parse(JSON.stringify(measured));
    return [...new Set([...Object.keys(now), ...Object.keys(saved)])].filter((id) => !same(now[id], saved[id]));
}

export function writeModels(measured) {
    const lines = Object.entries(measured).map(([id, g]) => `    ${JSON.stringify(id)}: ${JSON.stringify(g)}`);
    writeFileSync(FILE, `{\n${lines.join(',\n')}\n}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const { gameServer } = await import('./game-in-node.mjs');
    const server = await gameServer();
    let code = 0;
    try {
        const measured = await measureModels(server);
        const stale = staleModels(measured);
        if (stale.length === 0) console.log(`${FILE} is current (${Object.keys(measured).length} models)`);
        else if (process.argv.includes('--check')) {
            console.error(`${FILE} is stale: ${stale.join(', ')} — run: npm run models:measure`);
            code = 1;
        } else {
            writeModels(measured);
            console.log(`${FILE} written, changed: ${stale.join(', ')}`);
        }
    } finally {
        await server.close();
    }
    process.exit(code);
}
