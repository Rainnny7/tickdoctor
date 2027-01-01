/**
 * Which costs of two sides are the same problem, and what became of each. A
 * plugin is one entry, with its methods and waits as parts of it.
 *
 * @author Braydon (Rainnny)
 */
import type { LoadChange, MethodChange, Problem, ProblemChange, ProblemGroup, ReportResult } from '../result/types.ts';
import { shortName } from '../tree/names.ts';
import { groupsOf, isPart, kindOf, locate, locatePart, locatePlugin, scaleFor, type Located, type PluginPart, type Scale } from './costs.ts';
import { judgeAll, type Context, type Judged, type Side, type Subject } from './judge.ts';

/** A longer list than this helps nobody. */
const MAX_JUDGED = 20;
/** Sums of what no problem covers. They change whenever another row does. */
const LEFTOVERS: ReadonlySet<Problem['kind']> = new Set<Problem['kind']>(['rest', 'small-plugins']);
const LASTING_WAITS: ReadonlySet<string> = new Set(['lock', 'chunk', 'future', 'database', 'network', 'file', 'other-wait', 'unclear-wait']);
/** Waits that spark's Java sampler sees for what they are. It shows queueing for a lock as work. */
const CLEAR_WAITS: ReadonlySet<string> = new Set(['chunk', 'future', 'database', 'network', 'file', 'other-wait']);

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

type Find = (result: ReportResult, group: ProblemGroup) => Located | null;

/** A cost in every report of one side. Null when one of them cannot say. */
function locateAll(side: Side, find: Find): Located[] | null {
    const found = side.groups.map((group, i) => (group ? find(side.results[i]!, group) : null));
    return found.some((one) => one === null) ? null : found as Located[];
}

const isPluginOf = (id: string, { report }: ReportResult): boolean => report.plugins.some(({ name }) => id.endsWith(`/plugin:${name}`));
const listsPlugins = ({ report }: ReportResult): boolean => report.plugins.length > 0 && report.pluginCount <= report.plugins.length;

function installedOf(id: string, before: ReportResult[], after: ReportResult[]): Subject['installed'] {
    if (![...before, ...after].every(listsPlugins)) {
        return null;
    }
    const [old, now] = [before, after].map((side) => side.filter((result) => isPluginOf(id, result)).length);
    return old === before.length && now === 0 ? 'removed' : old === 0 && now === after.length ? 'added' : null;
}

/** One entry of the answer before it is judged. */
interface Candidate {
    id: string;
    title: string;
    subject: Subject;
    parts: Array<PluginPart & { subject: Subject }>;
    size: number;
}

/** Percent of the larger side. */
const sizeOf = ({ was, is }: Subject): number => Math.max(...[was, is].map((found) => (found ? mean(found.map(({ percent, named }) => (named ? percent : 0))) : 0)));

const rowsOf = (sides: Side[]): Problem[] =>
    sides.flatMap(({ groups }) => groups).flatMap((group) => group?.problems ?? []);

/** Whether a problem is told as part of a plugin. */
const isPluginRow = (groupId: string, { kind, owner }: Problem, plugins: ReadonlySet<string>): boolean =>
    kind === 'plugin' || (kind !== 'lock' && plugins.has(`${groupId}/plugin:${owner.name}`));

