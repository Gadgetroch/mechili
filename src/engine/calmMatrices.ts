import type { Object3D } from 'three';

/**
 * The scene's world matrices, redone only where something moved. three.js's own pass
 * (Object3D.updateMatrixWorld, run by every renderer.render of the scene: the frame, the water's
 * mirror, the post passes) recomposes every object's matrix and multiplies it into its parent's
 * each time — about 1,500 objects, most of them standing still (walls, rocks, trees, buildings).
 *
 * Here each object remembers what its matrix was made from (position, rotation, scale, parent);
 * equal values under a parent that did not move: the matrices stay. Nothing has to be marked
 * static — whatever moves, freezes, melts, falls or is added is seen by its values. An object
 * whose matrix is set by hand (matrixAutoUpdate off) is always carried along, as three.js's pass
 * did. (Idea from PR #4, Gadgetroch.)
 *
 * Use: `scene.matrixWorldAutoUpdate = false` once, then {@link updateMatricesCalm} before each
 * frame's first render of it.
 */
const CALM = Symbol('calmMatrices');

type Memo = { values: Float64Array; parent: Object3D | null };
type Remembering = Object3D & { [CALM]?: Memo };

function moved(o: Remembering): boolean {
    let memo = o[CALM];
    if (!memo) {
        memo = { values: new Float64Array(10), parent: null };
        o[CALM] = memo;
        remember(o, memo);
        return true;
    }
    const v = memo.values;
    const { position: p, quaternion: q, scale: s } = o;
    if (
        memo.parent === o.parent &&
        v[0] === p.x && v[1] === p.y && v[2] === p.z &&
        v[3] === q.x && v[4] === q.y && v[5] === q.z && v[6] === q.w &&
        v[7] === s.x && v[8] === s.y && v[9] === s.z
    ) {
        return false;
    }
    remember(o, memo);
    return true;
}

function remember(o: Object3D, memo: Memo): void {
    const v = memo.values;
    const { position: p, quaternion: q, scale: s } = o;
    memo.parent = o.parent;
    v[0] = p.x; v[1] = p.y; v[2] = p.z;
    v[3] = q.x; v[4] = q.y; v[5] = q.z; v[6] = q.w;
    v[7] = s.x; v[8] = s.y; v[9] = s.z;
}

/** `o` and its descendants; `parentMoved`: the parent's world matrix was redone this pass */
export function updateMatricesCalm(o: Object3D, parentMoved = false): void {
    let redo = parentMoved;
    if (o.matrixAutoUpdate) {
        // (a pivot: always — rare, and its matrix depends on more than the values above)
        if (moved(o) || o.pivot !== null) {
            o.updateMatrix();
            redo = true;
        }
    } else {
        // set by hand: no telling whether it changed — carried along every time
        redo = true;
    }
    if (o.matrixWorldNeedsUpdate) redo = true;
    if (redo) {
        if (o.matrixWorldAutoUpdate) {
            if (o.parent === null) o.matrixWorld.copy(o.matrix);
            else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
        }
        o.matrixWorldNeedsUpdate = false;
    }
    const children = o.children;
    for (let i = 0, n = children.length; i < n; i++) updateMatricesCalm(children[i]!, redo);
}
