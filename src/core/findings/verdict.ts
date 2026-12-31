/**
 * Is there a problem at all? Answered from the tick rate and tick times the
 * server measured itself, never from the call tree: a profile always has a
 * largest cost, on a healthy server too.
 *
 * @author Braydon (Rainnny)
 */
import type { Environment } from '../runtime/environment.ts';
import { isGameClient } from '../classify/threads.ts';
import type { Model } from '../format/types.ts';
import { aggregationMode } from '../tree/windows.ts';
import { profilerCommand } from './capture.ts';
import { highest } from './extremes.ts';
import { standardError } from './inspect.ts';
import type { ProxyLoad } from './proxy/load.ts';
import { judgeProxy } from './proxy/verdict.ts';
import { spikePattern } from './spikes.ts';
import type { SpikePattern, Verdict, VerdictNumbers } from './types.ts';

const DEFAULT_TPS = 20;
/** Below this part of the target rate, players notice. */
const LOW_TPS = 0.9;
/** Ticks up to the ideal length are free, and a tick this many times longer is a visible freeze. */
const FREEZE = 5;
/** This much of the ideal used in normal ticks leaves little room. */
const TIGHT = 0.8;
/** Part of the recorded minutes with a freeze that makes it a pattern. */
const FREEZE_WINDOWS = 0.2;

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

/**
 * Judges the server. `severalTickThreads` changes what an average over all of them
 * can say, and `load` is what the threads of a proxy did.
 */
export function judge(model: Model, environment: Environment | null, severalTickThreads: boolean, load: ProxyLoad | null = null): Verdict {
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

    const reasons: string[] = [];
    if (lowestTps !== null) {
        const recent = tps1m !== null && tps5m !== null && Math.abs(tps1m - tps5m) >= 0.5 ? ` over 5 minutes, ${tps1m.toFixed(1)} in the last one` : '';
        reasons.push(`${(tps5m ?? lowestTps).toFixed(1)} ticks per second${recent}, target ${targetTps}`);
    }
    if (medianMs !== null) {
        const rest = [p95Ms !== null ? `1 in 20 takes over ${ms(p95Ms)}` : null, maxMs !== null ? `the slowest took ${ms(maxMs)}` : null].filter((part) => part !== null);
        reasons.push(`a normal tick takes ${ms(medianMs)}${rest.length ? `, ${rest.join(', ')}` : ''} (limit ${ms(idealMs)})`);
    }
    if (severalTickThreads) {
        reasons.push('several threads tick at once here, so these figures mix all regions and one bad region can hide in them');
    }

    const slowRate = lowestTps !== null && lowestTps < targetTps * LOW_TPS;
    const slowNormally = medianMs !== null && medianMs > idealMs;
    const windowPeaks = Object.values(model.windowStats).map((window) => window.mspt_max ?? 0).filter((value) => value > 0);
    const freezes = windowPeaks.filter((value) => value >= idealMs * FREEZE).length;
    const slowOften = p95Ms !== null && p95Ms > idealMs;
    const freeze = (maxMs !== null && maxMs >= idealMs * FREEZE) || (windowPeaks.length > 0 && freezes / windowPeaks.length >= FREEZE_WINDOWS);

    // regions cannot lend each other time, so a low rate means some of them are full
    const steadyLoss = slowRate && (severalTickThreads ? (tps5m ?? lowestTps!) < targetTps * LOW_TPS : medianMs === null);
    if (slowNormally || steadyLoss) {
        return verdict('overloaded', severalTickThreads && !slowNormally
            ? 'Overloaded: some regions take too long and fall behind.'
            : `Overloaded: ${host} cannot finish its ticks in time.`, reasons);
    }
    const pattern = spikePattern(model, idealMs);
    if (slowRate || slowOften || freeze) {
        const most = `most ticks${client ? ` of ${host}` : ''} are fine`;
        // a low rate or many slow ticks are more than the one freeze
        const once = pattern?.kind === 'once' && !slowOften && (tps5m ?? targetTps) >= targetTps * LOW_TPS;
        const shown = pattern?.kind === 'once' && !once ? { ...pattern, kind: 'sometimes' as const } : pattern;
        const headline = once ? `One freeze of ${ms(shown!.worstMs)} in ${shown!.minutes} minutes. Apart from it, ${most}.`
            : shown?.kind === 'repeating' ? `Lag spikes that keep coming: ${most}, but in ${shown.slowMinutes} of ${shown.minutes} minutes one takes far too long.`
                : `Lag spikes: ${most}, but some take far too long.`;
        return verdict('spikes', headline, [...reasons, ...howOften(shown)], shown, spikeCapture(model, numbers, severalTickThreads, once));
    }

    if (worstWindowMs !== null && pattern && (worstWindowMs >= idealMs * FREEZE || pattern.kind === 'repeating')) {
        reasons.push(...howOften(pattern).map((reason) => (pattern.kind === 'repeating' ? reason : `${reason}, too rare to call it a problem`)));
    } else if (worstWindowMs !== null && maxMs !== null && worstWindowMs >= idealMs * FREEZE) {
        reasons.push(`one tick in the recording took ${ms(worstWindowMs)}`);
    }
    const tight = (medianMs !== null && medianMs >= idealMs * TIGHT) || (p95Ms !== null && p95Ms >= idealMs * TIGHT);
    return verdict('healthy', tight
        ? `No problem found: ${host} keeps up, but with little room left.`
        : `No problem found: ${host} keeps up.`, reasons, pattern);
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
function spikeCapture(model: Model, numbers: TickNumbers, severalTickThreads: boolean, once: boolean): Verdict['capture'] {
    if (aggregationMode(model.metadata).kind === 'ticks-over') {
        return null;
    }
    // well above a normal tick, and below the slow ones
    const threshold = Math.max(numbers.idealMs * 2, Math.ceil((numbers.p95Ms ?? 0) / 50) * 50);
    const hasTicks = Object.values(model.windowStats).some((window) => (window.ticks ?? 0) > 0);
    return {
        why: (once
            ? 'This recording covers normal ticks, so what caused the freeze may not be in the list. Leave this running until it comes back:'
            : 'This recording averages fast and slow ticks, so what causes the spikes may not be on top. Record only the slow ticks:')
            + (hasTicks || !severalTickThreads ? '' : ' (this server reports no tick count, so spark may refuse; then record while it lags)'),
        command: profilerCommand(model.metadata, once ? 7200 : 900, [`--only-ticks-over ${Math.round(threshold)}`]),
    };
}
