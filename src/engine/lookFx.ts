import { Material, ShaderChunk, ShaderLib, UniformsLib } from 'three';

/**
 * The picture's look: a stronger low sun, drifting cloud shadows, a light rim on units and
 * buildings, a colour grade, the plain grass without a visible repeat (game.ts syncLookFrame
 * says which, by device and scenery; the sharpening is postFx.ts's). Patched into three's own shader chunks, so EVERY lit material gets it —
 * import this module before the first render (like heightFog.ts).
 *
 * Everything is driven by two shared uniforms, never baked into the chunk text: three keys
 * built-in programs by material type, not by source, so a value baked in at boot would stick.
 * Typed arrays pass three's uniform cloning by reference, so one write reaches every material.
 * Zero everywhere means "as without": a material that never got the uniforms (a raw shader of
 * our own) reads zeros and stays as it was.
 *
 * lookLight (vec4[2]):
 *   [0] x cloud time (s), y cloud shadow strength 0..1, z rim strength, w the sun's extra gain
 *   [1] x how much the sky's fill light is cut while the sun is raised, y plain grass untiled 0/1
 * lookGrade (vec4): x colour grade strength 0..1
 *
 * A material that must not get the rim (the ground, water) sets the define LOOK_NO_RIM.
 */
export const LOOK_LIGHT = new Float32Array(8);
export const LOOK_GRADE = new Float32Array(4);

// built-in materials (ShaderLib clones its uniforms at module load: each entry gets them)
(UniformsLib.lights as Record<string, { value: unknown }>).lookLight = { value: LOOK_LIGHT };
for (const lib of Object.values(ShaderLib)) {
    const u = lib.uniforms as Record<string, { value: unknown }>;
    u.lookGrade = { value: LOOK_GRADE };
    if (u.directionalLights) u.lookLight = { value: LOOK_LIGHT };
}
// shader materials of our own (sky, clouds, flames …): what they include of the chunks reads these too
const plainBeforeCompile = Material.prototype.onBeforeCompile;
Material.prototype.onBeforeCompile = function (this: Material, shader, renderer) {
    shader.uniforms.lookGrade ??= { value: LOOK_GRADE };
    shader.uniforms.lookLight ??= { value: LOOK_LIGHT };
    plainBeforeCompile.call(this, shader, renderer);
};

const NOISE_GLSL = /* glsl */ `
float lookHash( vec2 p ) { vec3 q = fract( vec3( p.xyx ) * 0.1031 ); q += dot( q, q.yzx + 33.33 ); return fract( ( q.x + q.y ) * q.z ); }
float lookNoise( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( lookHash( i ), lookHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( lookHash( i + vec2( 0.0, 1.0 ) ), lookHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
`;

ShaderChunk.lights_pars_begin =
    /* glsl */ `
uniform vec4 lookLight[ 2 ];
${NOISE_GLSL}
/** the sun's extra gain (1 = as set) */
float lookSunGain() { return 1.0 + max( lookLight[ 0 ].w, 0.0 ); }
/** the sun as it reaches this point: raised, and under a drifting cloud shadow */
float lookSun( vec3 viewPos ) {
	float sun = lookSunGain();
	if ( lookLight[ 0 ].y > 0.0 ) {
		vec3 world = transpose( mat3( viewMatrix ) ) * viewPos + cameraPosition;
		vec2 at = world.xz / 24.0 + lookLight[ 0 ].x * vec2( 0.085, 0.04 );
		float n = lookNoise( at ) * 0.68 + lookNoise( at * 2.3 + 17.0 ) * 0.32;
		sun *= 1.0 - lookLight[ 0 ].y * smoothstep( 0.46, 0.7, n );
	}
	return sun;
}
` + ShaderChunk.lights_pars_begin;

{
    let begin = ShaderChunk.lights_fragment_begin;
    const swap = (from: string, to: string): void => {
        if (!begin.includes(from)) throw new Error(`lookFx: three's lights_fragment_begin changed (${from.slice(0, 40)}…)`);
        begin = begin.replace(from, to);
    };
    swap(
        'getDirectionalLightInfo( directionalLight, directLight );',
        'getDirectionalLightInfo( directionalLight, directLight );\n\t\tdirectLight.color *= lookSun( geometryPosition );',
    );
    // the game digs its shadows below zero (shadow intensity > 1): that dip keeps its old
    // depth under a raised sun, or walls in shade would turn black
    const shadowed =
        'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';
    swap(shadowed, `${shadowed}\n\t\tdirectLight.color = max( directLight.color, directLight.color / lookSunGain() );`);
    swap(
        'irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal );',
        'irradiance += getHemisphereLightIrradiance( hemisphereLights[ i ], geometryNormal ) * ( 1.0 - lookLight[ 1 ].x );',
    );
    ShaderChunk.lights_fragment_begin = begin;
}

// a cool light on the edges, in proportion to the light there (discreet at night)
ShaderChunk.lights_fragment_end =
    ShaderChunk.lights_fragment_end +
    /* glsl */ `
#ifndef LOOK_NO_RIM
	if ( lookLight[ 0 ].z > 0.0 ) {
		// clamped: the two vectors are not exactly unit length, |dot| can come out a hair over 1 —
		// pow() of a negative base is NaN, and the bloom smeared one NaN pixel over the whole frame
		float lookEdge = clamp( 1.0 - abs( dot( geometryNormal, geometryViewDir ) ), 0.0, 1.0 );
		vec3 lookRim = vec3( 0.95, 1.0, 1.1 ) * lookLight[ 0 ].z * pow( lookEdge, 2.5 );
		reflectedLight.directDiffuse += reflectedLight.directDiffuse * lookRim;
		reflectedLight.directSpecular += reflectedLight.directSpecular * lookRim;
		reflectedLight.indirectDiffuse += reflectedLight.indirectDiffuse * lookRim;
		reflectedLight.indirectSpecular += reflectedLight.indirectSpecular * lookRim;
	}
#endif
`;

