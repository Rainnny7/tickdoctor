/**
 * How far two recordings of a server nobody changed can lie apart. The
 * comparison and the check of each problem both use it, so a check never
 * promises something the comparison then denies.
 *
 * Costs are compared by their ratio, because a busy minute multiplies a cost
 * and does not add to it. How far a cost moves by itself is judged from three
 * things: how uneven its minutes are, how far recordings of one side lie apart,
 * and what is usual. The usual figures are a judgement. They were set so that
 * parts of long recordings of real servers, compared with each other, rarely give
 * a false claim.
 *
 * @author Braydon (Rainnny)
 */

/** What a cost usually differs by, as standard deviations of its logarithm. */
export interface Usual {
    /** Between two recordings with minutes that are all alike: the speed of the machine and what else runs on it. */
    machine: number;
    /** The error that uneven minutes leave in one recording. */
    minutes: number;
}

/** For the tick time of the server, whose own unevenness is measured. */
export const SERVER_USUAL: Usual = { machine: 0.15, minutes: 0 };
const MACHINE_SPREAD = 0.1;
const MINUTES_SPREAD = 0.1;
/** What one player happens to do. Over many players it evens out. */
const PLAYER_SPREAD = 0.7;
/** Taken where players are not counted, so that such a cost is not trusted more than most. */
const ASSUMED_PLAYERS = 5;

/** What one cost usually differs by with so many players on. Null when they were not counted. */
export const problemUsual = (players: number | null): Usual =>
    ({ machine: MACHINE_SPREAD, minutes: Math.hypot(MINUTES_SPREAD, PLAYER_SPREAD / Math.sqrt(Math.max(1, players ?? ASSUMED_PLAYERS))) });
/** How many minutes the usual error counts for beside those that were recorded. */
const USUAL_MINUTES = 3;
/** Minutes far apart differ more than neighbours, so uneven minutes say too little about another recording. */
const FURTHER_APART = 1.4;
/** How many recordings the usual spread counts for beside those that were really made. */
const USUAL_WEIGHT = 5;

/** The chance of any false claim about a group of threads, and about the server as a whole. */
const FALSE_CLAIMS = 0.05;
/** Two-sided 1 in 400, for a figure that stands alone. */
export const STRICT = 3.0233;
/**
 * Two-sided 1 in 20, for ruling out a change that matters. With the limit above not even
 * ten recordings on each side could, and to miss a change is not to claim one.
 */
const RANGE = 1.96;
/** One-sided 1 in 20, for a second figure that only has to agree with the first. */
export const AGREEING = 1.645;

/** The point of the normal distribution that is passed with this chance on one side (Abramowitz and Stegun 26.2.23, good to 0.0005). */
function normalPoint(chance: number): number {
    const t = Math.sqrt(-2 * Math.log(chance));
    return t - (2.515517 + 0.802853 * t + 0.010328 * t ** 2) / (1 + 1.432788 * t + 0.189269 * t ** 2 + 0.001308 * t ** 3);
}

/** The limit for a claim when this many are still open to be tested. */
export const claimLimit = (tested: number): number => normalPoint(FALSE_CLAIMS / (2 * Math.max(1, tested)));

/** A limit of the normal distribution for a spread that rests on few recordings (Cornish-Fisher, good to 3% from 5 degrees of freedom). */
function limitFor(z: number, freedom: number): number {
    return z + (z ** 3 + z) / (4 * freedom)
        + (5 * z ** 5 + 16 * z ** 3 + 3 * z) / (96 * freedom ** 2)
        + (3 * z ** 7 + 19 * z ** 5 + 17 * z ** 3 - 15 * z) / (384 * freedom ** 3);
}

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** One number of one recording. */
export interface Measured {
    /** Above 0. */
    value: number;
    /** Its standard error from counting alone, as a part of the value. */
    counted: number;
    /** The standard error its minutes show, as a part of the value, and how many there were. Null when they cannot say. */
    uneven: { error: number; minutes: number } | null;
}

/** Two sides, as logarithms of a ratio. */
export interface Difference {
    /** Below 0 when the cost fell. */
    change: number;
    /** What a cost nobody changed may move by with this limit. */
    allowance(limit: number): number;
    /** The real change is most likely (19 in 20) no further than this from `change`. */
    range: number;
    /** How many recordings on each side would prove this change, if their averages stay the same. Null when more than `most`. */
    needed(limit: number, most: number): number | null;
}

/**
 * Compares recordings before with recordings after. Several on a side show how
 * much the server varies by itself. `extra` is added to what chance may explain.
 */
