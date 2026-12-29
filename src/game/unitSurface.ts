import type { MeshStandardMaterial } from 'three';

/** how much of a figure's grey is steel (0..1): armour and blades, not stone, hair or bones */
const STEEL: Readonly<Record<string, number>> = {
    swordsman: 1, knight: 1, hordeKnight: 1, komtur: 1, hordeKomtur: 1, teutonic: 1, duelist: 1, teutonicRifleman: 0.8,
    hammerer: 0.9, dwarf: 0.8, archer: 0.5, ballista: 0.4, catapult: 0.4, ram: 0.5, oliphant: 0.6, siegeTower: 0.3,
};

/**
 * Relief and steel for figures that only have a colour texture. Both come from the colour the
 * shader has read anyway: dark seams and rivets sink in, cool grey reflects the sky like metal.
 * No texture, no extra read; the relief fades out where a texel gets smaller than a pixel.
 */
export function attachUnitSurface(material: MeshStandardMaterial, typeId: string): void {
    if (!material.isMeshStandardMaterial || !material.map || material.normalMap) return;
    const steel = { value: STEEL[typeId] ?? 0 };
    const texels = { value: (material.map.image as { width?: number } | null)?.width ?? 1024 };
    const prevCompile = material.onBeforeCompile;
    const prevKey = material.customProgramCacheKey;
    material.onBeforeCompile = (shader, renderer) => {
        prevCompile?.call(material, shader, renderer);
        shader.uniforms.uSteel = steel;
        shader.uniforms.uSkinTexels = texels;
        shader.fragmentShader =
            'uniform float uSteel;\nuniform float uSkinTexels;\n' +
            shader.fragmentShader
                .replace(
                    '#include <metalnessmap_fragment>',
                    `#include <metalnessmap_fragment>
	vec3 skin = sampledDiffuseColor.rgb;
	float skinLight = dot( skin, vec3( 0.2126, 0.7152, 0.0722 ) );
	float skinMax = max( skin.r, max( skin.g, skin.b ) );
	float skinHue = ( skinMax - min( skin.r, min( skin.g, skin.b ) ) ) / max( skinMax, 1e-3 );
	// grey, neither black cloth nor white paint
	float steel = uSteel * ( 1.0 - smoothstep( 0.18, 0.42, skinHue ) ) * smoothstep( 0.02, 0.09, skinLight ) * ( 1.0 - smoothstep( 0.55, 0.8, skinLight ) );
	metalnessFactor = mix( metalnessFactor, 0.75, steel );
	// worn spots stay dull, polished ones shine
	roughnessFactor = mix( roughnessFactor, mix( 0.55, 0.32, smoothstep( 0.08, 0.4, skinLight ) ), steel );
	diffuseColor.rgb *= 1.0 + 0.6 * steel;`,
                )
                .replace(
                    '#include <normal_fragment_maps>',
                    `#include <normal_fragment_maps>
	{
		vec2 px = fwidth( vMapUv ) * uSkinTexels;
		float near = 1.0 - smoothstep( 0.8, 2.5, max( px.x, px.y ) );
		float height = sqrt( skinLight ) * uSkinRelief;
		vec2 slope = vec2( dFdx( height ), dFdy( height ) ) * near;
		vec3 sx = dFdx( - vViewPosition ), sy = dFdy( - vViewPosition );
		vec3 r1 = cross( sy, normal ), r2 = cross( normal, sx );
		float det = dot( sx, r1 ) * faceDirection;
		vec3 grad = sign( det ) * ( slope.x * r1 + slope.y * r2 );
		normal = normalize( abs( det ) * normal - grad );
	}`,
                )
                .replace('uSkinRelief', `${Number(localStorage.getItem('lab-relief') ?? 0.12).toFixed(3)}`);
    };
    material.customProgramCacheKey = function () {
        return (prevKey ? prevKey.call(this) : '') + '|surface';
    };
}
