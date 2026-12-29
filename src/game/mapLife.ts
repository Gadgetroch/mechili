import {
    BufferGeometry, Color, DoubleSide, Float32BufferAttribute, IcosahedronGeometry, InstancedBufferAttribute, InstancedBufferGeometry,
    InstancedMesh, Matrix4, Mesh, MeshLambertMaterial, NormalBlending, Points, Quaternion, ShaderMaterial, Vector3, type Scene,
} from 'three';
import type { Biome } from './biome';
import { worldHeightAt } from './map';
import { attackNodeWorld, getUnitPerches, getUnitRoofPeak } from './unitModels';
import type { Unit } from './units';
import type { Atmosphere } from './weather';
import { WIND, windStrengthUniform, windTimeUniform } from './wind';

/**
 * What lives on a map: birds on the keep's roof, bats round the tower at night, something in the
 * air and near the ground that belongs to each landscape. Render-only. One draw for everything
 * that flies, one for the motes, one for the steppe's tumbleweeds; flight runs in the shader.
 */
type Place = Biome | 'valley';
type When = 0 | 1 | 2; // always, by day, at night

interface Kind {
    /** wing tip to wing tip, wu */
    size: number;
    colour: number;
    /** wing beats, radians per second; 0..1: how much of the time it glides */
    beat: number;
    glide: number;
    when: When;
    radius: readonly [number, number];
    height: readonly [number, number];
    /** wu per second */
    speed: number;
    /** 0..1: how unsteady the path is */
    erratic: number;
}

const KINDS = {
    dove: { size: 2.4, colour: 0x9c9a94, beat: 17, glide: 0.35, when: 1, radius: [7, 13], height: [3, 8], speed: 8, erratic: 0.25 },
    bat: { size: 1.5, colour: 0x17131a, beat: 24, glide: 0, when: 2, radius: [3.5, 8], height: [-1, 4], speed: 8, erratic: 0.9 },
    hawk: { size: 6.5, colour: 0x4a3420, beat: 5, glide: 0.9, when: 1, radius: [22, 40], height: [20, 28], speed: 10, erratic: 0.05 },
    vulture: { size: 7, colour: 0x1d1814, beat: 4, glide: 0.95, when: 1, radius: [14, 26], height: [18, 28], speed: 8, erratic: 0.05 },
    raven: { size: 3, colour: 0x101014, beat: 11, glide: 0.5, when: 1, radius: [12, 26], height: [12, 20], speed: 10, erratic: 0.2 },
    butterfly: { size: 1.1, colour: 0xf0b030, beat: 19, glide: 0, when: 1, radius: [1.5, 4], height: [1, 2.6], speed: 2, erratic: 1 },
    dragonfly: { size: 1.3, colour: 0x3fb6c8, beat: 60, glide: 0, when: 1, radius: [2, 6], height: [1, 2.6], speed: 6, erratic: 0.7 },
} satisfies Record<string, Kind>;

const LIFE: Record<Place, { flyers: readonly (readonly [keyof typeof KINDS, number])[]; mote: { day: number | null; night: number | null; autumn?: number } }> = {
    valley: { flyers: [['hawk', 2], ['butterfly', 16]], mote: { day: null, night: 0xc8ff50, autumn: 0xb0561a } },
    snowPass: { flyers: [['raven', 5]], mote: { day: 0xffffff, night: null } },
    steppe: { flyers: [['vulture', 5]], mote: { day: 0xd9b27a, night: null } },
    marsh: { flyers: [['dragonfly', 16], ['raven', 2]], mote: { day: null, night: 0x7dffb0 } },
};

const CAPACITY = 96;
const DOVES = 6;
const BATS = 5;
const MOTES = 280;
/** whirlwinds wandering along the edge of a dry (dust) or icy (powder) field */
const WHIRLS = 2;
/** hearth smoke: puffs per chimney */
const PUFFS = 14;
const CHIMNEYS = 6;
const TUMBLEWEEDS = 6;

/** 1 once a noise has scared the birds off the roof (eased) */
const alarmUniform = { value: 0 };
const nightUniform = { value: 0 };

