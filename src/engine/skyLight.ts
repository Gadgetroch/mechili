import { BackSide, Color, Mesh, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, Vector3, type WebGLRenderTarget, type WebGLRenderer } from 'three';

export interface SkyColors {
    zenith: Color;
    mid: Color;
    horizon: Color;
    ground: Color;
    sun: Color;
    sunIntensity: number;
    sunPos: Vector3;
}

export const luminance = (c: Color): number => c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;

/** `from` as a share of `mean`, its brightness held between `low` and `high`; the hue stays */
function band(to: Color, from: Color, mean: number, low: number, high: number): Color {
    const light = Math.max(luminance(from), 1e-5);
    return to.copy(from).multiplyScalar(Math.min(high, Math.max(low, light / mean)) / light);
}

/** cube face size; every environment of the match has it (another size compiles every material again) */
export const SKY_LIGHT_SIZE = 64;

/** seconds between two bakes while the weather is changing */
const BAKE_EVERY = 0.4;
/** how far a colour has to move before the light is baked again */
const STEP = 1 / 96;

/**
 * The scene's ambient light and reflections, baked from the sky it stands under. Costs nothing
 * per frame: baked again only when the weather has moved the sky's colours or the sun.
 */
export class SkyLight {
    private readonly pmrem: PMREMGenerator;
    private readonly scene = new Scene();
    private readonly dome: Mesh<SphereGeometry, ShaderMaterial>;
    private target: WebGLRenderTarget | null = null;
    private last: number[] = [];
    private wait = 0;

    constructor(renderer: WebGLRenderer) {
        this.pmrem = new PMREMGenerator(renderer);
        this.dome = new Mesh(
            new SphereGeometry(10, 32, 16),
            new ShaderMaterial({
                side: BackSide,
                depthWrite: false,
                uniforms: {
                    zenith: { value: new Color() },
                    mid: { value: new Color() },
                    horizon: { value: new Color() },
                    ground: { value: new Color() },
                    sun: { value: new Color() },
                    sunDir: { value: new Vector3(0, 1, 0) },
                },
                vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
                fragmentShader: `
uniform vec3 zenith, mid, horizon, ground, sun, sunDir;
varying vec3 vDir;
void main() {
	vec3 d = normalize( vDir );
	float up = asin( clamp( d.y, -1.0, 1.0 ) ) / 1.5707963;
	vec3 sky = mix( horizon, mid, smoothstep( 0.0, 0.36, up ) );
	sky = mix( sky, zenith, smoothstep( 0.36, 1.0, up ) );
	vec3 c = mix( ground, sky, smoothstep( -0.06, 0.04, up ) );
	float toSun = max( dot( d, sunDir ), 0.0 );
	c += sun * ( pow( toSun, 6.0 ) * 0.35 + pow( toSun, 60.0 ) * 2.5 );
	// a painted sky is more saturated than the light it gives
	c = mix( vec3( dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ) ), c, ${Number(localStorage.getItem('lab-sat') ?? 0.2).toFixed(2)} );
	gl_FragColor = vec4( c, 1.0 );
}`,
            }),
        );
        this.scene.add(this.dome);
    }

    /** bakes when due; returns the new environment, or null when the old one still holds */
    update(sky: SkyColors, dt: number): WebGLRenderTarget['texture'] | null {
        this.wait -= dt;
        if (this.wait > 0 && this.target) return null;
        const dir = this.dome.material.uniforms.sunDir!.value.copy(sky.sunPos).normalize();
        const now = [...sky.zenith.toArray(), ...sky.mid.toArray(), ...sky.horizon.toArray(), ...sky.ground.toArray(), ...sky.sun.toArray(), sky.sunIntensity / 4, dir.x, dir.y, dir.z];
        if (this.last.length && now.every((v, i) => Math.abs(v - this.last[i]!) < STEP)) return null;
        this.last = now;
        this.wait = BAKE_EVERY;
        const u = this.dome.material.uniforms;
        // relative to the sky's own mean, and never far from it: a night sky is hundreds of times
        // darker overhead than at the horizon, and would light shields and walls like lamps
        const mean = Math.max(0.4 * luminance(sky.zenith) + 0.5 * luminance(sky.mid) + 0.1 * luminance(sky.horizon), 1e-4);
        band(u.zenith!.value, sky.zenith, mean, 0.6, 1.3);
        band(u.mid!.value, sky.mid, mean, 0.7, 1.3);
        band(u.horizon!.value, sky.horizon, mean, 0.7, 1.4);
        band(u.ground!.value, sky.ground, mean, 0.3, 0.6);
        band(u.sun!.value, sky.sun, luminance(sky.sun) || 1, 1, 1).multiplyScalar(Math.min(1, sky.sunIntensity / 2));
        const old = this.target;
        this.target = this.pmrem.fromScene(this.scene, 0, 0.1, 100, { size: SKY_LIGHT_SIZE });
        old?.dispose();
        return this.target.texture;
    }

    /** how brightly the baked sky lights flat ground: a uniform sky of brightness 1 gives 1 */
    get brightness(): number {
        const u = this.dome.material.uniforms;
        // the shares of the dome's bands in the light on flat ground, and of the glow around the sun
        return 0.4 * luminance(u.zenith!.value) + 0.5 * luminance(u.mid!.value) + 0.1 * luminance(u.horizon!.value) + 0.18 * luminance(u.sun!.value) * Math.max(0, u.sunDir!.value.y);
    }

    dispose(): void {
        this.target?.dispose();
        this.pmrem.dispose();
        this.dome.geometry.dispose();
        this.dome.material.dispose();
    }
}
