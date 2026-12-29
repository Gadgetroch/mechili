import { BufferAttribute, Matrix4, Vector2, Vector3, type BufferGeometry, type Camera, type InstancedMesh } from 'three';
import { assetUrl } from './assets';

/**
 * Lighter triangle lists over a model's own vertices, for units that are small on the screen.
 * They come from `scripts/glb-far-triangles.mjs`. Only the drawn pools use them: what the sim and
 * the stuck arrows read (the asset's geometry) stays whole.
 */
interface Level {
    start: number;
    count: number;
    /** how far this level strays from the model, as a share of the model's size */
    error: number;
}

interface FarLists {
    vertices: number;
    levels: { index: Uint16Array; error: number }[];
}

/** a level is taken once it strays by less than this on the screen (pixels) */
const MAX_DRIFT_PIXELS = 1.5;
/** …and in the shadow map (texels) */
const MAX_DRIFT_TEXELS = 1.5;
/** a lighter level is only taken with this much to spare, so a unit at the limit does not flicker between two */
const TAKE_LIGHTER = 0.8;
/** how far a body reaches from its spot, × its size: a death throw, spread wings */
const REACH = 1.5;

const farLists = new Map<number, FarLists>();
let loading: Promise<void> | null = null;

export function loadFarTriangles(): Promise<void> {
    loading ??= fetch(assetUrl('models/units/far-triangles.bin'))
        .then(async (res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const plain = res.body!.pipeThrough(new DecompressionStream('deflate-raw'));
            readLists(new Uint8Array(await new Response(plain).arrayBuffer()));
        })
        .catch((e) => {
            loading = null;
            console.warn('[farTriangles] not loaded: units keep all their triangles', e);
        });
    return loading;
}

function readLists(bytes: Uint8Array): void {
    const view = new DataView(bytes.buffer);
    let at = 0;
    const varint = () => {
        let n = 0, shift = 0, b: number;
        do {
            b = bytes[at++]!;
            n |= (b & 127) << shift;
            shift += 7;
        } while (b & 128);
        return n;
    };
    while (at < bytes.length) {
        const key = view.getUint32(at, true);
        at += 4;
        const vertices = varint();
        const levels = Array.from({ length: varint() }, () => {
            const error = view.getFloat32(at, true);
            at += 4;
            const index = new Uint16Array(varint());
            let last = 0;
            for (let i = 0; i < index.length; i++) {
                const step = varint();
                index[i] = last += step & 1 ? -(step + 1) / 2 : step / 2;
            }
            return { index, error };
        });
        farLists.set(key, { vertices, levels });
    }
}

/** the same as in scripts/glb-far-triangles.mjs: a list only fits the exact triangles it was made from */
function indexKey(index: BufferAttribute): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < index.count; i++) h = Math.imul(h ^ index.getX(i), 0x01000193) >>> 0;
    return h;
}

/** one index buffer per model, whichever pools draw it: the full triangles, then the lighter lists */
interface Pack {
    index: BufferAttribute;
    levels: Level[];
    size: number;
}
const packed = new WeakMap<BufferGeometry, Pack | null>();

function packLevels(source: BufferGeometry): Pack | null {
    const full = source.getIndex();
    const lists = full && farLists.get(indexKey(full));
    if (!lists || lists.vertices !== source.getAttribute('position').count) return null;
    const levels: Level[] = [{ start: 0, count: full.count, error: 0 }];
    let total = full.count;
    for (const { index, error } of lists.levels) {
        levels.push({ start: total, count: index.length, error });
        total += index.length;
    }
    const all = new Uint16Array(total);
    all.set(full.array);
    lists.levels.forEach((l, i) => all.set(l.index, levels[i + 1]!.start));
    if (!source.boundingBox) source.computeBoundingBox();
    const box = source.boundingBox!.getSize(new Vector3());
    return { index: new BufferAttribute(all, 1), levels, size: Math.max(box.x, box.y, box.z) };
}

const _buffer = new Vector2();

/** a pool's own copy of a model's geometry, with the lighter lists behind the full one */
export function poolGeometry(source: BufferGeometry): BufferGeometry {
    let pack = packed.get(source);
    if (pack === undefined) packed.set(source, (pack = packLevels(source)));
    const geometry = source.clone();
    if (pack) {
        geometry.setIndex(pack.index);
        geometry.userData = { pack };
    }
    return geometry;
}

/**
 * Let a pool draw only as many triangles as its nearest unit in view needs, and none while no
 * unit of it is in view. `unit`: normalized root units per geometry unit.
 */
export function drawFarTriangles(mesh: InstancedMesh, unit: number): void {
    const pack = mesh.geometry.userData.pack as Pack | undefined;
    if (!pack) return;
    const { levels } = pack;
    const size = pack.size * unit;
    /** the level each camera drew last */
    const last = new WeakMap<Camera, Level>();
    const pick = (camera: Camera, pixels: number, maxDrift: number) => {
        // pixels one model size covers, for the nearest unit
        const across = nearestSize(mesh, camera, size) * pixels * 0.5 * camera.projectionMatrix.elements[5]!;
        let level = levels[0]!;
        const before = last.get(camera)?.error ?? 0;
        for (const l of levels) if (l.error * across <= (l.error > before ? maxDrift * TAKE_LIGHTER : maxDrift)) level = l;
        if (across > 0) last.set(camera, level);
        mesh.geometry.setDrawRange(level.start, across > 0 ? level.count : 0);
    };
    // (every pass from the same camera takes the same level: their depths must agree)
    mesh.onBeforeRender = (renderer, _scene, camera) => pick(camera, renderer.getDrawingBufferSize(_buffer).y, MAX_DRIFT_PIXELS);
    mesh.onBeforeShadow = (renderer, _object, _camera, shadowCamera) =>
        pick(shadowCamera, renderer.getRenderTarget()?.height ?? 1024, MAX_DRIFT_TEXELS);
}

const _view = new Matrix4();

/** the largest `size` / depth among the pool's units in view (an orthographic view: the size itself); 0 = none in view */
function nearestSize(mesh: InstancedMesh, camera: Camera, size: number): number {
    const v = _view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    const p = camera.projectionMatrix.elements;
    const flat = p[15] === 1;
    const wide = 1 + p[0]!, high = 1 + p[5]!;
    const at = mesh.instanceMatrix.array;
    let nearest = 0;
    for (let o = 0, end = mesh.count * 16; o < end; o += 16) {
        const own = size * Math.hypot(at[o]!, at[o + 1]!, at[o + 2]!);
        if (own === 0) continue; // a hidden slot
        const x = at[o + 12]!, y = at[o + 13]!, z = at[o + 14]!;
        const w = v[3]! * x + v[7]! * y + v[11]! * z + v[15]!;
        const reach = own * REACH;
        if (!flat && w < -reach) continue;
        const slackX = flat ? reach * p[0]! : reach * wide, slackY = flat ? reach * p[5]! : reach * high;
        if (Math.abs(v[0]! * x + v[4]! * y + v[8]! * z + v[12]!) > w + slackX) continue;
        if (Math.abs(v[1]! * x + v[5]! * y + v[9]! * z + v[13]!) > w + slackY) continue;
        nearest = Math.max(nearest, own / (flat ? 1 : Math.max(w - own, 1)));
    }
    return nearest;
}
