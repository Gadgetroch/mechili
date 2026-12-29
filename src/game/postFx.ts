/**
 * Optional post stack for the match 3D canvas.
 * Off → no composer (direct renderer.render).
 * On → RenderPass → [AO] → [bloom] → [vignette] → [look: sharpen / clarity] → OutputPass
 * so ACES / sRGB stay correct (tone map only on the final blit).
 */
import {
    DepthTexture,
    HalfFloatType,
    Matrix4,
    ShaderMaterial,
    Vector2,
    Vector3,
    WebGLRenderTarget,
    type Camera,
    type Scene,
    type Texture,
    type WebGLRenderer,
} from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { CopyShader } from 'three/addons/shaders/CopyShader.js';
import { VignetteShader } from 'three/addons/shaders/VignetteShader.js';
import type { AoQuality, BloomQuality, VignetteQuality } from './prefs';

/** the sharpening at the end of the stack: high sharpens, ultra adds local contrast (it rides on the post effects' level) */
export type SharpenQuality = 'off' | 'high' | 'ultra';

/** edge smoothing of the frame while the stack is on (the Antialiasing setting) */
const AA_SAMPLES = 4;

/**
 * A copy that drops pixels that are no number. With several samples a varying can come out a little
 * beyond its range at an edge (1.02 for a 0..1), pow() of a negative base is NaN, and the bloom
 * smears one such pixel over the whole frame: a black screen. Tested on the bits, because a
 * compiler may assume that isnan() is never true.
 */
const FINITE_COPY = /* glsl */ `
uniform sampler2D tDiffuse;
varying vec2 vUv;
void main() {
	vec4 c = texture2D( tDiffuse, vUv );
	bvec4 broken = equal( floatBitsToUint( c ) & 0x7f800000u, uvec4( 0x7f800000u ) );
	gl_FragColor = any( broken ) ? vec4( 0.0, 0.0, 0.0, 1.0 ) : c;
}
`;

/**
 * The scene, drawn with antialiasing into a target of its own and handed on as a plain copy.
 * The canvas's antialiasing does not reach render targets, so with the stack on every edge was a
 * staircase. Only the scene needs the samples: on the composer's two buffers every later pass
 * would be drawn and resolved with them too.
 */
class SmoothScenePass extends RenderPass {
    readonly target: WebGLRenderTarget;
    // one for all: thrown away with the pass at every change of phase, its shader was compiled anew each time
    private static readonly copy = new FullScreenQuad(
        new ShaderMaterial({ vertexShader: CopyShader.vertexShader, fragmentShader: FINITE_COPY, uniforms: { tDiffuse: { value: null } }, depthTest: false, depthWrite: false }),
    );

    constructor(scene: Scene, camera: Camera, width: number, height: number) {
        super(scene, camera);
        this.target = new WebGLRenderTarget(width, height, { type: HalfFloatType, samples: AA_SAMPLES, depthTexture: new DepthTexture(width, height) });
        this.target.texture.name = 'PostFx.scene';
    }

    override setSize(width: number, height: number): void {
        this.target.setSize(width, height);
    }

    override render(renderer: WebGLRenderer, writeBuffer: WebGLRenderTarget, readBuffer: WebGLRenderTarget, deltaTime: number, maskActive: boolean): void {
        super.render(renderer, writeBuffer, this.target, deltaTime, maskActive);
        renderer.setRenderTarget(readBuffer);
        (SmoothScenePass.copy.material as ShaderMaterial).uniforms.tDiffuse!.value = this.target.texture;
        SmoothScenePass.copy.render(renderer);
    }

    override dispose(): void {
        this.target.dispose();
    }
}

/** GTAOPass's own materials (runtime fields @types/three leaves out) */
type GtaoMaterials = { gtaoMaterial: ShaderMaterial; pdMaterial: ShaderMaterial };

