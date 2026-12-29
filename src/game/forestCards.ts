/**
 * The forest's trees and bushes as two crossed pictures: far cheaper than the solid ones
 * (see forestTrees). Unlit, with one picture per season and one under snow.
 */
import { DoubleSide, MeshBasicMaterial, PlaneGeometry, SRGBColorSpace, TextureLoader, type Texture } from 'three';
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

interface Card {
    tree: ForestTree;
    maps: Record<Season, Texture>;
    snow: Texture;
    /** the picture being faded to */
    mapB: { value: Texture };
    /** file URLs the pictures were loaded from */
    from: string;
    height: number;
}

const cards = new Map<ForestKind, Card>();

let shownSeason: Season = 'spring';
let nextSeason: Season = 'spring';
const seasonFade = { value: 0 };

function bindSeason(card: Card): void {
    card.tree.material.map = card.maps[shownSeason];
    card.mapB.value = card.maps[nextSeason];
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

/** two planes at 90° so it reads from most RTS angles */
function crossGeometry(height: number) {
    const a = new PlaneGeometry(height * 1.05, height);
    a.translate(0, height * 0.5, 0);
    const b = a.clone().rotateY(Math.PI / 2);
    const geometry = mergeGeometries([a, b], false)!;
    a.dispose();
    b.dispose();
    return geometry;
}

function makeCard(height: number, [spring, summer, autumn, snow]: Texture[], from: string): Card {
    // winter keeps the autumn foliage, snow lies on top
    const maps = { spring: spring!, summer: summer!, autumn: autumn!, winter: autumn! };
    const mapB = { value: maps[nextSeason] };
    const material = new MeshBasicMaterial({
        map: maps[shownSeason],
        transparent: true,
        alphaTest: 0.28,
        side: DoubleSide,
        // three draws a see-through two-sided mesh twice, and looks its program up again each time: flat things need it once
        forceSinglePass: true,
        depthWrite: true,
    });
    material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, { uSeasonFade: seasonFade, uSeasonMapB: mapB, uSnowMap: { value: snow }, uSnowCover: forestSnowUniform, uSceneLight: forestLightUniform, uDryGrass: summerDryUniform });
        shader.fragmentShader =
            'uniform float uSeasonFade;\nuniform sampler2D uSeasonMapB;\nuniform sampler2D uSnowMap;\nuniform float uSnowCover;\nuniform vec3 uSceneLight;\nuniform float uDryGrass;\nvarying float vTreeBase;\n' +
            shader.fragmentShader
                .replace('#include <map_fragment>', `#include <map_fragment>
  if (uSeasonFade > 0.001) {
    vec4 seasonTexA = texture2D(map, vMapUv);
    diffuseColor *= mix(seasonTexA, texture2D(uSeasonMapB, vMapUv), uSeasonFade) / max(seasonTexA, vec4(1e-4));
  }
${SUMMER_LIGHT_GLSL}
  diffuseColor.rgb *= uSceneLight;`)
                // same snow line as the meadow and the board
                .replace('#include <color_fragment>', `#include <color_fragment>
  float snowLine = mix(220.0, -15.0, uSnowCover);
  float snowF = max(smoothstep(170.0, 235.0, vTreeBase), smoothstep(snowLine - 40.0, snowLine + 15.0, vTreeBase));
  diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(uSnowMap, vMapUv).rgb, snowF);`);
        shader.vertexShader = 'varying float vTreeBase;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vTreeBase = instanceMatrix[3].y;
#else
  vTreeBase = 0.0;
#endif`);
    };
    attachWindSway(material, height);
    material.customProgramCacheKey = () => 'forest-card';
    const geometry = crossGeometry(height);
    return { tree: { geometries: [geometry, geometry, geometry], material }, maps, snow: snow!, mapB, from, height };
}

/** the card of this kind, once loaded */
export function forestCard(kind: ForestKind): ForestTree | undefined {
    return cards.get(kind)?.tree;
}

const loader = new TextureLoader();

/** Load a kind's pictures and build its card (once; asked again after a failed load). */
export async function loadForestCard(kind: ForestKind, height: number): Promise<void> {
    if (cards.has(kind)) return;
    const { spring, summer, autumn, snow } = PICTURES[kind]();
    const urls = [spring, summer, autumn, snow];
    try {
        const pictures = await Promise.all(urls.map((url) => loader.loadAsync(url)));
        for (const picture of pictures) picture.colorSpace = SRGBColorSpace;
        if (!cards.has(kind)) cards.set(kind, makeCard(height, pictures, urls.join('|')));
    } catch (e) {
        console.error(`[forestCards] '${kind}' failed`, e);
    }
}

// A level replaced a picture: reload the cards loaded from another file.
onAssetOverlaySwitch('forest cards', async () => {
    const stale = [...cards].filter(([kind, card]) => card.from !== Object.values(PICTURES[kind]()).join('|'));
    await Promise.all(stale.map(([kind, card]) => {
        for (const picture of new Set([...Object.values(card.maps), card.snow])) picture.dispose();
        card.tree.geometries[0].dispose();
        card.tree.material.dispose();
        cards.delete(kind);
        return loadForestCard(kind, card.height);
    }));
});