/** body and tail in one, two wings: 14 triangles, nose toward +z, one unit from tip to tip */
function flyerGeometry(): InstancedBufferGeometry {
    const p = [
        0, 0, 0.24, 0.045, 0, 0.04, 0, 0.05, 0.05, -0.045, 0, 0.04, 0, -0.045, 0.03, 0, 0.01, -0.16, 0.07, 0, -0.27, -0.07, 0, -0.27,
        0.03, 0.02, 0.1, 0.03, 0.02, -0.07, 0.27, 0.02, 0.08, 0.25, 0.02, -0.08, 0.5, 0.02, -0.03,
        -0.03, 0.02, 0.1, -0.03, 0.02, -0.07, -0.27, 0.02, 0.08, -0.25, 0.02, -0.08, -0.5, 0.02, -0.03,
    ];
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(p, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(p.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    geometry.setIndex([
        0, 1, 2, 0, 2, 3, 0, 4, 1, 0, 3, 4, 5, 2, 1, 5, 3, 2, 5, 6, 7,
        8, 10, 9, 10, 11, 9, 10, 12, 11, 13, 14, 15, 15, 14, 16, 15, 16, 17,
    ]);
    for (const name of ['aHome', 'aPath', 'aLook', 'aTint']) {
        geometry.setAttribute(name, new InstancedBufferAttribute(new Float32Array(CAPACITY * (name === 'aTint' ? 3 : 4)), name === 'aTint' ? 3 : 4));
    }
    geometry.instanceCount = 0;
    return geometry;
}

const FLIGHT_GLSL = /* glsl */ `
attribute vec4 aHome;  // home, its own phase 0..1
attribute vec4 aPath;  // radius, height over home, turns (rad/s, signed), 0..1 of the time perched
attribute vec4 aLook;  // size, wing beat, glide, when + erratic * 0.5
attribute vec3 aTint;
uniform float uWindTime;
uniform float uAlarm;
uniform float uNight;
float flying( float t ) {
    if ( aPath.w <= 0.0 ) return 1.0;
    float c = fract( t / ( 26.0 + 14.0 * fract( aHome.w * 7.3 ) ) + aHome.w );
    float own = smoothstep( aPath.w, aPath.w + 0.07, c ) * ( 1.0 - smoothstep( 0.9, 1.0, c ) );
    return max( own, uAlarm );
}
vec3 flightAt( float t, float erratic ) {
    float a = aHome.w * 6.2832 + t * aPath.z;
    float wild = erratic * ( sin( t * 1.9 + aHome.w * 31.0 ) + 0.6 * sin( t * 3.3 + aHome.w * 57.0 ) );
    vec3 circle = vec3( cos( a ), 0.0, sin( a ) ) * aPath.x * ( 1.0 + 0.4 * wild );
    circle.y = aPath.y + sin( t * 0.7 + aHome.w * 17.0 ) * ( 0.4 + aPath.x * 0.05 ) + wild * 0.5;
    return aHome.xyz + circle * flying( t );
}
`;

function flyerMaterial(): MeshLambertMaterial {
    const material = new MeshLambertMaterial({ side: DoubleSide });
    material.onBeforeCompile = (shader) => {
        Object.assign(shader.uniforms, { uWindTime: windTimeUniform, uAlarm: alarmUniform, uNight: nightUniform });
        shader.vertexShader = 'varying vec3 vTint;\n' + FLIGHT_GLSL + shader.vertexShader.replace(
            '#include <begin_vertex>',
            /* glsl */ `
  vTint = aTint;
  float when = floor( aLook.w );
  float erratic = fract( aLook.w ) * 2.0;
  float shown = when < 0.5 ? 1.0 : when < 1.5 ? 1.0 - uNight : uNight;
  float air = flying( uWindTime );
  vec3 here = flightAt( uWindTime, erratic );
  vec3 going = flightAt( uWindTime + 0.12, erratic ) - here;
  float still = aHome.w * 40.0;
  vec3 ahead = normalize( mix( vec3( sin( still ), 0.0, cos( still ) ), going, step( 0.002, length( going ) ) * step( 0.01, air ) ) + vec3( 0.0, 0.0, 1e-4 ) );
  vec3 side = normalize( cross( vec3( 0.0, 1.0, 0.0 ), ahead ) );
  // beats, with rests on spread wings; folded on the perch
  float rest = step( 1.0 - aLook.z, fract( uWindTime * 0.13 + aHome.w * 5.0 ) );
  float beat = mix( sin( uWindTime * aLook.y + aHome.w * 6.2832 ), 0.25, rest ) * air;
  vec3 body = position;
  body.x *= mix( 0.3, 1.0, air );
  // sitting up: plump, head high
  body.y = mix( position.y * 3.2 + 0.13 + position.z * 0.55, position.y, air );
  body.y += abs( position.x ) * beat * 0.95;
  // a circling bird leans into its turn
  vec3 upward = normalize( cross( ahead, side ) + side * -sign( aPath.z ) * 0.35 * air * ( 1.0 - erratic ) );
  vec3 transformed = here + ( side * body.x + upward * body.y + ahead * body.z ) * aLook.x * shown;`,
        );
        shader.fragmentShader = 'varying vec3 vTint;\n' + shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\n  diffuseColor.rgb = vTint;');
    };
    material.customProgramCacheKey = () => 'map-flyers';
    return material;
}

/** fireflies, drifting leaves, dust or snow glitter: which one is a matter of colour and uniforms */
function moteMaterial(): ShaderMaterial {
    return new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: NormalBlending,
        uniforms: {
            uTime: windTimeUniform, uWind: windStrengthUniform, uColour: { value: new Color() }, uShare: { value: 0 },
            /** 0: fireflies (they stay and blink), 1: carried off by the wind, 2: turning in a whirlwind */
            uDrift: { value: 0 }, uSize: { value: 1 }, uScale: { value: 1 },
            uWhirls: { value: Array.from({ length: WHIRLS }, () => new Vector3()) },
        },
        vertexShader: /* glsl */ `
attribute float seed;
uniform float uTime, uWind, uDrift, uSize, uScale;
uniform vec3 uWhirls[ ${WHIRLS} ];
varying float vShine;
void main() {
    vec3 at = position;
    float t = uTime + seed * 100.0;
    vec3 roam = vec3( sin( t * 0.43 ), sin( t * 0.71 ) * 0.35, cos( t * 0.37 ) ) * 3.0;
    // carried: along the wind over 60 units, then again from the start, faded at both ends
    float way = fract( t * ( 0.03 + 0.03 * uWind ) );
    vec3 carried = vec3( ( way - 0.5 ) * 60.0, sin( t * 1.3 ) * 0.8 + ( 1.0 - way ) * 3.0, ( way - 0.5 ) * 15.0 + sin( t * 0.9 ) );
    float blink = pow( 0.5 + 0.5 * sin( t * 2.1 ), 2.0 );
    float faded = smoothstep( 0.0, 0.15, way ) * ( 1.0 - smoothstep( 0.8, 1.0, way ) );
    float size = uSize;
    if ( uDrift > 1.5 ) {
        // up a widening funnel that leans and sways
        float up = fract( seed * 7.0 + uTime * 0.16 );
        float round = seed * 91.0 + uTime * ( 6.5 - 3.5 * up );
        float wide = 0.5 + up * up * 4.2;
        vec3 foot = uWhirls[ int( mod( floor( seed * 997.0 ), ${WHIRLS}.0 ) ) ];
        at = foot + vec3( cos( round ) * wide + sin( uTime * 0.8 + up * 3.0 ) * up * 1.6, up * 13.0, sin( round ) * wide + cos( uTime * 0.6 + up * 2.0 ) * up );
        vShine = smoothstep( 0.0, 0.08, up ) * ( 1.0 - smoothstep( 0.55, 1.0, up ) ) * 0.6;
        size *= 1.0 + up * 3.0;
    } else {
        at += mix( roam, carried, uDrift );
        vShine = mix( blink, faded, uDrift );
    }
    vec4 view = modelViewMatrix * vec4( at, 1.0 );
    gl_Position = projectionMatrix * view;
    gl_PointSize = clamp( size * uScale / -view.z, 2.0, 40.0 );
}`,
        fragmentShader: /* glsl */ `
uniform vec3 uColour;
uniform float uShare;
varying float vShine;
void main() {
    float d = length( gl_PointCoord - 0.5 ) * 2.0;
    float a = ( 1.0 - smoothstep( 0.35, 1.0, d ) ) * vShine * uShare;
    if ( a < 0.01 ) discard;
    gl_FragColor = vec4( uColour, a );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`,
    });
}

