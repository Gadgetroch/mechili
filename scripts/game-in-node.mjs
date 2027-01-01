// The game's modules in node: Vite's SSR loader and the few browser globals they read at import time.
export async function gameServer() {
    const store = new Map();
    globalThis.window = globalThis;
    globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), key: () => null, length: 0 };
    globalThis.sessionStorage = globalThis.localStorage;
    globalThis.self ??= globalThis;
    globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const canvas2d = new Proxy(function () {}, { get: () => canvas2d, apply: () => canvas2d, set: () => true });
    globalThis.document = { createElement: () => ({ getContext: () => canvas2d, style: {}, width: 0, height: 0 }), documentElement: { style: {} }, addEventListener() {} };
    globalThis.addEventListener = () => {};
    const { createServer } = await import('vite');
    return createServer({ server: { middlewareMode: true, watch: null }, appType: 'custom', logLevel: 'silent' });
}
