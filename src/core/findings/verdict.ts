/**
 * Is there a problem at all? Answered from the tick rate and tick times the
 * server measured itself, never from the call tree: a profile always has a
 * largest cost, on a healthy server too.
 *
 * @author Braydon (Rainnny)
 */
import type { Environment, TickTimes } from '../runtime/environment.ts';
import { isGameClient } from '../classify/threads.ts';
import type { Model } from '../format/types.ts';
import { aggregationMode } from '../tree/windows.ts';
import { LOW_TPS, minutesBehind, slowTicksExplain, type MinutesBehind } from './behind.ts';
import { profilerCommand } from './capture.ts';
import { highest } from './extremes.ts';
import { standardError } from './inspect.ts';
import type { ProxyLoad } from './proxy/load.ts';
import { judgeProxy } from './proxy/verdict.ts';
import { spikePattern } from './spikes.ts';
import type { SpikePattern, Verdict, VerdictNumbers } from './types.ts';

const DEFAULT_TPS = 20;
/** Ticks up to the ideal length are free, and a tick this many times longer is a visible freeze. */
const FREEZE = 5;
/** This much of the ideal used in normal ticks leaves little room. */
const TIGHT = 0.8;
/** Part of the recorded minutes with a freeze that makes it a pattern. */
const FREEZE_WINDOWS = 0.2;
/** With fewer minutes, the averages over five minutes cover the whole recording. */
const MIN_MINUTES = 5;
/** Part of the recorded minutes the server must be behind in for that to be the verdict. */
const BEHIND_MINUTES = 0.2;
/** Long ticks are normal while a server starts and its first chunks load. A recording that ends later than this holds normal minutes too. */
const STARTING_MS = 10 * 60_000;
/** Work between ticks is worth a word from this part of all work. */
export const MUCH_BETWEEN = 0.25;

const known = (value: number | null | undefined): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
const ms = (value: number): string => `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ms`;

function median(values: number[]): number | null {
    return values.length ? [...values].sort((a, b) => a - b)[values.length >> 1]! : null;
}

/** A server that ticks has these two, by default those of Minecraft. */
type TickNumbers = VerdictNumbers & { targetTps: number; idealMs: number };

function readNumbers(model: Model, environment: Environment | null): TickNumbers {
    const windows = Object.values(model.windowStats);
    const windowValues = (pick: (window: (typeof windows)[number]) => number | undefined): number[] =>
        windows.map((window) => known(pick(window))).filter((value) => value !== null);
    const targetTps = known(environment?.tps?.target) ?? DEFAULT_TPS;
    const mspt = environment?.mspt ?? null;
    const slowest = windowValues((window) => window.mspt_max);
    const medians = windowValues((window) => window.mspt_median);
    return {
        tps1m: known(environment?.tps?.last1m),
        tps5m: known(environment?.tps?.last5m) ?? median(windowValues((window) => window.tps)),
        targetTps,
        medianMs: known(mspt?.median) ?? median(medians),
        p95Ms: known(mspt?.p95),
        maxMs: known(mspt?.max) ?? (slowest.length ? highest(slowest) : null),
        idealMs: known(mspt?.ideal) ?? 1000 / targetTps,
        worstWindowMs: slowest.length ? highest(slowest) : null,
        medianDeviationMs: standardError(medians),
    };
}

/** Work that ran between ticks, which no tick time includes. */
export interface BetweenTicks {
    /** Part of the recorded work. */
    ofWork: number;
    /** Part of the time the recording took. */
    ofTime: number;
}

/** The tick rate that is low, with the tick times of the same period. Null when none is low or there are no such times. */
function lowPeriod(model: Model, { tps1m, tps5m, targetTps }: TickNumbers): { tps: number; times: TickTimes } | null {
    const { last1m, last5m } = model.metadata.platform_statistics?.mspt ?? {};
    const low = (tps: number | null): tps is number => tps !== null && tps < targetTps * LOW_TPS;
    const [tps, times] = low(tps5m) && last5m ? [tps5m, last5m] : low(tps1m) && last1m ? [tps1m, last1m] : [null, null];
    return tps !== null && times && known(times.max) !== null
        ? { tps, times: { mean: times.mean ?? 0, median: times.median ?? 0, p95: times.percentile95 ?? 0, max: times.max ?? 0 } } : null;
}

