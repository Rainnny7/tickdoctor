/**
 * Moments when the whole process stood still.
 *
 * spark samples a thread whether it works or waits, so its samples add up to the
 * length of the recording. When a long tick comes with a gap of its size, no code
 * was running at all, and the call tree cannot name a cause.
 *
 * @author Braydon (Rainnny)
 */
import { parseThreadLabel, threadRole } from '../../classify/threads.ts';
import type { Model } from '../../format/types.ts';
import { aggregationMode } from '../../tree/windows.ts';
import { minutePeaks } from '../spikes.ts';

/** Shorter ticks can lose their samples to chance, so more is asked of them. */
const VERY_LONG_MS = 1000;
/** Nothing is said of ticks below this. */
const LONG_MS = 250;
/** Part of the long tick that must be missing from the samples. */
const MISSING = 0.5;
const MOSTLY_MISSING = 0.8;
/** The gap of a shorter tick must be this many times those that other minutes have anyway ... */
const FAR_ABOVE = 3;
/** ... and with fewer such minutes nobody knows what is usual. */
const MIN_CALM = 5;
/** When this much of a minute is missing without a tick to fit it, the samples do not cover the recording at all. */
const COVERED = 0.5;
/** A gap this many times the tick holds other stops too. */
const LONGER = 1.5;

/** One long tick that came with a gap. */
export interface Gap {
    /** Index into model.windows. */
    window: number;
    tickMs: number;
    /** Time without samples in that minute, beyond what other minutes lack. */
    missingMs: number;
    windowMs: number;
}

/** The longest of them. */
export interface Stall extends Gap {
    /** How many such ticks there were. */
    times: number;
}

/** Every long tick that came with a gap in the samples of its size, the longest first. */
export function findGaps(model: Model): Gap[] {
    const tick = model.threads.filter((thread) => threadRole(thread) === 'tick');
    // the Java sampler catches up after a stop, and a recording of slow ticks has gaps by design
    if (model.mode !== 'EXECUTION' || model.metadata.sampler_engine !== 'ASYNC' || aggregationMode(model.metadata).kind !== 'all'
        || tick.length !== 1 || parseThreadLabel(tick[0]!.name).count !== 1) {
        return [];
    }
    const { peaks } = minutePeaks(model);
    const statsOf = (window: number) => model.windowStats[String(model.windows[window])];
    const gapOf = (window: number): number => {
        const duration = statsOf(window)?.duration ?? 0;
        return duration > 0 ? Math.max(0, duration - (tick[0]!.totalByWindow[window] ?? 0)) : 0;
    };
    // some machines lose a few samples every minute
    const gapsBelow = (longest: number): number[] => model.windows.map((_id, window) => window)
        .filter((window) => (statsOf(window)?.duration ?? 0) > 0 && (statsOf(window)?.mspt_max ?? 0) < longest)
        .map(gapOf).sort((a, b) => a - b);
    const calm = gapsBelow(VERY_LONG_MS);
    const usual = calm[calm.length >> 1] ?? 0;
    const calmer = gapsBelow(LONG_MS);
    const highUsual = calmer.length >= MIN_CALM ? calmer[Math.floor(calmer.length * 0.9)]! : Infinity;

    const fits = ({ window, tickMs, missingMs, windowMs }: Gap): boolean => (tickMs >= VERY_LONG_MS
        ? missingMs >= tickMs * MISSING && missingMs <= Math.max(windowMs * COVERED, tickMs / COVERED)
        : missingMs >= tickMs * MOSTLY_MISSING && missingMs <= tickMs / COVERED && gapOf(window) >= highUsual * FAR_ABOVE);
    return peaks.filter(({ ms }) => ms >= LONG_MS)
        .map(({ window, ms }) => ({ window, tickMs: ms, missingMs: gapOf(window) - usual, windowMs: statsOf(window)?.duration ?? 0 }))
        .filter(fits)
        .sort((a, b) => b.tickMs - a.tickMs);
}

/** The longest gap in the samples that fits a long tick, or null. */
export function findStall(model: Model): Stall | null {
    const gaps = findGaps(model);
    return gaps.length ? { ...gaps[0]!, times: gaps.length } : null;
}

/** What is known of such a moment, and what is not. */
export const gapText = (gap: Gap): string => `Nothing ran on the server thread for about ${(gap.missingMs / 1000).toFixed(1)} s${gap.missingMs > gap.tickMs * LONGER ? ' of this minute, more than this one tick' : ''}. A garbage collection or a pause of the machine fits that, and the report cannot say which. No plugin can be blamed for it.`;
