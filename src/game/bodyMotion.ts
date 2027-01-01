/**
 * The body's own weight on top of a baked clip, for walkers and riders: it leans into a run, rolls
 * into a turn and jolts when hit. One small spring per unit turning the whole body about its feet:
 * no new clip, no texture, nothing on the graphics card. Render only: the sim never reads it.
 */
export interface BodyMotion {
    time: number;
    yaw: number;
    hp: number;
    pitch: number;
    roll: number;
    pitchSpeed: number;
    rollSpeed: number;
}

/** machines roll on wheels or tracks: they don't lean */
const RIGID = new Set(['ballista', 'catapult', 'mortar', 'ram', 'siegeTower', 'prismCannon', 'teutonicTank', 'brazenBull']);

/** forward lean at full speed, roll per turning speed (rad per rad/s) and its limit */
const RUN_LEAN = 0.1;
const TURN_ROLL = 0.035;
/** no two run alike: how far each one's lean and carriage stray (share of the lean, rad) */
const OWN_LEAN = 0.35;
const OWN_ROLL = 0.03;
const TURN_ROLL_MAX = 0.12;
/** the jolt of a hit that takes HARD_HIT of its health, as a turning speed (rad/s) */
const JOLT = 3.2;
const HARD_HIT = 0.2;
/** closer than this to where it wants to be, and as slow, it is there: a unit at rest costs nothing */
const SETTLED = 0.0015;
/** the spring back upright: a little under critical, so a jolt sways once */
const STIFF = 130;
const DAMP = 15;

export function leansIntoRun(typeId: string): boolean {
    return !RIGID.has(typeId);
}

/** advance `m` to `time`; `moving` 0..1 of its speed, `seed` tells the units apart */
export function tickBodyMotion(m: BodyMotion | undefined, time: number, yaw: number, moving: number, hp: number, maxHp: number, seed: number): BodyMotion {
    if (!m) return { time, yaw, hp, pitch: 0, roll: 0, pitchSpeed: 0, rollSpeed: 0 };
    const dt = Math.min(0.033, time - m.time);
    m.time = time;
    if (dt <= 0) return m;
    const turned = Math.atan2(Math.sin(yaw - m.yaw), Math.cos(yaw - m.yaw)) / dt;
    m.yaw = yaw;
    if (hp < m.hp) {
        const hard = Math.min(1, (m.hp - hp) / Math.max(1, maxHp * HARD_HIT));
        m.pitchSpeed += JOLT * hard;
        m.rollSpeed += JOLT * hard * 0.6 * ((seed & 1) === 0 ? 1 : -1);
    }
    m.hp = hp;
    const own = ((seed * 0.618034) % 1) * 2 - 1, side = ((seed * 0.754878) % 1) * 2 - 1;
    const roll = side * OWN_ROLL * moving + Math.max(-TURN_ROLL_MAX, Math.min(TURN_ROLL_MAX, turned * TURN_ROLL)) * moving;
    const lean = -RUN_LEAN * (1 + own * OWN_LEAN) * moving;
    if (Math.abs(lean - m.pitch) + Math.abs(roll - m.roll) < SETTLED && Math.abs(m.pitchSpeed) + Math.abs(m.rollSpeed) < SETTLED * 10) {
        // (the last hair: a standing unit goes to exactly upright, a runner keeps its angle)
        if (moving === 0) m.pitch = m.roll = 0;
        m.pitchSpeed = m.rollSpeed = 0;
        return m;
    }
    m.pitchSpeed += ((lean - m.pitch) * STIFF - m.pitchSpeed * DAMP) * dt;
    m.rollSpeed += ((roll - m.roll) * STIFF - m.rollSpeed * DAMP) * dt;
    m.pitch += m.pitchSpeed * dt;
    m.roll += m.rollSpeed * dt;
    return m;
}