/** The tick rate and tick times, each with the period it covers: none of them speaks for a longer recording. */
function figuresText(model: Model, { tps1m, tps5m, targetTps, medianMs, p95Ms, maxMs, idealMs }: TickNumbers): string[] {
    const { tps, mspt } = model.metadata.platform_statistics ?? {};
    const reasons: string[] = [];
    const rate = tps5m ?? tps1m;
    if (rate !== null) {
        const period = known(tps?.last5m) !== null ? ' in the last 5 minutes' : tps5m === null ? ' in the last minute' : ' in a normal minute';
        const recent = tps1m !== null && tps5m !== null && Math.abs(tps1m - tps5m) >= 0.5 ? `, ${tps1m.toFixed(1)} in the last one` : '';
        reasons.push(`${rate.toFixed(1)} ticks per second${period}${recent}, target ${targetTps}`);
    }
    if (medianMs !== null) {
        const period = known(mspt?.last5m?.median) !== null ? ', in the last 5 minutes' : known(mspt?.last1m?.median) !== null ? ', in the last minute' : '';
        const rest = [p95Ms !== null ? `1 in 20 takes over ${ms(p95Ms)}` : null, maxMs !== null ? `the slowest took ${ms(maxMs)}` : null].filter((part) => part !== null);
        reasons.push(`a normal tick takes ${ms(medianMs)}${rest.length ? `, ${rest.join(', ')}` : ''}${period} (limit ${ms(idealMs)})`);
    }
    return reasons;
}

/** What is known of a tick rate that slow ticks do not explain. */
function unexplained(between: BetweenTicks | null, missing: number | null, onlySlowTicks: boolean): string {
    const unproven = 'the report does not prove what held the server up: a busy processor, stops of the whole process and work outside of ticks all look like this';
    if (onlySlowTicks) {
        return `${unproven}. Work between ticks is missing, because only slow ticks were recorded`;
    }
    if (!between || between.ofWork < MUCH_BETWEEN) {
        return unproven;
    }
    const share = `${(between.ofWork * 100).toFixed(0)}% of the recorded work ran between ticks, which no tick time includes`;
    return missing !== null && between.ofTime >= missing / 2
        ? `${share}. That is enough to hold the server up, so look at the rows that run between ticks first`
        : `${share}. That alone is too little to explain the low tick rate, and ${unproven}`;
}

const spanOf = (minutes: number): string => (minutes === 1 ? 'the last minute' : `the last ${minutes} minutes`);

/** The verdict on a server that was behind for much of the recording and whose latest figures are good. */
function earlier(host: string, { minutes, behind, slowTicks, fineAtEnd }: MinutesBehind): { headline: string; reasons: string[] } {
    const slow = slowTicks >= behind / 2;
    const when = fineAtEnd >= MIN_MINUTES ? 'earlier' : 'at times';
    const now = fineAtEnd > 0 ? `In ${spanOf(fineAtEnd)} it kept up.` : 'On average over the last 5 minutes it kept up.';
    return {
        headline: `Overloaded ${when}: ${host} ${slow ? 'could not finish its ticks in time' : 'fell behind'} in ${behind} of ${minutes} minutes. ${now}`,
        reasons: slow ? [] : ['a normal tick was short enough in most of those minutes, and the report does not prove whether single long ticks or something outside of ticks held the server up'],
    };
}

/**
 * Judges the server. `severalTickThreads` changes what an average over all of them
 * can say, `load` is what the threads of a proxy did, and `between` is null when the
 * recording does not show it.
 */
