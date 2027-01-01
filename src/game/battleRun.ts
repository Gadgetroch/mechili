/**
 * One battle worked out without a match round it: a {@link Board} (what stands, and what the sim
 * needs besides) in, what came of it out. Shared by the AI's plan worker (aiThinkWorker) and the
 * batches (battleBatch); runs in a worker, needs neither models nor a page.
 */

import { Vector3 } from 'three';
import { thinkUnitOf, type Board, type ThinkUnit } from './aiThink';
import type { TypeRegistry } from './content/typeRegistry';
import { HazardField } from './fire';
import { buildHpDrawSources } from './hpDraw';
import { GROUND_UNIT_Y } from './groundQuality';
import { registerSimGroundHeight, worldHeightAt } from './map';
import { BattleSim } from './sim';
import type { SimConfig } from './simConfig';
import type { ResolvedStats } from './tech';
import { TerrainGrid } from './terrainGrid';
import { mountSeatAt, packSizeOf, packSizeType, Unit, type BattleTeam } from './units';

/** the battle steps it takes at a time (s) */
const STEP = 0.25;

/** a pack after the battle */
export interface PackOutcome {
    id: number;
    typeId: string;
    team: BattleTeam;
    alive: number;
    members: number;
    damageDealt: number;
    kills: number;
}

export interface BattleOutcome {
    /** the side with fighters left; both: 'timeout', none: 'draw' */
    winner: 'player' | 'enemy' | 'timeout' | 'draw';
    seconds: number;
    /** what the match would take off each side's HP */
    damageToPlayer: number;
    damageToEnemy: number;
    /** fighters left standing (no buildings) */
    survivors: { player: number; enemy: number };
    /** every pack that stood there at the start (no buildings) */
    packs: PackOutcome[];
}

/** The battle about to be fought as a board: units and config as the BattleSim gets them. */
export function boardOf(units: readonly Unit[], config: SimConfig, seats: number, postedScore: boolean): Board {
    const all = [...config.types.all()];
    const perSeat = <T>(of: (seat: number) => T) => Array.from({ length: seats }, (_, seat) => of(seat));
    const techs: Record<string, string[]> = {};
    for (const type of all) {
        const talents = config.types.talentsOf(type);
        // (−1: the horde, with what the Komtur has bought for it)
        for (let seat = -1; seat < seats; seat++) {
            const owned = talents.filter((t) => config.hasTech(seat, type.id, t.id)).map((t) => t.id);
            if (owned.length > 0) techs[`${seat}:${type.id}`] = owned;
        }
    }
    const { terrain, rallyRoutes, oilExpiresRound, spellStrikes, spellZones, spellIgnites, spellRises, hazardPours } = config;
    return structuredClone({
        units: units.map((u) => thinkUnitOf(u, config.statsOf(u), config.needsFlankSpawn(u))),
        techs,
        loadouts: perSeat(config.loadoutOf),
        seatRanks: perSeat(config.seatRank),
        costs: Object.fromEntries(all.map((type) => [type.id, config.costOf(type)])),
        flankMult: perSeat(config.flankSpawnMult),
        flankSpawnSeconds: config.flankSpawnSeconds,
        towers: config.towers,
        leveling: config.leveling,
        battleSeconds: config.battleSeconds,
        water: config.water,
        waterFrozen: !!config.waterFrozen,
        boardHalfW: config.boardHalfW ?? 160,
        boardHalfZ: config.boardHalfZ ?? 160,
        strongholdLifeline: config.strongholdLifeline,
        postedScore,
        cast: { rallyRoutes, oilExpiresRound, spellStrikes, spellZones, spellIgnites, spellRises, hazardPours, oil: config.oilField && { ...config.oilField } },
        terrain: terrain
            ? { cols: (terrain.nx - 1) / 2, rows: (terrain.nz - 1) / 2, halfW: terrain.halfW, halfH: terrain.halfH, heights: terrain.heights, iceTop: terrain.iceTop }
            : null,
    });
}

/** a type's own stats, no tech or rune */
export function plainStats(type: Unit['type']): ResolvedStats {
    return {
        hp: type.hp,
        damage: type.damage,
        range: type.range,
        minRange: type.minRange ?? 0,
        speed: type.speed,
        attackInterval: type.attackInterval,
        projectileCount: type.projectileCount ?? 1,
        splashRadius: type.splashRadius ?? 0,
        buildingDamageMult: type.buildingDamageMult ?? 1,
        aimSpread: type.aimSpread,
        projectileScale: type.projectileScale,
        groundSizeMult: 1,
    };
}