/**
 * The AO (and its denoise) run at half the frame's size but read the frame's full-size depth.
 * Then every AO pixel's centre lands exactly on the border between two depth texels, and which
 * of the two a lookup takes flips row by row with float rounding — the depth then belongs to
 * a point one row off, on the sloped ground a different depth: dark and light bands across the
 * screen that stay put when the camera turns. Snapped a quarter texel back, every AO pixel reads
 * one fixed texel, and its position is that texel's centre (full size: unchanged).
 */
function snapAoToDepthTexels(material: ShaderMaterial): void {
    material.vertexShader = material.vertexShader
        .replace('varying vec2 vUv;', 'varying vec2 vUvIn;')
        .replace('vUv = uv;', 'vUvIn = uv;');
    material.fragmentShader = material.fragmentShader
        .replace('varying vec2 vUv;', 'varying vec2 vUvIn;\nvec2 vUv;')
        .replace(
            'void main() {',
            'void main() {\n\tvec2 aoDepthSize = vec2( textureSize( tDepth, 0 ) );\n\tvUv = ( floor( vUvIn * aoDepthSize - 0.25 ) + 0.5 ) / aoDepthSize;',
        );
    material.needsUpdate = true;
}

/**
 * Eskil vignette: higher offset → stronger corner falloff. The darkening goes
 * with offset² (it mixes by dot(uv, uv) of the offset-scaled UV), so high is
 * ultra's offset × √(2/3): two thirds of its strength.
 */
const VIGNETTE: Record<Exclude<VignetteQuality, 'off'>, { offset: number; darkness: number }> = {
    high: { offset: 0.96, darkness: 1.05 },
    ultra: { offset: 1.18, darkness: 1.05 },
};

/**
 * Selective bloom — high threshold so grass/sky stay clean; strength/radius
 * lift magic beams / sun / (compensated) fire.
 *
 * Winter snow albedo (~0.92–1.0) sits on top of these floors once lit, so
 * {@link PostFx.setSnowCover} raises threshold / eases strength with cover.
 */
const BLOOM: Record<Exclude<BloomQuality, 'off'>, { threshold: number; strength: number; radius: number }> =
    {
        high: { threshold: 0.9, strength: 0.4, radius: 0.42 },
        ultra: { threshold: 0.85, strength: 0.55, radius: 0.52 },
    };

/** At full snow cover: add to threshold / multiply strength (keeps fire/magic above). */
const BLOOM_SNOW_THRESHOLD_LIFT = 0.38;
const BLOOM_SNOW_STRENGTH_SCALE = 0.7;

/**
 * Mild GTAO — small radius so grass stays clean; scale/blend lift unit contact.
 *
 * `resScale` sizes the AO buffers as a fraction of the frame. AO is
 * low-frequency, so reduced resolution is close to invisible while cutting the
 * AO fill cost dramatically. GTAOPass.setSize also shrinks its normal/depth
 * target, so the pre-pass gets cheaper per pixel too — but it still re-renders
 * the whole scene every frame (draw calls + vertices); removing that needs a
 * shared depth/normal prepass.
 *
 * Two steps, both at half size (AO is soft — full size cost ~4x the fill for
 * no visible gain; idea from PR #4):
 *   high  → 8 GTAO / 8 denoise samples (high preset)
 *   ultra → 16 / 12, wider radius + stronger blend (ultra preset)
 */
const AO: Record<
    Exclude<AoQuality, 'off'>,
    {
        radius: number;
        scale: number;
        samples: number;
        blendIntensity: number;
        thickness: number;
        /** AO buffer size as a fraction of the effective frame (1 = full) */
        resScale: number;
        /** poisson-denoise radius / sample count */
        pdRadius: number;
        pdSamples: number;
    }
> = {
    high: {
        radius: 0.2,
        scale: 0.75,
        samples: 8,
        blendIntensity: 0.7,
        thickness: 1.0,
        resScale: 0.5,
        pdRadius: 6,
        pdSamples: 8,
    },
    ultra: {
        radius: 0.26,
        scale: 0.95,
        samples: 16,
        blendIntensity: 0.85,
        thickness: 1.1,
        resScale: 0.5,
        pdRadius: 8,
        pdSamples: 12,
    },
};

