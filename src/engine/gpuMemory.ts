/**
 * An estimate of the graphics memory this page holds in its WebGL context — for the debug
 * overlay (how close a phone runs to its limit; what a setting costs). Browsers never tell how
 * much is FREE, but every allocation goes through the context: its texture, buffer and
 * renderbuffer calls are counted here, by size and format, and given back on delete.
 *
 * An estimate: the driver pads, compresses and keeps its own copies; mipmaps are counted as the
 * levels uploaded (+⅓ once three.js generates them); the canvas's own buffers are added from
 * its size. Good for comparing, not to the byte.
 */

type GL = WebGL2RenderingContext;

export interface GpuMemoryStats {
    textures: number;
    buffers: number;
    renderbuffers: number;
    /** the canvas's own colour/depth (and multisample) buffers */
    canvas: number;
    total: number;
}

const tracked = new WeakMap<GL, () => GpuMemoryStats>();
const textureLists = new WeakMap<GL, () => GpuTextureEntry[]>();

export interface GpuTextureEntry {
    texture: WebGLTexture;
    bytes: number;
    /** base level size (a cube map: one face; an array/3D texture: depth layers) */
    width: number;
    height: number;
    depth: number;
}

/** bytes per texel of a sized or unsized format (unknown: 4) */
function texelBytes(gl: GL, internalFormat: number, type?: number): number {
    switch (internalFormat) {
        case gl.R8: case gl.ALPHA: case gl.LUMINANCE: case gl.R8UI: case gl.R8I: case gl.STENCIL_INDEX8:
            return 1;
        case gl.RG8: case gl.R16F: case gl.LUMINANCE_ALPHA: case gl.DEPTH_COMPONENT16: case gl.RGB565: case gl.RGBA4: case gl.RGB5_A1:
            return 2;
        case gl.RGB8: case gl.SRGB8:
            return 4; // padded to 4 by nearly every driver
        case gl.RGBA8: case gl.SRGB8_ALPHA8: case gl.RG16F: case gl.R32F: case gl.DEPTH_COMPONENT24: case gl.DEPTH_COMPONENT32F:
        case gl.DEPTH24_STENCIL8: case gl.R11F_G11F_B10F: case gl.RGB10_A2: case gl.RGB9_E5:
            return 4;
        case gl.RGBA16F: case gl.RGB16F: case gl.RG32F: case gl.DEPTH32F_STENCIL8:
            return 8;
        case gl.RGBA32F: case gl.RGB32F:
            return 16;
        case gl.RGBA: case gl.RGB: case gl.DEPTH_COMPONENT: case gl.DEPTH_STENCIL:
            if (type === gl.FLOAT) return internalFormat === gl.DEPTH_COMPONENT ? 4 : 16;
            if (type === gl.HALF_FLOAT) return 8;
            if (type === gl.UNSIGNED_SHORT && internalFormat === gl.DEPTH_COMPONENT) return 2;
            return 4;
        default:
            return 4;
    }
}

/** the pixel size of a texImage source (image, bitmap, canvas, video, ImageData) */
function sourceSize(source: unknown): { w: number; h: number } {
    const s = source as { naturalWidth?: number; naturalHeight?: number; videoWidth?: number; videoHeight?: number; width?: number; height?: number };
    const w = s.naturalWidth || s.videoWidth || s.width || 0;
    const h = s.naturalHeight || s.videoHeight || s.height || 0;
    return { w, h };
}

