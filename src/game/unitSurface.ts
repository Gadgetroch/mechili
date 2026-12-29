import type { MeshStandardMaterial } from 'three';

/** how much of a figure's grey is steel (0..1): armour and blades, not stone, hair or bones */
const STEEL: Readonly<Record<string, number>> = {
    swordsman: 1, knight: 1, hordeKnight: 1, komtur: 1, hordeKomtur: 1, teutonic: 1, duelist: 1, teutonicRifleman: 0.8,
    hammerer: 0.9, dwarf: 0.8, archer: 0.5, ballista: 0.4, catapult: 0.4, ram: 0.5, oliphant: 0.6, siegeTower: 0.3,
};

/** how deep the relief reads: higher turns painted shading into bumps */
const RELIEF = 0.12;
/** local contrast: how much brighter the fine light parts get, how much darker the fine dark ones */
const CRISP = 0.7;
const CAVITY = 0.8;
const VIVID = 0.12;
/** ambient light taken from faces that look down */
const UNDERSIDE = 0.4;
/** the brightest a painted surface may be: whiter than this it blooms like a lamp in the sun */
const WHITEST = 0.5;

/**
 * Relief and steel for figures that only have a colour texture. Both come from the colour the
 * shader has read anyway, plus one blurred read of the same texture: dark seams and rivets sink
 * in, cool grey reflects the sky like metal. No new texture; the relief fades out where a texel
 * gets smaller than a pixel.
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
                    '#include <map_fragment>',
                    `#include <map_fragment>
	{
		// against its own blurred self: seams, mail and rivets stay readable from the battle's distance
		vec3 soft = texture2D( map, vMapUv, 3.0 ).rgb;
		float fine = dot( sampledDiffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ), wide = max( dot( soft, vec3( 0.2126, 0.7152, 0.0722 ) ), 0.01 );
		float detail = clamp( ( fine - wide ) / ( wide + 0.04 ), -0.8, 1.2 );
		diffuseColor.rgb *= max( 0.15, 1.0 + detail * ( detail < 0.0 ? ${CAVITY.toFixed(2)} : ${CRISP.toFixed(2)} ) );
		float l = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
		// a coat or hide painted bright orange becomes chestnut
		float top = max( diffuseColor.r, 1e-3 );
		float orange = smoothstep( 0.08, 0.2, top ) * smoothstep( 0.68, 0.84, 1.0 - diffuseColor.b / top ) * smoothstep( 0.15, 0.25, diffuseColor.g / top ) * ( 1.0 - smoothstep( 0.5, 0.65, diffuseColor.g / top ) );
		diffuseColor.rgb = mix( diffuseColor.rgb, l * vec3( 1.12, 0.66, 0.42 ), 0.8 * orange );
		l = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
		diffuseColor.rgb = max( mix( vec3( l ), diffuseColor.rgb, ${(1 + VIVID).toFixed(2)} ), 0.0 );
		diffuseColor.rgb *= min( 1.0, ${WHITEST.toFixed(2)} / max( l, 0.01 ) );
	}`,
                )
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
	diffuseColor.rgb *= 1.0 + 0.6 * steel * ( 1.0 - smoothstep( 0.25, 0.5, skinLight ) );`,
                )
                .replace(
                    '#include <lights_fragment_end>',
                    `#include <lights_fragment_end>
	reflectedLight.indirectDiffuse *= 1.0 - ${UNDERSIDE.toFixed(2)} * ( 0.5 - 0.5 * inverseTransformDirection( normal, viewMatrix ).y );`,
                )
                .replace(
                    '#include <normal_fragment_maps>',
                    `#include <normal_fragment_maps>
	{
		vec2 px = fwidth( vMapUv ) * uSkinTexels;
		float near = 1.0 - smoothstep( 0.8, 2.5, max( px.x, px.y ) );
		float height = sqrt( skinLight ) * ${RELIEF.toFixed(2)};
		vec2 slope = vec2( dFdx( height ), dFdy( height ) ) * near;
		vec3 sx = dFdx( - vViewPosition ), sy = dFdy( - vViewPosition );
		vec3 r1 = cross( sy, normal ), r2 = cross( normal, sx );
		float det = dot( sx, r1 ) * faceDirection;
		vec3 grad = sign( det ) * ( slope.x * r1 + slope.y * r2 );
		normal = normalize( abs( det ) * normal - grad );
	}`,
                );
    };
    material.customProgramCacheKey = function () {
        return (prevKey ? prevKey.call(this) : '') + '|surface';
    };
}
