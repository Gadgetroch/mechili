import type { BufferGeometry, InstancedBufferGeometry, InstancedMesh, Material, Object3D, WebGLRenderer } from 'three';

/** nothing would reach the screen: no instance, or an empty draw range */
function drawsNothing(geometry: BufferGeometry, object: Object3D): boolean {
    if (geometry.drawRange.count === 0) return true;
    if ((object as InstancedMesh).isInstancedMesh) return (object as InstancedMesh).count === 0;
    return (geometry as InstancedBufferGeometry).isInstancedBufferGeometry === true && (geometry as InstancedBufferGeometry).instanceCount === 0;
}

/**
 * Effect and unit pools stay in the scene while they are empty. three.js binds the program and sets
 * every uniform of such a mesh before it finds nothing to draw: about one draw in five on Low.
 * The first draw still goes through, so its shader is compiled early and not in mid-battle.
 */
export function skipEmptyDraws(renderer: WebGLRenderer): void {
    const draw = renderer.renderBufferDirect;
    renderer.renderBufferDirect = function (camera, scene, geometry, material, object, group) {
        if (drawsNothing(geometry, object)) {
            const ready = renderer.properties.get(material) as { currentProgram?: unknown; __version?: number };
            if (ready.currentProgram && ready.__version === (material as Material).version) return;
        }
        draw.call(renderer, camera, scene, geometry, material, object, group);
    };
}
