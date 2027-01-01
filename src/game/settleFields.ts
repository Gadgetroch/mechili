/**
 * Lets a record's fields hold every kind of value once, then puts each value back.
 *
 * The JS engine notes per field what it has seen (0, later 0.5, later nothing …) and compiles code
 * for exactly that. Each time a field widens in the middle of a battle it throws away all the code it
 * had made for such objects — about a thousand times in a first battle, and it runs at half the speed
 * meanwhile. Done for one object of a class before the fighting, it holds for all of them.
 * `whole`: fields that only ever hold whole numbers (they stay cheap that way).
 * `o` is one made only for this and is used up: it is kept for good (the engine forgets what it
 * noted once no such object is left), emptied of all it refers to.
 */
export function settleFields(o: object, whole?: ReadonlySet<string>): void {
    const fields = o as Record<string, unknown>;
    for (const k of Object.keys(fields)) {
        const v = fields[k];
        if (typeof v === 'number') {
            if (!whole?.has(k)) fields[k] = 0.5;
        } else if (typeof v !== 'boolean') {
            fields[k] = {};
            // (what always holds an array or a map never holds a number)
            if (v === undefined || v === null) fields[k] = 0.5;
            fields[k] = null;
            continue;
        } else fields[k] = !v;
        fields[k] = v;
    }
    settled.push(o);
}

const settled: object[] = [];
