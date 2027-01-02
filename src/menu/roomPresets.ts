/**
 * Room presets: a few ready-made kinds of match for the lobby (Custom Game,
 * Practice). Clicking one writes its values over the room's settings; every
 * other setting keeps what the host picked. All presets set the SAME keys,
 * so switching from one to another never leaves a value of the last behind.
 *
 * A room keeps the preset it was set up from (`preset`) while its settings are
 * tuned: the lobby goes on showing it, marked as adjusted, and judges the
 * settings (the gold "changed" boxes) against it. Only a mix that is exactly
 * another preset's becomes that one. First tuning; adjust the values here.
 */
import type { CustomGameConfig } from '../game/net';
import { hordeAlgorithmById } from '../game/hordeAlgorithms';
import { roundCardAlgorithmById } from '../game/roundCardAlgorithms';
import {
    CLASSIC_MONEY_FACTOR,
    commanderHpFactorOption,
    flanksModeOption,
    moneyFactorOption,
    postedUnitsModeOption,
    resolveFixedSideHp,
    startMoneyOption,
    strongholdModeOption,
    wallsModeOption,
} from '../game/settings';
import { seasonsModeOption } from '../game/seasons';
import { terrainShapeOption } from '../game/terrainShapes';

export type RoomPresetId = 'standard' | 'classic' | 'siege' | 'komtur';

/** what a preset writes: these keys, and only these */
export type RoomPresetValues = Required<
    Pick<
        CustomGameConfig,
        | 'siege'
        | 'victory'
        | 'hordePreset'
        | 'roundCardPreset'
        | 'moneyFactor'
        | 'startMoney'
        | 'commanderHpFactor'
        | 'fixedSideHp'
        | 'walls'
        | 'flanks'
        | 'postedUnits'
        | 'seasons'
        | 'strongholdMode'
        | 'terrainShape'
    >
>;

export interface RoomPreset {
    id: RoomPresetId;
    values: RoomPresetValues;
    /** not offered for now — kept to bring it back later */
    hidden?: boolean;
}

const ALL_ROOM_PRESETS: readonly RoomPreset[] = [
    {
        // both sides equal, won on hit points, a light Komtur on the side
        id: 'standard',
        values: {
            siege: false,
            victory: 'hp',
            hordePreset: 'low',
            roundCardPreset: 'off',
            moneyFactor: 1,
            startMoney: 0,
            commanderHpFactor: 1,
            fixedSideHp: null,
            walls: 'normal',
            // nobody flanks (the Komtur comes from the sides): more room for the packs
            flanks: 'off',
            // the archers on walls and buildings only defend (they don't score, take no buy)
            postedUnits: 'passive',
            seasons: 'fourRoundSeasons',
            strongholdMode: 'lifeline',
            terrainShape: 'standard',
        },
    },
    {
        // the genre's original rules: two armies and a growing present each round — no Komtur, no Stronghold
        // (so no forge and no spell shop), no walls or towers, 200 more supply each round
        id: 'classic',
        values: {
            siege: false,
            victory: 'hp',
            hordePreset: 'off',
            roundCardPreset: 'gifts',
            moneyFactor: CLASSIC_MONEY_FACTOR,
            startMoney: 0,
            commanderHpFactor: 1,
            fixedSideHp: null,
            walls: 'off',
            flanks: 'normal',
            postedUnits: 'passive',
            seasons: 'year',
            strongholdMode: 'none',
            terrainShape: 'standard',
        },
    },
    {
        // an attacker against a defender behind ready walls, a Year of 12 rounds through the
        // seasons — the two of them alone, the archers on the walls only defend
        id: 'siege',
        hidden: true,
        values: {
            siege: true,
            victory: 'rounds',
            hordePreset: 'off',
            roundCardPreset: 'off',
            moneyFactor: 1,
            startMoney: 0,
            commanderHpFactor: 1,
            fixedSideHp: null,
            walls: 'prebuilt',
            flanks: 'normal',
            postedUnits: 'passive',
            seasons: 'year',
            strongholdMode: 'lifeline',
            terrainShape: 'standard',
        },
    },
    {
        // a Year of 12 rounds against the strongest Komtur on rolling hills, from a head
        // start; the archers on the walls only defend
        id: 'komtur',
        hidden: true,
        values: {
            siege: false,
            victory: 'rounds',
            hordePreset: 'ultra',
            roundCardPreset: 'off',
            moneyFactor: 1,
            startMoney: 300,
            commanderHpFactor: 2,
            fixedSideHp: null,
            walls: 'normal',
            flanks: 'normal',
            postedUnits: 'passive',
            seasons: 'year',
            strongholdMode: 'lifeline',
            terrainShape: 'hills',
        },
    },
];

/** the presets the lobby offers */
export const ROOM_PRESETS: readonly RoomPreset[] = ALL_ROOM_PRESETS.filter((p) => !p.hidden);

export const DEFAULT_ROOM_PRESET: RoomPreset = ROOM_PRESETS[0]!;

/** a room's preset keys, read as their stored values resolve (older rooms lack some) */
function presetValuesOf(cfg: Partial<CustomGameConfig>): RoomPresetValues {
    return {
        siege: cfg.siege === true,
        victory: cfg.victory === 'rounds' ? 'rounds' : 'hp',
        hordePreset: hordeAlgorithmById(cfg.hordePreset).id,
        roundCardPreset: roundCardAlgorithmById(cfg.roundCardPreset).id,
        moneyFactor: moneyFactorOption(cfg.moneyFactor),
        startMoney: startMoneyOption(cfg.startMoney),
        commanderHpFactor: commanderHpFactorOption(cfg.commanderHpFactor),
        fixedSideHp: resolveFixedSideHp(cfg.fixedSideHp),
        walls: wallsModeOption(cfg.walls),
        flanks: flanksModeOption(cfg.flanks),
        postedUnits: postedUnitsModeOption(cfg.postedUnits),
        seasons: seasonsModeOption(cfg.seasons),
        strongholdMode: strongholdModeOption(cfg.strongholdMode),
        terrainShape: terrainShapeOption(cfg.terrainShape),
    };
}

/**
 * The preset a room goes by: the one its settings match exactly, else the one
 * it was set up from, else (a room stored before that was kept) the nearest —
 * the fewest settings apart, the first of equals.
 */
export function roomPresetOf(cfg: Partial<CustomGameConfig>): RoomPreset {
    const v = presetValuesOf(cfg);
    const apart = (p: RoomPreset) => (Object.keys(p.values) as (keyof RoomPresetValues)[]).filter((k) => p.values[k] !== v[k]).length;
    const nearest = ROOM_PRESETS.reduce((best, p) => (apart(p) < apart(best) ? p : best));
    return apart(nearest) === 0 ? nearest : (ROOM_PRESETS.find((p) => p.id === cfg.preset) ?? nearest);
}