export class PostFx {
    private composer: EffectComposer | null = null;
    /** draws the scene when Antialiasing is on (else a plain RenderPass, into the composer's buffer) */
    private smoothPass: SmoothScenePass | null = null;
    private aoPass: GTAOPass | null = null;
    private bloomPass: UnrealBloomPass | null = null;
    private vignettePass: ShaderPass | null = null;
    /** the sharpening (high) and local contrast (ultra) — see LOOK_SHADER */
    private lookPass: ShaderPass | null = null;
    private look: SharpenQuality = 'off';
    /** ultra fire: heat shimmer over burning ground (see HEAT_HAZE_SHADER) — off unless something burns */
    private hazePass: ShaderPass | null = null;
    private vignette: VignetteQuality = 'off';
    private bloom: BloomQuality = 'off';
    private ao: AoQuality = 'off';
    /** 0..1 visual ground snow (same source as the board / outer meadow). */
    private snowCover = 0;
    private readonly resolution = new Vector2(4, 4);

    constructor(
        private readonly renderer: WebGLRenderer,
        private readonly scene: Scene,
        private readonly camera: Camera,
    ) {}

    get enabled(): boolean {
        return this.composer !== null;
    }

    /** what the scene itself is drawn into (null: straight onto the canvas) */
    get sceneTarget(): WebGLRenderTarget | null {
        return this.composer && (this.smoothPass?.target ?? this.composer.readBuffer);
    }

    setEffects(vignette: VignetteQuality, bloom: BloomQuality, ao: AoQuality, look: SharpenQuality = 'off'): void {
        if (vignette === this.vignette && bloom === this.bloom && ao === this.ao && look === this.look) {
            this.applyParams();
            return;
        }
        const wasOn = this.composer !== null;
        const wantOn = vignette !== 'off' || bloom !== 'off' || ao !== 'off' || lookSharpens(look);
        const passSetChanged =
            (this.vignette === 'off') !== (vignette === 'off') ||
            (this.bloom === 'off') !== (bloom === 'off') ||
            (this.ao === 'off') !== (ao === 'off') ||
            lookSharpens(this.look) !== lookSharpens(look);

        this.vignette = vignette;
        this.bloom = bloom;
        this.ao = ao;
        this.look = look;

        if (!wantOn) {
            this.teardown();
            return;
        }
        if (!wasOn || passSetChanged) {
            this.teardown();
            this.build();
        }
        this.applyParams();
    }

    /**
     * Bias bloom away from lit snow. Same 0..1 cover the board uses; cheap to
     * call every frame while cover eases in/out.
     */
    setSnowCover(cover: number): void {
        const next = Math.min(1, Math.max(0, cover));
        if (Math.abs(next - this.snowCover) < 1e-4) return;
        this.snowCover = next;
        // bloom only: this runs every frame while cover eases, and the full
        // applyParams() would re-flag the GTAO material (needsUpdate) and
        // resize the AO pass each time for nothing
        this.applyBloomParams();
    }

    setSize(width: number, height: number): void {
        if (!this.composer) return;
        this.resolution.set(Math.max(4, width), Math.max(4, height));
        this.composer.setPixelRatio(this.renderer.getPixelRatio());
        this.composer.setSize(this.resolution.x, this.resolution.y);
        // composer.setSize resizes EVERY pass to the full effective frame, so a
        // fractional AO buffer has to be re-applied after it, never before.
        this.applyAoResolution();
        if (this.lookPass) {
            const pr = this.renderer.getPixelRatio();
            (this.lookPass.uniforms['uTexel']!.value as Vector2).set(1 / (this.resolution.x * pr), 1 / (this.resolution.y * pr));
        }
    }

