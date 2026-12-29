import { BufferGeometry, Color, DoubleSide, Float32BufferAttribute, InstancedMesh, MeshLambertMaterial, Matrix4, Quaternion, Vector3, type Scene } from 'three';
import { colorForBattleTeam } from './colors';
import { worldHeightAt } from './map';
import { attackNodeWorld, getUnitRoofPeak } from './unitModels';
import type { Unit } from './units';
import { WIND, WIND_CACHE_KEY, WIND_GLSL, windStrengthUniform, windTimeUniform } from './wind';

/** A small pennant in the side's colour on each building's roof, moved by the shared wind: one draw for all. Render-only. */
const CAPACITY = 64;
const POLE = 2.8;
const POLE_RADIUS = 0.11;
const CLOTH = { length: 2.8, height: 1.4, steps: 7 };

function pennantGeometry(): BufferGeometry {
    const position: number[] = [], normal: number[] = [], along: number[] = [], index: number[] = [];
    // the pole: three thin sides (its foot a little inside the roof)
    for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        for (const y of [-0.3, POLE]) {
            position.push(Math.cos(a) * POLE_RADIUS, y, Math.sin(a) * POLE_RADIUS);
            normal.push(Math.cos(a), 0, Math.sin(a));
            along.push(-1);
        }
        const p = i * 2, q = ((i + 1) % 3) * 2;
        index.push(p, p + 1, q, q, p + 1, q + 1);
    }
    // the cloth: a long triangle, its point at the end
    const first = position.length / 3;
    for (let i = 0; i <= CLOTH.steps; i++) {
        const t = i / CLOTH.steps;
        for (const side of [-0.5, 0.5]) {
            position.push(t * CLOTH.length, POLE - CLOTH.height / 2 + side * CLOTH.height * (1 - t), 0);
            normal.push(0, 0.5, 0.86);
            along.push(t);
        }
        if (i === 0) continue;
        const p = first + (i - 1) * 2;
        index.push(p, p + 2, p + 1);
        if (i < CLOTH.steps) index.push(p + 1, p + 2, p + 3);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(position, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(normal, 3));
    geometry.setAttribute('along', new Float32BufferAttribute(along, 1));
    geometry.setIndex(index);
    return geometry;
}

function pennantMaterial(): MeshLambertMaterial {
    const material = new MeshLambertMaterial({ side: DoubleSide });
    material.onBeforeCompile = (shader) => {
        shader.uniforms.uWindTime = windTimeUniform;
        shader.uniforms.uWindStrength = windStrengthUniform;
        shader.vertexShader =
            `attribute float along;\nuniform float uWindTime;\n${WIND_GLSL}` +
            shader.vertexShader
                .replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_INSTANCING_COLOR\n  if ( along < 0.0 ) vColor.rgb = vec3( 0.16, 0.09, 0.05 );\n#endif')
                .replace(
                    '#include <begin_vertex>',
                    /* glsl */ `#include <begin_vertex>
  if ( along > 0.0 ) {
    vec2 base = instanceMatrix[ 3 ].xz;
    // it never quite rests, and droops when the wind is low
    float wind = clamp( 0.25 + windLean( base, uWindTime ), 0.0, 1.0 );
    float beat = uWindTime * ( 3.0 + 1.5 * min( uWindStrength, 2.0 ) ) + dot( base, vec2( 0.7, 1.3 ) );
    transformed.z += sin( beat - along * 6.0 ) * along * ( 0.12 + 0.35 * wind );
    transformed.y -= along * along * ( 1.0 - wind ) * 0.8;
  }`,
                );
    };
    material.customProgramCacheKey = () => `pennant-${WIND_CACHE_KEY}`;
    return material;
}

export class BuildingPennants {
    private mesh: InstancedMesh | null = null;
    private readonly matrix = new Matrix4();
    private readonly before = new Matrix4();
    private readonly at = new Vector3();
    private readonly size = new Vector3(1, 1, 1);
    /** the cloth's length lies along the wind */
    private readonly turn = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -Math.atan2(WIND.dir[1], WIND.dir[0]));
    private readonly colour = new Color();

    update(units: readonly Unit[], scene: Scene): void {
        let n = 0;
        let changed = false;
        for (const unit of units) {
            if (n >= CAPACITY || unit.destroyed || unit.team === 'horde' || !unit.view.visible) continue;
            const peak = getUnitRoofPeak(unit.type.modelId ?? unit.type.id);
            if (!peak) continue;
            const mesh = (this.mesh ??= this.create(scene));
            const foot = worldHeightAt(unit.world.x, unit.world.z) + unit.memberBaseY();
            const spot = attackNodeWorld(peak, unit.world.x, foot, unit.world.z, unit.facing, unit.visualMeshScale());
            this.matrix.compose(this.at.set(spot.x, spot.y, spot.z), this.turn, this.size);
            this.colour.setHex(colorForBattleTeam(unit.team).hex);
            mesh.getMatrixAt(n, this.before);
            if (n >= mesh.count || !this.before.equals(this.matrix)) {
                mesh.setMatrixAt(n, this.matrix);
                changed = true;
            }
            mesh.setColorAt(n, this.colour);
            n++;
        }
        if (!this.mesh) return;
        if (changed || n !== this.mesh.count) {
            this.mesh.count = n;
            this.mesh.instanceMatrix.needsUpdate = true;
            this.mesh.instanceColor!.needsUpdate = true;
        }
    }

    private create(scene: Scene): InstancedMesh {
        const mesh = new InstancedMesh(pennantGeometry(), pennantMaterial(), CAPACITY);
        mesh.name = 'building-pennants';
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.userData.gtaoSkip = true;
        scene.add(mesh);
        return mesh;
    }

    dispose(): void {
        if (!this.mesh) return;
        this.mesh.removeFromParent();
        this.mesh.geometry.dispose();
        (this.mesh.material as MeshLambertMaterial).dispose();
        this.mesh.dispose();
        this.mesh = null;
    }
}