/** grey puffs rising from a chimney, bent by the wind; home: the chimney's top */
function smokeMaterial(): ShaderMaterial {
    return new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uTime: windTimeUniform, uWind: windStrengthUniform, uNight: nightUniform, uScale: { value: 1 } },
        vertexShader: /* glsl */ `
attribute float seed;
uniform float uTime, uWind, uScale;
varying float vThick;
void main() {
    float age = fract( uTime * 0.11 + seed );
    float bend = age * age * ( 2.5 + 5.0 * min( uWind, 2.0 ) );
    vec3 at = position + vec3( bend + sin( uTime * 0.7 + seed * 40.0 ) * age * 0.7, age * 8.0, bend * 0.25 + cos( uTime * 0.5 + seed * 30.0 ) * age * 0.7 );
    vThick = smoothstep( 0.0, 0.12, age ) * ( 1.0 - age ) * 0.6;
    vec4 view = modelViewMatrix * vec4( at, 1.0 );
    gl_Position = projectionMatrix * view;
    gl_PointSize = clamp( ( 1.3 + age * 4.0 ) * uScale / -view.z, 1.0, 120.0 );
}`,
        fragmentShader: /* glsl */ `
uniform float uNight;
varying float vThick;
void main() {
    float d = length( gl_PointCoord - 0.5 ) * 2.0;
    float a = ( 1.0 - smoothstep( 0.1, 1.0, d ) ) * vThick;
    if ( a < 0.005 ) discard;
    gl_FragColor = vec4( mix( vec3( 0.62, 0.61, 0.59 ), vec3( 0.24, 0.26, 0.31 ), uNight ), a );
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
}`,
    });
}