// the grade rides the ACES curve: drawn straight it is in every material, with the post
// stack in its OutputPass (postFx.ts hands that one the uniform)
{
    const tone = ShaderChunk.tonemapping_pars_fragment;
    const aces = /vec3 ACESFilmicToneMapping\s*\(\s*vec3 color\s*\)\s*\{[\s\S]*?return saturate\(\s*color\s*\);/;
    if (!aces.test(tone)) throw new Error("lookFx: three's ACES tone mapping changed");
    ShaderChunk.tonemapping_pars_fragment =
        /* glsl */ `
uniform vec4 lookGrade;
vec3 lookGradeColor( vec3 c ) {
	if ( lookGrade.x <= 0.0 ) return c;
	vec3 plain = c;
	float luma = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
	float spread = max( c.r, max( c.g, c.b ) ) - min( c.r, min( c.g, c.b ) );
	c = mix( vec3( luma ), c, 1.0 + 0.08 * ( 1.0 - spread ) );
	// snow and other light ground are light already: no gain, no warm tint, or their relief turns white
	float bright = smoothstep( 0.3, 0.7, luma );
	c = sqrt( clamp( c * mix( 1.22, 0.97, bright ), 0.0, 1.0 ) );
	c = mix( c, c * c * ( 3.0 - 2.0 * c ), 0.16 );
	c *= mix( mix( vec3( 0.965, 0.99, 1.045 ), vec3( 1.025, 1.0, 0.965 ), smoothstep( 0.1, 0.75, luma ) ), vec3( 1.0 ), bright );
	// a whisper of dither against banding in the smooth sky
	c = clamp( c + ( fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) - 0.5 ) / 255.0, 0.0, 1.0 );
	return mix( plain, c * c, lookGrade.x );
}
` + tone.replace(aces, (body) => body.replace(/return saturate\(\s*color\s*\);$/, 'return lookGradeColor( saturate( color ) );'));
}

/**
 * The plain grass (no hex tiling, no variants) read twice: a second read, turned and shifted,
 * takes over in patches, so the tile's repeat doesn't show. Off unless lookLight[1].y.
 * For a ground shader's `#include <map_fragment>` (map.ts).
 */
export const LOOK_UNTILED_MAP_FRAGMENT = /* glsl */ `
#ifdef USE_MAP
	vec4 sampledDiffuseColor = texture2D( map, vMapUv );
	if ( lookLight[ 1 ].y > 0.0 ) {
		vec2 lookPatch = vMapUv * 0.9;
		float lookTurn = smoothstep( 0.4, 0.6, lookNoise( lookPatch ) * 0.6 + lookNoise( lookPatch * 2.7 + 9.0 ) * 0.4 );
		sampledDiffuseColor = mix( sampledDiffuseColor, texture2D( map, mat2( 0.7986, 0.6018, -0.6018, 0.7986 ) * vMapUv * 0.87 + 0.37 ), lookTurn );
	}
	diffuseColor *= sampledDiffuseColor;
#endif
`;

/** no rim light on this material (the ground and water: it would only whiten them in the distance) */
export function noLookRim<T extends Material>(material: T): T {
    material.defines = { ...material.defines, LOOK_NO_RIM: '' };
    return material;
}

/** what the match sets each frame (game.ts) */
export interface LookFrame {
    /** seconds, for the drifting clouds */
    time: number;
    /** the sun's direction's height, 0 (horizon) … 1 (straight above) */
    sunHeight: number;
    /** 0..1 snow on the ground: the raised sun eases off over it */
    snowCover: number;
    /** which parts are on */
    sunLift: boolean;
    clouds: boolean;
    rim: boolean;
    grade: boolean;
    untiled: boolean;
}

const CLOUD_STRENGTH = 0.45;
const RIM_STRENGTH = 1.1;
const SKY_CUT = 0.16;

export function setLookFrame(f: LookFrame): void {
    // low sun: up to 2.4× (dawn, golden hour and dusk light the ground so little that its
    // shadows hardly show), high sun 1.15×; over snow mostly off — it is light already
    const t = Math.min(1, Math.max(0, (f.sunHeight - 0.25) / 0.55));
    const ease = t * t * (3 - 2 * t);
    const gain = 2.4 + (1.15 - 2.4) * ease;
    LOOK_LIGHT[0] = f.time % 3600;
    LOOK_LIGHT[1] = f.clouds ? CLOUD_STRENGTH : 0;
    LOOK_LIGHT[2] = f.rim ? RIM_STRENGTH : 0;
    LOOK_LIGHT[3] = f.sunLift ? (gain - 1) * (1 - 0.8 * Math.min(1, Math.max(0, f.snowCover))) : 0;
    LOOK_LIGHT[4] = f.sunLift ? SKY_CUT : 0;
    LOOK_LIGHT[5] = f.untiled ? 1 : 0;
    LOOK_GRADE[0] = f.grade ? 1 : 0;
}

/** the picture style off (a match ended: the menu's own 3D is drawn plain) */
export function clearLook(): void {
    LOOK_LIGHT.fill(0);
    LOOK_GRADE.fill(0);
}

/** Runs `draw` with the picture style off (the shop icons are baked under their own light). */
export function withPlainLook<T>(draw: () => T): T {
    const light = LOOK_LIGHT.slice();
    const grade = LOOK_GRADE.slice();
    LOOK_LIGHT.fill(0);
    LOOK_GRADE.fill(0);
    try {
        return draw();
    } finally {
        LOOK_LIGHT.set(light);
        LOOK_GRADE.set(grade);
    }
}
