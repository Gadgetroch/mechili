#!/usr/bin/env node
/**
 * Battle sim fuzz (`npm run check:sim`): made-up battles from seeds — any roster, runes, talents,
 * walls, spells, water, relief — each fought several ways that must all end the same, bit for bit:
 *
 *   base     one sim step per update
 *   frames   uneven frame times, meshes synced every frame (rendering must not touch the battle)
 *   mirror   'player' and 'enemy' swapped: the other client's view of the same seats
 *   order    the units handed over in another order
 *
 * and checked for broken state on the way (NaN, bodies off the board, hp over the maximum, …).
 * Options: --seeds 24 (how many), --from 1 (first seed), --workers 4, --only base,mirror, --verbose.
 * A failing seed prints how to run it alone.
 */
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import { gameServer } from './game-in-node.mjs';

const VARIANTS = ['base', 'frames', 'mirror', 'order'];
const arg = (name, fallback) => {
    const i = process.argv.indexOf(`--${name}`);
    return i < 0 ? fallback : process.argv[i + 1];
};

if (isMainThread) {
    const seeds = Number(arg('seeds', 24));
    const from = Number(arg('from', 1));
    const workers = Math.min(seeds, Number(arg('workers', Math.max(1, Math.min(4, os.cpus().length - 2)))));
    const only = arg('only', VARIANTS.join(',')).split(',');
    const verbose = process.argv.includes('--verbose');
    const queue = Array.from({ length: seeds }, (_, i) => from + i);
    const failed = [];
    let done = 0;
    await Promise.all(
        Array.from({ length: workers }, () =>
            new Promise((resolve, reject) => {
                const w = new Worker(fileURLToPath(import.meta.url), { workerData: { only } });
                const next = () => {
                    const seed = queue.shift();
                    if (seed === undefined) {
                        resolve(w.terminate());
                        return;
                    }
                    w.postMessage(seed);
                };
                w.on('message', (m) => {
                    if (m.ready) return next();
                    done++;
                    if (m.problems.length > 0) {
                        failed.push(m.seed);
                        console.log(`FAIL seed ${m.seed} (${m.about})`);
                        for (const p of m.problems) console.log(`     ${p}`);
                    } else if (verbose) console.log(`ok   seed ${m.seed} (${m.about})`);
                    next();
                });
                w.on('error', reject);
            }),
        ),
    );
    if (failed.length > 0) {
        console.log(`${failed.length} of ${done} battles failed — one alone: node scripts/check-sim.mjs --from ${failed[0]} --seeds 1`);
        process.exit(1);
    }
    console.log(`ok   ${done} battles, each the same ${only.length} ways (${only.join(', ')})`);
    process.exit(0);
}

// ------------------------------------------------------------------ worker

const warn = console.warn;
console.warn = (...a) => (String(a[0]).includes('THREE') ? undefined : warn(...a));
const server = await gameServer();
const load = (p) => server.ssrLoadModule(p);
const { Unit, BASE_TYPES: T, wallPostWorld, strongholdArcherSlotWorld, mountSeatAt, postSoloType, spawnLevel, boughtPackSize, packSizeType } = await load('/src/game/units.ts');
const { garrisonFovYaw } = await load('/src/game/actions.ts');
const { ownedProduceTechs } = await load('/src/game/techCatalog.ts');
const { HazardField } = await load('/src/game/fire.ts');
const { BattleSim } = await load('/src/game/sim.ts');
const { DEFAULT_SETTINGS } = await load('/src/game/settings.ts');
const { TechTree } = await load('/src/game/tech.ts');
const { TerrainGrid } = await load('/src/game/terrainGrid.ts');
const { waterOf } = await load('/src/game/water.ts');
const { mulberry32, registerSimGroundHeight } = await load('/src/game/map.ts');
const { Vector3 } = await server.ssrLoadModule('three');

const STEP = 1 / 16;
const BOARD = { cols: 80, rows: 78, halfW: 160, halfH: 156 };
const RUNES = ['earth', 'fire', 'water', 'wind', 'fire:3', 'water:2', 'power', 'vigor', 'colossus', 'wrath', 'golden', 'bulwark', 'ladder'].filter((id) => T.rune(id));

