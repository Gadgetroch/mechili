/**
 * The forest's trees and bushes as two crossed pictures: far cheaper than the solid ones
 * (see forestTrees): all of it on medium, the far part on high and ultra. Unlit, with one picture per season and one under snow.
 */
import { DoubleSide, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, TextureLoader, Vector3, type BufferGeometry, type Texture } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { assetUrl, onAssetOverlaySwitch } from './assets';
import { forestLightUniform, forestSnowUniform, type ForestKind, type ForestTree } from './forestTrees';
import { summerDryUniform } from './map';
import { TRANSITION_TAU, type Season } from './weather';
import { attachWindSway } from './wind';

/**
 * Summer light on the trees: as the meadow dries and brightens in summer (the shared
 * summerDryUniform), the foliage lightens and warms with it — ~30% brighter and a little
 * yellower at full summer — so a sunlit summer lawn no longer sits under a dark spring forest.
 */
export const SUMMER_LIGHT_GLSL = '  diffuseColor.rgb *= mix(vec3(1.0), vec3(2.2, 2.1, 1.6), uDryGrass * 1.39);'; // TEST: max

interface Pictures {
    spring: string;
    summer: string;
    autumn: string;
    snow: string;
}

// (paths spelled out: the asset manifest only finds literal assetUrl paths)
const PICTURES: Record<ForestKind, () => Pictures> = {
    oak: () => ({
        spring: assetUrl('textures/scenery/billboard-oak-spring.png'),
        summer: assetUrl('textures/scenery/billboard-oak.png'),
        autumn: assetUrl('textures/scenery/billboard-oak-autumn.png'),
        snow: assetUrl('textures/scenery/billboard-oak-snow.png'),
    }),
    pine: () => ({
        spring: assetUrl('textures/scenery/billboard-pine-spring.png'),
        summer: assetUrl('textures/scenery/billboard-pine.png'),
        autumn: assetUrl('textures/scenery/billboard-pine-autumn.png'),
        snow: assetUrl('textures/scenery/billboard-pine-snow.png'),
    }),
    bushRound: () => ({
        spring: assetUrl('textures/scenery/billboard-bush-round-spring.png'),
        summer: assetUrl('textures/scenery/billboard-bush-round.png'),
        autumn: assetUrl('textures/scenery/billboard-bush-round-autumn.png'),
        snow: assetUrl('textures/scenery/billboard-bush-round-snow.png'),
    }),
    bushTall: () => ({
        spring: assetUrl('textures/scenery/billboard-bush-tall-spring.png'),
        summer: assetUrl('textures/scenery/billboard-bush-tall.png'),
        autumn: assetUrl('textures/scenery/billboard-bush-tall-autumn.png'),
        snow: assetUrl('textures/scenery/billboard-bush-tall-snow.png'),
    }),
};

/**
 * The pictures are kept darker than the solid trees (LIMITS in scripts/bake_tree_billboard.py).
 * Where both stand side by side they get the solid ones' brightness: spring, summer, autumn, snow,
 * measured in the game against the solid tree. Measure again after a new bake.
 */
const BESIDE_SOLID: Record<ForestKind, readonly [number, number, number, number]> = {
    oak: [1.85, 2.05, 3.85, 1],
    pine: [1.95, 1.47, 1.64, 1.4],
    bushRound: [1, 1, 1.5, 0.87],
    bushTall: [1, 1.12, 2.1, 1.1],
};
let besideSolid = false;

interface Card {
    kind: ForestKind;
    small: boolean;
    tree: ForestTree;
    maps: Record<Season, Texture>;
    snow: Texture;
    /** the picture being faded to */
    mapB: { value: Texture };
    /** brightness of the picture shown, the one being faded to and the snow's */
    gain: { value: Vector3 };
    /** file URLs the pictures were loaded from */
    from: string;
    height: number;
}

/** the pine at half the size: all the forest low has (halved from the others, 2 × 2 pixels to one) */
const SMALL_PINE = (): Pictures => ({
    spring: assetUrl('textures/scenery/billboard-pine-spring-small.png'),
    summer: assetUrl('textures/scenery/billboard-pine-small.png'),
    autumn: assetUrl('textures/scenery/billboard-pine-autumn-small.png'),
    snow: assetUrl('textures/scenery/billboard-pine-snow-small.png'),
});
const picturesOf = (kind: ForestKind, small: boolean): Pictures => (small && kind === 'pine' ? SMALL_PINE() : PICTURES[kind]());

const cards = new Map<string, Card>();
const cardId = (kind: ForestKind, small: boolean) => (small ? `${kind}-small` : kind);