function pluginCandidate(id: string, context: Context, java: boolean): Candidate {
    const { before, after } = context;
    const sides = [before, after];
    const installed = installedOf(id, before.results, after.results);
    const named = sides.map(({ groups }) => groups.flatMap((group) => group?.plugins.find((plugin) => plugin.id === id)?.methods ?? []));
    const parts = new Map<string, PluginPart>();
    for (const { method, waitsFor } of named.flat()) {
        parts.set(`${waitsFor} ${method}`, { method, waitsFor });
    }
    // a report can list all waits of one kind as a problem of its own, so what became of them has to be there too
    for (const { kind, owner } of rowsOf(sides)) {
        const waitsFor = kind as MethodChange['waitsFor'];
        if (id.endsWith(`/plugin:${owner.name}`) && [...parts.values()].filter((part) => part.waitsFor === waitsFor).length > 1) {
            parts.set(`${waitsFor} *`, { method: null, waitsFor });
        }
    }
    const strangers = (part: PluginPart, from: 'before' | 'after'): number[] => {
        const other = named[from === 'before' ? 1 : 0]!;
        return context[from].groups.map((group) => (group?.plugins.find((plugin) => plugin.id === id)?.methods ?? [])
            .filter((cost) => !isPart(part, cost) && !other.some((known) => isPart(cost, known)))
            .reduce((sum, { percent }) => sum + percent, 0));
    };
    const subject: Subject = {
        was: locateAll(before, (result, group) => locatePlugin(result, group, id)),
        is: locateAll(after, (result, group) => locatePlugin(result, group, id)),
        installed, trusted: true, strangers: () => [],
    };
    return {
        id, subject,
        title: id.slice(id.indexOf(':') + 1),
        size: sizeOf(subject),
        // without its plugin nothing is left to say about a method
        parts: installed ? [] : [...parts.values()].map((part) => ({
            ...part,
            subject: {
                was: locateAll(before, (result, group) => locatePart(result, group, id, part)),
                is: locateAll(after, (result, group) => locatePart(result, group, id, part)),
                installed: null,
                trusted: !java || CLEAR_WAITS.has(part.waitsFor ?? ''),
                strangers: (from) => strangers(part, from),
            },
        })),
    };
}

function serverCandidate({ id, title, cost }: Problem, context: Context, java: boolean): Candidate {
    const { before, after, sameSoftware } = context;
    const find = (rowId: string, others: Side): Find => (result, group) => locate(result, group, rowId, others.rows, sameSoftware);
    const subject: Subject = {
        was: locateAll(before, find(id, after)),
        is: locateAll(after, find(id, before)),
        installed: null,
        trusted: !java || CLEAR_WAITS.has(kindOf(id)),
        // rows the other side cannot place may hold what is missing here
        strangers: (from) => {
            const [side, other] = from === 'before' ? [before, after] : [after, before];
            return side.groups.map((group) => (LASTING_WAITS.has(kindOf(id)) ? 0
                : group!.problems.filter((problem) => problem.id !== id && !LEFTOVERS.has(problem.kind) && problem.kind !== 'plugin' && !locateAll(other, find(problem.id, side)))
                    .reduce((sum, { cost: { percent } }) => sum + percent, 0)));
        },
    };
    return { id, title, subject, parts: [], size: subject.was && subject.is ? sizeOf(subject) : Math.max(sizeOf(subject), cost.percent) };
}

/** Judges one group of threads. */
function judgeGroup(groupId: string, before: ReportResult[], after: ReportResult[], groupCount: number, load: LoadChange, sameSoftware: boolean): Array<{ size: number; change: ProblemChange }> {
    const { kind, engine } = before[0]!.report;
    const [old, now] = [before, after].map((results): Side => {
        const groups = results.map((result) => groupsOf(result).find(({ id }) => id === groupId) ?? null);
        return { results, groups, rows: new Set(groups.flatMap((group) => group?.problems.map(({ id }) => id) ?? [])) };
    }) as [Side, Side];
    const scale: Scale = scaleFor([...old.groups, ...now.groups], kind === 'allocation');
    const context: Context = { before: old, after: now, scale, load, sameSoftware, groupCount };
    const java = kind === 'time' && engine === 'java';

    const plugins = new Set([...old.groups, ...now.groups].flatMap((group) => group?.plugins.map(({ id }) => id) ?? []));
    // the newest report names a problem as it is now
    const rows = new Map(rowsOf([old, now]).filter((problem) => !LEFTOVERS.has(problem.kind) && !isPluginRow(groupId, problem, plugins)).map((problem) => [problem.id as string, problem]));
    const candidates = [...[...plugins].map((id) => pluginCandidate(id, context, java)), ...[...rows.values()].map((problem) => serverCandidate(problem, context, java))]
        .sort((a, b) => b.size - a.size).slice(0, MAX_JUDGED);

    const subjects = candidates.flatMap(({ subject, parts }) => [subject, ...parts.map((part) => part.subject)]);
    const judged = new Map(judgeAll(subjects, context).map((one, i) => [subjects[i]!, one]));
    const listed = new Set([...old.rows, ...now.rows]);
    return candidates.map(({ id, title, subject, parts, size }) => ({
        size,
        change: {
            id: id as ProblemChange['id'],
            title: title as ProblemChange['title'],
            ...judged.get(subject)!,
            unit: scale.unit,
            methods: parts.map(({ method, waitsFor, subject: part }) => ({ method, waitsFor, ...judged.get(part)! }))
                .filter(({ reason }) => reason !== 'small')
                .sort((a, b) => largest(b) - largest(a)),
        },
    // the list of plugins is complete, and most of it matters to nobody
    })).filter(({ change }) => change.reason !== 'small' || change.methods.length || listed.has(change.id));
}

