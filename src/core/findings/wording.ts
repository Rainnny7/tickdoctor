/**
 * What a cost is called wherever the findings are shown: in the terminal, to
 * agents and on the web page. It takes the findings and the result format alike.
 *
 * @author Braydon (Rainnny)
 */
import type { Cost, Measure, Problem, ProblemGroup } from './types.ts';

/** From this many points between them, the own code of a plugin and all it causes are two different figures. */
const CLEAR_DIFFERENCE = 1;

const amount = (value: number): string => (value >= 100 ? value.toFixed(0) : value >= 1 ? value.toFixed(1) : value.toFixed(2));

/** What a time per tick is per, as a recording of only slow ticks has no normal ones. */
export const tickName = (slowTicksOverMs: number | null): string => (slowTicksOverMs !== null ? 'recorded slow tick' : 'tick');

/** What a problem costs beside its share. Empty when only the share is known. */
export function costText(cost: Cost, slowTicksOverMs: number | null, measure: Measure): string {
    const tick = tickName(slowTicksOverMs);
    if (measure === 'allocation') {
        const rate = cost.megabytesPerSecond !== null ? `${amount(cost.megabytesPerSecond)} MB/s` : `${amount(cost.megabytes ?? 0)} MB`;
        return cost.megabytesPerTick !== null ? `${rate}, ${amount(cost.megabytesPerTick)} MB per ${tick}` : rate;
    }
    if (measure === 'lock-wait') {
        return `${amount((cost.totalMs ?? 0) / 1000)} s of waiting`;
    }
    return cost.msPerTick !== null ? `${amount(cost.msPerTick)} ms per ${tick}` : '';
}

/** What a plugin costs itself, beside what it costs with the server work it triggers. Null when that is about the same. `host` is whose work it triggers: 'server', 'proxy' or 'game'. */
export function ownCostText({ percent, msPerTick }: Pick<Cost, 'percent' | 'msPerTick'>, own: Problem['ownCost'], host = 'server', slowTicksOverMs: number | null = null): string | null {
    if (!own || percent - own.percent < Math.max(CLEAR_DIFFERENCE, percent / 10)) {
        return null;
    }
    const figure = (share: number, ms: number | null): string => `${share.toFixed(1)}%${ms !== null ? ` (${amount(ms)} ms per ${tickName(slowTicksOverMs)})` : ''}`;
    return `own code ${figure(own.percent, own.msPerTick)}, with the ${host} work it triggers ${figure(percent, msPerTick)}`;
}

/** What the percentages of a group are of, to follow "in %". */
export function unitText(role: ProblemGroup['role'] | 'render', threadCount: number, measure: Measure, proxy: boolean): string {
    const single = threadCount === 1;
    return measure === 'allocation' ? `of the memory ${single ? 'it allocates' : 'they allocate'}`
        : measure === 'lock-wait' ? `of ${single ? 'its' : 'their'} lock waiting`
            : `of the time ${single ? 'it was' : 'they were'} busy${proxy && (role === 'network' || role === 'plugin') ? ' or kept players waiting' : ''}`;
}

/**
 * The order problems are printed and numbered in: single causes first, then those
 * that add up many small costs. Within both the order of the group stays: by size, and on
 * a proxy what makes players wait before all else. The numbers `--explain` takes follow it.
 */
export function listed<T extends { spread: boolean; cost: { percent: number } }>(problems: T[]): T[] {
    return [...problems].sort((a, b) => Number(a.spread) - Number(b.spread));
}

/** Stands over the second part of a list. */
export const SUMS_HEADING = 'Many small costs added up (no single change removes one of these)';

/** The time of day of a minute in UTC, as the timeline prints it. */
export const clockText = (time: number | string): string => new Date(time).toISOString().slice(11, 16);

/** For a list that `sumsRankLower`. */
export const SUMS_RANK_LOWER = 'Rows that add up many small costs rank lower than their size, because no single change removes them.';

/** Whether a sum of small costs stands below a smaller row, which needs an explanation. */
export const sumsRankLower = (problems: Array<{ kind: Problem['kind']; cost: Pick<Cost, 'percent'> }>): boolean =>
    problems.some(({ kind, cost }, i) => (kind === 'rest' || kind === 'small-plugins') && cost.percent > (problems[i - 1]?.cost.percent ?? Infinity) + 1);