let shownSeason: Season = 'spring';
let nextSeason: Season = 'spring';
const seasonFade = { value: 0 };

function bindSeason(card: Card): void {
    card.tree.material.map = card.maps[shownSeason];
    card.mapB.value = card.maps[nextSeason];
    const [spring, summer, autumn, snow] = besideSolid ? BESIDE_SOLID[card.kind] : [1, 1, 1, 1];
    const of: Record<Season, number> = { spring, summer, autumn, winter: autumn };
    card.gain.value.set(of[shownSeason], of[nextSeason], snow);
}

/** do solid trees stand beside the pictures on this level? */
export function setCardsBesideSolid(on: boolean): void {
    if (on === besideSolid) return;
    besideSolid = on;
    cards.forEach(bindSeason);
}

export function setCardSeason(season: Season, immediate: boolean): void {
    if (!immediate && season === nextSeason) return;
    // mid-fade: go on from the picture that shows the most
    if (seasonFade.value > 0.5) shownSeason = nextSeason;
    nextSeason = season;
    if (immediate) shownSeason = season;
    seasonFade.value = 0;
    cards.forEach(bindSeason);
}

export function updateCardSeason(dtSeconds: number): void {
    if (shownSeason === nextSeason) return;
    seasonFade.value = Math.min(1, seasonFade.value + dtSeconds / TRANSITION_TAU);
    if (seasonFade.value >= 1) setCardSeason(nextSeason, true);
}

/** the pictures are looked at this small to find their outline */
const LOOK = 64;
const BANDS = 6;

/**
 * How wide a picture is drawn at BANDS + 1 heights, foot to top, as a share of half its width: the
 * card is cut to it, the empty air round a tree costs as much to draw as its leaves. `alpha`:
 * LOOK × LOOK, top row first, the fullest of all the pictures the card can show.
 */
export function cardOutline(alpha: ArrayLike<number>): { from: number; to: number; half: number[] } {
    const wide = Array.from({ length: LOOK }, (_, fromFoot) => {
        const row = (LOOK - 1 - fromFoot) * LOOK;
        let half = 0;
        for (let x = 0; x < LOOK; x++) if (alpha[row + x]! > 8) half = Math.max(half, Math.abs(x + 0.5 - LOOK / 2) + 1.5);
        return Math.min(1, half / (LOOK / 2));
    });
    const foot = wide.findIndex((w) => w > 0);
    if (foot < 0) return { from: 0, to: 1, half: new Array<number>(BANDS + 1).fill(1) };
    const top = wide.reduce((last, w, i) => (w > 0 ? i : last), foot);
    const from = Math.max(0, foot - 1), to = Math.min(LOOK, top + 2);
    const at = (i: number) => from + ((to - from) * i) / BANDS;
    const band = (i: number) => (i < 0 || i >= BANDS ? 0 : Math.max(...wide.slice(Math.floor(at(i)), Math.ceil(at(i + 1)))));
    return { from: from / LOOK, to: to / LOOK, half: Array.from({ length: BANDS + 1 }, (_, i) => Math.max(band(i - 1), band(i))) };
}

/** the opacity of all pictures laid over each other, small; null: they cannot be read */
function lookAt(pictures: readonly Texture[]): Uint8ClampedArray | null {
    try {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = LOOK;
        const g = canvas.getContext('2d', { willReadFrequently: true })!;
        g.imageSmoothingQuality = 'high';
        for (const picture of pictures) g.drawImage(picture.image as CanvasImageSource, 0, 0, LOOK, LOOK);
        const { data } = g.getImageData(0, 0, LOOK, LOOK);
        return new Uint8ClampedArray(LOOK * LOOK).map((_, i) => data[i * 4 + 3]!);
    } catch (e) {
        console.warn('[forestCards] picture not readable, drawn uncut', e);
        return null;
    }
}

/** two planes at 90° so it reads from most RTS angles, cut to the pictures' outline */
function crossGeometry(height: number, pictures: readonly Texture[]): BufferGeometry {
    const { from, to, half } = cardOutline(lookAt(pictures) ?? new Array<number>(LOOK * LOOK).fill(255));
    const a = new PlaneGeometry(height * 1.05, height, 1, BANDS);
    const position = a.getAttribute('position'), uv = a.getAttribute('uv');
    for (let i = 0; i < position.count; i++) {
        // rows run from the top down, left then right
        const row = BANDS - Math.floor(i / 2), side = i % 2 === 0 ? -1 : 1;
        const u = 0.5 + side * half[row]! * 0.5, v = from + ((to - from) * row) / BANDS;
        position.setXY(i, (u - 0.5) * height * 1.05, v * height);
        uv.setXY(i, u, v);
    }
    const b = a.clone().rotateY(Math.PI / 2);
    const geometry = mergeGeometries([a, b], false)!;
    a.dispose();
    b.dispose();
    return geometry;
}