function rebuild(t: ThinkUnit, types: TypeRegistry): Unit | null {
    const base = types.byId(t.typeId);
    if (!base) return null;
    // (boards saved before there were pack sizes name none)
    const type = packSizeType(base, t.packSize ?? 1);
    const u = new Unit(type, { ...t.cell }, t.team, new Vector3(...t.world), t.rotated);
    // (its own copies: the next battle starts from the same board)
    for (const [k, v] of Object.entries(t.fields)) (u as unknown as Record<string, unknown>)[k] = v && typeof v === 'object' ? structuredClone(v) : v;
    if (type.wall && u.flipped) u.setWallTurn(u.rotated, true);
    for (let i = 0; i < u.members.length && i * 3 + 2 < t.homes.length; i++) {
        const { home, mesh } = u.members[i]!;
        home.set(t.homes[i * 3]!, t.homes[i * 3 + 1]!, t.homes[i * 3 + 2]!);
        mesh.position.set(home.x, mesh.position.y, home.z);
    }
    u.revealed = true;
    u.setDeployment(false);
    u.seatMembers();
    return u;
}

/** The board's ground, laid under the sim: call what it returns before each battle, for the ground as it stood. */
export function layGround(board: Board): () => TerrainGrid | undefined {
    if (!board.terrain) {
        return () => {
            registerSimGroundHeight(() => 0);
            return undefined;
        };
    }
    const { heights, iceTop } = board.terrain;
    const grid = new TerrainGrid(board.terrain);
    return () => {
        grid.heights.set(heights);
        grid.iceTop = iceTop;
        registerSimGroundHeight((x, z) => grid.sample(x, z));
        return grid;
    };
}

/**
 * As the match does when a battle starts: everyone turned to the enemy nearest to it (a carrier's
 * crew from its middle), then the crews onto their seats. Summoned packs come after that, one by
 * one, each facing who stands there by then.
 */
function faceEnemies(units: readonly Unit[]): void {
    const hosts = new Map(units.filter((u) => u.type.mount).map((u) => [u.id, u]));
    for (const u of units) {
        const host = u.hostUnitId === null ? undefined : hosts.get(u.hostUnitId);
        if (host) u.world.set(host.world.x, 0, host.world.z);
    }
    const teams = [...new Set(units.map((u) => u.team))];
    const foes = new Map(teams.map((team) => [team, [] as Vector3[]]));
    const seen = (u: Unit) => {
        if (u.destroyed) return;
        const at = u.memberWorldPositions();
        for (const team of teams) if (team !== u.team) foes.get(team)!.push(...at);
    };
    // (the horde's packs are up since the build phase)
    const late = (u: Unit) => u.summoned && u.team !== 'horde';
    const placed = units.filter((u) => !late(u));
    placed.forEach(seen);
    for (const u of placed) u.faceClosestOf(foes.get(u.team)!);
    for (const u of units) {
        if (u.hostUnitId === null || u.strongholdArcherSlot === null) continue;
        const host = hosts.get(u.hostUnitId);
        if (!host) continue;
        const { x, z } = host.world;
        const spot = mountSeatAt(host.type, u.strongholdArcherSlot, x, z, worldHeightAt(x, z) + GROUND_UNIT_Y, host.facing, u.type.postAs?.slots ?? 1);
        if (!spot) continue;
        u.world.set(spot.x, 0, spot.z);
        u.view.position.copy(u.world);
        u.pinnedY = spot.y;
        u.seatMembers();
    }
    for (const u of units.filter(late)) {
        u.faceClosestOf(foes.get(u.team)!);
        seen(u);
    }
}