const largest = ({ percent }: Pick<Judged, 'percent'>): number => Math.max(percent.before ?? 0, percent.after ?? 0);

/** Kinds of rows named after one method of the server. */
const METHOD_ROWS: ReadonlySet<string> = new Set(['method', 'shared']);

const idsOf = (results: ReportResult[]): Set<string> =>
    new Set(results.flatMap(groupsOf).flatMap(({ problems, unlisted }) => [...problems, ...unlisted].map(({ id }) => id as string)));

/** Methods that each side has under one other package, as forks of a server do with what they share: the old id to the new one. */
function movedMethods(before: ReportResult[], after: ReportResult[]): Map<string, string> {
    const [old, now] = [idsOf(before), idsOf(after)];
    const byName = (ids: Set<string>, others: Set<string>): Map<string, string[]> => {
        const found = new Map<string, string[]>();
        for (const id of ids) {
            if (METHOD_ROWS.has(kindOf(id)) && !others.has(id)) {
                const name = id.slice(0, id.indexOf(':') + 1) + shortName(id);
                found.set(name, [...(found.get(name) ?? []), id]);
            }
        }
        return found;
    };
    const renamed = byName(now, old);
    return new Map([...byName(old, now)].flatMap(([name, ids]) => {
        const others = renamed.get(name) ?? [];
        return ids.length === 1 && others.length === 1 ? [[ids[0]!, others[0]!] as const] : [];
    }));
}

/** The results with other ids for some of their problems. */
function withIds(results: ReportResult[], ids: Map<string, string>): ReportResult[] {
    const idOf = <Id extends string>(id: Id): Id => (ids.get(id) ?? id) as Id;
    const renamed = (group: ProblemGroup): ProblemGroup => ({
        ...group,
        problems: group.problems.map((problem) => ({ ...problem, id: idOf(problem.id) })),
        unlisted: group.unlisted.map((cost) => ({ ...cost, id: idOf(cost.id), within: cost.within.map((part) => ({ ...part, problem: idOf(part.problem) })) })),
    });
    return ids.size === 0 ? results : results.map((result) => (result.findings
        ? { ...result, findings: { ...result.findings, main: result.findings.main && renamed(result.findings.main), others: result.findings.others.map(renamed) } } : result));
}

/** Judges everything that a report on either side lists. */
export function problemChanges(from: ReportResult[], after: ReportResult[], load: LoadChange, sameSoftware: boolean): ProblemChange[] {
    const before = sameSoftware ? from : withIds(from, movedMethods(from, after));
    const groupIds = [...new Set([...before, ...after].flatMap((result) => groupsOf(result).map(({ id }) => id)))];
    const main = before[0]!.findings?.main?.id;
    return groupIds.flatMap((groupId) => judgeGroup(groupId, before, after, groupIds.length, load, sameSoftware).map((one) => ({ ...one, main: groupId === main })))
        .sort((a, b) => Number(b.main) - Number(a.main) || b.size - a.size)
        .slice(0, MAX_JUDGED)
        .map(({ change }) => change);
}
