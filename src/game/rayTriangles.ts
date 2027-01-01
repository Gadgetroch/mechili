import { Box3, type BufferGeometry, type Matrix4, Matrix4 as Mat4, Ray, Vector3 } from 'three';

/** triangles per box: a model's triangles come in strips, so the ones next to each other lie together */
const RUN = 24;
/** a box is flat or a triangle on its edge: never lose a hit to rounding */
const SLACK = 1e-4;

const runs = new WeakMap<BufferGeometry, Float32Array>();
const inverse = new Mat4();
const local = new Ray();
const box = new Box3();
const a = new Vector3();
const b = new Vector3();
const c = new Vector3();
const point = new Vector3();

function boxesOf(geometry: BufferGeometry): Float32Array {
    let boxes = runs.get(geometry);
    if (boxes) return boxes;
    const position = geometry.getAttribute('position');
    const index = geometry.index;
    const corners = index ? index.count : position.count;
    const count = Math.ceil(Math.floor(corners / 3) / RUN);
    boxes = new Float32Array(count * 6);
    for (let r = 0; r < count; r++) {
        box.makeEmpty();
        for (let i = r * RUN * 3, end = Math.min(corners, i + RUN * 3); i < end; i++) box.expandByPoint(a.fromBufferAttribute(position, index ? index.getX(i) : i));
        const slack = SLACK * (1 + a.copy(box.max).sub(box.min).length());
        box.min.subScalar(slack).toArray(boxes, r * 6);
        box.max.addScalar(slack).toArray(boxes, r * 6 + 3);
    }
    runs.set(geometry, boxes);
    return boxes;
}

/**
 * Every triangle of `geometry` the ray meets, both sides: the same hits as Mesh.raycast with a
 * double-sided material, but whole runs of triangles are skipped by their box. `hit` gets the
 * distance and the point in the world.
 */
export function rayTriangles(geometry: BufferGeometry, world: Matrix4, ray: Ray, hit: (distance: number, point: Vector3) => void): void {
    const position = geometry.getAttribute('position');
    const index = geometry.index;
    const corners = index ? index.count : position.count;
    const boxes = boxesOf(geometry);
    local.copy(ray).applyMatrix4(inverse.copy(world).invert());
    for (let r = 0; r * 6 < boxes.length; r++) {
        if (!local.intersectsBox(box.set(a.fromArray(boxes, r * 6), b.fromArray(boxes, r * 6 + 3)))) continue;
        for (let i = r * RUN * 3, end = Math.min(corners - 2, i + RUN * 3); i < end; i += 3) {
            a.fromBufferAttribute(position, index ? index.getX(i) : i);
            b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1);
            c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2);
            if (local.intersectTriangle(a, b, c, false, point)) hit(ray.origin.distanceTo(point.applyMatrix4(world)), point);
        }
    }
}
