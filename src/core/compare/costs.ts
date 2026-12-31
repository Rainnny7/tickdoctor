/**
 * The cost of one problem in one report, also where the report does not list it.
 *
 * @author Braydon (Rainnny)
 */
import type { MethodChange, MethodCost, PluginCost, ProblemChange, ProblemGroup, ReportResult, UnlistedCost } from '../result/types.ts';
import { measuredCost, SMALLEST_CHANGE, UNSEEN_SAMPLES, type Measured } from './chance.ts';

/** Costs down to this percent are named in a report, so one that is not named has less. */
const NAMED_FROM = 0.1;
/** A longer list than this was cut. */
const MAX_UNLISTED = 100;
const MAX_PLUGINS = 100;
const MAX_METHODS = 30;
const MB = 1024 * 1024;

/** One cost in one report. */
export interface Located {
    /** Percent of the group's total. At least the least the report can tell. */
    percent: number;
    /** Its errors, without a value. */
    counted: number;
    uneven: Measured['uneven'];
    /** False when it had to be concluded from the cost not being named. */
    named: boolean;
}

/** What the costs of a comparison are measured in. */
export interface Scale {
    unit: ProblemChange['unit'];
    /** All of a group. */
    of(result: ReportResult, group: ProblemGroup): number;
    /** A change below this does not matter. Null where that depends on the group: 1% of it. */
    smallest: number | null;
}

/** All groups of a report, the main one first. */
export const groupsOf = ({ findings }: ReportResult): ProblemGroup[] => (findings ? [findings.main, ...findings.others].filter((group) => group !== null) : []);

/** Per tick where every report has that, and per second otherwise. */
export function scaleFor(groups: Array<ProblemGroup | null>, allocation: boolean): Scale {
    const perSecond = (result: ReportResult, group: ProblemGroup): number => (result.report.durationMs ? (group.total / result.report.durationMs) * 1000 : 0);
    if (allocation) {
        return { unit: 'MB per second', of: (result, group) => perSecond(result, group) / MB, smallest: null };
    }
    return groups.every((group) => group === null || group.msPerTick !== null)
        ? { unit: 'ms per tick', of: (_, group) => group.msPerTick ?? 0, smallest: SMALLEST_CHANGE.msPerTick }
        : { unit: 'ms per second', of: perSecond, smallest: SMALLEST_CHANGE.msPerSecond };
}

/** `tick/plugin:Shop` is about `plugin`. */
export const kindOf = (id: string): string => id.slice(id.indexOf('/') + 1).split(':')[0]!;

/** Names that are the same in every report, whatever else is listed. A method can also be counted under what calls it. */
const LASTING = new Set(['area', 'entities', 'block-entities', 'lock', 'chunk', 'future', 'database', 'network', 'file', 'other-wait', 'unclear-wait']);

const partIn = ({ within }: UnlistedCost, id: string): number => within.find(({ problem }) => problem === id)?.percent ?? 0;

/** Turns a share into what is known about it. `count` is null where the report counts no samples. */
function locatorOf(result: ReportResult, group: ProblemGroup): (percent: number, count: number | null, unevenPercent: number | null, named: boolean) => Located {
    const least = Math.max(NAMED_FROM, group.samples ? (100 * UNSEEN_SAMPLES) / group.samples : 0);
    return (percent, count, unevenPercent, named) => {
        if (percent <= least) {
            // the upper end of what may have been there, so it needs no error on top
            return { percent: least, counted: 0, uneven: null, named };
        }
        const { counted, uneven } = measuredCost(percent, count, unevenPercent, result.report.durationMs);
        return { percent, counted, uneven, named };
    };
}

const samplesOf = (group: ProblemGroup, percent: number): number | null => (group.samples === null ? null : (group.samples * percent) / 100);

/**
 * Finds a cost. Null when the report cannot say what became of it. `rows` are the
 * ids the other side lists: where this report counts one of them as part of
 * another, that part is taken out, so both sides mean the same.
 */
export function locate(result: ReportResult, group: ProblemGroup, id: string, rows: ReadonlySet<string>, sameSoftware: boolean): Located | null {
    const located = locatorOf(result, group);
    const listed = group.problems.find((problem) => problem.id === id);
    if (listed) {
        const moved = group.unlisted.filter((cost) => cost.id !== id && rows.has(cost.id)).reduce((sum, cost) => sum + partIn(cost, id), 0);
        const { samples, deviation } = listed.evidence;
        return located(listed.cost.percent - moved, samples, deviation?.ratePercent ?? null, true);
    }
    const unlisted = group.unlisted.find((cost) => cost.id === id);
    if (unlisted) {
        return located(unlisted.percent, samplesOf(group, unlisted.percent), null, true);
    }
    if (!LASTING.has(kindOf(id)) || !sameSoftware) {
        return null;
    }
    // the list was cut, so the cost can be as large as the last one in it
    const last = group.unlisted.length >= MAX_UNLISTED ? group.unlisted.at(-1)!.percent : 0;
    return located(last, samplesOf(group, last), null, false);
}

/** The largest cost that a list with this limit can have left out. */
const cutOff = (list: Array<{ percent: number }>, limit: number): number => (list.length >= limit ? list.at(-1)!.percent : 0);

/** All a plugin costs. Null when the report does not know its plugins, since their costs then count under something else. */
export function locatePlugin(result: ReportResult, group: ProblemGroup, id: string): Located | null {
    const located = locatorOf(result, group);
    const found = group.plugins.find((plugin) => plugin.id === id);
    if (found) {
        return located(found.percent, found.samples, found.deviation?.ratePercent ?? null, true);
    }
    const last = cutOff(group.plugins, MAX_PLUGINS);
    return result.report.plugins.length ? located(last, samplesOf(group, last), null, false) : null;
}

/** Which part of a plugin: one method, or all of its waits of one kind. */
export type PluginPart = Pick<MethodChange, 'method' | 'waitsFor'>;

export const isPart = ({ method, waitsFor }: PluginPart, cost: MethodCost): boolean => cost.waitsFor === waitsFor && (method === null || cost.method === method);

const methodsOf = (group: ProblemGroup, id: string): PluginCost['methods'] => group.plugins.find((plugin) => plugin.id === id)?.methods ?? [];

/** What a part of a plugin costs. Null as for the plugin. */
export function locatePart(result: ReportResult, group: ProblemGroup, id: string, part: PluginPart): Located | null {
    if (!result.report.plugins.length) {
        return null;
    }
    const methods = methodsOf(group, id);
    const found = methods.filter((cost) => isPart(part, cost));
    if (!found.length) {
        const last = methods.length ? cutOff(methods, MAX_METHODS) : cutOff(group.plugins, MAX_PLUGINS);
        return locatorOf(result, group)(last, samplesOf(group, last), null, false);
    }
    const percent = found.reduce((sum, cost) => sum + cost.percent, 0);
    // as if all of them were uneven in the same minutes, which is the worst case
    const uneven = found.every(({ deviation }) => deviation) ? found.reduce((sum, cost) => sum + cost.percent * cost.deviation!.ratePercent, 0) / percent : null;
    return locatorOf(result, group)(percent, samplesOf(group, percent), uneven, true);
}
