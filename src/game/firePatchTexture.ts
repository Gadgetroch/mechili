/** The burning ground's fire patches as a texture; what is in it: firePatchBake.ts. */
import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, UnsignedByteType } from 'three';
import { bakeFirePatches } from './firePatchBake';

let baked: DataTexture | null = null;

/** fills `tex` once a worker has baked its pixels (no patches show until then); without a worker, at once */
function fill(tex: DataTexture, px: number): void {
    const done = (data: Uint8Array): void => {
        // (another size may have been asked for meanwhile)
        if (tex !== baked) return;
        (tex.image.data as Uint8Array).set(data);
        tex.needsUpdate = true;
    };
    try {
        const worker = new Worker(new URL('./firePatchWorker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (e: MessageEvent<Uint8Array>) => {
            worker.terminate();
            done(e.data);
        };
        worker.onerror = (e) => {
            e.preventDefault?.();
            worker.terminate();
            done(bakeFirePatches(px));
        };
        worker.postMessage(px);
    } catch {
        done(bakeFirePatches(px));
    }
}

/** the baked texture at `px` pixels per tile edge (1024 or 512); a bake at another size replaces it */
export function firePatchTexture(px: 1024 | 512): DataTexture {
    if (baked && baked.image.width === px) return baked;
    baked?.dispose();
    const tex = new DataTexture(new Uint8Array(px * px * 4), px, px, RGBAFormat, UnsignedByteType);
    tex.wrapS = RepeatWrapping;
    tex.wrapT = RepeatWrapping;
    tex.magFilter = LinearFilter;
    tex.minFilter = LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    baked = tex;
    fill(tex, px);
    return tex;
}

/** a placeholder until the patches are first needed (baking takes a moment) */
export function firePatchPlaceholder(): DataTexture {
    const tex = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
    tex.needsUpdate = true;
    return tex;
}