/** a battle as plain data, the same for every variant */
function scenario(seed) {
    const rng = mulberry32(seed * 7919 + 13);
    const pick = (list) => list[Math.floor(rng() * list.length)];
    const between = (a, b) => a + rng() * (b - a);
    const roster = [...T.all()].filter((t) => !t.structure && !t.extra && !t.notAcquired && t.speed > 0);
    const buildings = ['stronghold', 'command-tower', 'research-center'];
    const packs = [];
    const techs = [new Set(), new Set()];
    const small = rng() < 0.5;
    for (const seat of [0, 1]) {
        const sign = seat === 0 ? -1 : 1;
        const own = Array.from({ length: 2 + Math.floor(rng() * 4) }, () => pick(roster));
        for (const type of own) for (const id of type.talents ?? []) if (rng() < 0.4) techs[seat].add(`${type.id}:${id}`);
        const n = small ? 2 + Math.floor(rng() * 4) : 6 + Math.floor(rng() * 9);
        for (let i = 0; i < n; i++) {
            packs.push({
                typeId: pick(own).id, seat, x: Math.round(between(-110, 110)), z: sign * Math.round(between(30, 110)),
                level: 1 + Math.floor(rng() * rng() * 9), items: rng() < 0.5 ? [pick(RUNES)] : [], siege: rng() < 0.5,
            });
        }
        if (rng() < 0.7) packs.push({ typeId: buildings[0], seat, x: 0, z: sign * 136, level: 1, items: [] });
        if (rng() < 0.7) packs.push({ typeId: buildings[1], seat, x: -70, z: sign * 100, level: 1 + Math.floor(rng() * 3), items: [] });
        if (rng() < 0.7) packs.push({ typeId: buildings[2], seat, x: 70, z: sign * 100, level: 1, items: [] });
        const line = rng() < 0.5 ? 1 + Math.floor(rng() * 9) : 0;
        for (let i = 0; i < line; i++) packs.push({ typeId: rng() < 0.2 ? 'gate' : 'wall', seat, x: -96 + i * 24, z: sign * 22, level: 1 + Math.floor(rng() * 5), items: [], marked: rng() < 0.4, walk: rng() < 0.6 });
        // a turned stretch, off to the side
        if (rng() < 0.3) for (let i = 0; i < 3; i++) packs.push({ typeId: 'wall', seat, x: sign * 120, z: sign * (30 + i * 24), level: 1, items: [], rotated: true, walk: rng() < 0.6 });
        for (const extra of ['tower', 'shield', 'rocket']) if (rng() < 0.3) packs.push({ typeId: extra, seat, x: Math.round(between(-100, 100)), z: sign * 60, level: 1, items: [], marked: true });
    }
    // archers on what has posts, a summoned pack, an engine with its escort
    for (const p of packs) {
        const type = T.require(p.typeId);
        if (type.garrison || type.wall?.posts || type.mount) p.posts = rng() < 0.6 ? 1 + Math.floor(rng() * 4) : 0;
        if (type.escort) p.escort = Math.floor(rng() * 4);
        // a pack grown by the Church's pack size
        if (rng() < 0.3) p.packSize = boughtPackSize(type, rng() < 0.5 ? 2 : 4, DEFAULT_SETTINGS.packSize);
        if (!type.structure && rng() < 0.08) p.delay = between(1, 15);
    }
    const horde = [];
    if (rng() < 0.3) {
        const monsters = [...T.all()].filter((t) => t.id.startsWith('horde') && t.speed > 0);
        const a = rng() * 6.28;
        for (let i = 0; i < 12; i++) horde.push({ typeId: pick(monsters).id, seat: -1, x: Math.cos(a) * 190 + between(-20, 20), z: Math.sin(a) * 190 + between(-20, 20), level: 1, items: [] });
    }
    const relief = rng() < 0.5 ? { hills: Array.from({ length: 6 }, () => ({ x: between(-140, 140), z: between(-120, 120), r: between(15, 45), h: between(-6, 9) })) } : null;
    const at = () => ({ x: between(-90, 90), z: between(-90, 90), delaySeconds: between(0, 12) });
    const some = (n, make) => (rng() < 0.4 ? Array.from({ length: 1 + Math.floor(rng() * n) }, make) : []);
    const line = (len) => {
        const p = at();
        const a = rng() * 6.28;
        return { ...p, x2: p.x + Math.cos(a) * len, z2: p.z + Math.sin(a) * len };
    };
    return {
        seed, packs: [...packs, ...horde], techs, relief, frozen: rng() < 0.3, lifeline: rng() < 0.5,
        strikes: some(3, () => ({ ...at(), radius: 24, damage: 1000, buildingDamageMult: 3, ...(rng() < 0.5 ? { rect: { halfWidth: 14, halfDepth: 29 }, yaw: rng() * 6, fx: 'hammer' } : { fx: 'meteor' }) })),
        zones: some(3, () => ({ ...at(), tacticId: 'storm', radius: 22, duration: 6, interval: 0.5, damage: 60, mode: pick(['storm', 'meteorShower', 'acidRain']), impactRadius: 5, igniteRadius: 4, dropsPerTick: 3, acidExpiresRound: 3, seed: Math.floor(rng() * 1e9) })),
        ignites: some(2, () => ({ ...line(40), radius: 8, burnSeconds: 6, intensity: 20 })),
        rises: some(1, () => ({ ...line(50), halfWidth: 3, height: 7, riseSeconds: 2 })),
        pours: some(3, () => ({ kind: pick(['oil', 'acid', 'fire', 'frost']), ...line(45), radius: 5, durationSeconds: 3, expiresRound: 3, burnSeconds: 6, intensity: 20 })),
        oil: some(4, () => ({ x: between(-90, 90), z: between(-90, 90), r: between(4, 14) })),
        routes: some(2, () => {
            const seat = rng() < 0.5 ? 0 : 1;
            const s = packs.find((p) => p.seat === seat);
            return { seat, startX: s.x, startZ: s.z, midX: between(-100, 100), midZ: 0, endX: between(-100, 100), endZ: -s.z };
        }),
    };
}

