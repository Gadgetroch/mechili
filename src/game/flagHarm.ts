/**
 * What a battle does to the flags (strongholdFlags.ts): fire chars and eats the cloth, acid eats
 * holes in it, frost stiffens it, a battered building's hangs in shreds, and a heavy blow close by
 * breaks it off: it tumbles down the wall and stays on the ground until the building is mended.
 * Reads the spots buildingHazardFx.ts puts on the buildings and the sim's blasts. Render-only: the
 * sim knows nothing of it.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import { buildingSplats } from './buildingHazard';
import { worldHeightAt } from './map';
import type { SimEvent } from './sim';

/** seconds: a lit cloth burns away, acid eats its holes, frost stiffens it, and it thaws again */
const SECONDS = { burn: 9, acid: 5, freeze: 0.8, thaw: 3 };
/** a flame that sets nothing alight only singes the edge */
const SINGED = 0.22;
/** from this much on the fire feeds itself */
const LIT = 0.12;
/** a flame is thrown up from the burning edge this often (s) */
const FLAME_EVERY = 0.16;
/** a blast strains a pole within its radius fully, up to this far outside it (wu) less and less */
const BLAST_FADE = 5;
/** the break: seconds until it is over the edge, then it falls (wu/s²) */
const TIP_SECONDS = 0.45;
const GRAVITY = 26;

type Blast = Extract<SimEvent, { kind: 'explosion' }>;

/** how much of a pole one blast breaks, right at it: at 1 it snaps */
function strainOf(e: Blast): number {
    if (e.meteor === 'great' || e.rect) return 1.2;
    if (e.rocket || e.shell) return 0.6;
    if (e.heavy) return 0.4;
    return e.meteor ? 0.35 : 0.1;
}

/** where a flag is and which way it would fall */
export interface FlagPlace {
    /** the pole's foot, or the banner's rod */
    at: Vector3;
    /** the middle of the cloth */
    middle: Vector3;
    /** half its length (wu) */
    reach: number;
    /** the way off the building (level, length 1), how far to its edge, and to where it may lie */
    out: Vector3;
    edge: number;
    clear: number;
    /** a banner turns cloth up, a pole tips over */
    banner: boolean;
}

export class FlagHarm {
    burn = 0;
    acid = 0;
    frost = 0;
    /** 0..1 how brightly its edge burns now */
    heat = 0;
    /** 0..1 in shreds, as battered as its building was */
    torn = 0;
    /** the cloth's own time (s): stands still in the frost */
    clock = 0;
    private strain = 0;
    private flame = 0;
    private fall: { t: number; end: number; from: Vector3; out: Vector3; edge: number; clear: number; ground: number; axis: Vector3; banner: boolean } | null = null;

    get broken(): boolean {
        return this.fall !== null;
    }

    /** the cloth has burned away */
    get gone(): boolean {
        return this.burn >= 1;
    }

