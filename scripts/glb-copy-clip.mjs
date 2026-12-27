// Copy clips from one GLB into another with the same skeleton (joints matched by name) — a clip
// added to a shipped model without rebuilding it, e.g. a death cut by glb-prep-clips from the raw
// export. A clip of the same name in the target is replaced.
//
// usage: node scripts/glb-copy-clip.mjs from.glb into.glb out.glb death [more clip names…]
// Hammerer (2026-12-27): see assets/data/models/hammerer.jsonc
import { load } from './glb-sample.mjs';

const [fromFile, intoFile, outFile, ...names] = process.argv.slice(2);
const src = (await load(fromFile)).doc;
const { io, doc } = await load(intoFile);
const root = doc.getRoot();
const buffer = root.listBuffers()[0];
const byName = new Map(root.listNodes().map((n) => [n.getName(), n]));
for (const name of names) {
    const a = src.getRoot().listAnimations().find((x) => x.getName() === name);
    if (!a) throw new Error(`no clip ${name} in ${fromFile}`);
    root.listAnimations().filter((x) => x.getName() === name).forEach((x) => x.dispose());
    const out = doc.createAnimation(name);
    const inputs = new Map();
    let missing = 0;
    for (const ch of a.listChannels()) {
        const node = byName.get(ch.getTargetNode().getName());
        if (!node) { missing++; continue; }
        const s = ch.getSampler();
        const inA = s.getInput();
        if (!inputs.has(inA)) inputs.set(inA, doc.createAccessor().setType('SCALAR').setArray(inA.getArray().slice()).setBuffer(buffer));
        const outA = doc.createAccessor().setType(s.getOutput().getType()).setArray(s.getOutput().getArray().slice()).setBuffer(buffer);
        const sampler = doc.createAnimationSampler().setInput(inputs.get(inA)).setOutput(outA).setInterpolation(s.getInterpolation());
        out.addSampler(sampler);
        out.addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(ch.getTargetPath()).setSampler(sampler));
    }
    console.log(`  ${name}: ${out.listChannels().length} channels${missing ? `, ${missing} without a joint here` : ''}`);
}
await io.write(outFile, doc);