export function differenceOf(before: Measured[], after: Measured[], usual: Usual, extra = 0): Difference {
    const all = [...before, ...after];
    const sides = [before, after].map((side) => side.map(({ value }) => Math.log(value)));
    const [old, now] = [mean(sides[0]!), mean(sides[1]!)];
    const minutes = all.flatMap(({ uneven }) => (uneven && uneven.minutes > 1 ? [{ ...uneven, weight: uneven.minutes - 1 }] : []));
    const uneven = (USUAL_MINUTES * usual.minutes ** 2 + minutes.reduce((sum, { error, weight }) => sum + weight * error ** 2, 0))
        / (USUAL_MINUTES + minutes.reduce((sum, { weight }) => sum + weight, 0));
    const expected = usual.machine ** 2 + mean(all.map(({ counted }) => Math.max(FURTHER_APART ** 2 * uneven, counted ** 2)));
    const seen = sides.reduce((sum, side) => sum + side.reduce((sum2, value) => sum2 + (value - mean(side)) ** 2, 0), 0);
    const freedom = USUAL_WEIGHT + all.length - 2;
    const spread = (USUAL_WEIGHT * expected + seen) / freedom;
    const allowanceOf = (limit: number, parts: number, free: number): number => limitFor(limit, free) * Math.sqrt(spread * parts) + extra;
    const parts = 1 / before.length + 1 / after.length;
    return {
        change: now - old,
        allowance: (limit) => allowanceOf(limit, parts, freedom),
        range: allowanceOf(RANGE, parts, freedom),
        needed: (limit, most) => {
            for (let count = 1; count <= most; count++) {
                if (Math.abs(now - old) > allowanceOf(limit, 2 / count, USUAL_WEIGHT + 2 * count - 2)) {
                    return count;
                }
            }
            return null;
        },
    };
}

/**
 * Which of several differences are more than chance. The largest has to pass the
 * limit for all of them, the next one that for the rest, and so on until one fails (Holm).
 * `families` such lists share the chance of a false claim.
 */
export function provenOf(differences: Difference[], families = 1): boolean[] {
    const proven = differences.map(() => false);
    const past = (i: number, limit: number): boolean => Math.abs(differences[i]!.change) > differences[i]!.allowance(limit);
    const open = new Set(differences.keys());
    while (open.size) {
        const found = [...open].filter((i) => past(i, claimLimit(open.size * families)));
        if (!found.length) {
            break;
        }
        // every one of these would pass in turn, since the limit only gets lower
        for (const i of found) {
            proven[i] = true;
            open.delete(i);
        }
    }
    return proven;
}

/** The standard error of a number of samples or events, as a part of it. */
export const countingError = (count: number): number => 1 / Math.sqrt(Math.max(1, count));

/** A cost nobody sampled can still have been this many samples large. A number that small stands for its upper end, so it needs no error on top. */
export const UNSEEN_SAMPLES = 3;

/** Stands in where a report does not count samples, as for allocations. */
const UNKNOWN_COUNT = 16;

/**
 * An error as part of a value, as one of its logarithm. A cost that came in one burst has an
 * error as large as itself, so that a recording without the burst says next to nothing.
 */
const asLogarithm = (error: number): number => -Math.log(1 - Math.min(LARGEST_ERROR, error));
const LARGEST_ERROR = 0.9;
/** For a cost whose minutes are not known: small ones are that uneven, as a rule. */
const UNSURE_ERROR = 0.5;
const UNSURE = { error: UNSURE_ERROR, minutes: 2 };

/** One cost with its errors, from its samples and from what its minutes show. */
export const measuredCost = (value: number, samples: number | null, unevenPercent: number | null, durationMs: number | null): Measured => ({
    value,
    counted: countingError(samples ?? UNKNOWN_COUNT),
    uneven: unevenPercent === null ? UNSURE : { error: asLogarithm(unevenPercent / 100), minutes: Math.max(2, Math.round((durationMs ?? 0) / 60_000)) },
});

/** A change of a cost by less than this is too small to matter: 1% of the time a tick may take, or of a thread. */
export const SMALLEST_CHANGE = { msPerTick: 0.5, msPerSecond: 10 } as const;

/**
 * The part of a cost that may be left in one new recording for its fall to be
 * more than chance. `count` is how many samples or events the cost has now.
 */
export function provablePart(now: Measured, count: number | null, usual: Usual, limit: number): number | null {
    // a smaller rest has fewer samples and so a larger error of its own
    for (let part = 0.95; part >= 0.01; part -= 0.01) {
        const samples = (count ?? UNKNOWN_COUNT) * part;
        const rest: Measured = samples > UNSEEN_SAMPLES
            ? { value: part * now.value, counted: countingError(samples), uneven: now.uneven }
            : { value: (part * now.value * UNSEEN_SAMPLES) / samples, counted: 0, uneven: null };
        const { change, allowance } = differenceOf([now], [rest], usual);
        if (-change > allowance(limit)) {
            return part;
        }
    }
    return null;
}

/** The share a cost has when only `part` of it is left and everything else stays. */
export const shareLeft = (share: number, part: number): number => (share * part) / (1 - share * (1 - part));
