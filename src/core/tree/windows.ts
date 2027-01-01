import type { SelfSeries } from './blame.ts';
import type { TimeSplit } from '../classify/idle.ts';
import { parseThreadLabel, threadRole } from '../classify/threads.ts';
import type { Model, SamplerMetadata, WindowStatistics } from '../format/types.ts';

/**
 * Window-level analysis.
 *
 * A window id is a 60_000ms slot (ProfilingWindowUtils), so one window is one
 * minute and spark keeps 60 of them, the trailing hour. Every node's times[] is
 * indexed positionally against model.windows, so a per-minute slice of the
 * profile is just an array index.
 *
 * Every share reported here is over ACTIVE time (total minus idle threads).
 * See idle.ts: on a real async wall-clock profile the raw total is ~99.8% idle
 * threads, and dividing by it rounds all real work to 0.0%.
 */

export const WINDOW_MS = 60_000;

export interface WindowInfo {
    /** Index into model.windows and into every times[] array. */
    index: number;
    id: number;
    start: Date;
    stats: WindowStatistics | null;
    /** Active (non-idle) sampled time in this window. This is the denominator. */
    active: number;
    /** Ticks this window's samples come from. Null when that cannot be known per window. */
    tickCount: number | null;
    /**
     * Set when the included ticks are only known for the profile as a whole, so
     * time per tick exists over all windows together and for no subset of them.
     */
    wholeProfileTicks: { ticks: number; windows: number } | null;
    /** Names of the threads that tick. Time on any other thread is no part of a tick. */
    tickThreads: ReadonlySet<string>;
}

/**
 * Whether a profile kept every sample or only those from slow ticks. The report
 * has to say which, because every share in the second kind describes slow ticks
 * and not the server's normal running.
 */
export type AggregationMode =
    | { kind: 'all' }
    | { kind: 'ticks-over'; thresholdMs: number; includedTicks: number };

/** The profile's aggregation mode and threshold. */
export function aggregationMode(metadata: SamplerMetadata): AggregationMode {
    const aggregator = metadata.data_aggregator;
    if (aggregator?.type !== 'TICKED') {
        return { kind: 'all' };
    }
    const thresholdMs = (aggregator.tick_length_threshold ?? 0) / 1000;
    const includedTicks = aggregator.number_of_included_ticks ?? 0;
    return keptEveryTick(metadata, thresholdMs, includedTicks) ? { kind: 'all' } : { kind: 'ticks-over', thresholdMs, includedTicks };
}

/**
 * Whether a recording that was meant to keep only slow ticks kept them all, as spark's
 * Java sampler has been seen to do. When a normal tick is faster than the threshold, no
 * more than about half of the ticks can be over it.
 */
function keptEveryTick({ start_time: start, end_time: end, platform_statistics: statistics }: SamplerMetadata, thresholdMs: number, includedTicks: number): boolean {
    const medianMs = statistics?.mspt?.last5m?.median ?? statistics?.mspt?.last1m?.median;
    const tps = statistics?.tps?.last5m ?? statistics?.tps?.last1m;
    return Boolean(start && end && tps && medianMs) && medianMs! < thresholdMs && includedTicks > (0.9 * tps! * (end! - start!)) / 1000;
}