interface Weed { x: number; z: number; speed: number; size: number; turned: number }

export class MapLife {
    private readonly flyers = new Mesh(flyerGeometry(), flyerMaterial());
    private readonly motes: Points<BufferGeometry, ShaderMaterial> | null;
    private readonly smoke: Points<BufferGeometry, ShaderMaterial>;
    private readonly whirls = Array.from({ length: WHIRLS }, (_, i) => ({ turn: (i / WHIRLS) * Math.PI * 2 + Math.random(), speed: (i % 2 ? -1 : 1) * (0.03 + Math.random() * 0.02) }));
    private readonly weeds: { mesh: InstancedMesh; list: Weed[] } | null;
    private readonly place: Place;
    private readonly wild: number;
    private roofs = '';
    private alarm = 0;

    constructor(private readonly scene: Scene, biome: Biome | undefined, private readonly halfW: number, private readonly halfH: number, light: boolean) {
        this.place = biome ?? 'valley';
        this.flyers.name = 'map-flyers';
        this.flyers.frustumCulled = false;
        this.flyers.userData.gtaoSkip = true;
        scene.add(this.flyers);
        this.wild = this.placeWild(light);
        this.motes = light ? null : this.createMotes();
        this.smoke = this.createSmoke();
        this.weeds = this.place === 'steppe' ? this.createWeeds() : null;
    }

    /** a spot along the board's edge, from `from` to `to` units outside it (negative: on the board) */
    private rim(from: number, to: number): Vector3 {
        const side = Math.floor(Math.random() * 4);
        const out = from + Math.random() * (to - from), along = Math.random() * 2 - 1;
        const x = side < 2 ? (side === 0 ? -1 : 1) * (this.halfW + out) : along * this.halfW;
        const z = side < 2 ? along * this.halfH : (side === 2 ? -1 : 1) * (this.halfH + out);
        return new Vector3(x, worldHeightAt(x, z), z);
    }

    private put(i: number, kind: Kind, home: { x: number; y: number; z: number }, perched: number): void {
        const { aHome, aPath, aLook, aTint } = this.flyers.geometry.attributes as Record<string, InstancedBufferAttribute>;
        const between = ([a, b]: readonly [number, number]) => a + Math.random() * (b - a);
        const radius = between(kind.radius), colour = new Color(kind.colour);
        // butterflies come in several colours
        if (kind === KINDS.butterfly) colour.setHex([0xf0b030, 0xb8b4a8, 0x4a7de0, 0xd8602a][i % 4]!);
        aHome!.setXYZW(i, home.x, home.y, home.z, Math.random());
        aPath!.setXYZW(i, radius, between(kind.height), ((Math.random() < 0.5 ? -1 : 1) * kind.speed) / radius, perched);
        aLook!.setXYZW(i, kind.size * (0.85 + Math.random() * 0.3), kind.beat, kind.glide, kind.when + Math.min(0.499, kind.erratic * 0.499));
        aTint!.setXYZ(i, colour.r, colour.g, colour.b);
    }

