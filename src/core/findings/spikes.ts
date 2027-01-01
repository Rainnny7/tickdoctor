/**
 * How often ticks take too long, and what could keep causing it.
 *
 * One freeze in an hour and a hitch every minute need different searches, and an
 * average over the recording shows neither. The slowest tick of each minute does.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../format/types.ts';
import type { Forest } from './forest.ts';
import { costByWindow } from './inspect.ts';
import type { Pick } from './pick.ts';
import type { Problem, SpikePattern, Suspect } from './types.ts';

/** A tick this many times over its limit is felt as a hitch. */
const LONG = 3;
/** With fewer minutes there is no "often". */
const MIN_MINUTES = 5;
/** Long ticks in this part of the minutes keep coming. */
const REPEATING = 0.6;
/** A single freeze is this many times longer than the next slowest tick. */
const STANDS_OUT = 3;
/** A freeze, in times the limit of a tick. */
const FREEZE = 5;
/** A wait can be behind the slowest tick of a minute when it held up this much of it in that minute. */
const EXPLAINS = 0.5;
/** ... and does so in this part of the slow minutes. */
const MOST_MINUTES = 0.7;
/** A wait that adds up to this many times the slowest tick lies mostly in other ticks, a little in each. */
const SPREAD = 5;

/** The slowest tick of one minute. */
export interface Peak {
    /** Index into model.windows. */
    window: number;
    ms: number;
}

/**
 * The slowest tick of each minute, in order. spark reports the slowest of the
 * last 60 s, so a freeze near the end of one minute is often repeated in the
 * next: the same figure twice in a row is one tick.
 */
export function minutePeaks(model: Model): { peaks: Peak[]; minutes: number } {
    const known = model.windows
        .map((id, window) => ({ window, ms: model.windowStats[String(id)]?.mspt_max ?? 0 }))
        .filter(({ ms }) => ms > 0);
    return { peaks: known.filter(({ ms }, i) => ms !== known[i - 1]?.ms), minutes: known.length };
}

/** How the slowest ticks are spread over the recording, or null when none was long or it is too short to say. */
export function spikePattern(model: Model, idealMs: number): SpikePattern | null {
    const { peaks, minutes } = minutePeaks(model);
    const long = peaks.map(({ ms }) => ms).filter((ms) => ms >= idealMs * LONG).sort((a, b) => b - a);
    if (minutes < MIN_MINUTES || !long.length) {
        return null;
    }
    const worstMs = long[0]!;
    const next = peaks.map(({ ms }) => ms).sort((a, b) => b - a)[1] ?? 0;
    const alone = worstMs >= idealMs * FREEZE && worstMs >= next * STANDS_OUT;
    return {
        kind: long.length >= minutes * REPEATING ? 'repeating' : alone ? 'once' : 'sometimes',
        minutes,
        slowMinutes: long.length,
        overMs: idealMs * LONG,
        usualMs: long[long.length >> 1]!,
        worstMs,
    };
}

const WAITS: ReadonlySet<Problem['kind']> = new Set<Problem['kind']>(['lock', 'chunk', 'future', 'database', 'network', 'file', 'other-wait']);

/**
 * The largest listed wait that is long enough to be behind ticks that are slow
 * again and again. A wait often comes in few long pieces where work is spread over
 * all ticks, so a small share of the time can still be a long stop. The samples of a
 * minute do not show whether it did.
 */
export function findSuspect(model: Model, forest: Forest, picks: Pick[], problems: Problem[], pattern: SpikePattern | null): Suspect | null {
    if (pattern?.kind !== 'repeating') {
        return null;
    }
    const slow = minutePeaks(model).peaks.filter(({ ms }) => ms >= pattern.overMs);
    for (const problem of [...problems].sort((a, b) => b.cost.percent - a.cost.percent)) {
        const pick = picks.find(({ key }) => key === problem.id);
        // what runs between ticks is not part of any tick's length
        if (!pick || !WAITS.has(problem.kind) || (problem.evidence.betweenTicksPercent ?? 0) >= 50) {
            continue;
        }
        const waited = costByWindow(forest, pick.samples, model.windowCount);
        const enough = slow.filter(({ window, ms }) => waited[window]! >= ms * EXPLAINS && waited[window]! < ms * SPREAD).length;
        if (enough >= slow.length * MOST_MINUTES) {
            return {
                problem: problem.id,
                text: `Look at this first: "${problem.title}". It is only ${problem.cost.percent.toFixed(1)}% of the time, but one long wait holds up a whole tick.`
                    + ` In ${enough} of the ${slow.length} minutes with a long tick, all of its waits together were long enough to explain that tick. The report does not show whether they came at once, so it is a suspect, not a proven cause.`,
            };
        }
    }
    return null;
}