function makeCard(kind: ForestKind, small: boolean, height: number, [spring, summer, autumn, snow]: Texture[], from: string): Card {
    // winter keeps the autumn foliage, snow lies on top
    const maps = { spring: spring!, summer: summer!, autumn: autumn!, winter: autumn! };
    const mapB = { value: maps[nextSeason] };
    const gain = { value: new Vector3(1, 1, 1) };
    const material = new MeshBasicMaterial({
        map: maps[shownSeason],
        // a hard cut-out, no blending: drawn front to back, a hidden tree costs next to nothing
        alphaTest: 0.28,
        side: DoubleSide,
    });
    material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, { uGain: gain, uSeasonFade: seasonFade, uSeasonMapB: mapB, uSnowMap: { value: snow }, uSnowCover: forestSnowUniform, uSceneLight: forestLightUniform, uDryGrass: summerDryUniform });
        shader.fragmentShader =
            'uniform vec3 uGain;\nuniform float uSeasonFade;\nuniform sampler2D uSeasonMapB;\nuniform sampler2D uSnowMap;\nuniform float uSnowCover;\nuniform vec3 uSceneLight;\nuniform float uDryGrass;\nvarying float vTreeBase;\n' +
            shader.fragmentShader
                .replace('#include <map_fragment>', `#include <map_fragment>
  if (uSeasonFade > 0.001) {
    vec4 seasonTexA = texture2D(map, vMapUv);
    diffuseColor *= mix(seasonTexA, texture2D(uSeasonMapB, vMapUv), uSeasonFade) / max(seasonTexA, vec4(1e-4));
  }
  diffuseColor.rgb *= mix(uGain.x, uGain.y, uSeasonFade);
${SUMMER_LIGHT_GLSL}
  diffuseColor.rgb *= uSceneLight;`)
                // same snow line as the meadow and the board
                .replace('#include <color_fragment>', `#include <color_fragment>
  float snowLine = mix(220.0, -15.0, uSnowCover);
  float snowF = max(smoothstep(170.0, 235.0, vTreeBase), smoothstep(snowLine - 40.0, snowLine + 15.0, vTreeBase));
  diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uSnowMap, vMapUv).rgb * uGain.z, snowF);`);
        shader.vertexShader = 'varying float vTreeBase;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vTreeBase = instanceMatrix[3].y;
#else
  vTreeBase = 0.0;
#endif`);
    };
    attachWindSway(material, height);
    material.customProgramCacheKey = () => 'forest-card';
    const geometry = crossGeometry(height, [spring!, summer!, autumn!, snow!]);
    return { kind, small, tree: { geometry, material }, maps, snow: snow!, mapB, gain, from, height };
}

/** the card of this kind, once loaded */
export function forestCard(kind: ForestKind, small = false): ForestTree | undefined {
    return cards.get(cardId(kind, small))?.tree;
}

const loader = new TextureLoader();

/** Load a kind's pictures and build its card (once; asked again after a failed load). */
export async function loadForestCard(kind: ForestKind, height: number, small = false): Promise<void> {
    const id = cardId(kind, small);
    if (cards.has(id)) return;
    const { spring, summer, autumn, snow } = picturesOf(kind, small);
    const urls = [spring, summer, autumn, snow];
    try {
        const pictures = await Promise.all(urls.map((url) => loader.loadAsync(url)));
        for (const picture of pictures) picture.colorSpace = SRGBColorSpace;
        if (!cards.has(id)) {
            const card = makeCard(kind, small, height, pictures, urls.join('|'));
            bindSeason(card);
            cards.set(id, card);
        }
    } catch (e) {
        console.error(`[forestCards] '${kind}' failed`, e);
    }
}

// A level replaced a picture: reload the cards loaded from another file.
onAssetOverlaySwitch('forest cards', async () => {
    const stale = [...cards].filter(([, card]) => card.from !== Object.values(picturesOf(card.kind, card.small)).join('|'));
    await Promise.all(stale.map(([id, card]) => {
        for (const picture of new Set([...Object.values(card.maps), card.snow])) picture.dispose();
        card.tree.geometry.dispose();
        card.tree.material.dispose();
        cards.delete(id);
        return loadForestCard(card.kind, card.height, card.small);
    }));
});
