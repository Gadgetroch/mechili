/**
 * The Stronghold's model has a red banner of its own where the player's cloth hangs
 * (strongholdFlags.ts). While that cloth is shown, the red one is drawn as bare stone, or it would
 * come back whole behind a burnt or fallen banner. (a leaf module: imports only three)
 */
import { Vector3 } from 'three';

const MOST = 2;
const vectors = () => ({ value: Array.from({ length: MOST }, () => new Vector3(1e9, 1e9, 1e9)) });
/** the boxes round the red banners (world) */
export const flagWallUniforms = { uFlagWallMin: vectors(), uFlagWallMax: vectors() };
let count = 0;

export function clearFlagWalls(): void {
    for (; count > 0; count--) flagWallUniforms.uFlagWallMin.value[count - 1]!.setScalar(1e9);
}

export function addFlagWall(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }): void {
    if (count >= MOST) return;
    flagWallUniforms.uFlagWallMin.value[count]!.set(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.min(a.z, b.z));
    flagWallUniforms.uFlagWallMax.value[count]!.set(Math.max(a.x, b.x), Math.max(a.y, b.y), Math.max(a.z, b.z));
    count++;
}

export const FLAG_WALL_HEAD = /* glsl */ `
uniform vec3 uFlagWallMin[${MOST}];
uniform vec3 uFlagWallMax[${MOST}];
`;
/** uses buildingDamage's vBDAt (the place on the whole building, also for a piece of it) and buildingHazard's bhNoise */
export const FLAG_WALL_COLOR = /* glsl */ `
  for (int i = 0; i < ${MOST}; i++) {
    if (any(lessThan(vBDAt, uFlagWallMin[i])) || any(greaterThan(vBDAt, uFlagWallMax[i]))) continue;
    float fwMost = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
    float fwLeast = min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b));
    float fwDyed = smoothstep(0.3, 0.55, (fwMost - fwLeast) / max(fwMost, 0.001));
    vec3 fwStone = vec3(0.125, 0.122, 0.115) * (0.6 + 0.4 * bhNoise(vBDAt * 1.3) + 0.35 * bhNoise(vBDAt * 5.0));
    diffuseColor.rgb = mix(diffuseColor.rgb, fwStone, fwDyed);
  }
`;
