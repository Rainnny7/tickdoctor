/**
 * Tells what was really higher in the slow minutes from what only looks so.
 *
 * Minutes resemble their neighbours, and there are few of them, so the usual tests
 * see links everywhere. Here the same question is asked again with the slow minutes
 * moved along the recording, and with the recording turned round. That keeps every
 * stretch of slow minutes as long as it was. Only what beats the best of all things
 * compared, in nearly all of those arrangements, is more than chance.
 *
 * @author Braydon (Rainnny)
 */

/** How often a report without any link gives a finding, over all things compared at once. */
export const CHANCE_LEVEL = 0.05;

/** More places to move the minutes to than this make a long recording slow to judge and the answer no better. */
const MOST_SHIFTS = 60;

/** One thing that may have been higher in the slow minutes, with a number for each minute. */
export type Candidate =
    | { kind: 'figure'; values: number[] }
    /** What a problem cost in each minute, and what all work together did. */
    | { kind: 'cost'; values: number[]; totals: number[] };

/**
 * Places from lowest to highest, with 0 in the middle. A straight rise or fall over
 * the whole recording is taken out first: two things that both drift always fit.
 */
export function ranksOf(values: number[]): number[] {
    const middle = (values.length - 1) / 2;
    const mean = values.reduce((all, value) => all + value, 0) / values.length;
    let along = 0;
    let spread = 0;
    values.forEach((value, i) => {
        along += (i - middle) * (value - mean);
        spread += (i - middle) ** 2;
    });
    const slope = spread > 0 ? along / spread : 0;
    const level = values.map((value, i) => value - mean - slope * (i - middle));
    const sorted = Float64Array.from(level).sort();
    /** How many are lower than `limit`. */
    const lower = (limit: number): number => {
        let from = 0;
        let to = sorted.length;
        while (from < to) {
            const at = (from + to) >> 1;
            if (sorted[at]! < limit) {
                from = at + 1;
            } else {
                to = at;
            }
        }
        return from;
    };
    // what differs by rounding alone is equal, and equal minutes share the middle of their places
    const same = 1e-9 * Math.max(...values.map(Math.abs));
    return level.map((value) => (lower(value - same) + lower(value + same + Number.MIN_VALUE) - 1) / 2 - middle);
}

/**
 * Every way to lay the minutes along the recording again, both ways round, as the minute
 * that comes to stand at each place. The first one leaves them as they are.
 */
export function arrangementsOf(count: number): number[][] {
    const minutes = Array.from({ length: count }, (_, i) => i);
    const arrangements: number[][] = [];
    for (let shift = 0; shift < count; shift += Math.ceil(count / MOST_SHIFTS)) {
        arrangements.push(minutes.map((i) => (i + shift) % count), minutes.map((i) => (shift - i + count) % count));
    }
    return arrangements;
}

/** For each candidate, the part of all arrangements in which the best candidate does at least as well. */
export function chanceOf(candidates: Candidate[], slow: boolean[], ticks: number[]): number[] {
    const fixed = candidates.map((candidate) =>
        ranksOf(candidate.kind === 'figure' ? candidate.values : candidate.values.map((value, i) => value / candidate.totals[i]!)));

    /** How high each candidate ranks when minute `i` is judged by the tick figures of minute `at[i]`. */
    const scores = (at: number[]): number[] => {
        const inSlow = (ranks: number[]): number => ranks.reduce((all, rank, i) => all + (slow[at[i]!] ? rank : 0), 0);
        return candidates.map((candidate, id) => {
            const score = inSlow(fixed[id]!);
            // a minute with few ticks makes everything dearer per tick, and a minute with little else
            // makes every share larger, so a cost has to be higher in both ways. The tick count is one
            // of the tick figures, so it moves with them
            return candidate.kind === 'figure' ? score : Math.min(score, inSlow(ranksOf(candidate.values.map((value, i) => value / ticks[at[i]!]!))));
        });
    };

    const arrangements = arrangementsOf(slow.length);
    const found = scores(arrangements[0]!);
    const asGood = found.map(() => 0);
    for (const at of arrangements) {
        const best = Math.max(...scores(at));
        found.forEach((score, id) => asGood[id]! += best >= score - 1e-9 ? 1 : 0);
    }
    return asGood.map((times) => times / arrangements.length);
}