export function windowInfos(model: Model, split: TimeSplit): WindowInfo[] {
    const mode = aggregationMode(model.metadata);
    const ticking = model.threads.filter((thread) => threadRole(thread) === 'tick');
    // Time summed over several tick threads, as on Folia, divided by one tick counter
    // is not the duration of any tick. spark merges a pool into one entry labelled
    // with its size.
    const usable = ticking.reduce((count, thread) => count + parseThreadLabel(thread.name).count, 0) <= 1;
    const tickThreads = new Set(ticking.map((thread) => thread.name));
    // The two engines count differently when only slow ticks are kept. The Java
    // one counts a window's ticks as it keeps them. The async one counts every
    // tick per window and reports the kept ones only as one total.
    const windowCountsIncluded = mode.kind === 'all' || model.metadata.sampler_engine === 'JAVA';
    const wholeProfileTicks =
        usable && mode.kind === 'ticks-over' && model.metadata.sampler_engine === 'ASYNC' && mode.includedTicks > 0
            ? { ticks: mode.includedTicks, windows: model.windows.length }
            : null;

    return model.windows.map((id, index) => {
        const stats = model.windowStats[String(id)] ?? null;
        return {
            index,
            id,
            // a window id is offset by a random amount per server, so prefer the recorded start
            start: new Date(stats?.start_time || id * WINDOW_MS),
            stats,
            active: split.activeByWindow[index] ?? 0,
            tickCount: usable && windowCountsIncluded ? stats?.ticks || null : null,
            wholeProfileTicks,
            tickThreads,
        };
    });
}

/**
 * How long the samples cover, in ms. A background profiler keeps only the last
 * hour of windows while its start time stays where it began, so the windows'
 * own durations come first. Every window with statistics counts: a slow-ticks
 * profile lists only the windows that held one. Null when neither is recorded.
 */
export function profileDurationMs(model: Pick<Model, 'windows' | 'windowStats' | 'metadata'>): number | null {
    const complete = model.windows.length > 0 && model.windows.every((id) => (model.windowStats[String(id)]?.duration ?? 0) > 0);
    if (complete) {
        return Object.values(model.windowStats).reduce((total, stats) => total + (stats.duration ?? 0), 0);
    }

    const { start_time: start, end_time: end } = model.metadata;
    if (!start || !end || end <= start) {
        return null;
    }
    return model.windows.length ? Math.min(end - start, model.windows.length * WINDOW_MS) : end - start;
}

/**
 * When the first minute that is still in the report began. A background profiler keeps
 * the last hour and says when it was started, which can be days earlier.
 */
export function recordedFrom(model: Pick<Model, 'windows' | 'windowStats' | 'metadata'>): number | undefined {
    const starts = Object.values(model.windowStats).flatMap(({ start_time: start }) => start || []);
    const { start_time: start, end_time: end } = model.metadata;
    if (starts.length) {
        return starts.reduce((first, each) => Math.min(first, each));
    }
    const durationMs = profileDurationMs(model);
    return start && end && durationMs !== null ? Math.max(start, end - durationMs) : start;
}

/** The ticks of the minutes that are still in the report, for the same reason. */
export function recordedTicks({ windowStats, metadata }: Pick<Model, 'windowStats' | 'metadata'>): number | undefined {
    return Object.values(windowStats).reduce((sum, { ticks = 0 }) => sum + ticks, 0) || metadata.number_of_ticks;
}

/** The windows where the server did worst, and what they were judged by. */
export interface Split {
    bad: WindowInfo[];
    /** Null when no window has tick statistics, so none can be called worse. */
    metric: 'mspt_max' | 'tps' | null;
}

/**
 * Picks the windows that hurt. Prefers mspt_max (a spike is what players feel)
 * and falls back to tps. A window with no value for the metric is missing its
 * statistics, not running at 0 TPS, so it is never picked.
 */
export function splitWindows(model: Model, time: TimeSplit, opts: { badCount?: number } = {}): Split {
    const infos = windowInfos(model, time).filter((w) => w.active > 0);

    const hasMspt = infos.some((w) => (w.stats?.mspt_max ?? 0) > 0);
    const hasTps = infos.some((w) => (w.stats?.tps ?? 0) > 0);
    const metric: Split['metric'] = hasMspt ? 'mspt_max' : hasTps ? 'tps' : null;
    if (metric === null) {
        return { bad: [], metric };
    }

    const known = infos.filter((w) => (w.stats?.[metric] ?? 0) > 0);
    // one window has nothing to be worse than
    if (known.length < 2) {
        return { bad: [], metric };
    }

    // lower tps is worse, higher mspt is worse
    const direction = metric === 'tps' ? -1 : 1;
    const ranked = [...known].sort((a, b) => direction * ((b.stats?.[metric] ?? 0) - (a.stats?.[metric] ?? 0)));
    const badCount = opts.badCount ?? Math.max(1, Math.min(5, Math.floor(known.length / 6)));

    return { bad: ranked.slice(0, badCount), metric };
}

