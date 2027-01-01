#!/usr/bin/env node
/**
 * Many battles in one go (`npm run batch`): one board, 100 variations of it, what comes out of each.
 *
 *   npm run batch -- my.mjs                 the variations of a file (below)
 *   npm run batch -- my.mjs --board b.json  … on a board saved from a match (dev server, in the
 *                                           console during or after a battle: mechiliGame.saveBoard())
 *   npm run batch -- --random 100           made-up armies against each other (--budget 3000)
 *
 *   --workers 8    default: all cores but two, 8 at most
 *   --out r.json   everything about every battle (the table shows the short of it)
 *
 * my.mjs exports by default a list of variations, or a function that makes it:
 *
 *   export default ({ board, types, lab, rng }) =>
 *       Array.from({ length: 100 }, (_, i) => ({
 *           name: `dwarves at ${i}`,
 *           add: [
 *               { type: 'dwarf', team: 'player', x: i - 50, z: 40, level: 2, runes: [] },
 *               { type: 'archer', team: 'enemy', x: 0, z: -40 },
 *           ],
 *       }));
 *
 * The other things a variation can do (move, remove, clear, techs): Variation in
 * src/game/battleBatch.ts. The same code does it inside the game (`fightAll` there).
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { bundleSim } from './sim-in-node.mjs';

if (!isMainThread) {
    const sim = await import(workerData.bundle);
    const fight = sim.batchFighter(sim.boardFromJson(workerData.board), sim.BASE_TYPES);
    parentPort.on('message', ({ index, variation }) => {
        const t0 = performance.now();
        let result;
        try {
            result = fight(variation);
        } catch (err) {
            result = { error: String(err?.message ?? err) };
        }
        parentPort.postMessage({ index, result, ms: performance.now() - t0 });
    });
} else {
    await main();
}

async function main() {
    const args = process.argv.slice(2);
    const opt = (name) => {
        const i = args.indexOf(`--${name}`);
        return i < 0 ? undefined : args.splice(i, 2)[1];
    };
    const number = (name, def) => {
        const raw = opt(name);
        const n = raw === undefined ? def : Number(raw);
        if (!(n > 0)) fail(`--${name} needs a number above 0`);
        return n;
    };
    const boardFile = opt('board');
    const out = opt('out');
    const workers = number('workers', Math.max(1, Math.min(8, os.availableParallelism() - 2)));
    const budget = number('budget', 3000);
    const random = args.includes('--random') ? number('random', 100) : 0;
    const file = args[0];
    if (!file && !random) fail('usage: npm run batch -- <variations.mjs> [--board board.json] [--workers 8] [--out results.json]\n       npm run batch -- --random 100 [--budget 3000]');
    for (const f of [file, boardFile]) if (f && !existsSync(f)) fail(`no such file: ${f}`);

    const t0 = performance.now();
    const bundle = await bundleSim();
    const sim = await import(bundle);
    const board = boardFile ? sim.boardFromJson(readFileSync(boardFile, 'utf8')) : sim.emptyBoard(sim.BASE_TYPES, sim.DEFAULT_SETTINGS);
    const rng = sim.lab.labRng(1);
    let variations = file ? (await import(pathToFileURL(resolve(file)))).default : randomArmies(sim, random, budget, rng);
    if (typeof variations === 'function') variations = await variations({ board, types: sim.BASE_TYPES, lab: sim.lab, rng });
    if (!Array.isArray(variations) || variations.length === 0) fail(`${file} exports no variations`);

    const results = new Array(variations.length);
    const t1 = performance.now();
    let next = 0;
    let cpu = 0;
    const text = sim.boardToJson(board);
    await Promise.all(
        Array.from(
            { length: Math.min(workers, variations.length) },
            () =>
                new Promise((done, broken) => {
                    const worker = new Worker(new URL(import.meta.url), { workerData: { bundle, board: text } });
                    const pull = () => {
                        if (next >= variations.length) return void worker.terminate().then(done);
                        const index = next++;
                        worker.postMessage({ index, variation: variations[index] });
                    };
                    worker.on('message', ({ index, result, ms }) => {
                        results[index] = { name: variations[index].name ?? `#${index + 1}`, ...result };
                        cpu += ms;
                        pull();
                    });
                    worker.on('error', broken);
                    pull();
                }),
        ),
    );
    const seconds = (performance.now() - t1) / 1000;
    if (out) writeFileSync(out, JSON.stringify(results, null, 1));
    report(results);
    const fought = results.filter((r) => !r.error);
    // (one mark for all results: two runs of the same battles must show the same)
    const mark = createHash('sha256').update(JSON.stringify(results)).digest('hex').slice(0, 8);
    console.log(
        `\n${fought.length} battles in ${seconds.toFixed(1)} s on ${Math.min(workers, variations.length)} workers (${(cpu / results.length).toFixed(0)} ms each, ${(results.length / seconds).toFixed(0)}/s; ${((t1 - t0) / 1000).toFixed(1)} s to get going) · results ${mark}${out ? ` → ${out}` : ''}`,
    );
}

function report(results) {
    const rows = results.map((r) =>
        r.error
            ? [r.name, 'error', r.error]
            : [r.name, r.winner, `${r.damageToEnemy} : ${r.damageToPlayer}`, `${r.survivors.player} : ${r.survivors.enemy}`, `${r.seconds.toFixed(1)} s`],
    );
    const head = ['battle', 'winner', 'HP damage (player : enemy)', 'left standing', 'battle time'];
    const width = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[1] === 'error' && i > 1 ? 0 : (r[i] ?? '').length))));
    for (const r of [head, ...rows]) console.log(r.map((c, i) => c.padEnd(width[i])).join('  ').trimEnd());
    const count = (w) => results.filter((r) => r.winner === w).length;
    console.log(`\nplayer wins ${count('player')}, enemy wins ${count('enemy')}, time up ${count('timeout')}, draw ${count('draw')}${results.some((r) => r.error) ? `, errors ${results.filter((r) => r.error).length}` : ''}`);
}

/** random armies of equal supply in random formations */
function randomArmies({ lab, BASE_TYPES, DEFAULT_SETTINGS }, count, budget, rng) {
    const pool = lab.labPool(BASE_TYPES);
    const side = (team) => {
        const army = lab.randomLabArmy(pool, budget, rng, DEFAULT_SETTINGS.leveling);
        const formation = lab.LAB_FORMATIONS[Math.floor(rng() * lab.LAB_FORMATIONS.length)];
        const spots = lab.labSpots(army, BASE_TYPES, formation, team === 'player' ? 1 : -1);
        return army.map((p, i) => ({ type: p.typeId, level: p.level, team, x: spots[i].x, z: spots[i].z }));
    };
    return Array.from({ length: count }, () => ({ add: [...side('player'), ...side('enemy')] }));
}

function fail(text) {
    console.error(text);
    process.exit(1);
}
