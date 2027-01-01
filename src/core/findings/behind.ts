/**
 * When the server fell behind, and whether slow ticks are the reason.
 *
 * The averages spark keeps reach back one and five minutes from the end of a
 * recording, so they say nothing about the hour before. The figures of each minute
 * do. And a low tick rate does not prove slow ticks: work between ticks, a busy
 * machine and a stopped process lower it too, while every tick is short.
 *
 * A low rate is not always a loss either. Servers stop ticking while nobody is on,
 * and an admin can set another rate, so those minutes are told apart first.
 *
 * @author Braydon (Rainnny)
 */
import { isGameClient } from '../classify/threads.ts';
import type { Model, WindowStatistics } from '../format/types.ts';
import type { TickTimes } from '../runtime/environment.ts';
import { aggregationMode, minutesCountPlayers } from '../tree/windows.ts';

/** Below this part of the target rate, players notice. */
export const LOW_TPS = 0.9;
/** A shorter minute, such as the last one, says little. */
const MIN_DURATION_MS = 30_000;
const MINUTE_MS = 60_000;
/** Slow ticks are the reason when they can account for this part of the lost time. */
const ACCOUNTS_FOR = 0.5;
/** A server that hardly ticks at all, although its ticks are short, is paused and not busy. */
const PAUSED = 0.25;
/** A set tick rate holds for some minutes, and stays this close to a round number. */
const SET_MINUTES = 3;
const SET_SPREAD = 0.01;
/** Above this part of the target rate the server was told to run faster. */
const FASTER = 1.2;

/**
 * How one minute went.
 *
 * fine        at its rate, or a little below
 * behind      too few ticks, or normal ones that took too long
 * paused      hardly any ticks and short ones, as when nobody is on
 * other-rate  a steady rate that is not today's target, with short ticks
 */
export type MinuteState = 'fine' | 'behind' | 'paused' | 'other-rate';

/** One minute with a tick rate or tick times. */
export interface JudgedMinute {
    id: number;
    stats: WindowStatistics;
    state: MinuteState;
    /** Whether its normal tick took too long. */
    slowTicks: boolean;
    /** Whether its longest tick alone accounts for the time it lost. */
    longTick: boolean;
    /** Ticks per second. 0 when the report does not say. */
    tps: number;
    /** It was cut short, so it only tells what its neighbours were like. */
    partial: boolean;
}

/** How the minutes of a recording went. */
export interface MinutesBehind {
    /** Minutes that could be behind: those paused or at another rate are not among them. */
    minutes: number;
    /** Those with a low tick rate, or whose normal tick took too long. */
    behind: number;
    /** Those whose normal tick took too long. */
    slowTicks: number;
    /** Those behind whose longest tick alone accounts for the time they lost. */
    longTick: number;
    /** Minutes at the end, in a row, that were not behind. */
    fineAtEnd: number;
}

/** What a set tick rate looks like: a whole number of ticks per second, or a half. */
const isSetRate = (tps: number): boolean => Math.abs(tps - Math.round(tps * 2) / 2) <= tps * SET_SPREAD;

/**
 * Judges every minute. `between` is the part of the recorded time that ran between
 * ticks: such work slows a server down evenly, so with much of it no steady rate is
 * taken for one that was set.
 */
export function judgeMinutes(model: Model, targetTps: number, idealMs: number, between = 0): JudgedMinute[] {
    const all: JudgedMinute[] = [];
    // spark's Java sampler counts only the ticks it kept
    const everyTick = aggregationMode(model.metadata).kind === 'all';
    for (const id of Object.keys(model.windowStats).map(Number).sort((a, b) => a - b)) {
        const stats = model.windowStats[String(id)]!;
        const { mspt_median: medianMs = 0, mspt_max: maxMs = 0, duration, ticks = 0 } = stats;
        if ((stats.tps ?? 0) <= 0 && medianMs <= 0) {
            continue;
        }
        // the rate spark keeps is updated by ticks, so it stands still while a server is paused
        const counted = everyTick && duration && ticks > 0 ? (ticks * 1000) / duration : Infinity;
        const tps = counted < targetTps * PAUSED ? Math.min(stats.tps || Infinity, counted) : stats.tps ?? 0;
        const slowTicks = medianMs > idealMs;
        const lostMs = tps > 0 ? (1 - tps / targetTps) * MINUTE_MS : 0;
        const behind = slowTicks || (tps > 0 && tps < targetTps * LOW_TPS);
        const longTick = behind && !slowTicks && maxMs - idealMs >= lostMs * ACCOUNTS_FOR;
        all.push({ id, stats, state: behind ? 'behind' : 'fine', slowTicks, longTick, tps, partial: Boolean(duration && duration < MIN_DURATION_MS) });
    }
    markPaused(model, all, targetTps, between);
    markOtherRates(all, targetTps, idealMs, between);
    return all;
}

