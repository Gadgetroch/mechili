import { attachWindSway } from './wind';
/**
 * Higher-detail Tripo vegetation for the board's bushes (high + ultra) + the forest's trees,
 * solid (see forestTrees) or crossed pictures (see forestCards) by quality; both are "billboards" here.
 */

import {
    Box3,
    BufferGeometry,
    Color,
    Group,
    InstancedMesh,
    Matrix4,
    Mesh,
    MeshStandardMaterial,
    Object3D,
    Vector3,
    type Object3D as Obj3D,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { getGltfLoader } from '../engine/gltfLoader';
import { applyTextureBudget, modelTextureBudget } from './textureBudget';
import { prefs, type SceneryQuality } from './prefs';
import { TRANSITION_TAU, type Season } from './weather';
import { forestLightUniform, forestSnowUniform, forestReach, FOREST_HEIGHTS, loadForestSheet, makeForestTree, setForestSeason, updateForestSeason, WIDEST, type ForestTree } from './forestTrees';
import { forestCard, loadForestCard, setCardsBesideSolid, setCardSeason, updateCardSeason, SUMMER_LIGHT_GLSL } from './forestCards';
import { assetUrl, onAssetOverlaySwitch } from './assets';
import { summerDryUniform } from './map';

export type VegetationKind = 'oak' | 'pine' | 'bushRound' | 'bushTall';

export interface VegetationAsset {
    geometry: BufferGeometry;
    material: MeshStandardMaterial;
    /** local height after normalize (world units at scale 1) */
    height: number;
}

/** The forest is drawn bigger than the board's trees, so the belt reads full from above. */
export const BILLBOARD_SCALE = 1.55;

/** Sink the forest's trees into the ground a bit (they stand a little above their base). */
export const BILLBOARD_Y_SINK = 1.85;

/** Soft ground-blob radius for a billboard (canopy footprint, not height). */
export function billboardShadowRadius(kind: VegetationKind, scale: number): number {
    const h = SPECS[kind]!.height;
    const canopy = kind === 'oak' || kind === 'pine' ? 0.28 : 0.5;
    return Math.max(0.7, h * scale * canopy);
}

/**
 * Tripo GLBs are MeshStandard + scene sun/hemi/env — they read much hotter
 * (white-green canopy belt) than the unlit forest. Dial this down so the
 * near/far seam matches. Try 0.65–0.85.
 */
export const TRIPO_FOLIAGE_GAIN = 0.5;

const SPECS: Record<
    VegetationKind,
    {
        /** detailed model: bushes only, the board's (no oak or pine stands there) */
        url?: string;
        /** target local height in world units */
        height: number;
    }
> = {
    oak: {
        height: FOREST_HEIGHTS.oak,
    },
    pine: {
        height: FOREST_HEIGHTS.pine,
    },
    bushRound: {
        get url() {
            return assetUrl('models/scenery/bush-round.glb');
        },
        height: FOREST_HEIGHTS.bushRound,
    },
    bushTall: {
        get url() {
            return assetUrl('models/scenery/bush-tall.glb');
        },
        height: FOREST_HEIGHTS.bushTall,
    },
};

const loader = getGltfLoader();
const cache = new Map<VegetationKind, VegetationAsset>();
const solidTrees = new Map<VegetationKind, ForestTree>();
let loadPromise: Promise<void> | null = null;
/** file URL each kind's mesh was last loaded from */
const meshFrom = new Map<VegetationKind, string>();

/** Live leaf tint (lerped) vs target set by {@link setVegetationSeason}. */
const seasonTintCurrent = new Vector3(0.86, 1.12, 0.82); // spring
const seasonTintTarget = new Vector3(0.86, 1.12, 0.82);

/** Materials that receive the shared weather snow-line uniform. */
const snowMaterials: { userData: { snowCoverUniform?: { value: number } } }[] = [];

/**
 * Drive vegetation snow from the same cover value as the ground shaders.
 * Per-tree factor uses instance world Y against the descending snow line.
 */
export function setVegetationSnowCover(v: number): void {
    forestSnowUniform.value = v;
    for (const m of snowMaterials) {
        if (m.userData.snowCoverUniform) m.userData.snowCoverUniform.value = v;
    }
}

/**
 * Mix toward snow when the tree's base sits under the advancing snow line
 * (same math as meadow/board).
 */
export function attachVegetationSnow(
    material: MeshStandardMaterial,
    opts: { strength?: number } = {},
): void {
    if (material.userData.vegSnowAttached) return;
    material.userData.vegSnowAttached = true;
    snowMaterials.push(material);

    const strength = opts.strength ?? 0.9;
    const prevCompile = material.onBeforeCompile;

    material.onBeforeCompile = (shader, renderer) => {
        prevCompile?.call(material, shader, renderer);
        const cover = material.userData.snowCoverUniform ?? { value: 0 };
        material.userData.snowCoverUniform = cover;
        shader.uniforms.uSnowCover = cover;

        const inject =
            `
#ifdef USE_INSTANCING
  vec3 treeBase = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
#else
  vec3 treeBase = vec3(0.0);
#endif
  float alpineSnow = smoothstep(170.0, 235.0, treeBase.y);
  float snowLine = mix(220.0, -15.0, uSnowCover);
  float weatherSnow = smoothstep(snowLine - 40.0, snowLine + 15.0, treeBase.y);
  float snowF = max(alpineSnow, weatherSnow);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.95, 0.98), snowF * ${strength.toFixed(3)});
`;
        shader.fragmentShader =
            'uniform float uSnowCover;\n' +
            shader.fragmentShader.replace(
                '#include <color_fragment>',
                `#include <color_fragment>\n${inject}`,
            );
    };
    material.needsUpdate = true;
}

/**
 * True when the forest is the billboard forest (addHqVegetation): the same path on every tier
 * that has decoration — the tier only sets the counts and
 * whether the bushes on the board are detailed models (see sceneryBoardBushes3d).
 */
export function sceneryHqVegetation(quality: SceneryQuality): boolean {
    return quality === 'ultra' || quality === 'high' || quality === 'medium';
}

/** How a level draws the forest near the board: solid trees, or else crossed pictures as everywhere beyond. */
export function solidForest(quality: SceneryQuality = prefs().scenery): boolean {
    return quality === 'ultra' || quality === 'high';
}

/** low has pines only, from smaller pictures: little to load and to keep */
export function pinesOnly(quality: SceneryQuality = prefs().scenery): boolean {
    return quality === 'low';
}

/** the bushes on the board itself: detailed models on ultra and high, the forest's on medium */
export function sceneryBoardBushes3d(quality: SceneryQuality): boolean {
    return quality === 'ultra' || quality === 'high';
}

/** multiply tint per season — 1,1,1 (summer) leaves the baked leaf/bush colors untouched.
 *  Winter keeps an autumn-dormant cast (not green) so First frost → Winter doesn't re-leaf. */
const SEASON_LEAF_TINT: Record<Season, readonly [number, number, number]> = {
    spring: [0.86, 1.12, 0.82],
    summer: [1, 1, 1],
    autumn: [1.35, 0.78, 0.34],
    winter: [1.18, 0.72, 0.4],
};

/** Materials that receive the shared season leaf-tint uniform (oak/bush — pines stay green). */
const seasonMaterials: { userData: { seasonTintUniform?: { value: Vector3 } } }[] = [];

function tintForSeason(season: Season): readonly [number, number, number] {
    return SEASON_LEAF_TINT[season];
}

/**
 * Begin a foliage season transition (tint and forest colours).
 * Call {@link updateVegetationSeason} each frame to ease.
 */
export function setVegetationSeason(season: Season): void {
    const [r, g, b] = tintForSeason(season);
    seasonTintTarget.set(r, g, b);
    setForestSeason(season, false);
    setCardSeason(season, false);
}

/** Instant foliage look (scenery rebuild / hydrate) — no crossfade. */
export function snapVegetationSeason(season: Season): void {
    const [r, g, b] = tintForSeason(season);
    seasonTintTarget.set(r, g, b);
    seasonTintCurrent.copy(seasonTintTarget);
    setForestSeason(season, true);
    setCardSeason(season, true);
}

/**
 * Ease leaf tint + forest colours toward the pending season.
 * Uses the same tau as atmosphere so sky and foliage land together.
 */
export function updateVegetationSeason(dtSeconds: number): void {
    const k = Math.min(1, dtSeconds / TRANSITION_TAU);
    seasonTintCurrent.lerp(seasonTintTarget, k);
    updateForestSeason(dtSeconds);
    updateCardSeason(dtSeconds);
}

/**
 * The forest is unlit (its sun is worked out per vertex), so on its own it keeps one colour all
 * day. This carries the scene's light onto it instead: the sun's and the sky's colour, as a
 * ratio to clear midday — (1, 1, 1) at noon, warmer at golden hour, bluer at night.
 */
const DAY_LIGHT = new Color(0xfff2c8).multiplyScalar(2.05).add(new Color(0xe8f6cc));
const _light = new Color();
const _sky = new Color();
const DAY_SKY = new Color(0xe8f6cc);

/**
 * Per frame: the scene's light relative to clear midday (see forestLightUniform), used gently —
 * a third of its colour (warmer at golden hour, bluer at night) and its brightness only where the
 * sun is really low: in daylight the trees never drop below ~90% (the lit ground reads bright in
 * a golden sun, which a plain ratio would have darkened them for), at dusk and night they dim.
 */
export function updateBillboardLight(sun: { color: Color; intensity: number }, hemi: { color: Color; intensity: number } | null): void {
    _light.copy(sun.color).multiplyScalar(sun.intensity);
    _light.add(hemi ? _sky.copy(hemi.color).multiplyScalar(hemi.intensity) : DAY_SKY);
    const r = _light.r / DAY_LIGHT.r;
    const g = _light.g / DAY_LIGHT.g;
    const b = _light.b / DAY_LIGHT.b;
    const lum = Math.max(1e-3, 0.299 * r + 0.587 * g + 0.114 * b);
    // how dark it may get: ~90% while the sun is up (intensity ≥ ~1.7), down to 30% at night
    const t = Math.min(1, Math.max(0, (sun.intensity - 0.8) / 0.9));
    void t;
    // (no dimming for now: the ratio to the noon preset ran under 1 in most seasons and weathers
    // and darkened the forest; only the light's colour is carried over)
    const bright = 1;
    // a third of the light's hue
    const hue = (c: number) => 1 + (c / lum - 1) * 0.35;
    forestLightUniform.value.set(bright * hue(r), bright * hue(g), bright * hue(b));
}

/**
 * Multiplies diffuse color by the shared `uSeasonLeaf` uniform — a live
 * season retint that survives instance-baked colors without a scenery rebuild.
 */
export function attachSeasonTint(material: MeshStandardMaterial): void {
    if (material.userData.seasonTintAttached) return;
    material.userData.seasonTintAttached = true;
    seasonMaterials.push(material);
    const prevCompile = material.onBeforeCompile;

    material.onBeforeCompile = (shader, renderer) => {
        prevCompile?.call(material, shader, renderer);
        // Shared live vector — updateVegetationSeason lerps it in place.
        const tint = material.userData.seasonTintUniform ?? { value: seasonTintCurrent };
        material.userData.seasonTintUniform = tint;
        tint.value = seasonTintCurrent;
        shader.uniforms.uSeasonLeaf = tint;
        shader.uniforms.uDryGrass = summerDryUniform;
        shader.fragmentShader =
            'uniform vec3 uSeasonLeaf;\nuniform float uDryGrass;\n' +
            shader.fragmentShader.replace(
                '#include <color_fragment>',
                `#include <color_fragment>\n  diffuseColor.rgb *= uSeasonLeaf;\n${SUMMER_LIGHT_GLSL}\n`,
            );
    };
    material.needsUpdate = true;
}

function normalize(scene: Obj3D, targetHeight: number): Group {
    const holder = new Group();
    holder.add(scene);
    let box = new Box3().setFromObject(holder);
    const size = box.getSize(new Vector3());
    const s = size.y > 0 ? targetHeight / size.y : 1;
    scene.scale.multiplyScalar(s);
    box = new Box3().setFromObject(holder);
    const center = box.getCenter(new Vector3());
    scene.position.x -= center.x;
    scene.position.z -= center.z;
    scene.position.y -= box.min.y;
    return holder;
}

function bake(root: Group): VegetationAsset {
    root.updateMatrixWorld(true);
    const rootInv = new Matrix4().copy(root.matrixWorld).invert();
    const scratch = new Matrix4();
    const geos: BufferGeometry[] = [];
    let material: MeshStandardMaterial | null = null;

    root.traverse((o) => {
        const mesh = o as Mesh;
        if (!mesh.isMesh || !mesh.geometry) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        const mat = mats[0];
        if (!(mat instanceof MeshStandardMaterial)) return;
        if (!material) material = mat.clone();
        const geo = mesh.geometry.clone();
        scratch.multiplyMatrices(rootInv, mesh.matrixWorld);
        geo.applyMatrix4(scratch);
        geos.push(geo);
    });

    const merged = geos.length === 1 ? geos[0]! : mergeGeometries(geos, false);
    for (const g of geos) {
        if (g !== merged) g.dispose();
    }
    const matOut = material ?? new MeshStandardMaterial({ color: 0x4a7a3a, roughness: 0.9 });
    if (!merged) {
        return {
            geometry: new BufferGeometry(),
            material: matOut,
            height: 1,
        };
    }
    merged.computeBoundingSphere();
    // Unlit billboards can't get this hot — pull GLB foliage down toward the cards.
    matOut.color.multiplyScalar(TRIPO_FOLIAGE_GAIN);
    matOut.envMapIntensity = 0.35;
    if (typeof matOut.roughness === 'number') {
        matOut.roughness = Math.min(1, Math.max(0.82, matOut.roughness));
    } else {
        matOut.roughness = 0.88;
    }
    if (typeof matOut.metalness === 'number') matOut.metalness = Math.min(matOut.metalness, 0.08);
    attachVegetationSnow(matOut, { strength: 0.88 });
    const box = new Box3().setFromObject(root);
    return { geometry: merged, material: matOut, height: box.max.y - box.min.y };
}

const MESH_KINDS: readonly VegetationKind[] = ['bushRound', 'bushTall'];

/** Load the detailed bush meshes (ultra, high). */
export async function loadSceneryVegetation(): Promise<void> {
    if (cache.size === MESH_KINDS.length) return;
    if (loadPromise) return loadPromise;
    loadPromise = (async () => {
        const budget = modelTextureBudget();
        await Promise.all(
            MESH_KINDS.map(async (id) => {
                if (cache.has(id)) return;
                const spec = SPECS[id]!;
                try {
                    meshFrom.set(id, spec.url!);
                    const gltf = await loader.loadAsync(spec.url!);
                    if (budget) applyTextureBudget(gltf.scene, budget);
                    const root = normalize(gltf.scene, spec.height);
                    const asset = bake(root);
                    attachSeasonTint(asset.material);
                    attachWindSway(asset.material, asset.height);
                    cache.set(id, asset);
                    console.info(`[sceneryVegetation] loaded '${id}'`);
                } catch (e) {
                    console.error(`[sceneryVegetation] '${id}' failed`, e);
                }
            }),
        );
    })();
    return loadPromise;
}

/** Load what this level's forest is made of, and only that (once). */
export async function loadSceneryBillboards(): Promise<void> {
    if (pinesOnly()) return loadForestCard('pine', SPECS.pine.height, true);
    const kinds = Object.keys(SPECS) as VegetationKind[];
    const solid = solidForest();
    const [sheet] = await Promise.all([
        solid ? loadForestSheet() : null,
        ...kinds.map((kind) => loadForestCard(kind, SPECS[kind]!.height)),
    ]);
    if (!sheet) return;
    for (const kind of kinds) {
        if (!solidTrees.has(kind)) solidTrees.set(kind, makeForestTree(kind, SPECS[kind]!.height, sheet));
    }
}

/** the biggest scale at which a forest tree of this kind reaches no further than `room` */
export function widestForestScale(kind: VegetationKind, room: number): number {
    return room / forestReach(kind, SPECS[kind]!.height);
}

/** Build an InstancedMesh for a vegetation kind (empty until matrices filled). */
export function createVegetationInstances(kind: VegetationKind, capacity: number): InstancedMesh | null {
    const asset = cache.get(kind);
    if (!asset || capacity < 1) return null;
    const mesh = new InstancedMesh(asset.geometry, asset.material, capacity);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.count = 0;
    return mesh;
}

/** `far`: the crossed pictures on every level */
export function createBillboardInstances(kind: VegetationKind, capacity: number, far = false): InstancedMesh | null {
    setCardsBesideSolid(solidForest());
    // (an oak set by hand on a map stands as a pine there, a bush is left out)
    const asset = pinesOnly()
        ? (kind === 'pine' || kind === 'oak' ? forestCard('pine', true) : undefined)
        : solidForest() && !far ? solidTrees.get(kind) : forestCard(kind);
    if (!asset || capacity < 1) return null;
    const mesh = new InstancedMesh(asset.geometry, asset.material, capacity);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.count = 0;
    mesh.frustumCulled = true;
    // the ambient shade is in their vertices already: no screen-space one on top (postFx)
    mesh.userData.gtaoSkip = true;
    return mesh;
}

/** Place one instance; returns false if pool is full. */
export function placeVegetationInstance(
    mesh: InstancedMesh,
    x: number,
    y: number,
    z: number,
    scale: number,
    yaw: number,
    dummy: Object3D = new Object3D(),
): boolean {
    if (mesh.count >= mesh.instanceMatrix.count) return false;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.setScalar(scale);
    dummy.updateMatrix();
    mesh.setMatrixAt(mesh.count++, dummy.matrix);
    return true;
}

function hash01(x: number, z: number, k: number): number {
    const v = Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453;
    return v - Math.floor(v);
}

/** the brightness range of the forest's trees (1 = the plain colour), spread as a bell curve */
export const TREE_BRIGHT_MIN = 1.0;
export const TREE_BRIGHT_MAX = 2;

const _tint = new Color();

/**
 * Place one forest tree with its own look: taller or shorter (±20%) and slimmer or broader
 * (±10%) than the plain shape, mirrored half the time, and a brightness between TREE_BRIGHT_MIN and
 * TREE_BRIGHT_MAX (a bell curve: most near the middle) with a slight lean to yellow- or blue-green. All from the tree's
 * position, so it is the same every time.
 */
export function placeBillboardInstance(
    mesh: InstancedMesh,
    x: number,
    y: number,
    z: number,
    scale: number,
    yaw: number,
    dummy: Object3D = new Object3D(),
): boolean {
    if (mesh.count >= mesh.instanceMatrix.count) return false;
    const tall = 0.8 + 0.4 * hash01(x, z, 1);
    const wide = 0.9 + (WIDEST - 0.9) * hash01(x, z, 2);
    const mirror = hash01(x, z, 3) < 0.5 ? -1 : 1;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(scale * wide * mirror, scale * tall, scale * wide);
    dummy.updateMatrix();
    const i = mesh.count++;
    mesh.setMatrixAt(i, dummy.matrix);
    // a bell curve between the two: most trees near the middle, few at either end (the mean of
    // three even rolls)
    const bell = (hash01(x, z, 4) + hash01(x, z, 6) + hash01(x, z, 7)) / 3;
    const bright = TREE_BRIGHT_MIN + (TREE_BRIGHT_MAX - TREE_BRIGHT_MIN) * bell;
    const lean = (hash01(x, z, 5) - 0.5) * 0.1;
    _tint.setRGB(bright * (1 + lean), bright, bright * (1 - lean));
    mesh.setColorAt(i, _tint);
    return true;
}

/** Drop a material from the season / snow uniform lists before disposing it. */
function forgetMaterial(material: object): void {
    for (const list of [seasonMaterials, snowMaterials] as object[][]) {
        const i = list.indexOf(material);
        if (i >= 0) list.splice(i, 1);
    }
}

// A level replaced a tree / bush model: reload the kinds that were
// loaded (or tried) from another file. Scenery built afterwards uses the new ones.
onAssetOverlaySwitch('scenery vegetation', async () => {
    await Promise.allSettled([loadPromise]);
    const kinds = Object.keys(SPECS) as VegetationKind[];
    const reloads: Promise<void>[] = [];

    const staleMeshes = kinds.filter((k) => meshFrom.has(k) && meshFrom.get(k) !== SPECS[k]!.url);
    for (const k of staleMeshes) {
        const asset = cache.get(k);
        if (asset) {
            forgetMaterial(asset.material);
            asset.geometry.dispose();
            asset.material.dispose();
        }
        cache.delete(k);
        meshFrom.delete(k);
    }
    if (staleMeshes.length > 0) {
        loadPromise = null;
        reloads.push(loadSceneryVegetation());
    }

    await Promise.all(reloads);
});
