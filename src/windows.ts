import type { SelfSeries } from './blame.ts';
import { isWaiting, type TimeSplit } from './idle.ts';
import { detectTickThreads } from './threads.ts';
import type { Model, SamplerMetadata, WindowStatistics } from './types.ts';

/**
 * Window-level analysis.
 *
 * A window id is a 60_000ms slot (ProfilingWindowUtils), so one window is one
 * minute and spark keeps 60 of them, the trailing hour. Every node's times[] is
 * indexed positionally against model.windows, so a per-minute slice of the
 * profile is just an array index.
 *
 * Every share reported here is over ACTIVE time (total minus parked threads).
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
    /** Active (non-waiting) sampled time in this window. This is the denominator. */
    active: number;
    /** Ticks this window's samples come from. Null when that cannot be known per window. */
    tickCount: number | null;
    /**
     * Set when the included ticks are only known for the profile as a whole, so
     * time per tick exists over all windows together and for no subset of them.
     */
    wholeProfileTicks: { ticks: number; windows: number } | null;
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
    return {
        kind: 'ticks-over',
        thresholdMs: (aggregator.tick_length_threshold ?? 0) / 1000,
        includedTicks: aggregator.number_of_included_ticks ?? 0,
    };
}

/**
 * Whether more than one thread ticks, as on Folia. Time summed over several tick
 * threads divided by one tick counter is not the duration of any tick.
 */
function hasSeveralTickThreads(model: Model): boolean {
    const threads = model.threads.map((thread) => ({
        name: thread.name,
        children: thread.nodes.map((node) => ({ class_name: node.className, method_name: node.methodName })),
    }));
    let count = 0;
    for (const name of detectTickThreads(threads).names) {
        // spark merges a pool into one entry labelled with its size
        count += Number(/\(x(\d+)\)$/.exec(name)?.[1] ?? 1);
    }
    return count > 1;
}

export function windowInfos(model: Model, split: TimeSplit): WindowInfo[] {
    const mode = aggregationMode(model.metadata);
    const usable = !hasSeveralTickThreads(model);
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
        };
    });
}

export interface Split {
    bad: WindowInfo[];
    baseline: WindowInfo[];
    metric: 'mspt_max' | 'tps' | 'sampled-time';
}

/**
 * Split windows into the ones that hurt and the ones that didn't. Prefers
 * mspt_max (a spike is what players feel), falls back to tps, then to active
 * sampled time so it never silently reports nothing.
 */
export function splitWindows(model: Model, time: TimeSplit, opts: { badCount?: number } = {}): Split {
    const infos = windowInfos(model, time).filter((w) => w.active > 0);
    if (infos.length < 2) return { bad: infos, baseline: [], metric: 'sampled-time' };

    const hasMspt = infos.some((w) => (w.stats?.mspt_max ?? 0) > 0);
    const hasTps = infos.some((w) => (w.stats?.tps ?? 0) > 0);
    const metric: Split['metric'] = hasMspt ? 'mspt_max' : hasTps ? 'tps' : 'sampled-time';

    const score = (w: WindowInfo): number => {
        if (metric === 'mspt_max') return w.stats?.mspt_max ?? 0;
        if (metric === 'tps') return -(w.stats?.tps ?? 20); // lower tps = worse
        return w.active;
    };

    const ranked = [...infos].sort((a, b) => score(b) - score(a));
    const badCount = opts.badCount ?? Math.max(1, Math.min(5, Math.floor(infos.length / 6)));
    const bad = ranked.slice(0, badCount);
    const badIdx = new Set(bad.map((w) => w.index));

    return { bad, baseline: infos.filter((w) => !badIdx.has(w.index)), metric };
}

const share = (value: number, total: number) => (total > 0 ? value / total : 0);

export interface FrameDelta {
    key: string;
    className: string;
    methodName: string;
    lines: number[];
    /** Mean share of ACTIVE time during the bad windows, 0..1. */
    badShare: number;
    baselineShare: number;
    /** badShare - baselineShare. Positive means it grew when things got worse. */
    deltaShare: number;
    /** Self time per tick during the bad windows, in ms. Null without tick counts. */
    badMsPerTick: number | null;
    baselineMsPerTick: number | null;
    badSelf: number;
    selfTotal: number;
    threads: string[];
}

function meanShare(frame: SelfSeries, windows: WindowInfo[]): number {
    if (!windows.length) return 0;
    let sum = 0;
    for (const w of windows) sum += share(frame.selfByWindow[w.index] ?? 0, w.active);
    return sum / windows.length;
}

function meanMsPerTick(frame: SelfSeries, windows: WindowInfo[]): number | null {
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

/** Parked frames are not hotspots. There is nothing to optimise about sleeping. */
const isCandidate = (className: string, methodName: string) => !isWaiting(className, methodName);

function toDelta(frame: SelfSeries, split: Split): FrameDelta {
    let badSelf = 0;
    for (const w of split.bad) badSelf += frame.selfByWindow[w.index] ?? 0;

    const badShare = meanShare(frame, split.bad);
    const baselineShare = meanShare(frame, split.baseline);

    return {
        key: frame.key,
        className: frame.className,
        methodName: frame.methodName,
        lines: [...frame.lines].sort((a, b) => a - b),
        badShare,
        baselineShare,
        deltaShare: badShare - baselineShare,
        badMsPerTick: meanMsPerTick(frame, split.bad),
        baselineMsPerTick: meanMsPerTick(frame, split.baseline),
        badSelf,
        selfTotal: frame.selfTotal,
        threads: [...frame.threads],
    };
}

/**
 * Compare each frame's share of active time in the bad windows against the
 * baseline. This is the question a flame graph can't answer: not "what is
 * expensive" but "what got worse exactly when the server did".
 */
export function diffWindows(
    frames: Iterable<SelfSeries>,
    split: Split,
    opts: { minShare?: number } = {},
): FrameDelta[] {
    const minShare = opts.minShare ?? 0.002;
    const out: FrameDelta[] = [];

    for (const frame of frames) {
        if (!isCandidate(frame.className, frame.methodName)) continue;
        const d = toDelta(frame, split);
        if (d.badShare < minShare && d.baselineShare < minShare) continue;
        out.push(d);
    }

    return out.sort((a, b) => b.deltaShare - a.deltaShare);
}

/** Frames ranked by flat self time across the whole profile. */
export function hottest(frames: Iterable<SelfSeries>, all: WindowInfo[], limit = 40): FrameDelta[] {
    const whole: Split = { bad: all, baseline: [], metric: 'sampled-time' };

    return [...frames]
        .filter((f) => isCandidate(f.className, f.methodName))
        .sort((a, b) => b.selfTotal - a.selfTotal)
        .slice(0, limit)
        .map((f) => ({ ...toDelta(f, whole), baselineShare: 0, deltaShare: 0, baselineMsPerTick: null }));
}
