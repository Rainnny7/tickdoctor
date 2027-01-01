/**
 * Answers what one plugin or method costs, whether or not it is in the list of
 * problems. The list only has room for the largest costs, and a question is often
 * about one that is not there.
 *
 * @author Braydon (Rainnny)
 */
import { findProblems, type FindingsInput, type GroupSamples, type ProblemGroup } from '../findings/index.ts';
import type { Forest } from '../findings/forest.ts';
import { shortMethod, type FrameFacts, type FrameTable } from '../findings/frames.ts';
import { nearestPlugins, type Pick } from '../findings/pick.ts';
import { workStarts } from '../findings/starts.ts';
import { describeStarts, problemIds } from './build.ts';
import { callPaths } from './paths.ts';
import { proseFor, reportText } from './text.ts';
import type { Lookup, LookupGroup, LookupName } from './types.ts';

/** With fewer samples than this, a share is a rough guess. */
const FEW_SAMPLES = 50;
const MAX_CANDIDATES = 10;
/** More names than this help nobody who searches. `find` knows the others too. */
const MAX_NAMES = 1000;

interface SeenGroup {
    group: ProblemGroup;
    samples: GroupSamples;
    /** The plugin responsible for each node, or -1. */
    pluginOf: Int32Array;
}

/** A plugin, or a method by its `keyId`. */
interface Entry {
    kind: 'plugin' | 'method';
    id: number;
    /** As it is shown. */
    name: string;
    /** All that it is called, the most exact first. */
    names: string[];
    /** Percent of the total of its largest group. */
    percent: number;
    /** It only passes the tick on, so it holds nearly everything and says nothing. */
    passes: boolean;
}

interface Index {
    groups: SeenGroup[];
    table: FrameTable | null;
    /** The most expensive first. */
    entries: Entry[];
}

/** The cost of each method with all that it calls, by `keyId`. A method beneath itself counts once. */
function methodCosts(forest: Forest, table: FrameTable): Map<number, number> {
    const inside = Float64Array.from(forest.cost);
    for (let i = forest.count - 1; i >= 0; i--) {
        if (forest.parent[i]! >= 0) {
            inside[forest.parent[i]!]! += inside[i]!;
        }
    }
    const costs = new Map<number, number>();
    const openUntil = new Int32Array(table.frames.length);
    for (let i = 0; i < forest.count; i++) {
        const { keyId } = table.frames[forest.frame[i]!]!;
        if (inside[i]! > 0 && i >= openUntil[keyId]!) {
            openUntil[keyId] = forest.end[i]!;
            costs.set(keyId, (costs.get(keyId) ?? 0) + inside[i]!);
        }
    }
    return costs;
}

/** Runs the analysis once more, which takes well under a second, because the samples are too large to keep. */
async function buildIndex(input: FindingsInput): Promise<Index> {
    const groups: SeenGroup[] = [];
    await findProblems({
        ...input,
        onGroup: (group, samples) => {
            groups.push({ group, samples, pluginOf: nearestPlugins(samples.forest, samples.table) });
            input.onGroup?.(group, samples);
        },
    });
    const table = groups[0]?.samples.table ?? null;
    const plugins = new Map<number, number>();
    const methods = new Map<number, number>();
    const keepLargest = (into: Map<number, number>, id: number, percent: number): void => {
        into.set(id, Math.max(into.get(id) ?? 0, percent));
    };
    for (const { samples: { forest }, pluginOf } of table ? groups : []) {
        const costs = new Map<number, number>();
        for (let i = 0; i < forest.count; i++) {
            if (pluginOf[i]! >= 0 && forest.cost[i]! > 0) {
                costs.set(pluginOf[i]!, (costs.get(pluginOf[i]!) ?? 0) + forest.cost[i]!);
            }
        }
        costs.forEach((cost, id) => keepLargest(plugins, id, (cost / forest.total) * 100));
        methodCosts(forest, table!).forEach((cost, id) => {
            if (!table!.frames[id]!.library) {
                keepLargest(methods, id, (cost / forest.total) * 100);
            }
        });
    }
    const short = new Map<string, number>();
    for (const id of methods.keys()) {
        const name = shortMethod(table!.frames[id]!);
        short.set(name, (short.get(name) ?? 0) + 1);
    }
    const entries: Entry[] = [
        ...[...plugins].map(([id, percent]): Entry => ({ kind: 'plugin', id, name: table!.plugins[id]!.name, names: [table!.plugins[id]!.name], percent, passes: false })),
        ...[...methods].map(([id, percent]): Entry => {
            const facts: FrameFacts = table!.frames[id]!;
            const name = shortMethod(facts);
            return { kind: 'method', id, name: short.get(name)! > 1 ? facts.key : name, names: [facts.key, name], percent, passes: facts.place?.type === 'pass' };
        }),
    ];
    const seen = new Set(entries.filter(({ kind }) => kind === 'plugin').map(({ name }) => name));
    for (const { name } of Object.values(input.model.metadata.sources ?? {})) {
        if (name && !seen.has(name)) {
            seen.add(name);
            entries.push({ kind: 'plugin', id: -1, name, names: [name], percent: 0, passes: false });
        }
    }
    return { groups, table, entries: entries.sort((a, b) => b.percent - a.percent) };
}

