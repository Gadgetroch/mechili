import {
    HalfFloatType, LinearFilter, Mesh, OrthographicCamera, PlaneGeometry, RedFormat, RepeatWrapping, Scene, ShaderMaterial, WebGLRenderTarget,
    type Texture, type WebGLRenderer,
} from 'three';
import { SLOPE_GROUND_FNS } from './groundQuality';

/** the part of the noise that is baked: lattice cells FROM … FROM + CELLS on both axes (all the board reads) */
const FROM = -56;
const CELLS = 160;
const TEXELS_PER_CELL = 8;

export const slopeNoiseUniform: { value: Texture | null } = { value: null };
const baked = new WeakMap<WebGLRenderer, WebGLRenderTarget>();

/**
 * The ground's slopeNoise drawn once into a small texture: the ground read it eight times per
 * pixel, 32 sines, for a pattern that never changes. Drawn by the very same shader function, so
 * the pattern is the same one. Call before the ground's first frame.
 */
export function bakeSlopeNoise(renderer: WebGLRenderer): void {
    // no float render targets on this GPU: the shaders keep computing it
    if (!renderer.extensions.has('EXT_color_buffer_float') && !renderer.extensions.has('EXT_color_buffer_half_float')) return;
    let target = baked.get(renderer);
    if (!target) {
        const size = CELLS * TEXELS_PER_CELL;
        target = new WebGLRenderTarget(size, size, {
            format: RedFormat, type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, wrapS: RepeatWrapping, wrapT: RepeatWrapping, depthBuffer: false,
        });
        const material = new ShaderMaterial({
            vertexShader: 'varying vec2 vCell; void main() { vCell = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
            fragmentShader: `${SLOPE_GROUND_FNS}\nvarying vec2 vCell;\nvoid main() { gl_FragColor = vec4( slopeNoise( vCell * ${CELLS.toFixed(1)} + ${FROM.toFixed(1)} ), 0.0, 0.0, 1.0 ); }`,
            depthTest: false,
            depthWrite: false,
        });
        const quad = new Mesh(new PlaneGeometry(2, 2), material);
        quad.frustumCulled = false;
        const scene = new Scene();
        scene.add(quad);
        const was = renderer.getRenderTarget();
        renderer.setRenderTarget(target);
        renderer.render(scene, new OrthographicCamera());
        renderer.setRenderTarget(was);
        quad.geometry.dispose();
        material.dispose();
        baked.set(renderer, target);
    }
    slopeNoiseUniform.value = target.texture;
}

/** SLOPE_GROUND_FNS with slopeNoise read from the baked texture; outside of it still computed */
export const SLOPE_GROUND_FNS_BAKED = `uniform sampler2D uSlopeNoise;\n${SLOPE_GROUND_FNS.replace('float slopeNoise( vec2 p ) {', `float slopeNoise( vec2 p ) {
	vec2 bakedAt = ( p - ${FROM.toFixed(1)} ) / ${CELLS.toFixed(1)};
	if ( all( greaterThan( bakedAt, vec2( 0.001 ) ) ) && all( lessThan( bakedAt, vec2( 0.999 ) ) ) ) return textureLod( uSlopeNoise, bakedAt, 0.0 ).r;`)}`;
