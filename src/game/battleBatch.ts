/**
 * Many battles in one go: one board, and what is different about it in each of them. The board is
 * a match's (boardOf in battleRun), or {@link emptyBoard} for line-ups made up from nothing.
 *
 *     const results = await fightAll(emptyBoard(BASE_TYPES, DEFAULT_SETTINGS), [
 *         { add: [{ type: 'dwarf', team: 'player', x: 0, z: 40 }, { type: 'archer', team: 'enemy', x: 0, z: -40 }] },
 *         …
 *     ]);
 *
 * Every battle is the match's own BattleSim: same board, same variation, same result, whatever the
 * order or the number of workers. In node: scripts/battle-batch.mjs (`npm run batch`).
 */

import type { Board, ThinkUnit } from './aiThink';
import { fightBoard, layGround, type BattleOutcome } from './battleRun';
import type { TypeRegistry } from './content/typeRegistry';
import type { GameSettings } from './settings';
import { TechTree, type ResolvedStats } from './tech';
import type { Team, UnitType } from './units';

/** a pack put on the board: x along the front, z depth — the player's half is z > 0 */
export interface PackSpec {
    type: string;
    team: Team;
    x: number;
    z: number;
    level?: number;
    /** this many times its type's units (2–4, the Church's pack size) */
    packSize?: number;
    rotated?: boolean;
    runes?: string[];
    /** default: the seat of the first pack of that team on the board, else 0 (player) / 1 (enemy) */
    seat?: number;
}

/** What one battle has different from the board; nothing: the board as it stands. Applied in this order. */
export interface Variation {
    /** talents the seats own besides the board's: `${seat}:${typeId}` → talent ids */
    techs?: Record<string, string[]>;
    /** ids of units taken off (with whoever is posted on them) */
    remove?: number[];
    /** takes off all packs of a side (its buildings stay) */
    clear?: Team[];
    /** packs moved, by unit id (whoever is posted on them comes along) */
    move?: { id: number; x: number; z: number }[];
    add?: PackSpec[];
}

/** the ids of added packs: after all of the board's, in the order given */
export const ADDED_ID = 1 << 28;

/** a flat, empty board of the standard size: no buildings, no techs, seat 0 against seat 1 */
export function emptyBoard(types: TypeRegistry, settings: Pick<GameSettings, 'towers' | 'leveling'>, battleSeconds = 90): Board {
    return {
        units: [],
        techs: {},
        loadouts: [undefined, undefined],
        seatRanks: [0, 1],
        costs: Object.fromEntries([...types.all()].map((t) => [t.id, t.cost])),
        flankMult: [1, 1],
        flankSpawnSeconds: 0,
        towers: settings.towers,
        leveling: settings.leveling,
        battleSeconds,
        waterFrozen: false,
        boardHalfW: 160,
        boardHalfZ: 156,
        strongholdLifeline: false,
        postedScore: true,
        terrain: null,
    };
}

/** a pack's stats with its runes: `base` (without any) as a pack of its type and seat has them */
function withRunes(base: ResolvedStats, runes: readonly string[], types: TypeRegistry): ResolvedStats {
    const stats = { ...base };
    for (const id of runes) {
        const mods = types.rune(id)?.mods;
        if (!mods) continue;
        stats.hp *= mods.hp ?? 1;
        stats.damage *= mods.damage ?? 1;
        stats.range *= mods.range ?? 1;
        stats.minRange *= mods.range ?? 1;
        stats.speed *= mods.speed ?? 1;
        stats.attackInterval *= mods.attackInterval ?? 1;
    }
    return stats;
}

const isPack = (u: ThinkUnit, types: TypeRegistry) => {
    const type = types.byId(u.typeId);
    return !!type && !type.structure && !type.extra;
};

