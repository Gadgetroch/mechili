/**
 * The battle sim as one file for node: src/game/simInNode.ts and all it needs, bundled by Vite into
 * node_modules/.cache (half a second). Worker threads load the file as it is, without a Vite each.
 */
import { rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'vite';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** bundles it and returns the URL to import (worker threads can import the same one) */
export async function bundleSim() {
    // (a folder per run: two at once don't take each other's file away)
    const outDir = join(ROOT, 'node_modules/.cache/sim-in-node', String(process.pid));
    await build({
        root: ROOT,
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        assetsInclude: ['**/*.glb'],
        resolve: { dedupe: ['three'] },
        define: { 'import.meta.env.DEV': 'false' },
        ssr: { noExternal: true },
        build: {
            ssr: join(ROOT, 'src/game/simInNode.ts'),
            outDir,
            emptyOutDir: true,
            minify: false,
            target: 'node22',
            rollupOptions: { output: { entryFileNames: 'sim.mjs' } },
        },
    });
    process.on('exit', () => rmSync(outDir, { recursive: true, force: true }));
    // three.js grumbles about materials without a page
    const warn = console.warn;
    console.warn = (...a) => (String(a[0]).includes('THREE') ? undefined : warn(...a));
    return pathToFileURL(join(outDir, 'sim.mjs')).href;
}