function build(sc, variant) {
    const teams = variant === 'mirror' ? ['enemy', 'player'] : ['player', 'enemy'];
    const terrain = new TerrainGrid(BOARD);
    if (sc.relief) {
        terrain.setBase((x, z) => {
            let y = 3;
            for (const h of sc.relief.hills) {
                const d2 = ((x - h.x) ** 2 + (z - h.z) ** 2) / (h.r * h.r);
                if (d2 < 1) y += h.h * (1 - d2) * (1 - d2);
            }
            return Math.max(0, y);
        });
        registerSimGroundHeight((x, z) => terrain.sample(x, z));
    } else {
        terrain.setBase(() => 3);
        registerSimGroundHeight((x, z) => terrain.sample(x, z));
    }
    const water = waterOf(terrain.heights, terrain.nx, terrain.nz, BOARD.halfW, BOARD.halfH) ?? undefined;
    const delays = new Map();
    const hasTech = (seat, typeId, techId) => !!sc.techs[seat]?.has(`${typeId}:${techId}`) || !!T.byId(typeId)?.innateTechs?.includes(techId);
    let units = sc.packs.map((p, i) => {
        const type = packSizeType(T.require(p.typeId), p.packSize ?? 1);
        const u = new Unit(type, { col: 0, row: 0 }, teams[p.seat] ?? 'horde', new Vector3(p.x, 0, p.z), !!p.rotated);
        // (the game's ids: a counter × seats + seat)
        u.id = (i + 1) * 3 + p.seat;
        u.seat = p.seat;
        u.level = p.level;
        for (const id of p.items) u.items.push(id);
        if (p.siege && type.aimModes) u.aimMode = 'siege';
        if (p.marked) u.targetBy = [true, true];
        if (p.walk) u.wallWalk = true;
        if (p.escort) u.escortStep = p.escort;
        if (p.delay) {
            u.summoned = true;
            delays.set(u, p.delay);
        }
        if (p.seat < 0) u.marchIn = true;
        u.setDeployment(false);
        return u;
    });
    let lateId = 50000;
    const late = (type, host, x, z, level) => {
        const u = new Unit(type, { col: 0, row: 0 }, host.team, new Vector3(x, 0, z));
        u.seat = host.seat;
        u.id = lateId++ * 3 + host.seat;
        u.level = level;
        u.setDeployment(false);
        units.push(u);
        return u;
    };
    for (const [i, p] of sc.packs.entries()) {
        const host = units[i];
        for (let k = 0; k < (p.posts ?? 0); k++) {
            const spec = host.type.garrison ?? host.type.mount;
            const slot = host.type.garrison ? host.type.garrison.slots[k] : k;
            const type = postSoloType(T.require(spec?.unitTypeId ?? 'wallArcher'));
            const spot = slot === undefined ? null
                : host.type.wall ? wallPostWorld(host, slot)
                    : host.type.mount ? mountSeatAt(host.type, slot, host.world.x, host.world.z, terrain.sample(host.world.x, host.world.z), host.facing)
                        : strongholdArcherSlotWorld(host, slot);
            if (!spot) continue;
            const archer = late(type, host, spot.x, spot.z, 1);
            archer.strongholdArcherSlot = slot;
            archer.hostUnitId = host.id;
            archer.pinnedY = spot.y;
            if (host.type.garrison) archer.fovYaw = garrisonFovYaw(host, spot);
            if (p.delay) delays.set(archer, p.delay);
        }
        for (const { tech, produce } of ownedProduceTechs(host.type, host.seat, hasTech, T)) {
            for (let k = 0; k < Math.min(12, produce.max); k++) {
                const child = late(T.require(produce.typeId), host, host.world.x, host.world.z, spawnLevel(produce, host.level));
                child.summoned = child.productionHeld = true;
                child.productionParentId = host.id;
                child.productionTechId = tech.id;
                child.marchIn = host.marchIn;
            }
        }
    }
    const oilField = new HazardField();
    for (const o of sc.oil) oilField.stampOil(o.x, o.z, o.r, 9);
    if (variant === 'order') units = units.reverse();
    let childId = 100000;
    const owned = (u) => new Set([...(u.type.innateTechs ?? []), ...(u.type.talents ?? []).filter((id) => hasTech(u.seat, u.type.id, id))]);
    return new BattleSim(units, {
        terrain, water, waterFrozen: sc.frozen,
        towers: DEFAULT_SETTINGS.towers, leveling: DEFAULT_SETTINGS.leveling, battleSeconds: 60,
        seatRank: (seat) => (seat < 0 ? 9 : seat) * 1000, costOf: (type) => type.cost,
        statsOf: (u) => {
            const stats = TechTree.statsWithOwned(u.type, owned(u), T);
            for (const id of u.items) for (const [k, v] of Object.entries(T.rune(id)?.mods ?? {})) stats[k] *= v;
            return stats;
        },
        hasTech, types: T, loadoutOf: () => undefined, strongholdLifeline: sc.lifeline,
        flankSpawnSeconds: 5, flankSpawnMult: () => 1, needsFlankSpawn: (u) => u.seat >= 0 && u.hostUnitId === null && !u.productionHeld && !delays.has(u) && !u.type.structure && !u.type.extra && Math.abs(u.world.x) > 95,
        rallyRoutes: sc.routes.map((r, i) => ({ ...r, id: i + 1, team: teams[r.seat] })),
        spellStrikes: sc.strikes, spellZones: sc.zones, spellIgnites: sc.ignites, spellRises: sc.rises, hazardPours: sc.pours, oilField, oilExpiresRound: 3, summonDelayOf: (u) => delays.get(u) ?? 0,
        boardHalfW: BOARD.halfW, boardHalfZ: BOARD.halfH,
        spawnOnKill: (parent, typeId, x, z) => {
            const type = T.byId(typeId);
            if (!type) return null;
            const child = new Unit(type, { col: 0, row: 0 }, parent.team, new Vector3(x, 0, z));
            child.seat = parent.seat;
            child.id = childId++ * 3 + parent.seat;
            child.summoned = true;
            child.level = parent.level;
            child.setDeployment(false);
            return child;
        },
    });
}

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);
function digest(sim) {
    let h = 2166136261;
    const mix = (v) => {
        f64[0] = v;
        h = Math.imul(h ^ u32[0], 16777619);
        h = Math.imul(h ^ u32[1], 16777619);
    };
    for (const a of sim.actors) {
        for (const v of [a.unit.id, a.x, a.z, a.hp, a.shieldHp, a.altitude, a.facing, a.cooldown, a.alive ? 1 : 0]) mix(v);
    }
    mix(sim.elapsed);
    return h >>> 0;
}

