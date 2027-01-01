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
import { aggregationMode, averagePlayers, profileDurationMs } from '../tree/windows.ts';
import { fasterMinutes, judgeMinutes, LOW_TPS, minutesBehind, slowTicksExplain, type JudgedMinute, type MinutesBehind } from './behind.ts';
import { profilerCommand } from './capture.ts';
import { highest, lowest } from './extremes.ts';
import { standardError } from './inspect.ts';
import type { ProxyLoad } from './proxy/load.ts';
import { judgeProxy } from './proxy/verdict.ts';
import { minutePeaks, spikePattern } from './spikes.ts';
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
/** A shorter recording, or one with fewer ticks, shows too little to call a server healthy. A problem it holds is still one. */
const LEAST_MS = 30_000;
const LEAST_TICKS = 300;
/** Starts the headline for a server that falls behind for another reason than slow ticks. */
export const TOO_FEW_TICKS = 'Too few ticks';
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
    const recent = known(mspt?.median);
    const deviation = standardError(medians);
    return {
        tps1m: known(environment?.tps?.last1m),
        tps5m: known(environment?.tps?.last5m) ?? median(windowValues((window) => window.tps)),
        targetTps,
        medianMs: recent ?? median(medians),
        p95Ms: known(mspt?.p95),
        maxMs: known(mspt?.max) ?? (slowest.length ? highest(slowest) : null),
        idealMs: known(mspt?.ideal) ?? 1000 / targetTps,
        worstWindowMs: slowest.length ? highest(slowest) : null,
        // the median of spark covers five minutes, so it is as uncertain as a mean of five and not of all
        medianDeviationMs: deviation !== null && recent !== null ? deviation * Math.sqrt(medians.length / Math.min(medians.length, MIN_MINUTES)) : deviation,
    };
}

/** Work that ran between ticks, which no tick time includes. */
export interface BetweenTicks {
    /** Part of the recorded work. */
    ofWork: number;
    /** Part of the time the recording took. */
    ofTime: number;
}

/** The tick rate over the last minute and the last five, without the time in which the server had no reason to tick at its target. */
interface Rates {
    tps1m: number | null;
    tps5m: number | null;
}

/** Reads those rates. Null where nothing is left of a period. */
function judgedRates(model: Model, { tps1m, tps5m, targetTps }: TickNumbers, judged: JudgedMinute[]): Rates {
    const partial = Number(judged.at(-1)?.partial ?? false);
    const since = (minutes: number): JudgedMinute[] => judged.slice(-(minutes + partial));
    // the averages are only updated by ticks, so both can lag behind a pause
    const usable = !since(MIN_MINUTES).some(({ state }) => state === 'paused' || state === 'other-rate');
    const rateOf = (measured: number | null, minutes: number): number | null => {
        if (usable) {
            return measured;
        }
        const left = since(minutes).filter(({ state, tps }) => (state === 'fine' || state === 'behind') && tps > 0);
        return left.length ? left.reduce((sum, { tps }) => sum + tps, 0) / left.length : null;
    };
    const rates = { tps1m: rateOf(tps1m, 1), tps5m: rateOf(tps5m, MIN_MINUTES) };
    // a short recording that was fine throughout says that what lowered the average came before it
    const before = judged.length > 0 && judged.length < MIN_MINUTES && judged.every(({ state, tps }) => state === 'fine' && tps > 0)
        && (profileDurationMs(model) ?? Infinity) < MIN_MINUTES * 60_000;
    return before && rates.tps1m !== null && rates.tps1m >= targetTps * LOW_TPS ? { ...rates, tps5m: rates.tps1m } : rates;
}

/** The tick rate that is low, with the tick times of the same period. Null when none is low or there are no such times. */
function lowPeriod(model: Model, { tps1m, tps5m }: Rates, targetTps: number): { tps: number; times: TickTimes } | null {
    const { last1m, last5m } = model.metadata.platform_statistics?.mspt ?? {};
    const low = (tps: number | null): tps is number => tps !== null && tps < targetTps * LOW_TPS;
    const [tps, times] = low(tps5m) && last5m ? [tps5m, last5m] : low(tps1m) && last1m ? [tps1m, last1m] : [null, null];
    return tps !== null && times && known(times.max) !== null
        ? { tps, times: { mean: times.mean ?? 0, median: times.median ?? 0, p95: times.percentile95 ?? 0, max: times.max ?? 0 } } : null;
}

/** When the slowest tick of the recording came, or an empty text when the report does not say. */
function slowestAt(model: Model): string {
    const { peaks } = minutePeaks(model);
    const worst = peaks.reduce((longest, peak) => (peak.ms > longest.ms ? peak : longest), { window: -1, ms: 0 });
    const startedAt = model.windowStats[String(model.windows[worst.window])]?.start_time;
    return startedAt ? `in the minute from ${new Date(startedAt).toISOString().slice(11, 16)} UTC` : '';
}