export function judge(model: Model, environment: Environment | null, severalTickThreads: boolean, load: ProxyLoad | null = null, between: BetweenTicks | null = null): Verdict {
    if (model.metadata.platform_metadata?.type === 'PROXY') {
        return judgeProxy(model, environment, load);
    }
    const client = isGameClient(model);
    const host = client ? "the game's built-in server" : 'the server';
    const numbers = readNumbers(model, environment);
    const { tps1m, tps5m, targetTps, medianMs, p95Ms, maxMs, idealMs, worstWindowMs } = numbers;
    const verdict = (level: Verdict['level'], headline: string, reasons: string[], pattern: SpikePattern | null = null, capture: Verdict['capture'] = null): Verdict => ({
        level,
        headline: client ? `${headline} This report is from a game client, and its frame rate cannot be judged from it.` : headline,
        reasons: client && reasons.length ? [...reasons, "these figures are those of the game's built-in server, not frames per second"] : reasons,
        numbers,
        pattern,
        capture,
        proxy: null,
    });

    const lowestTps = tps1m !== null && tps5m !== null ? Math.min(tps1m, tps5m) : tps1m ?? tps5m;
    if (lowestTps === null && medianMs === null) {
        return verdict('unknown', 'The report has no tick rate or tick times, so it cannot say whether ticks are on time.', []);
    }

    const reasons = figuresText(model, numbers);
    if (severalTickThreads) {
        reasons.push('several threads tick at once here, so these figures mix all regions and one bad region can hide in them');
    }

    const slowRate = lowestTps !== null && lowestTps < targetTps * LOW_TPS;
    const slowNormally = medianMs !== null && medianMs > idealMs;
    const windowPeaks = Object.values(model.windowStats).map((window) => window.mspt_max ?? 0).filter((value) => value > 0);
    const freezes = windowPeaks.filter((value) => value >= idealMs * FREEZE).length;
    const slowOften = p95Ms !== null && p95Ms > idealMs;
    const freeze = (maxMs !== null && maxMs >= idealMs * FREEZE) || (windowPeaks.length > 0 && freezes / windowPeaks.length >= FREEZE_WINDOWS);
    const history = minutesBehind(model, targetTps, idealMs);
    const often = history.minutes >= MIN_MINUTES && history.behind >= history.minutes * BEHIND_MINUTES;
    const inMinutes = `${history.behind} of ${history.minutes} minutes`;
    const counted = history.minutes >= MIN_MINUTES && history.behind > 0 ? [`it fell behind in ${inMinutes}`] : [];

    // regions cannot lend each other time, so a low rate means some of them are full
    const steadyLoss = slowRate && (severalTickThreads ? (tps5m ?? lowestTps!) < targetTps * LOW_TPS : medianMs === null);
    if (slowNormally || steadyLoss) {
        return verdict('overloaded', severalTickThreads && !slowNormally
            ? 'Overloaded: some regions take too long and fall behind.'
            : counted.length && history.behind <= history.minutes / 2
                ? `Overloaded at the end: ${host} cannot finish its ticks in time. It fell behind in ${inMinutes}.`
                : `Overloaded: ${host} cannot finish its ticks in time.`, [...reasons, ...counted]);
    }
    const uptimeMs = environment?.uptimeMs ?? null;
    const started = (normal: string): string[] => (uptimeMs !== null && uptimeMs < STARTING_MS
        ? [`the server had only just started, and ${normal} normal then. Record again once it has run for 10 minutes`] : []);
    const pattern = spikePattern(model, idealMs);
    const low = slowRate && !severalTickThreads ? lowPeriod(model, numbers) : null;
    if (low && !slowTicksExplain(low.tps, targetTps, idealMs, low.times)) {
        const onlySlowTicks = aggregationMode(model.metadata).kind === 'ticks-over';
        return verdict('overloaded', `Too few ticks: ${host} falls behind, but slow ticks are not the reason.`,
            [...reasons, ...counted, unexplained(between, 1 - low.tps / targetTps, onlySlowTicks), ...howOften(pattern), ...started('falling behind is')], pattern,
            onlySlowTicks ? { why: 'Record everything, not only the slow ticks:', command: profilerCommand(model.metadata, 600, ['--thread *']) } : null);
    }
    // long ticks that account for the lost time are spikes, whatever the minutes look like
    if (often && !slowRate && history.longTick < history.behind / 2) {
        const told = earlier(host, history);
        return verdict('overloaded', told.headline, [...reasons, ...told.reasons, ...howOften(pattern)], pattern);
    }
    if (slowRate || slowOften || freeze || often) {
        const most = `most ticks${client ? ` of ${host}` : ''} are fine`;
        // a low rate or many slow ticks are more than the one freeze
        const once = pattern?.kind === 'once' && !slowOften && !slowRate && !often;
        const shown = pattern?.kind === 'once' && !once ? { ...pattern, kind: 'sometimes' as const } : pattern;
        // the slowest tick is one figure, and without minutes to compare nothing says that there were more
        const single = !shown && !slowOften && !slowRate && !often && maxMs !== null;
        const headline = once ? `One freeze of ${ms(shown!.worstMs)} in ${shown!.minutes} minutes. Apart from it, ${most}.`
            : single ? `At least one tick took ${ms(maxMs)}, and ${most}.`
                : shown?.kind === 'repeating' ? `Lag spikes that keep coming: ${most}, but in ${shown.slowMinutes} of ${shown.minutes} minutes one takes far too long.`
                    : `Lag spikes: ${most}, but some take far too long.`;
        return verdict('spikes', headline, [...reasons, ...counted, ...howOften(shown), ...(freeze ? started('long ticks are') : [])], shown, spikeCapture(model, numbers, severalTickThreads, once));
    }

    if (worstWindowMs !== null && pattern && (worstWindowMs >= idealMs * FREEZE || pattern.kind === 'repeating')) {
        reasons.push(...howOften(pattern).map((reason) => (pattern.kind === 'repeating' ? reason : `${reason}, too rare to call it a problem`)));
    } else if (worstWindowMs !== null && maxMs !== null && worstWindowMs >= idealMs * FREEZE) {
        reasons.push(`one tick in the recording took ${ms(worstWindowMs)}`);
    }
    const tight = (medianMs !== null && medianMs >= idealMs * TIGHT) || (p95Ms !== null && p95Ms >= idealMs * TIGHT);
    return verdict('healthy', `No problem found: ${host} keeps up${counted.length ? `, except in ${inMinutes}` : ''}${tight ? `${counted.length ? ', and' : ', but'} with little room left` : ''}.`, reasons, pattern);
}