const unexplained = ({ state, slowTicks, longTick }: JudgedMinute): boolean => state === 'behind' && !slowTicks && !longTick;

function markPaused(model: Model, all: JudgedMinute[], targetTps: number, between: number): void {
    // the built-in server of a game pauses with its menu, and its minutes never count players
    const counted = minutesCountPlayers(model) && !isGameClient(model);
    // work between ticks that fills the time is no pause
    if (between >= ACCOUNTS_FOR) {
        return;
    }
    const paused = all.map((minute) => unexplained(minute) && minute.tps > 0 && minute.tps < targetTps * PAUSED && !(counted && minute.stats.players! > 0));
    // the minute in which the last player left, or the first one came, is paused for a part of it
    all.forEach((minute, i) => {
        if (paused[i] || (unexplained(minute) && (paused[i - 1] || paused[i + 1]))) {
            minute.state = 'paused';
        }
    });
}

function markOtherRates(all: JudgedMinute[], targetTps: number, idealMs: number, between: number): void {
    // at a rate that was the same all the time, nothing shows that it was ever changed
    if (between >= 1 - LOW_TPS || !all.some(({ tps }) => tps >= targetTps * LOW_TPS)) {
        return;
    }
    const marked = new Set<number>();
    for (let from = 0; from < all.length;) {
        const { tps } = all[from]!;
        let to = from;
        while (to < all.length && unexplained(all[to]!) && isSetRate(tps) && Math.abs(all[to]!.tps - tps) <= tps * SET_SPREAD
            && (all[to]!.stats.mspt_max ?? 0) <= Math.max(idealMs, 1000 / tps)) {
            to++;
        }
        if (to - from >= SET_MINUTES) {
            for (let i = from; i < to; i++) {
                marked.add(i);
            }
        }
        from = Math.max(to, from + 1);
    }
    // the minute of the change itself has a bit of both rates
    all.forEach((minute, i) => {
        if (marked.has(i) || (unexplained(minute) && (marked.has(i - 1) || marked.has(i + 1)))) {
            minute.state = 'other-rate';
        }
    });
}

/** Counts the minutes in which the server could not keep up. */
export function minutesBehind(judged: JudgedMinute[]): MinutesBehind {
    const found: MinutesBehind = { minutes: 0, behind: 0, slowTicks: 0, longTick: 0, fineAtEnd: 0 };
    for (const { state, slowTicks, longTick, partial } of judged) {
        if (partial || state === 'paused' || state === 'other-rate') {
            continue;
        }
        const behind = state === 'behind';
        found.minutes++;
        found.behind += Number(behind);
        found.slowTicks += Number(slowTicks);
        found.longTick += Number(longTick);
        found.fineAtEnd = behind ? 0 : found.fineAtEnd + 1;
    }
    return found;
}

/** Minutes in which the server ran clearly faster than its target, as it does in a sprint. */
export const fasterMinutes = (judged: JudgedMinute[], targetTps: number): number => judged.filter(({ tps, partial }) => !partial && tps > targetTps * FASTER).length;

/**
 * Whether ticks over the limit can be what lowered the tick rate over the same
 * period. It compares the time lost per tick with the most that the tick times
 * leave room for, so a "no" is certain and a "yes" is not.
 */
export function slowTicksExplain(tps: number, targetTps: number, idealMs: number, { mean, median, p95, max }: TickTimes): boolean {
    const lostPerTick = 1000 / tps - 1000 / targetTps;
    // at most this part of the ticks can be over the limit
    const over = median > idealMs ? 1 : p95 > idealMs ? 0.5 : 0.05;
    const byLength = Math.max(0, max - idealMs) * over;
    // the ticks between the median and those over the limit took at least the median each
    const byMean = mean > 0 ? mean - Math.max(0, 0.5 - over) * median : Infinity;
    return Math.min(byLength, byMean) >= lostPerTick * ACCOUNTS_FOR;
}
