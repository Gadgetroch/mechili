import { ImageBitmapLoader, Texture, TextureLoader } from 'three';

/**
 * Textures decoded off the main thread. A TextureLoader hands three.js an <img>, which the browser
 * unpacks to raw pixels only when it is uploaded — on the main thread, inside the frame: a large
 * ground map then stalls the match's start for a moment. An ImageBitmap is unpacked in the
 * background while it loads, and the upload only copies it. (Idea from PR #4, Gadgetroch.)
 *
 * Not on a phone: a decoded bitmap holds its pixels for good, where the browser may drop an
 * <img>'s; the upload there is short and memory scarce. Nor where createImageBitmap ignores the
 * flip (Safari before 17, Firefox before 98 — the same test GLTFLoader makes).
 */
const usable = (() => {
    if (typeof createImageBitmap === 'undefined' || typeof navigator === 'undefined') return false;
    const ua = navigator.userAgent;
    if (window.matchMedia?.('(pointer: coarse)').matches) return false;
    const safari = /^((?!chrome|android).)*safari/i.test(ua);
    const safariVersion = Number(ua.match(/Version\/(\d+)/)?.[1] ?? -1);
    if (safari && safariVersion < 17) return false;
    const firefox = ua.match(/Firefox\/(\d+)\./);
    if (firefox && Number(firefox[1]) < 98) return false;
    return true;
})();

const bitmaps = usable ? new ImageBitmapLoader() : null;
// three.js's own upload settings for an <img> (flip, no premultiply, no colour conversion): a
// bitmap ignores them at upload, so it is decoded with them
bitmaps?.setOptions({ imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
const images = new TextureLoader();

/**
 * Pictures on their way. three.js's loader hands the second of two callers asking for the same
 * picture at once `undefined` (its cached promise resolves to nothing): the ground and the
 * scenery both do, on a graphics change, and the next frame threw.
 */
const decoding = new Map<string, Promise<ImageBitmap>>();

function decode(loader: ImageBitmapLoader, url: string): Promise<ImageBitmap> {
    let bitmap = decoding.get(url);
    if (!bitmap) {
        bitmap = loader.loadAsync(url).finally(() => decoding.delete(url));
        decoding.set(url, bitmap);
    }
    return bitmap;
}

function fromBitmap(bitmap: ImageBitmap, into = new Texture()): Texture {
    into.image = bitmap;
    // already flipped while decoding
    into.flipY = false;
    into.needsUpdate = true;
    return into;
}

/** Load a texture, decoded in the background where it can be (see above). */
export async function loadTextureDecoded(url: string): Promise<Texture> {
    if (!bitmaps) return images.loadAsync(url);
    return fromBitmap(await decode(bitmaps, url));
}

/** Like TextureLoader.load: the texture at once, its picture when it has arrived. */
export function textureDecoded(url: string): Texture {
    if (!bitmaps) return images.load(url);
    const texture = new Texture();
    // flipY now already: the material may set up before the picture arrives
    texture.flipY = false;
    decode(bitmaps, url).then(
        (bitmap) => fromBitmap(bitmap, texture),
        (e) => console.warn('[textures] load failed', url, e),
    );
    return texture;
}