/** Says how often a long tick comes, which tells a single event from something on a timer. */
function howOften(pattern: SpikePattern | null): string[] {
    if (!pattern) {
        return [];
    }
    const { kind, minutes, slowMinutes, overMs, usualMs, worstMs } = pattern;
    if (kind === 'once') {
        return [`the freeze of ${ms(worstMs)} happened once in ${minutes} minutes`];
    }
    const often = `a tick took over ${ms(overMs)} in ${slowMinutes} of ${minutes} minutes`;
    return [kind === 'repeating' ? `${often}, usually about ${ms(usualMs)}${worstMs >= usualMs * 2 ? ` and once ${ms(worstMs)}` : ''}` : `${often}, the longest ${ms(worstMs)}`];
}

/** A normal recording averages spikes away. Null when this one already kept only slow ticks. */
function spikeCapture(model: Model, { idealMs, p95Ms, maxMs, worstWindowMs }: TickNumbers, severalTickThreads: boolean, once: boolean): Verdict['capture'] {
    if (aggregationMode(model.metadata).kind === 'ticks-over') {
        return null;
    }
    const longest = Math.max(maxMs ?? 0, worstWindowMs ?? 0);
    // no tick was over the limit, so a recording of slow ticks would stay empty
    if (longest > 0 && longest <= idealMs) {
        return null;
    }
    // well above a normal tick, and below the slow ones
    const wanted = Math.max(idealMs * 2, Math.ceil((p95Ms ?? 0) / 50) * 50);
    const threshold = longest > 0 && wanted >= longest ? idealMs : wanted;
    const hasTicks = Object.values(model.windowStats).some((window) => (window.ticks ?? 0) > 0);
    return {
        why: (once
            ? 'This recording covers normal ticks, so what caused the freeze may not be in the list. Leave this running until it comes back:'
            : 'This recording averages fast and slow ticks, so what causes the spikes may not be on top. Record only the slow ticks:')
            + (hasTicks || !severalTickThreads ? '' : ' (this server reports no tick count, so spark may refuse; then record while it lags)'),
        command: profilerCommand(model.metadata, once ? 7200 : 900, [`--only-ticks-over ${Math.round(threshold)}`]),
    };
}