    /** a frame older; `weak` 0..1: how battered its building is. True: a flame leaves the burning edge */
    step(dt: number, clothDt: number, place: FlagPlace, blasts: readonly Blast[], weak: number): boolean {
        this.torn = Math.max(this.torn, Math.min(1, Math.max(0, (weak - 0.2) / 0.75)));
        let fire = 0, singe = 0, acid = 0, frost = 0;
        if (!this.fall) {
            const { at, middle, reach } = place;
            for (const s of buildingSplats()) {
                if (s.kind === 'oil' || s.live < 0.2) continue;
                // flames climb: what burns below the cloth reaches it too
                const over = Math.max(0, middle.y - s.y) * (s.kind === 'fire' ? 0.55 : 1) + Math.max(0, s.y - middle.y);
                const near = Math.min(Math.hypot(middle.x - s.x, middle.z - s.z, over) - reach, Math.hypot(at.x - s.x, at.y - s.y, at.z - s.z));
                if (near > s.r) continue;
                if (s.kind === 'fire') fire = Math.max(fire, s.live);
                else if (s.kind === 'heat') singe = Math.max(singe, s.live);
                else if (s.kind === 'acid') acid = Math.max(acid, s.live);
                else frost = Math.max(frost, s.live);
            }
            for (const e of blasts) {
                const away = Math.hypot(e.x - at.x, e.z - at.z) - e.radius;
                if (away < BLAST_FADE) this.strain += strainOf(e) * (1 + 0.6 * weak) * (1 - Math.max(0, away) / BLAST_FADE);
            }
            if (this.strain >= 1) this.snap(place);
        } else {
            this.fall.t += dt;
        }
        // frost puts the fire out
        const lit = frost < 0.3 && (fire > 0 || this.burn > LIT) && !this.gone;
        if (lit) this.burn = Math.min(1, this.burn + dt / SECONDS.burn);
        else if (singe > 0) this.burn = Math.max(this.burn, Math.min(SINGED, this.burn + dt / SECONDS.burn));
        // (singed only: it doesn't burn on)
        if (!lit && this.burn > LIT && fire === 0) this.burn = Math.min(this.burn, SINGED);
        this.heat += ((lit ? 1 : singe * 0.6) - this.heat) * Math.min(1, dt * 3);
        this.acid = Math.min(1, this.acid + (acid * dt) / SECONDS.acid);
        this.frost = frost > this.frost ? Math.min(frost, this.frost + dt / SECONDS.freeze) : Math.max(frost, this.frost - dt / SECONDS.thaw);
        this.clock += clothDt * (1 - this.frost);
        if (!lit) return false;
        this.flame += dt;
        if (this.flame < FLAME_EVERY) return false;
        this.flame %= FLAME_EVERY;
        return true;
    }

    private snap({ at, out, edge, clear, banner }: FlagPlace): void {
        const x = at.x + out.x * clear, z = at.z + out.z * clear;
        const ground = Math.min(worldHeightAt(x, z), at.y);
        const axis = banner ? new Vector3(out.z, 0, -out.x).negate() : new Vector3(out.z, 0, -out.x);
        this.fall = { t: 0, end: TIP_SECONDS + Math.sqrt((2 * (at.y - ground)) / GRAVITY), from: at.clone(), out: out.clone(), edge, clear, ground, axis, banner };
    }

    /** moves a standing flag's matrix to where the broken one is now */
    applyFall(stand: Matrix4): void {
        const f = this.fall;
        if (!f) return;
        const tip = Math.min(1, f.t / TIP_SECONDS);
        const drop = Math.min(f.end - TIP_SECONDS, Math.max(0, f.t - TIP_SECONDS));
        const falling = drop / Math.max(0.01, f.end - TIP_SECONDS);
        const along = f.edge * tip * tip + (f.clear - f.edge) * falling;
        // it bounces once
        const after = Math.min(1, Math.max(0, f.t - f.end) / 0.3);
        const hop = f.edge > 1 ? Math.sin(Math.PI * tip) * 0.9 : 0;
        const height = Math.max(f.ground + 0.18, f.from.y + hop - 0.5 * GRAVITY * drop * drop) + Math.sin(Math.PI * after) * 0.4;
        const angle = (Math.PI / 2) * (0.5 * tip * tip + 0.5 * falling) + Math.sin(Math.PI * after) * 0.08;
        _turn.setFromAxisAngle(f.axis, angle);
        stand.setPosition(0, 0, 0).premultiply(_spin.makeRotationFromQuaternion(_turn)).setPosition(f.from.x + f.out.x * along, height, f.from.z + f.out.z * along);
    }
}

const _turn = new Quaternion();
const _spin = new Matrix4();

/** vertex: per flag. aHarm: burnt, eaten by acid, frozen, in shreds. aLife: its own time, how its edge glows, its seed */
export const HARM_VERTEX_HEAD = /* glsl */ `
attribute vec4 aHarm;
attribute vec3 aLife;
varying vec4 vHarm;
varying vec2 vHarmAt;
varying vec2 vHarmLife;
`;
export const HARM_VERTEX = /* glsl */ `
	vHarm = aHarm;
	vHarmAt = position.xy;
	vHarmLife = aLife.yz;
`;