    /** Size the AO pass to its tier's fraction of the effective frame. */
    private applyAoResolution(): void {
        if (!this.aoPass || this.ao === 'off') return;
        const s = AO[this.ao].resScale;
        const pr = this.renderer.getPixelRatio();
        this.aoPass.setSize(
            Math.max(4, Math.floor(this.resolution.x * pr * s)),
            Math.max(4, Math.floor(this.resolution.y * pr * s)),
        );
    }

    render(): void {
        if (!this.composer) return;
        // the scene is drawn into the read buffer, whichever of the two that is this frame
        const depth = (this.smoothPass?.target ?? this.composer.readBuffer).depthTexture;
        if (this.aoPass && depth) {
            const gtao = this.aoPass as unknown as GtaoMaterials;
            gtao.gtaoMaterial.uniforms.tDepth!.value = depth;
            gtao.pdMaterial.uniforms.tDepth!.value = depth;
        }
        this.composer.render();
    }

    /**
     * Heat shimmer over burning ground (ultra fire): `mask` is the board's hazard mask (G =
     * fire), laid over the board (`halfW` × `halfH`). Off: `mask` null. Call every frame before
     * {@link render} (it follows the camera).
     */
    setHeatHaze(mask: Texture | null, halfW: number, halfH: number, time: number): void {
        const pass = this.hazePass;
        if (!pass) return;
        pass.enabled = mask !== null;
        if (!mask) return;
        const u = pass.uniforms;
        u.uMask!.value = mask;
        (u.uHalf!.value as Vector2).set(halfW, halfH);
        u.uTime!.value = time;
        this.camera.updateMatrixWorld();
        (u.uInvProj!.value as Matrix4).copy((this.camera as Camera & { projectionMatrixInverse: Matrix4 }).projectionMatrixInverse);
        (u.uCamWorld!.value as Matrix4).copy(this.camera.matrixWorld);
        (u.uCamPos!.value as Vector3).setFromMatrixPosition(this.camera.matrixWorld);
    }

    dispose(): void {
        this.teardown();
    }

    private applyParams(): void {
        if (this.ao !== 'off' && this.aoPass) {
            const a = AO[this.ao];
            this.aoPass.blendIntensity = a.blendIntensity;
            this.aoPass.updateGtaoMaterial({
                radius: a.radius,
                scale: a.scale,
                samples: a.samples,
                thickness: a.thickness,
                distanceExponent: 1,
                distanceFallOff: 1,
                screenSpaceRadius: false,
            });
            this.aoPass.updatePdMaterial({
                lumaPhi: 10,
                depthPhi: 2,
                normalPhi: 3,
                radius: a.pdRadius,
                radiusExponent: 1,
                rings: 2,
                samples: a.pdSamples,
            });
            // tier switch without a pass rebuild (Shift+O) changes resScale too
            this.applyAoResolution();
        }
        if (this.lookPass) this.lookPass.uniforms['uClarity']!.value = this.look === 'ultra' ? 1 : 0;
        this.applyBloomParams();
        if (this.vignette !== 'off' && this.vignettePass) {
            const v = VIGNETTE[this.vignette];
            const offset = this.vignettePass.uniforms['offset'];
            const darkness = this.vignettePass.uniforms['darkness'];
            if (offset) offset.value = v.offset;
            if (darkness) darkness.value = v.darkness;
        }
    }

    /** Bloom threshold / strength / radius, including the snow-cover bias. */
    private applyBloomParams(): void {
        if (this.bloom === 'off' || !this.bloomPass) return;
        const b = BLOOM[this.bloom];
        const snow = this.snowCover;
        this.bloomPass.threshold = b.threshold + snow * BLOOM_SNOW_THRESHOLD_LIFT;
        this.bloomPass.strength = b.strength * (1 - snow * (1 - BLOOM_SNOW_STRENGTH_SCALE));
        this.bloomPass.radius = b.radius;
    }