const share = (value: number, total: number) => (total > 0 ? value / total : 0);

/** One frame's time over a set of windows. */
export interface FrameRow {
    key: string;
    className: string;
    methodName: string;
    lines: number[];
    /** Share of the ACTIVE time of the windows, 0..1. */
    share: number;
    /** Self time per tick over the windows, in ms. Null without tick counts, or with time on a thread that does not tick. */
    msPerTick: number | null;
    selfTotal: number;
    threads: string[];
}

/** Time over time, so that a quiet minute counts for as little as it held. */
function shareOf(frame: SelfSeries, windows: WindowInfo[]): number {
    let self = 0;
    let active = 0;
    for (const window of windows) {
        self += frame.selfByWindow[window.index] ?? 0;
        active += window.active;
    }
    return share(self, active);
}

function meanMsPerTick(frame: SelfSeries, windows: WindowInfo[]): number | null {
    // what another thread spends is not spent out of any tick
    if ([...frame.threads].some((name) => !windows[0]?.tickThreads.has(name))) {
        return null;
    }
    const whole = windows[0]?.wholeProfileTicks;
    if (whole) {
        if (windows.length !== whole.windows) {
            return null;
        }
        let self = 0;
        for (const window of windows) {
            self += frame.selfByWindow[window.index] ?? 0;
        }
        return self / whole.ticks;
    }

    const usable = windows.filter((w) => w.tickCount !== null);
    if (!usable.length) return null;
    let sum = 0;
    for (const w of usable) sum += (frame.selfByWindow[w.index] ?? 0) / (w.tickCount as number);
    return sum / usable.length;
}

/** Frames ranked by flat self time across the whole profile. */
export function hottest(frames: Iterable<SelfSeries>, all: WindowInfo[], limit = 40): FrameRow[] {
    return [...frames]
        .sort((a, b) => b.selfTotal - a.selfTotal)
        .slice(0, limit)
        .map((frame) => ({
            key: frame.key,
            className: frame.className,
            methodName: frame.methodName,
            lines: [...frame.lines].sort((a, b) => a - b),
            share: shareOf(frame, all),
            msPerTick: meanMsPerTick(frame, all),
            selfTotal: frame.selfTotal,
            threads: [...frame.threads],
        }));
}

/**
 * Whether the minutes say how many players were on. Minutes that all say 0 beside
 * players at the end come from a version of spark that did not count them.
 */
export function minutesCountPlayers({ metadata, windowStats }: Model): boolean {
    const counts = Object.values(windowStats).flatMap(({ players }) => players ?? []);
    return counts.some((count) => count > 0) || (counts.length > 0 && !metadata.platform_statistics?.player_count);
}

/** Players on average over the minutes, or at the end where the minutes do not say. */
export function averagePlayers(model: Model): number | null {
    const counts = Object.values(model.windowStats).flatMap(({ players }) => players ?? []);
    return minutesCountPlayers(model)
        ? counts.reduce((sum, count) => sum + count, 0) / counts.length : model.metadata.platform_statistics?.player_count ?? null;
}

/** What a server counts every minute, on average over them. Null when none says. */
export function averageOf({ windowStats }: Model, count: 'entities' | 'chunks'): number | null {
    const counts = Object.values(windowStats).flatMap((stats) => stats[count] ?? []);
    return counts.some((each) => each > 0) ? counts.reduce((sum, each) => sum + each, 0) / counts.length : null;
}