/** What a name can mean: exactly that, then the same ignoring case, then a part. Plugins come before methods. */
function matching(entries: Entry[], wanted: string): Entry[] {
    // people also write a method as Class.method
    const spellings = [wanted, wanted.replace(/\.([^.#]+)$/, '#$1')];
    const lower = spellings.map((spelling) => spelling.toLowerCase());
    const tests: Array<(name: string) => boolean> = [
        (name) => spellings.includes(name),
        (name) => lower.includes(name.toLowerCase()),
        (name) => lower.some((spelling) => name.toLowerCase().includes(spelling)),
    ];
    for (const test of tests) {
        for (const kind of ['plugin', 'method'] as const) {
            const found = entries.filter((entry) => entry.kind === kind && entry.names.some(test));
            if (found.length) {
                return found;
            }
        }
    }
    return [];
}

/** The samples of a plugin or method, each with the outermost frame of it above. */
function samplesOf({ samples: { forest, table }, pluginOf }: SeenGroup, entry: Entry): Pick {
    const pick: Pick = { key: '', kind: entry.kind === 'plugin' ? 'plugin' : 'server', cost: 0, samples: [], anchors: [], plugin: entry.kind === 'plugin' ? entry.id : -1, area: null, context: null, subject: null };
    const anchor = new Int32Array(forest.count).fill(-1);
    for (let i = 0; i < forest.count; i++) {
        const facts = table.frames[forest.frame[i]!]!;
        const parent = forest.parent[i]!;
        const above = parent >= 0 && !(entry.kind === 'plugin' && facts.endsPlugin) ? anchor[parent]! : -1;
        anchor[i] = above >= 0 ? above : (entry.kind === 'plugin' ? facts.plugin : facts.keyId) === entry.id ? i : -1;
        const belongs = anchor[i]! >= 0 && (entry.kind === 'method' || pluginOf[i] === entry.id);
        if (belongs && forest.cost[i]! > 0) {
            pick.samples.push(i);
            pick.anchors.push(anchor[i]!);
            pick.cost += forest.cost[i]!;
        }
    }
    return pick;
}

/** The place in the list of the problem that is this plugin or method, or -1. */
function problemOf({ samples: { forest, table, picks } }: SeenGroup, entry: Entry): number {
    return picks.findIndex((pick) => (entry.kind === 'plugin'
        ? pick.kind === 'plugin' && pick.plugin === entry.id
        : pick.plugin < 0 && pick.kind !== 'small-plugins' && pick.anchors.every((at) => table.frames[forest.frame[at]!]!.keyId === entry.id)));
}

const round = (value: number): number => Math.round(value * 100) / 100;

/** What one plugin or method costs, by its name or a part of it. Null for a name the report does not have. */
export async function lookUp(input: FindingsInput, name: string): Promise<Lookup | null> {
    const wanted = name.trim();
    const index = await buildIndex(input);
    const found = wanted ? matching(index.entries, wanted) : [];
    const [entry] = found;
    if (!entry) {
        return null;
    }
    const { model } = input;
    const answers: Array<LookupGroup & { few: boolean; small: boolean }> = [];
    for (const seen of entry.id < 0 ? [] : index.groups) {
        const { group, samples } = seen;
        const pick = samplesOf(seen, entry);
        if (!pick.samples.length) {
            continue;
        }
        const share = pick.cost / samples.forest.total;
        const ticks = group.msPerTick ? group.total / group.msPerTick : null;
        const starts = entry.kind === 'plugin' ? workStarts(samples.forest, samples.table, entry.id, pick.samples, ticks) : null;
        const count = group.samples === null ? null : Math.round(share * group.samples);
        const own = new Set(pick.samples);
        answers.push({
            group: group.id,
            title: proseFor(model.metadata, model.classSources, [])(group.title),
            percent: round(share * 100),
            msPerTick: group.msPerTick === null ? null : round(share * group.msPerTick),
            samples: count,
            problem: problemIds(group)[problemOf(seen, entry)] ?? null,
            starts: starts && describeStarts(starts),
            paths: callPaths(model, samples, pick),
            few: count !== null && count < FEW_SAMPLES,
            small: samples.picks.some((other) => other.kind === 'small-plugins' && other.samples.some((sample) => own.has(sample))),
        });
    }
    answers.sort((a, b) => b.percent - a.percent);
    const candidates = found.length > 1 ? found.slice(0, MAX_CANDIDATES) : [];
    const notes = [
        found.length > 1 ? `${found.length} ${entry.kind}s fit that name, and this is the most expensive of them. The others can be looked up by their full name.` : null,
        answers.some(({ small }) => small) ? 'In the list of problems it is part of the row for small plugins or mods.' : null,
        answers.length && answers.every(({ few }) => few) ? `Only ${answers.reduce((all, { samples }) => all + (samples ?? 0), 0)} samples show it, so its share is a rough guess.` : null,
        answers.length ? null : 'It may still have worked on threads that were not recorded, or that had too little to do to be judged.',
    ].filter((note) => note !== null);
    return {
        name: reportText(entry.name),
        kind: entry.kind,
        version: entry.kind === 'plugin' ? versionOf(input, entry.name) : null,
        groups: answers.map(({ few: _few, small: _small, ...answer }) => answer),
        candidates: candidates.map(nameOf),
        note: notes.length ? proseFor(model.metadata, model.classSources, [])(notes.join(' ')) : null,
    };
}

function versionOf({ model }: FindingsInput, plugin: string): Lookup['version'] {
    const source = Object.values(model.metadata.sources ?? {}).find((known) => known.name === plugin);
    return source?.version ? reportText(source.version) : null;
}

const nameOf = ({ name, kind, percent }: Entry): LookupName => ({ name: reportText(name), kind, percent: round(percent) });

/** What can be looked up, the most expensive first, without methods that only pass the tick on. */
export async function lookupNames(input: FindingsInput): Promise<LookupName[]> {
    const { entries } = await buildIndex(input);
    return entries.filter(({ passes }) => !passes).slice(0, MAX_NAMES).map(nameOf);
}