    private build(): void {
        // the size the renderer draws at, not the canvas's size on screen: the same in play,
        // but a replay film draws at 4K behind a smaller window (its frames came out upscaled)
        const size = this.renderer.getSize(new Vector2());
        this.resolution.set(Math.max(4, size.x), Math.max(4, size.y));
        const pr = this.renderer.getPixelRatio();
        const bw = Math.max(4, Math.floor(this.resolution.x * pr));
        const bh = Math.max(4, Math.floor(this.resolution.y * pr));

        // as the canvas was made: the setting itself only counts from the next match on
        const smooth = this.renderer.getContext().getContextAttributes()?.antialias === true;
        // the frame is drawn with a depth texture, which the AO reads (see the AO pass below)
        const target = new WebGLRenderTarget(bw, bh, { type: HalfFloatType, depthTexture: smooth ? null : new DepthTexture(bw, bh) });
        target.texture.name = 'EffectComposer.rt1';
        const composer = new EffectComposer(this.renderer, target);
        this.smoothPass = smooth ? new SmoothScenePass(this.scene, this.camera, bw, bh) : null;
        composer.addPass(this.smoothPass ?? new RenderPass(this.scene, this.camera));

        if (this.ao !== 'off') {
            const s = AO[this.ao].resScale;
            const ao = new GTAOPass(
                this.scene,
                this.camera,
                Math.max(4, Math.floor(bw * s)),
                Math.max(4, Math.floor(bh * s)),
            );
            ao.output = GTAOPass.OUTPUT.Default;
            // AO from the frame's own depth (its normals rebuilt from it): no second drawing of
            // the whole scene for a depth/normal G-buffer, which in a big battle doubled every
            // unit's cost on the GPU. The frame's depth is the composer's read buffer, which
            // render() hands the pass each frame.
            ao.setGBuffer((this.smoothPass?.target ?? composer.readBuffer).depthTexture!, undefined);
            const gtao = ao as unknown as GtaoMaterials;
            snapAoToDepthTexels(gtao.gtaoMaterial);
            snapAoToDepthTexels(gtao.pdMaterial);
            composer.addPass(ao);
            this.aoPass = ao;
        } else {
            this.aoPass = null;
        }

        // heat shimmer (ultra fire), before the bloom so the glow shimmers too; off until a fire burns
        const haze = new ShaderPass(HEAT_HAZE_SHADER);
        haze.enabled = false;
        composer.addPass(haze);
        this.hazePass = haze;

        if (this.bloom !== 'off') {
            const bloom = new UnrealBloomPass(this.resolution.clone(), 0.5, 0.4, 0.85);
            composer.addPass(bloom);
            this.bloomPass = bloom;
        } else {
            this.bloomPass = null;
        }

        if (this.vignette !== 'off') {
            const vignette = new ShaderPass(VignetteShader);
            composer.addPass(vignette);
            this.vignettePass = vignette;
        } else {
            this.vignettePass = null;
        }

        if (lookSharpens(this.look)) {
            const look = new ShaderPass(LOOK_SHADER);
            composer.addPass(look);
            this.lookPass = look;
        } else {
            this.lookPass = null;
        }

        // (its tone mapping carries the picture style's grade: lookFx.ts hands it the uniform)
        composer.addPass(new OutputPass());
        this.composer = composer;
        this.setSize(this.resolution.x, this.resolution.y);
    }

    private teardown(): void {
        this.smoothPass?.dispose();
        this.smoothPass = null;
        this.composer?.dispose();
        this.composer = null;
        this.aoPass = null;
        this.bloomPass = null;
        this.vignettePass = null;
        this.lookPass = null;
        this.hazePass = null;
    }
}

/** whether the stack sharpens (and so is needed, in deployment too) */
function lookSharpens(look: SharpenQuality): boolean {
    return look !== 'off';
}

/**
 * The picture style's sharpening: each pixel pushed away from its four neighbours' mean,
 * held inside their range (no halos). Ultra adds local contrast ("clarity"): an area stands
 * out a little from the average of a wider ring around it. On the frame before tone mapping.
 */
