import { Matrix4, Vector3, type DirectionalLight, type PerspectiveCamera } from 'three';

const _view = new Matrix4();
const _p = new Vector3();
const _dir = new Vector3();
const _ZERO = new Vector3();
const _UP = new Vector3(0, 1, 0);

/** screen points whose ground is looked up: the frame's border is enough, the ground between is inside */
const EDGE = [-1, -0.5, 0, 0.5, 1];
/** the box grows in steps, so a slow zoom does not resize the texels every frame */
const STEP = 1.12;
/** room around the view, so the camera moves a little before the box has to follow */
const SLACK = 1.12;

/**
 * Lays the sun's shadow box over the ground the camera sees, instead of the whole map: the same
 * shadow map then has several times finer texels. The box moves by whole texels, so shadows of
 * things standing still do not shimmer when the camera pans.
 * Returns whether the box moved: the shadow map has to be drawn again then.
 * `reach`: the world never extends past this from the centre. `size`: texels per side.
 */
export function fitShadowToView(sun: DirectionalLight, camera: PerspectiveCamera, reach: number, size: number): boolean {
    _view.lookAt(sun.position, _ZERO, _UP).setPosition(sun.position).invert();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const add = (x: number, y: number, z: number): void => {
        _p.set(Math.max(-reach, Math.min(reach, x)), y, Math.max(-reach, Math.min(reach, z))).applyMatrix4(_view);
        minX = Math.min(minX, _p.x); maxX = Math.max(maxX, _p.x);
        minY = Math.min(minY, _p.y); maxY = Math.max(maxY, _p.y);
    };
    const eye = camera.position;
    for (const sx of EDGE) for (const sy of EDGE) {
        if (Math.abs(sx) < 1 && Math.abs(sy) < 1) continue;
        _dir.set(sx, sy, 0.5).unproject(camera).sub(eye).normalize();
        // where the ray meets the ground, or far out when it goes over the horizon
        const far = _dir.y < -0.02 ? Math.min(reach * 2, eye.y / -_dir.y) : reach * 2;
        add(eye.x + _dir.x * far, 0, eye.z + _dir.z * far);
        // things standing on that ground, up to the height of a flying dragon
        const high = _dir.y < -0.02 ? Math.max(0, Math.min(far, (eye.y - 25) / -_dir.y)) : far;
        add(eye.x + _dir.x * high, 25, eye.z + _dir.z * high);
    }
    const box = sun.shadow.camera;
    const need = Math.max(maxX - minX, maxY - minY, 20);
    // still covered, and not by a far too big box: left alone, so nothing is redrawn for a small move
    if (minX >= box.left && maxX <= box.right && minY >= box.bottom && maxY <= box.top && box.right - box.left < need * SLACK * STEP * STEP) return false;
    const side = STEP ** Math.ceil(Math.log(need * SLACK) / Math.log(STEP));
    const texel = side / size;
    const cx = Math.round((minX + maxX) / 2 / texel) * texel;
    const cy = Math.round((minY + maxY) / 2 / texel) * texel;
    box.left = cx - side / 2;
    box.right = cx + side / 2;
    box.bottom = cy - side / 2;
    box.top = cy + side / 2;
    box.updateProjectionMatrix();
    sun.shadow.normalBias = Math.max(0.03, texel * 0.9);
    return true;
}