    private placeWild(light: boolean): number {
        let n = 0;
        for (const [name, count] of LIFE[this.place].flyers) {
            const kind: Kind = KINDS[name];
            const low = kind.height[0] < 5;
            // big birds share one circle, high over the edge of the field
            const flock = this.rim(-25, 5);
            for (let i = 0; i < (light && low ? 0 : count); i++) this.put(n++, kind, low ? this.rim(-24, 1) : flock, 0);
        }
        return n;
    }

    private createMotes(): Points<BufferGeometry, ShaderMaterial> {
        const position: number[] = [], seed: number[] = [];
        for (let i = 0; i < MOTES; i++) {
            const at = this.rim(-45, 6);
            position.push(at.x, at.y + 0.6 + Math.random() * 3, at.z);
            seed.push(Math.random());
        }
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
        geometry.setAttribute('seed', new Float32BufferAttribute(seed, 1));
        const points = new Points(geometry, moteMaterial());
        points.name = 'map-motes';
        points.frustumCulled = false;
        points.visible = false;
        points.renderOrder = 3;
        this.scene.add(points);
        return points;
    }

    private createSmoke(): Points<BufferGeometry, ShaderMaterial> {
        const geometry = new BufferGeometry();
        geometry.setAttribute('position', new Float32BufferAttribute(CHIMNEYS * PUFFS * 3, 3));
        geometry.setAttribute('seed', new Float32BufferAttribute(Array.from({ length: CHIMNEYS * PUFFS }, (_, i) => (i % PUFFS) / PUFFS + Math.floor(i / PUFFS) * 0.37), 1));
        geometry.setDrawRange(0, 0);
        const points = new Points(geometry, smokeMaterial());
        points.name = 'map-smoke';
        points.frustumCulled = false;
        points.renderOrder = 3;
        this.scene.add(points);
        return points;
    }

    private createWeeds(): { mesh: InstancedMesh; list: Weed[] } {
        const geometry = new IcosahedronGeometry(1, 1);
        const material = new MeshLambertMaterial({ color: 0x8a6a3a, wireframe: true });
        const mesh = new InstancedMesh(geometry, material, TUMBLEWEEDS);
        mesh.name = 'map-tumbleweeds';
        mesh.frustumCulled = false;
        this.scene.add(mesh);
        const list = Array.from({ length: TUMBLEWEEDS }, () => {
            const { x, z } = this.rim(3, 30);
            return { x, z, speed: 4 + Math.random() * 4, size: 0.5 + Math.random() * 0.5, turned: 0 };
        });
        return { mesh, list };
    }

    /** the first shot: the birds on the roofs are off, for the rest of the battle */
    startle(): void {
        this.alarm = 1;
    }

    calm(): void {
        this.alarm = 0;
    }

    update(dt: number, units: readonly Unit[], air: Readonly<Atmosphere> | null, pixels: number): void {
        const ease = 1 - Math.exp(-dt / 1.2);
        alarmUniform.value += (this.alarm - alarmUniform.value) * ease;
        const night = air?.timeOfDay === 'night' || air?.timeOfDay === 'dusk';
        nightUniform.value += ((night ? 1 : 0) - nightUniform.value) * ease;
        this.settleOnRoofs(units);
        this.updateMotes(night, air, pixels, ease);
        this.smoke.material.uniforms.uScale!.value = pixels;
        if (this.motes?.visible) this.moveWhirls(dt);
        this.rollWeeds(dt);
    }

    /** the birds' homes follow the buildings; only worked out when one was built, moved or lost */
    private settleOnRoofs(units: readonly Unit[]): void {
        const homes = units.filter((u) => !u.destroyed && u.team !== 'horde' && u.view.visible && /^(stronghold|research-center|command-tower)$/.test(u.type.modelId ?? u.type.id));
        const now = homes.map((u) => `${u.id}:${u.world.x}:${u.world.z}:${u.facing}`).join();
        if (now === this.roofs) return;
        this.roofs = now;
        let n = this.wild;
        let chimneys = 0;
        const puffs = this.smoke.geometry.getAttribute('position') as Float32BufferAttribute;
        for (const unit of homes) {
            const id = unit.type.modelId ?? unit.type.id;
            const at = (p: { x: number; y: number; z: number }) =>
                attackNodeWorld(p, unit.world.x, worldHeightAt(unit.world.x, unit.world.z) + unit.memberBaseY(), unit.world.z, unit.facing, unit.visualMeshScale());
            const peak = getUnitRoofPeak(id);
            if (!peak) continue;
            if (id === 'command-tower') {
                // a house with someone in: its chimney smokes
                if (chimneys >= CHIMNEYS) continue;
                const top = at(peak);
                for (let i = 0; i < PUFFS; i++) puffs.setXYZ(chimneys * PUFFS + i, top.x, top.y, top.z);
                chimneys++;
            } else if (id === 'research-center') {
                for (let i = 0; i < BATS && n < CAPACITY; i++) this.put(n++, KINDS.bat, at(peak), 0);
            } else {
                for (const perch of getUnitPerches(id).slice(0, DOVES)) if (n < CAPACITY) this.put(n++, KINDS.dove, at(perch), 0.62);
            }
        }
        puffs.needsUpdate = true;
        this.smoke.geometry.setDrawRange(0, chimneys * PUFFS);
        const geometry = this.flyers.geometry as InstancedBufferGeometry;
        geometry.instanceCount = n;
        for (const name of ['aHome', 'aPath', 'aLook', 'aTint']) geometry.attributes[name]!.needsUpdate = true;
    }