/** The tick rate and tick times, each with the period it covers: none of them speaks for a longer recording. */
function figuresText(model: Model, { tps1m, tps5m, targetTps, medianMs, p95Ms, maxMs, idealMs, worstWindowMs }: TickNumbers): string[] {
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
        // the slowest tick of the recording is told with its time
        const told = maxMs !== null && worstWindowMs !== null && ms(maxMs) === ms(worstWindowMs) && slowestAt(model) !== '';
        const rest = [p95Ms !== null ? `1 in 20 takes over ${ms(p95Ms)}` : null, maxMs !== null && !told ? `the slowest took ${ms(maxMs)}` : null].filter((part) => part !== null);
        reasons.push(`a normal tick takes ${ms(medianMs)}${rest.length ? `, ${rest.join(', ')}` : ''}${period} (limit ${ms(idealMs)})`);
    }
    return reasons;
}

/** What is said of minutes in which the server had no reason to tick at its target. */
function otherMinutes(judged: JudgedMinute[], targetTps: number): string[] {
    const paused = judged.filter(({ state }) => state === 'paused');
    const changed = judged.filter(({ state }) => state === 'other-rate');
    const faster = fasterMinutes(judged, targetTps);
    const counted = judged.some(({ stats }) => (stats.players ?? 0) > 0);
    const why = counted && paused.every(({ stats }) => !stats.players)
        ? 'Nobody was on then, and servers can pause while they are empty' : 'Servers that pause while nobody is on look like this';
    const inMinutes = (count: number): string => `in ${count} of ${judged.length} minutes`;
    return [
        ...(paused.length ? [`${inMinutes(paused.length)} the server hardly ticked while its ticks were short. ${why}, so these minutes are not held against it`] : []),
        ...(changed.length ? [`${inMinutes(changed.length)} it ran at a steady ${Number(changed[changed.length >> 1]!.tps.toFixed(1))} ticks per second with short ticks. That looks like a tick rate someone had set, so these minutes are not held against it`] : []),
        ...(faster ? [`${inMinutes(faster)} it ran faster than its target, as it does when the tick rate was changed or in a sprint`] : []),
    ];
}

