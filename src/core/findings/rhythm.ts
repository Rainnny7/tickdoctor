/**
 * Finds long ticks that come back in equal steps, as timed work does.
 *
 * Newer versions of spark keep the longest tick of about every 10 seconds for an
 * hour. Enough steps can be laid over any row of random times until one seems to
 * fit, so a rhythm is only told when chance would hardly ever make one.
 *
 * @author Braydon (Rainnny)
 */
import type { Metrics } from '../format/types.ts';
import type { Rhythm } from './types.ts';

/** A tick this many times over its limit is felt as a hitch. */
const LONG = 3;
/** spark tells the longest tick of the last minute each time, so a new one shows as a rise by at least this. */
const RISE = 1.2;
/** Two long ticks closer than this are one event, for the same reason. */
const ONE_EVENT_MS = 60_000;
/** A long tick fits when it is at most this far from its step. The times are only known to about 10 s. */
const TOLERANCE_MS = 15_000;
const SHORTEST_MS = 120_000;
/** With fewer steps, equal distances are luck. */
const MIN_STEPS = 5;
/** Part of the steps that must have a long tick, and part of the long ticks that must be on a step. */
const STEPS_FILLED = 0.8;
const EVENTS_FIT = 0.7;
/** The highest chance that random times fit as well, with every step length tried counted in. */
const CHANCE = 0.001;
/** Servers save their worlds every 6000 ticks by default. */
const AUTOSAVE_MS = 300_000;

interface LongTick {
    at: number;
    ms: number;
}

function longTicks({ start_timestamp_ms: start = 0, timestamp_deltas_ms: deltas = [], values = [] }: NonNullable<Metrics['tick_duration']>, overMs: number): LongTick[] {
    const found: LongTick[] = [];
    let at = start;
    // what the first value holds can have come before the series
    let before = Infinity;
    for (let i = 0; i < values.length; i++) {
        at += deltas[i] ?? 0;
        const ms = values[i]?.max ?? 0;
        if (ms >= overMs && ms >= before * RISE) {
            const last = found.at(-1);
            if (!last || at - last.at >= ONE_EVENT_MS) {
                found.push({ at, ms });
            } else if (ms > last.ms) {
                last.ms = ms;
            }
        }
        before = ms;
    }
    return found;
}

/** The chance of at least `hits` of `tries`, each with the chance `each`. */
function atLeast(hits: number, tries: number, each: number): number {
    let term = (1 - each) ** tries;
    let sum = 0;
    for (let i = 0; i <= tries; i++) {
        if (i >= hits) {
            sum += term;
        }
        term *= ((tries - i) / (i + 1)) * (each / (1 - each));
    }
    return sum;
}

/** The long ticks next to a step, one for each step. */
function onSteps(ticks: LongTick[], anchor: number, everyMs: number): Map<number, LongTick> {
    const fitting = new Map<number, LongTick>();
    for (const tick of ticks) {
        const step = Math.round((tick.at - anchor) / everyMs);
        if (Math.abs(tick.at - anchor - step * everyMs) <= TOLERANCE_MS && !fitting.has(step)) {
            fitting.set(step, tick);
        }
    }
    return fitting;
}

/** Null when the report has no such series, or its long ticks keep no rhythm. */
export function findRhythm(metrics: Metrics | undefined, idealMs: number): Rhythm | null {
    const series = metrics?.tick_duration;
    const ticks = series ? longTicks(series, idealMs * LONG) : [];
    if (ticks.length < MIN_STEPS) {
        return null;
    }
    const deltas = series!.timestamp_deltas_ms ?? [];
    const first = series!.start_timestamp_ms ?? 0;
    const spanMs = deltas.slice(0, series!.values!.length).reduce((sum, delta) => sum + delta, 0);
    // the chance that one of as many random times falls next to a given step
    const each = 1 - Math.exp((-ticks.length * 2 * TOLERANCE_MS) / spanMs);
    let tried = 0;
    let best: { chance: number; fitting: Map<number, LongTick> } | null = null;
    // the next length is the first that moves the last step out of reach
    for (let everyMs = SHORTEST_MS; everyMs * (MIN_STEPS - 1) <= spanMs; everyMs += (everyMs * TOLERANCE_MS) / spanMs) {
        for (const { at: anchor } of ticks) {
            tried++;
            const fitting = onSteps(ticks, anchor, everyMs);
            const steps = Math.floor((first + spanMs - anchor) / everyMs) + Math.floor((anchor - first) / everyMs) + 1;
            if (fitting.size < MIN_STEPS || fitting.size < steps * STEPS_FILLED || fitting.size < ticks.length * EVENTS_FIT) {
                continue;
            }
            // the step that the others are counted from fits by itself
            const chance = atLeast(fitting.size - 1, steps - 1, each);
            if (!best || fitting.size > best.fitting.size || (fitting.size === best.fitting.size && chance < best.chance)) {
                best = { chance, fitting };
            }
        }
    }
    if (!best || best.chance * tried > CHANCE) {
        return null;
    }
    const steps = [...best.fitting].sort(([a], [b]) => a - b);
    const [firstStep, lastStep] = [steps[0]!, steps.at(-1)!];
    const everyMs = (lastStep[1].at - firstStep[1].at) / (lastStep[0] - firstStep[0]);
    const usualMs = steps.map(([, { ms }]) => ms).sort((a, b) => a - b)[steps.length >> 1]!;
    const minutes = Number((everyMs / 60_000).toFixed(1));
    const cause = Math.abs(everyMs - AUTOSAVE_MS) <= TOLERANCE_MS
        ? 'The automatic saving of the worlds and timed work of a plugin or mod both fit that.' : 'Timed work of a plugin or mod fits that.';
    return {
        everyMs: Math.round(everyMs), times: steps.length, of: ticks.length, usualMs,
        text: `Long ticks came back about every ${minutes} minutes: ${steps.length} of ${ticks.length} in the last ${Math.round(spanMs / 60_000)} minutes fit these steps, and they usually took about ${Math.round(usualMs)} ms. ${cause} The times alone do not prove the cause.`,
    };
}