/** the board with `v` applied */
export function varyBoard(board: Board, v: Variation, types: TypeRegistry): Board {
    const typeOf = (id: string): UnitType => {
        const type = types.byId(id);
        if (!type) throw new Error(`unknown unit type "${id}"`);
        return type;
    };
    const techs = { ...board.techs };
    for (const [key, ids] of Object.entries(v.techs ?? {})) {
        for (const id of ids) if (!types.talent(id)) throw new Error(`unknown talent "${id}"`);
        techs[key] = [...new Set([...(techs[key] ?? []), ...ids])];
    }
    const seatStats = (type: UnitType, seat: number) => TechTree.statsWithOwned(type, new Set(techs[`${seat}:${type.id}`]), types);
    let units = board.units;
    if (v.techs) {
        // what a new talent makes of a pack: its stats by as much as it changes the plain ones
        const before = (type: UnitType, seat: number) => TechTree.statsWithOwned(type, new Set(board.techs[`${seat}:${type.id}`]), types);
        units = units.map((u) => {
            const seat = u.fields.seat as number;
            if (!v.techs![`${seat}:${u.typeId}`]) return u;
            const type = typeOf(u.typeId);
            return { ...u, stats: rescaled(u.stats, before(type, seat), seatStats(type, seat)) };
        });
    }
    const gone = new Set(v.remove);
    for (const id of gone) if (!units.some((u) => u.fields.id === id)) throw new Error(`no unit ${id} to remove`);
    // (who is posted on a wall, a tower or a carrier goes with it)
    for (const u of units) if (gone.has(u.fields.hostUnitId as number)) gone.add(u.fields.id as number);
    if (v.remove || v.clear) units = units.filter((u) => !gone.has(u.fields.id as number) && !(v.clear?.includes(u.team as Team) && isPack(u, types)));
    if (v.move) {
        const at = new Map(units.map((u) => [u.fields.id as number, u.world]));
        const to = new Map<number, [dx: number, dz: number]>();
        for (const m of v.move) {
            const from = at.get(m.id);
            if (!from) throw new Error(`no unit ${m.id} to move`);
            to.set(m.id, [m.x - from[0], m.z - from[2]]);
        }
        units = units.map((u) => {
            const by = to.get(u.fields.id as number) ?? to.get(u.fields.hostUnitId as number);
            return by ? { ...u, world: [u.world[0] + by[0], u.world[1], u.world[2] + by[1]], flank: false } : u;
        });
    }
    if (v.add) {
        const added = v.add.map((p, i): ThinkUnit => {
            const type = typeOf(p.type);
            const runes = p.runes ?? [];
            for (const id of runes) if (!types.rune(id)) throw new Error(`unknown rune "${id}"`);
            const seat = p.seat ?? (board.units.find((u) => u.team === p.team)?.fields.seat as number | undefined) ?? (p.team === 'player' ? 0 : 1);
            // like the ones of its kind that stand there (their side's boosts are in), else fresh
            const like = units.find((u) => u.typeId === p.type && u.fields.seat === seat && (u.fields.items as string[]).length === 0);
            return {
                typeId: p.type,
                packSize: p.packSize ?? 1,
                cell: { col: 0, row: 0 },
                team: p.team,
                world: [p.x, 0, p.z],
                rotated: !!p.rotated,
                homes: [],
                fields: { id: ADDED_ID + i, seat, level: p.level ?? 1, items: runes, gridless: true, ...(like && { techFlying: like.fields.techFlying }) },
                stats: withRunes(like?.stats ?? seatStats(type, seat), runes, types),
                flank: false,
                structure: !!type.structure || !!type.extra,
            };
        });
        units = [...units, ...added];
    }
    return { ...board, techs, units };
}

/** `stats` changed as `to` differs from `from`: factors for what is multiplied, the difference where there was nothing */
function rescaled(stats: ResolvedStats, from: ResolvedStats, to: ResolvedStats): ResolvedStats {
    const out = { ...stats } as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(to)) {
        const was = (from as unknown as Record<string, unknown>)[key];
        if (value === was) continue;
        const has = out[key];
        out[key] = typeof value === 'number' && typeof was === 'number' && was > 0 && typeof has === 'number' && key !== 'projectileCount' ? has * (value / was) : value;
    }
    return out as unknown as ResolvedStats;
}