/** Start counting this context's allocations (idempotent). Call before anything is uploaded. */
export function trackGpuMemory(gl: GL): void {
    if (tracked.has(gl)) return;
    // per texture: bytes per (face, level); per buffer / renderbuffer: bytes
    const textures = new Map<WebGLTexture, Map<string, number>>();
    const buffers = new Map<WebGLBuffer, number>();
    const renderbuffers = new Map<WebGLRenderbuffer, number>();
    const mipmapped = new Set<WebGLTexture>();
    const dims = new Map<WebGLTexture, [number, number, number]>();
    // what is bound: per texture unit and target; per buffer target
    let unit = 0;
    // (numeric keys: bindTexture runs thousands of times a frame — no string per call)
    const boundTex = new Map<number, WebGLTexture | null>();
    const boundBuf = new Map<number, WebGLBuffer | null>();
    let boundRb: WebGLRenderbuffer | null = null;

    const texTargetOf = (target: number): number =>
        target >= gl.TEXTURE_CUBE_MAP_POSITIVE_X && target <= gl.TEXTURE_CUBE_MAP_NEGATIVE_Z ? gl.TEXTURE_CUBE_MAP : target;
    const bound = (target: number): WebGLTexture | null => boundTex.get(unit * 65536 + texTargetOf(target)) ?? null;
    const setLevel = (target: number, level: number, bytes: number, w = 0, h = 0, d = 1): void => {
        const tex = bound(target);
        if (!tex) return;
        if (level === 0 && w > 0) dims.set(tex, [w, h, d]);
        let levels = textures.get(tex);
        if (!levels) textures.set(tex, (levels = new Map()));
        levels.set(`${target}:${level}`, bytes);
    };

    const wrap = <K extends keyof GL>(name: K, after: (...args: never[]) => void): void => {
        const original = (gl[name] as unknown as (...a: unknown[]) => unknown).bind(gl);
        (gl as unknown as Record<string, unknown>)[name as string] = (...args: unknown[]) => {
            const result = original(...args);
            try {
                (after as (...a: unknown[]) => void)(...args, result);
            } catch {
                /* counting must never break drawing */
            }
            return result;
        };
    };

    wrap('activeTexture', (u: number) => {
        unit = u - gl.TEXTURE0;
    });
    wrap('bindTexture', (target: number, tex: WebGLTexture | null) => {
        boundTex.set(unit * 65536 + target, tex);
    });
    wrap('deleteTexture', (tex: WebGLTexture | null) => {
        if (!tex) return;
        textures.delete(tex);
        mipmapped.delete(tex);
        dims.delete(tex);
    });
    wrap('texImage2D', (...args: unknown[]) => {
        const [target, level, internalFormat] = args as number[];
        let w: number, h: number, type: number | undefined;
        if (args.length >= 9 || (args.length >= 8 && typeof args[3] === 'number' && typeof args[4] === 'number' && typeof args[5] === 'number')) {
            // (target, level, internalformat, width, height, border, format, type, …)
            w = args[3] as number;
            h = args[4] as number;
            type = args[7] as number;
        } else {
            // (target, level, internalformat, format, type, source)
            type = args[4] as number;
            ({ w, h } = sourceSize(args[5]));
        }
        setLevel(target!, level!, w * h * texelBytes(gl, internalFormat!, type), w, h);
    });
    wrap('texStorage2D', (target: number, levels: number, internalFormat: number, w: number, h: number) => {
        const per = texelBytes(gl, internalFormat);
        const faces = target === gl.TEXTURE_CUBE_MAP ? 6 : 1;
        for (let l = 0; l < levels; l++) {
            setLevel(target, l, Math.max(1, w >> l) * Math.max(1, h >> l) * per * faces, w, h);
        }
    });
    wrap('texImage3D', (...args: unknown[]) => {
        const [target, level, internalFormat, w, h, d] = args as number[];
        setLevel(target!, level!, w! * h! * d! * texelBytes(gl, internalFormat!, args[8] as number), w, h, d);
    });
    wrap('texStorage3D', (target: number, levels: number, internalFormat: number, w: number, h: number, d: number) => {
        const per = texelBytes(gl, internalFormat);
        for (let l = 0; l < levels; l++) {
            setLevel(target, l, Math.max(1, w >> l) * Math.max(1, h >> l) * Math.max(1, target === gl.TEXTURE_3D ? d >> l : d) * per, w, h, d);
        }
    });
    wrap('compressedTexImage2D', (...args: unknown[]) => {
        const [target, level] = args as number[];
        const data = args[6] as ArrayBufferView | undefined;
        setLevel(target!, level!, data?.byteLength ?? 0);
    });
    wrap('generateMipmap', (target: number) => {
        const tex = bound(target);
        if (tex) mipmapped.add(tex);
    });

    wrap('bindBuffer', (target: number, buf: WebGLBuffer | null) => {
        boundBuf.set(target, buf);
    });
    wrap('deleteBuffer', (buf: WebGLBuffer | null) => {
        if (buf) buffers.delete(buf);
    });
    wrap('bufferData', (target: number, sizeOrData: number | ArrayBufferView | ArrayBuffer | null) => {
        const buf = boundBuf.get(target);
        if (!buf) return;
        const bytes = typeof sizeOrData === 'number' ? sizeOrData : (sizeOrData?.byteLength ?? 0);
        buffers.set(buf, bytes);
    });

    wrap('bindRenderbuffer', (_target: number, rb: WebGLRenderbuffer | null) => {
        boundRb = rb;
    });
    wrap('deleteRenderbuffer', (rb: WebGLRenderbuffer | null) => {
        if (rb) renderbuffers.delete(rb);
    });
    wrap('renderbufferStorage', (_target: number, format: number, w: number, h: number) => {
        if (boundRb) renderbuffers.set(boundRb, w * h * texelBytes(gl, format));
    });
    wrap('renderbufferStorageMultisample', (_target: number, samples: number, format: number, w: number, h: number) => {
        if (boundRb) renderbuffers.set(boundRb, w * h * texelBytes(gl, format) * Math.max(1, samples));
    });

    const textureBytes = (t: WebGLTexture, levels: Map<string, number>): number => {
        let sum = 0;
        for (const b of levels.values()) sum += b;
        // three.js lets the driver build the chain: +⅓ of the base
        return mipmapped.has(t) && levels.size <= 6 ? sum * (4 / 3) : sum;
    };
    textureLists.set(gl, () =>
        [...textures].map(([texture, levels]) => {
            const [width, height, depth] = dims.get(texture) ?? [0, 0, 1];
            return { texture, bytes: textureBytes(texture, levels), width, height, depth };
        }),
    );
    tracked.set(gl, () => {
        let tex = 0;
        for (const [t, levels] of textures) tex += textureBytes(t, levels);
        let buf = 0;
        for (const b of buffers.values()) buf += b;
        let rb = 0;
        for (const b of renderbuffers.values()) rb += b;
        const attrs = gl.getContextAttributes();
        const px = gl.drawingBufferWidth * gl.drawingBufferHeight;
        // colour + depth/stencil, ×4 more when multisampled (plus its resolve)
        const canvas = px * 8 * (attrs?.antialias ? 5 : 1);
        return { textures: tex, buffers: buf, renderbuffers: rb, canvas, total: tex + buf + rb + canvas };
    });
}

/** the estimate for this context, null when it is not tracked */
export function gpuMemoryStats(gl: GL): GpuMemoryStats | null {
    return tracked.get(gl)?.() ?? null;
}

/** every live texture of this context with its estimated bytes (empty when not tracked) */
export function gpuTextureList(gl: GL): GpuTextureEntry[] {
    return textureLists.get(gl)?.() ?? [];
}
