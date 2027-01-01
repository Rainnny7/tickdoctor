/**
 * When the server fell behind, and whether slow ticks are the reason.
 *
 * The averages spark keeps reach back one and five minutes from the end of a
 * recording, so they say nothing about the hour before. The figures of each minute
 * do. And a low tick rate does not prove slow ticks: work between ticks, a busy
 * machine and a stopped process lower it too, while every tick is short.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../format/types.ts';
import type { TickTimes } from '../runtime/environment.ts';

/** Below this part of the target rate, players notice. */
export const LOW_TPS = 0.9;
/** A shorter minute, such as the last one, says little. */
const MIN_DURATION_MS = 30_000;
const MINUTE_MS = 60_000;
/** Slow ticks are the reason when they can account for this part of the lost time. */
const ACCOUNTS_FOR = 0.5;

/** How the minutes of a recording went. */
export interface MinutesBehind {
    /** Minutes with a tick rate or tick times. */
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

/** Counts the minutes in which the server could not keep up. */
export function minutesBehind(model: Model, targetTps: number, idealMs: number): MinutesBehind {
    const found: MinutesBehind = { minutes: 0, behind: 0, slowTicks: 0, longTick: 0, fineAtEnd: 0 };
    for (const id of Object.keys(model.windowStats).map(Number).sort((a, b) => a - b)) {
        const { tps = 0, mspt_median: medianMs = 0, mspt_max: maxMs = 0, duration } = model.windowStats[String(id)]!;
        if ((tps <= 0 && medianMs <= 0) || (duration && duration < MIN_DURATION_MS)) {
            continue;
        }
        const lostMs = tps > 0 ? (1 - tps / targetTps) * MINUTE_MS : 0;
        const slowTicks = medianMs > idealMs;
        const behind = slowTicks || (tps > 0 && tps < targetTps * LOW_TPS);
        found.minutes++;
        found.behind += Number(behind);
        found.slowTicks += Number(slowTicks);
        found.longTick += Number(behind && !slowTicks && maxMs - idealMs >= lostMs * ACCOUNTS_FOR);
        found.fineAtEnd = behind ? 0 : found.fineAtEnd + 1;
    }
    return found;
}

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