/** What is known of a tick rate that slow ticks do not explain. */
function unexplained(between: BetweenTicks | null, missing: number | null, onlySlowTicks: boolean, steady: boolean): string {
    const unproven = `the report does not prove what held the server up: a busy processor, stops of the whole process and work outside of ticks all look like this${steady
        ? '. The rate was the same in every minute, so someone may also have set it with /tick rate' : ''}`;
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

/** Whether a low rate was the same in every minute, as one is that an admin set. */
function sameRate(judged: JudgedMinute[]): boolean {
    const rates = judged.filter(({ partial, tps }) => !partial && tps > 0).map(({ tps }) => tps);
    return rates.length >= 3 && highest(rates) - lowest(rates) <= rates[0]! * 0.02;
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

    if (tps1m === null && tps5m === null && medianMs === null) {
        return verdict('unknown', 'The report has no tick rate or tick times, so it cannot say whether ticks are on time.', []);
    }

    const judged = judgeMinutes(model, targetTps, idealMs, between?.ofTime ?? 0);
    const rates = judgedRates(model, numbers, judged);
    const lowestTps = rates.tps1m !== null && rates.tps5m !== null ? Math.min(rates.tps1m, rates.tps5m) : rates.tps1m ?? rates.tps5m;
    const reasons = [...figuresText(model, numbers), ...otherMinutes(judged, targetTps)];
    const at = slowestAt(model);
    const slowest = (): string[] => (worstWindowMs !== null && (at !== '' || ms(worstWindowMs) !== ms(maxMs ?? 0))
        ? [`the slowest tick of the recording took ${ms(worstWindowMs)}${at && `, ${at}`}`] : []);
    if (severalTickThreads) {
        reasons.push('several threads tick at once here, so these figures mix all regions and one bad region can hide in them');
    }

    const slowRate = lowestTps !== null && lowestTps < targetTps * LOW_TPS;
    const slowNormally = medianMs !== null && medianMs > idealMs;
    const windowPeaks = Object.values(model.windowStats).map((window) => window.mspt_max ?? 0).filter((value) => value > 0);
    const freezes = windowPeaks.filter((value) => value >= idealMs * FREEZE).length;
    const slowOften = p95Ms !== null && p95Ms > idealMs;
    const freeze = (maxMs !== null && maxMs >= idealMs * FREEZE) || (windowPeaks.length > 0 && freezes / windowPeaks.length >= FREEZE_WINDOWS);
    const history = minutesBehind(judged);
    const often = history.minutes >= MIN_MINUTES && history.behind >= history.minutes * BEHIND_MINUTES;
    const inMinutes = `${history.behind} of ${history.minutes} minutes`;
    const counted = history.minutes >= MIN_MINUTES && history.behind > 0 ? [`it fell behind in ${inMinutes}`] : [];

    // regions cannot lend each other time, so a low rate means some of them are full
    const steadyLoss = slowRate && (severalTickThreads ? (rates.tps5m ?? lowestTps!) < targetTps * LOW_TPS : medianMs === null);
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
    const low = slowRate && !severalTickThreads ? lowPeriod(model, rates, targetTps) : null;
    if (low && !slowTicksExplain(low.tps, targetTps, idealMs, low.times)) {
        const onlySlowTicks = aggregationMode(model.metadata).kind === 'ticks-over';
        return verdict('overloaded', `${TOO_FEW_TICKS}: ${host} falls behind, but slow ticks are not the reason.`,
            [...reasons, ...counted, unexplained(between, 1 - low.tps / targetTps, onlySlowTicks, sameRate(judged)), ...howOften(pattern, at), ...started('falling behind is')], pattern,
            onlySlowTicks ? { why: 'Record everything, not only the slow ticks:', command: profilerCommand(model.metadata, 600, ['--thread *']) } : null);
    }
    // long ticks that account for the lost time are spikes, whatever the minutes look like
    if (often && !slowRate && history.longTick < history.behind / 2) {
        const told = earlier(host, history);
        return verdict('overloaded', told.headline, [...reasons, ...told.reasons, ...howOften(pattern, at)], pattern);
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
        return verdict('spikes', headline, [...reasons, ...counted, ...(shown ? howOften(shown, at) : slowest()), ...(freeze ? started('long ticks are') : [])], shown, spikeCapture(model, numbers, severalTickThreads, once));
    }

    const nobody = !client && averagePlayers(model) === 0;
    const short = tooShort(model, judged);
    if (short !== null) {
        return verdict('unknown', `Cannot tell yet: ${short}${nobody ? ', and nobody was on' : ''}.`,
            [...reasons, ...slowest(), `a problem can only show in a longer recording. Record for at least 10 minutes while ${client ? 'the game runs badly' : 'players are on'}`], pattern);
    }

    if (worstWindowMs !== null && pattern && (worstWindowMs >= idealMs * FREEZE || pattern.kind === 'repeating')) {
        reasons.push(...howOften(pattern, at, pattern.kind === 'repeating' ? '' : ', too rare to call it a problem'));
    } else {
        reasons.push(...slowest());
    }
    if (nobody) {
        reasons.push('nobody was on, so this does not show how the server does with players');
    }
    const tight = (medianMs !== null && medianMs >= idealMs * TIGHT) || (p95Ms !== null && p95Ms >= idealMs * TIGHT);
    const but = [...(tight ? ['with little room left'] : []), ...(nobody ? ['nobody was on'] : [])].join(', and ');
    return verdict('healthy', `No problem found: ${host} keeps up${counted.length ? `, except in ${inMinutes}` : ''}${but && `${counted.length ? ', and' : ', but'} ${but}`}.`, reasons, pattern);
}

/** Why a recording shows too little to call a server healthy, or null. Time in which it was paused does not count. */
function tooShort(model: Model, judged: JudgedMinute[]): string | null {
    const recordedMs = profileDurationMs(model);
    const paused = judged.filter(({ state }) => state === 'paused');
    const running = judged.filter(({ state }) => state !== 'paused');
    const pausedMs = paused.reduce((sum, { stats }) => sum + (stats.duration ?? 0), 0);
    // what a recording of slow ticks kept says nothing about how many there were
    const everyTick = aggregationMode(model.metadata).kind === 'all' && running.every(({ stats }) => (stats.ticks ?? 0) > 0);
    const ticks = running.reduce((sum, { stats }) => sum + (stats.ticks ?? 0), 0);
    if (recordedMs !== null && paused.length > 0 && recordedMs - pausedMs < LEAST_MS) {
        return 'the server was paused for nearly all of this recording';
    }
    if (recordedMs !== null && recordedMs < LEAST_MS) {
        return `this recording covers only ${Math.round(recordedMs / 1000)} seconds`;
    }
    return everyTick && running.length > 0 && ticks < LEAST_TICKS ? `this recording holds only ${ticks} ticks` : null;
}

/** Says how often a long tick comes, which tells a single event from something on a timer. */
function howOften(pattern: SpikePattern | null, at: string, verdict = ''): string[] {
    if (!pattern) {
        return [];
    }
    const { kind, minutes, slowMinutes, overMs, usualMs, worstMs } = pattern;
    if (kind === 'once') {
        return [`the freeze of ${ms(worstMs)} happened once in ${minutes} minutes${at && `, ${at}`}${verdict}`];
    }
    const often = `a tick took over ${ms(overMs)} in ${slowMinutes} of ${minutes} minutes${verdict}`;
    return [kind === 'repeating' ? `${often}, usually about ${ms(usualMs)}${worstMs >= usualMs * 2 || at ? `. The longest took ${ms(worstMs)}${at && `, ${at}`}` : ''}` : `${often}. The longest took ${ms(worstMs)}${at && `, ${at}`}`];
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