/** fights `board`'s variations one after the other, here and now (what each worker runs) */
export function batchFighter(board: Board, types: TypeRegistry): (v: Variation) => BattleOutcome {
    const ground = layGround(board);
    return (v) => {
        const varied = varyBoard(board, v, types);
        return fightBoard(varied, varied.units, ground(), types);
    };
}

/** a battle that could not be fought (an unknown unit, …) */
export interface BattleFailure {
    error: string;
}

export interface BatchOptions {
    /** default: all cores but two, 8 at most */
    workers?: number;
    /** each battle as it is done */
    onResult?: (index: number, result: BattleOutcome | BattleFailure) => void;
    /** stops it: the battles not fought by then come back as failures */
    signal?: AbortSignal;
}

/** what goes to a batch worker: the board once, then one variation at a time */
export type BatchMessage = { board: Board } | { index: number; variation: Variation };
/** what comes back: it has the board, then each battle */
export type BatchAnswer = { ready: true } | { index: number; result: BattleOutcome | BattleFailure };

/** workers of the last batch, warm for the next one; gone when none came for a while */
const idle: Worker[] = [];
const IDLE_MS = 30_000;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function rest(worker: Worker): void {
    idle.push(worker);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => idle.splice(0).forEach((w) => w.terminate()), IDLE_MS);
}

/** Fights all `variations` of `board` in web workers (base game's units); results in their order. */
export async function fightAll(board: Board, variations: readonly Variation[], opts: BatchOptions = {}): Promise<(BattleOutcome | BattleFailure)[]> {
    const results: (BattleOutcome | BattleFailure)[] = variations.map(() => ({ error: 'not fought' }));
    const count = Math.min(variations.length, opts.workers ?? Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 2)));
    const todo = variations.map((_, index) => index);
    const crashed = new Set<number>();
    const runs: Promise<void>[] = [];
    let active = 0;
    /** workers that didn't even load */
    let duds = 0;
    // One starts when the one before it is up: eight at once ask the dev server for more modules
    // than the browser lets them.
    const start = () => {
        if (active >= count || todo.length === 0 || duds > 2 || opts.signal?.aborted) return;
        active++;
        runs.push(new Promise<void>(work));
    };
    const work = (done: () => void) => {
        const worker = idle.pop() ?? new Worker(new URL('./battleBatchWorker.ts', import.meta.url), { type: 'module' });
        let index = -1;
        const end = (keep: boolean) => {
            opts.signal?.removeEventListener('abort', abort);
            worker.onmessage = worker.onerror = null;
            if (keep) rest(worker);
            else worker.terminate();
            active--;
            done();
        };
        const abort = () => end(false);
        const pull = () => {
            const next = todo.shift();
            if (next === undefined) return end(true);
            index = next;
            worker.postMessage({ index, variation: variations[index]! } satisfies BatchMessage);
        };
        worker.onmessage = ({ data }: MessageEvent<BatchAnswer>) => {
            if ('ready' in data) {
                start();
            } else {
                results[data.index] = data.result;
                opts.onResult?.(data.index, data.result);
            }
            pull();
        };
        worker.onerror = (e) => {
            e.preventDefault();
            if (index < 0) {
                duds++;
            } else if (!crashed.has(index)) {
                // its battle goes to another worker, once
                crashed.add(index);
                todo.unshift(index);
            } else {
                results[index] = { error: e.message || 'the worker failed' };
                opts.onResult?.(index, results[index]!);
            }
            end(false);
            start();
        };
        opts.signal?.addEventListener('abort', abort);
        worker.postMessage({ board } satisfies BatchMessage);
    };
    start();
    // (more join while these run)
    for (let i = 0; i < runs.length; i++) await runs[i];
    if (duds > 2) for (const index of todo) results[index] = { error: 'the batch workers failed to load' };
    return results;
}