/** the battle's digest after every step it ran, and what broke on the way */
function fight(sc, variant) {
    const sim = build(sc, variant);
    const marks = new Map();
    const problems = new Set();
    const rng = mulberry32(sc.seed + 99);
    const gone = new Set(sim.actors.filter((a) => !a.alive && a.appeared));
    const inspect = () => {
        for (const a of sim.actors) {
            const who = `${a.unit.type.id}#${a.unit.id}`;
            for (const k of ['x', 'z', 'hp', 'maxHp', 'altitude', 'facing', 'cooldown', 'footY', 'shieldHp', 'turretYaw']) {
                if (!Number.isFinite(a[k])) problems.add(`${who}: ${k} is ${a[k]} at ${sim.elapsed.toFixed(2)}s`);
            }
            if (a.hp > a.maxHp + 1e-6) problems.add(`${who}: hp ${a.hp} over its ${a.maxHp}`);
            if (a.alive && a.hp <= 0) problems.add(`${who}: alive with hp ${a.hp}`);
            if (a.alive && !a.unit.marchIn && !a.unit.type.flying && (Math.abs(a.x) > BOARD.halfW + 40 || Math.abs(a.z) > BOARD.halfH + 40)) problems.add(`${who}: walked off the board`);
        }
    };
    for (let guard = 0; !sim.finished && guard < 60000; guard++) {
        if (variant === 'frames') {
            sim.update(0.001 + rng() * 0.11);
            sim.syncMeshes();
        } else sim.update(STEP);
        const deaths = sim.consumeEvents().filter((e) => e.kind === 'death').length;
        // who was alive before this update and is not now: nobody dies twice
        // (one that arrived and fell in the same step was never seen alive: those yet to come count too)
        const fell = sim.actors.filter((a) => !a.alive && a.appeared && !gone.has(a));
        if (deaths > fell.length) problems.add(`${deaths} deaths, but only ${fell.length} died at ${sim.elapsed.toFixed(2)}s`);
        for (const a of fell) gone.add(a);
        marks.set(Math.round(sim.elapsed / STEP), digest(sim));
        inspect();
        if (problems.size > 8) break;
    }
    if (!sim.finished && problems.size === 0) problems.add('never finished');
    return { marks, problems, sim };
}