/** fights `list` out on the board's terms (`list` in place of the board's own units) */
export function fightBoard(board: Board, list: readonly ThinkUnit[], terrain: TerrainGrid | undefined, types: TypeRegistry): BattleOutcome {
    Unit.bare = true;
    const stats = new Map<number, ResolvedStats>();
    /** a spawned child's stats: those of a pack of its type and seat on the board */
    const bySeatType = new Map<string, ResolvedStats>();
    const flank = new Set<number>();
    const units: Unit[] = [];
    for (const t of list) {
        const u = rebuild(t, types);
        if (!u) continue;
        units.push(u);
        stats.set(u.id, t.stats);
        if (!(u.items.length > 0)) bySeatType.set(`${u.seat}:${u.type.id}`, t.stats);
        if (t.flank) flank.add(u.id);
    }
    faceEnemies(units);
    const techs = new Map(Object.entries(board.techs).map(([key, ids]) => [key, new Set(ids)]));
    const { oil, ...cast } = board.cast ?? {};
    let childId = 1 << 29;
    const sim = new BattleSim(units, {
        terrain,
        towers: board.towers,
        leveling: board.leveling,
        battleSeconds: board.battleSeconds,
        water: board.water,
        waterFrozen: board.waterFrozen,
        seatRank: (seat) => board.seatRanks[seat] ?? 0, // (the horde: 0, as in the match)
        costOf: (type) => (board.costs[type.id] === undefined ? type.cost : board.costs[type.id]! * packSizeOf(type)),
        statsOf: (u) => stats.get(u.id) ?? bySeatType.get(`${u.seat}:${u.type.id}`) ?? plainStats(u.type),
        hasTech: (seat, typeId, techId) =>
            !!types.byId(typeId)?.innateTechs?.includes(techId) ||
            !!techs.get(`${seat}:${typeId}`)?.has(techId),
        types,
        loadoutOf: (seat) => (seat >= 0 ? board.loadouts[seat] : undefined),
        strongholdLifeline: board.strongholdLifeline,
        flankSpawnSeconds: board.flankSpawnSeconds,
        flankSpawnMult: (seat) => (seat < 0 ? 1 : (board.flankMult[seat] ?? 1)),
        needsFlankSpawn: (u) => flank.has(u.id) && !u.flankSpawnDone,
        ...cast,
        oilField: oil && Object.assign(Object.create(HazardField.prototype) as HazardField, oil),
        summonDelayOf: (u) => (u.summoned ? u.summonDelay : 0),
        boardHalfW: board.boardHalfW,
        boardHalfZ: board.boardHalfZ,
        spawnOnKill: (parent, typeId, x, z) => {
            const type = types.byId(typeId);
            if (!type) return null;
            const child = new Unit(type, { col: 0, row: 0 }, parent.team, new Vector3(x, 0, z), false);
            child.gridless = true;
            child.seat = parent.seat;
            child.id = childId++;
            child.summoned = true;
            child.level = parent.level;
            child.setDeployment(false);
            return child;
        },
    });
    let guard = Math.ceil(board.battleSeconds / STEP) + 400;
    while (!sim.finished && guard-- > 0) {
        sim.update(STEP);
        sim.consumeEvents();
    }
    const hp = buildHpDrawSources(sim, board.postedScore);
    const survivors = { player: 0, enemy: 0 };
    for (const a of sim.actors) {
        if (a.alive && !a.unit.type.structure && a.unit.team !== 'horde') survivors[a.unit.team]++;
    }
    const counts = sim.unitSurvivors();
    const packs = units
        .filter((u) => !u.type.structure && !u.type.extra)
        .map((u) => ({
            id: u.id,
            typeId: u.type.id,
            team: u.team,
            alive: counts.get(u)?.alive ?? 0,
            members: counts.get(u)?.total ?? 0,
            damageDealt: Math.round(u.damageDealt),
            kills: u.kills,
        }));
    const { player, enemy } = survivors;
    return {
        winner: player > 0 && enemy > 0 ? 'timeout' : player > 0 ? 'player' : enemy > 0 ? 'enemy' : 'draw',
        seconds: sim.elapsed,
        damageToPlayer: hp.damageToPlayer,
        damageToEnemy: hp.damageToEnemy,
        survivors,
        packs,
    };
}

// ------------------------------------------------------------------ boards as files

const ARRAYS = { Uint8Array, Uint16Array, Uint32Array, Int32Array, Float32Array, Float64Array };

/** a board as JSON text (typed arrays and Infinity kept) */
export function boardToJson(board: Board): string {
    return JSON.stringify(board, (_key, v: unknown) => {
        if (ArrayBuffer.isView(v)) return { $array: v.constructor.name, values: Array.from(v as unknown as ArrayLike<number>, (n) => (Number.isFinite(n) ? n : String(n))) };
        return typeof v === 'number' && !Number.isFinite(v) ? { $number: String(v) } : v;
    });
}

export function boardFromJson(text: string): Board {
    return JSON.parse(text, (_key, v: unknown) => {
        const o = v as { $array?: keyof typeof ARRAYS; values?: unknown[]; $number?: string } | null;
        if (o && typeof o === 'object') {
            if (o.$array) return ARRAYS[o.$array].from(o.values!.map(Number));
            if (o.$number) return Number(o.$number);
        }
        return v;
    }) as Board;
}