    private updateMotes(night: boolean, air: Readonly<Atmosphere> | null, pixels: number, ease: number): void {
        if (!this.motes) return;
        const { mote } = LIFE[this.place];
        const winter = air?.season === 'winter' && this.place !== 'snowPass';
        const wet = air !== null && air.weatherKind !== 'clear' && air.weatherIntensity > 0.2;
        const leaves = air?.season === 'autumn' && mote.autumn !== undefined;
        const colour = wet || winter ? null : leaves ? mote.autumn! : night ? mote.night : mote.day;
        const { uShare, uColour, uDrift, uSize, uScale } = this.motes.material.uniforms;
        uShare!.value += ((colour === null ? 0 : 1) - uShare!.value) * ease;
        this.motes.visible = uShare!.value > 0.02;
        uScale!.value = pixels;
        if (colour === null) return;
        const glows = night && !leaves;
        uColour!.value.setHex(colour).multiplyScalar(glows ? 2.2 : 1);
        uDrift!.value = glows ? 0 : leaves ? 1 : 2;
        uSize!.value = leaves ? 0.5 : glows ? 0.55 : 0.6;
    }

    /** round the board, just inside its edge */
    private moveWhirls(dt: number): void {
        const spots = this.motes!.material.uniforms.uWhirls!.value as Vector3[];
        this.whirls.forEach((whirl, i) => {
            whirl.turn += whirl.speed * dt;
            const x = Math.cos(whirl.turn) * (this.halfW - 4), z = Math.sin(whirl.turn) * (this.halfH - 4);
            spots[i]!.set(x, worldHeightAt(x, z), z);
        });
    }

    private rollWeeds(dt: number): void {
        if (!this.weeds) return;
        const { mesh, list } = this.weeds;
        const [dx, dz] = WIND.dir, wind = 0.35 + Math.min(1.5, windStrengthUniform.value);
        list.forEach((weed, i) => {
            const step = weed.speed * wind * dt;
            weed.x += dx * step;
            weed.z += dz * step;
            weed.turned += step / weed.size;
            const edge = this.halfW + 45;
            if (weed.x > edge) {
                weed.x = -edge;
                weed.z = (Math.random() < 0.5 ? -1 : 1) * (this.halfH + 3 + Math.random() * 25);
            }
            // small hops
            const hop = Math.abs(Math.sin(weed.turned * 0.7)) * 0.7 * weed.size;
            _at.set(weed.x, worldHeightAt(weed.x, weed.z) + weed.size * 0.8 + hop, weed.z);
            mesh.setMatrixAt(i, _matrix.compose(_at, _turn.setFromAxisAngle(_across, -weed.turned), _size.setScalar(weed.size)));
        });
        mesh.instanceMatrix.needsUpdate = true;
    }

    dispose(): void {
        for (const thing of [this.flyers, this.motes, this.smoke, this.weeds?.mesh]) {
            if (!thing) continue;
            thing.removeFromParent();
            thing.geometry.dispose();
            (thing.material as { dispose(): void }).dispose();
        }
        this.weeds?.mesh.dispose();
    }
}

const _at = new Vector3();
const _size = new Vector3();
const _turn = new Quaternion();
const _matrix = new Matrix4();
/** the axis a thing blown along {@link WIND} rolls about */
const _across = new Vector3(-WIND.dir[1], 0, WIND.dir[0]).normalize();