parentPort.on('message', (seed) => {
    const problems = [];
    let about = '';
    try {
        const sc = scenario(seed);
        let base = null;
        for (const variant of ['base', ...workerData.only.filter((v) => v !== 'base')]) {
            let run;
            try {
                run = fight(sc, variant);
            } catch (e) {
                problems.push(`${variant}: ${String(e?.stack ?? e).split('\n').slice(0, 6).join(' | ')}`);
                continue;
            }
            for (const p of run.problems) problems.push(`${variant}: ${p}`);
            if (variant === 'base') {
                base = run;
                about = `${run.sim.actors.length} bodies, ${run.sim.elapsed.toFixed(1)}s`;
                continue;
            }
            if (!base) continue;
            const first = [...run.marks.keys()].sort((a, b) => a - b).find((k) => base.marks.has(k) && base.marks.get(k) !== run.marks.get(k));
            const end = Math.max(...run.marks.keys()) !== Math.max(...base.marks.keys());
            if (first !== undefined || end) problems.push(`${variant}: ${first === undefined ? `ends at ${run.sim.elapsed.toFixed(2)}s, base at ${base.sim.elapsed.toFixed(2)}s` : `drifts from base at ${(first * STEP).toFixed(2)}s`}`);
        }
    } catch (e) {
        problems.push(String(e?.stack ?? e).split('\n').slice(0, 4).join(' | '));
    }
    parentPort.postMessage({ seed, problems, about });
});
parentPort.postMessage({ ready: true });
