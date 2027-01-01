/**
 * The AI's plan worker (aiThink): rebuilds a plan's board from plain data
 * and fights it out with the real BattleSim — no rendering, no GLB models
 * (the procedural stand-ins), no spells. Answers with the battle's HP damage.
 */

// FIRST: the browser stand-ins must exist before any other module evaluates (imports run in
// their order — the roster ahead of them pulled prefs in, which reads `window` at load)
import './aiThinkShims';
import { failed, type ThinkJob, type ThinkResult, type ThinkUnit, type ThinkVariant } from './aiThink';
import { fightBoard, layGround } from './battleRun';
import { CELL, mulberry32 } from './map';
import { BASE_TYPES } from './units';

/** the other side's packs that walk: shifted and doubled in a variant */
function movable(t: ThinkUnit, aiTeam: string): boolean {
    return t.team !== aiTeam && t.team !== 'horde' && t.fields.hostUnitId == null && !t.fields.gridless && !BASE_TYPES.byId(t.typeId)?.structure && !BASE_TYPES.byId(t.typeId)?.extra;
}

/** the job's board as `variant` has it */
function varied(job: ThinkJob, variant: ThinkVariant): ThinkUnit[] {
    if (variant.jitter === 0 && variant.reinforce === 0) return job.units;
    const rng = mulberry32(variant.seed * 0x9e3779b1 + job.units.length);
    const out = job.units.map((t) => {
        if (!movable(t, job.aiTeam) || variant.jitter === 0) return t;
        const dx = (rng() * 2 - 1) * variant.jitter * CELL;
        const dz = (rng() * 2 - 1) * variant.jitter * CELL;
        return { ...t, world: [t.world[0] + dx, t.world[1], t.world[2] + dz] as [number, number, number] };
    });
    // its most valuable packs doubled, two tiles further back
    const value = (t: ThinkUnit) => (BASE_TYPES.byId(t.typeId)?.cost ?? 0) * t.packSize * Math.max(1, Number(t.fields.level) || 1);
    const best = out.filter((t) => movable(t, job.aiTeam)).sort((a, b) => value(b) - value(a)).slice(0, variant.reinforce);
    let id = (1 << 28) + variant.seed * 1000;
    for (const t of best) {
        const back = Math.sign(t.world[2] || 1) * 2 * CELL;
        out.push({ ...t, world: [t.world[0], t.world[1], t.world[2] + back], fields: { ...t.fields, id: id++ } });
    }
    return out;
}

function run(job: ThinkJob): ThinkResult {
    const t0 = performance.now();
    const ground = layGround(job);
    // every battle on the ground as it stood (a battle's craters stay in its own)
    const results = job.variants.map((v) => fightBoard(job, varied(job, v), ground(), BASE_TYPES));
    const mean = (f: (r: (typeof results)[number]) => number) => results.reduce((sum, r) => sum + f(r), 0) / Math.max(1, results.length);
    return {
        id: job.id,
        ok: true,
        variants: results.map((r) => ({ damageToPlayer: r.damageToPlayer, damageToEnemy: r.damageToEnemy })),
        damageToPlayer: Math.round(mean((r) => r.damageToPlayer)),
        damageToEnemy: Math.round(mean((r) => r.damageToEnemy)),
        battleTime: mean((r) => r.seconds),
        ms: performance.now() - t0,
        survivors: { player: Math.round(mean((r) => r.survivors.player)), enemy: Math.round(mean((r) => r.survivors.enemy)) },
    };
}

self.onmessage = (e: MessageEvent<ThinkJob>) => {
    let result: ThinkResult;
    try {
        result = run(e.data);
    } catch (err) {
        result = failed(e.data.id, err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err));
    }
    (self as unknown as Worker).postMessage(result);
};
