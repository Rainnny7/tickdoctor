/**
 * The highest and lowest of a list whose length comes from the report.
 *
 * `Math.max(...values)` passes each value as an argument and fails with "Maximum
 * call stack size exceeded" on long lists, so a large report could stop everything.
 *
 * @author Braydon (Rainnny)
 */

/** The highest value, or `floor` when none is higher. */
export function highest(values: Iterable<number>, floor = -Infinity): number {
    let found = floor;
    for (const value of values) {
        found = Math.max(found, value);
    }
    return found;
}

/** The lowest value, or `ceiling` when none is lower. */
export function lowest(values: Iterable<number>, ceiling = Infinity): number {
    let found = ceiling;
    for (const value of values) {
        found = Math.min(found, value);
    }
    return found;
}