const LOOK_SHADER = {
    uniforms: {
        tDiffuse: { value: null },
        uTexel: { value: new Vector2(1 / 1024, 1 / 1024) },
        uClarity: { value: 0 },
    },
    vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform vec2 uTexel;
        uniform float uClarity;
        varying vec2 vUv;
        void main() {
            vec4 c = texture2D(tDiffuse, vUv);
            vec3 n = texture2D(tDiffuse, vUv + vec2(0.0, uTexel.y)).rgb;
            vec3 s = texture2D(tDiffuse, vUv - vec2(0.0, uTexel.y)).rgb;
            vec3 e = texture2D(tDiffuse, vUv + vec2(uTexel.x, 0.0)).rgb;
            vec3 w = texture2D(tDiffuse, vUv - vec2(uTexel.x, 0.0)).rgb;
            vec3 lo = min(c.rgb, min(min(n, s), min(e, w)));
            vec3 hi = max(c.rgb, max(max(n, s), max(e, w)));
            c.rgb = clamp(c.rgb + 0.45 * (c.rgb - 0.25 * (n + s + e + w)), lo, hi);
            if (uClarity > 0.0) {
                vec2 wide = uTexel * 9.0;
                vec3 around = vec3(0.0);
                for (int i = 0; i < 8; i++) {
                    float a = float(i) * 0.7853982;
                    around += min(texture2D(tDiffuse, vUv + vec2(cos(a), sin(a)) * wide).rgb, vec3(1.0));
                }
                float ratio = (dot(min(c.rgb, vec3(1.0)), vec3(0.333)) + 0.02) / (dot(around, vec3(0.0416)) + 0.02);
                c.rgb *= pow(clamp(ratio, 0.6, 1.6), 0.22 * uClarity);
            }
            gl_FragColor = c;
        }
    `,
};

/**
 * Heat shimmer: each pixel's view ray is followed down to the ground plane, the fire mask read
 * there; over burning ground the picture is pushed about by a small, rising, wavering offset
 * (the hot air above it bending the light). Nothing else is touched.
 */
const HEAT_HAZE_SHADER = {
    uniforms: {
        tDiffuse: { value: null },
        uMask: { value: null },
        uHalf: { value: new Vector2(1, 1) },
        uTime: { value: 0 },
        uInvProj: { value: new Matrix4() },
        uCamWorld: { value: new Matrix4() },
        uCamPos: { value: new Vector3() },
        uStrength: { value: 0.0011 },
    },
    vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
    `,
    fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D uMask;
        uniform vec2 uHalf;
        uniform float uTime;
        uniform mat4 uInvProj;
        uniform mat4 uCamWorld;
        uniform vec3 uCamPos;
        uniform float uStrength;
        varying vec2 vUv;
        void main() {
            vec4 v = uInvProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
            vec3 dir = normalize((uCamWorld * vec4(v.xyz / v.w, 0.0)).xyz);
            float m = 0.0;
            vec3 hit = vec3(0.0);
            if (dir.y < -1e-3) {
                hit = uCamPos + dir * (-uCamPos.y / dir.y);
                vec2 muv = vec2((hit.x + uHalf.x) / (2.0 * uHalf.x), (uHalf.y - hit.z) / (2.0 * uHalf.y));
                if (muv.x > 0.0 && muv.x < 1.0 && muv.y > 0.0 && muv.y < 1.0) {
                    m = smoothstep(0.12, 0.45, texture2D(uMask, muv).g);
                }
            }
            vec2 off = vec2(0.0);
            if (m > 0.001) {
                // wavering, and drifting upward on screen like rising air
                float a = sin(hit.x * 1.7 + uTime * 3.1 + sin(hit.z * 2.3 + uTime * 1.9) * 1.5);
                float b = sin(hit.z * 1.9 - uTime * 3.7 + sin(hit.x * 1.3 - uTime * 2.3) * 1.5);
                off = vec2(a * 0.6, b) * uStrength * m;
            }
            gl_FragColor = texture2D(tDiffuse, vUv + off);
        }
    `,
};
