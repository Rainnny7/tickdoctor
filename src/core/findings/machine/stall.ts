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

/** Shorter ticks can lose their samples to chance. */
const VERY_LONG_MS = 1000;
/** Part of the long tick that must be missing from the samples. */
const MISSING = 0.5;
/** When this much of a minute is missing without a tick to fit it, the samples do not cover the recording at all. */
const COVERED = 0.5;

export interface Stall {
    /** The longest tick that came with a gap. */
    tickMs: number;
    /** Time without samples in that minute, beyond what other minutes lack. */
    missingMs: number;
    windowMs: number;
    /** How many such ticks there were. */
    times: number;
}

/** The longest gap in the samples that fits a very long tick, or null. */
export function findStall(model: Model): Stall | null {
    const tick = model.threads.filter((thread) => threadRole(thread) === 'tick');
    // the Java sampler catches up after a stop, and a recording of slow ticks has gaps by design
    if (model.mode !== 'EXECUTION' || model.metadata.sampler_engine !== 'ASYNC' || aggregationMode(model.metadata).kind !== 'all'
        || tick.length !== 1 || parseThreadLabel(tick[0]!.name).count !== 1) {
        return null;
    }
    const { peaks } = minutePeaks(model);
    const statsOf = (window: number) => model.windowStats[String(model.windows[window])];
    const gapOf = (window: number): number => {
        const duration = statsOf(window)?.duration ?? 0;
        return duration > 0 ? Math.max(0, duration - (tick[0]!.totalByWindow[window] ?? 0)) : 0;
    };
    // some machines lose a few samples every minute
    const calm = model.windows.map((_id, window) => window)
        .filter((window) => (statsOf(window)?.duration ?? 0) > 0 && (statsOf(window)?.mspt_max ?? 0) < VERY_LONG_MS)
        .map(gapOf).sort((a, b) => a - b);
    const usual = calm[calm.length >> 1] ?? 0;

    const stalls = peaks.filter(({ ms }) => ms >= VERY_LONG_MS)
        .map(({ window, ms }) => ({ tickMs: ms, missingMs: gapOf(window) - usual, windowMs: statsOf(window)?.duration ?? 0 }))
        .filter(({ tickMs, missingMs, windowMs }) => missingMs >= tickMs * MISSING && missingMs <= Math.max(windowMs * COVERED, tickMs / COVERED))
        .sort((a, b) => b.tickMs - a.tickMs);
    return stalls.length ? { ...stalls[0]!, times: stalls.length } : null;
}