export const HARM_FRAGMENT_HEAD = /* glsl */ `
varying vec4 vHarm;
varying vec2 vHarmAt;
varying vec2 vHarmLife;
float harmHash( vec2 p ) { p = fract( p * vec2( 0.3183, 0.3679 ) + 0.1 ) * 17.0; p = fract( p * vec2( 12.34, 45.21 ) ); p += dot( p, p + 45.32 ); return fract( p.x * p.y ); }
float harmNoise( vec2 p ) {
	vec2 i = floor( p ), f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( harmHash( i ), harmHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( harmHash( i + vec2( 0.0, 1.0 ) ), harmHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
`;

/** after the cloth's own picture: what is gone turns clear (the alpha test drops it, in the shadow too) */
export const HARM_FRAGMENT = /* glsl */ `
	float harmGlow = 0.0;
	if ( vHarm.x + vHarm.y + vHarm.z + vHarm.w > 0.001 ) {
		// along the cloth and across it, as long as it is wide
#ifdef FLAG_BANNER
		vec2 at = vec2( vHarmAt.x * 1.38, vHarmAt.y ) + vHarmLife.y * 7.0;
#else
		vec2 at = vec2( vHarmAt.x * 2.0, vHarmAt.y ) + vHarmLife.y * 7.0;
#endif
		float coarse = harmNoise( at * 5.0 ), fine = harmNoise( at * 17.0 );
		if ( vHarm.w > 0.0 ) {
			// shreds: slits run in from the free end, and a hole or two
			float slit = harmNoise( vec2( vHarmAt.y * 11.0 + vHarmLife.y * 9.0, vHarmAt.x * 1.3 ) );
			float left = 1.42 - 0.75 * vHarm.w - vHarmAt.x * 0.8 - slit * 0.55 - fine * 0.08;
			float hole = 1.06 - 0.36 * vHarm.w - harmNoise( at * 3.4 + 11.0 ) - fine * 0.1;
			if ( min( left, hole ) < 0.0 ) diffuseColor.a = 0.0;
		}
		if ( vHarm.y > 0.0 ) {
			float eaten = harmNoise( at * 6.5 + 3.0 ) * 0.8 + fine * 0.2 - ( 1.0 - 0.52 * vHarm.y );
			if ( eaten > 0.0 ) diffuseColor.a = 0.0;
			float rim = smoothstep( -0.16, 0.0, eaten );
			diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.3, 0.42, 0.06 ) * ( 0.5 + fine ), rim * 0.85 );
			diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.72, 0.85, 0.42 ), vHarm.y * 0.55 * coarse );
		}
		if ( vHarm.x > 0.0 ) {
			// from the free end and the edges inward
			float edge = vHarmAt.x * 0.62 + abs( vHarmAt.y ) * 0.36 + coarse * 0.34 + fine * 0.12;
			float front = edge - mix( 1.3, 0.0, vHarm.x );
			if ( front > 0.0 ) diffuseColor.a = 0.0;
			float soot = smoothstep( -0.42, -0.04, front );
			diffuseColor.rgb *= mix( vec3( 1.0 ), vec3( 0.1, 0.07, 0.05 ), soot );
			harmGlow = smoothstep( -0.05, -0.008, front ) * vHarmLife.x * ( 0.55 + 0.45 * fine );
		}
		if ( vHarm.z > 0.0 ) {
			float crystals = smoothstep( 0.35, 0.8, fine * 0.55 + coarse * 0.6 );
			vec3 ice = mix( vec3( 0.46, 0.66, 0.82 ), vec3( 0.9, 0.96, 1.0 ), crystals );
			diffuseColor.rgb = mix( diffuseColor.rgb, ice, vHarm.z * ( 0.3 + 0.38 * crystals ) );
		}
	}
`;
export const HARM_GLOW = /* glsl */ `
	totalEmissiveRadiance += harmGlow * vec3( 2.4, 0.6, 0.08 );
`;
