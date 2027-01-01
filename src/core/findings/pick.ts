/**
 * Splits the busy time of one group of threads into problems that never overlap.
 *
 * Every sample is handed to at most one problem, so the rows can be added up. The
 * most specific explanation goes first: what a thread was stuck waiting for, then
 * the plugin that ran, then work that several parts of the server share, then one
 * method that is expensive wherever it is called from, and only then the part of
 * the server that the rest belongs to.
 *
 * @author Braydon (Rainnny)
 */
import { describeWait } from '../classify/waits/site.ts';
import { BLOCKED, RUNNING, UNCLEAR } from '../tree/calltree.ts';
import { stableName } from '../tree/names.ts';
import { AREAS, NESTED_AREAS, type AreaId, type ContextId } from './areas.ts';
import { highest } from './extremes.ts';
import type { Forest } from './forest.ts';
import { isSpark, outerClass, shortClass, shortMethod, type FrameTable } from './frames.ts';
import { findShared, outermostMatch } from './shared.ts';
import type { ProblemKind, WaitingFor } from './types.ts';

/** Below this share of the group a cost is not worth a row. */
export const MIN_SHARE = 0.03;
/** A method called from many places needs to be this expensive to get its own row. */
const SCATTERED_SHARE = 0.08;
/** The server's own loop is only named when its own code, not what it calls, costs this much. */
const LOOP_OWN_SHARE = 0.05;
/** An unnamed method this large gets split into its parts, if it has any. */
const SPLIT_SHARE = 0.15;
/** One type of entity gets its own row when it is this large, and this much of all entities. */
const TYPE_SHARE = 0.1;
const TYPE_DOMINANT = 0.4;
/** Waits this small next to the plugin's other cost are told as part of it. */
const MINOR_WAIT = 0.34;
/** One path holds "nearly all" of a cost from here. */
const DOMINANT = 0.8;
/** Shared methods given a row of their own at most. */
const SHARED_ROWS = 3;
/** spark measuring itself is only worth mentioning from here. */
const SPARK_SHARE = 0.1;
/** Costs without a row are only told down to this share, and this many of them. */
const UNLISTED_SHARE = 0.001;
const MAX_UNLISTED = 100;

/** What a row stands for, before it is described. */
export interface Pick {
    key: string;
    kind: ProblemKind;
    /** Sum over its samples. */
    cost: number;
    /** The samples: positions in the forest whose own cost belongs here. */
    samples: number[];
    /** For each sample, the outermost frame of this problem above it. */
    anchors: number[];
    /** Index into FrameTable.plugins, or -1. */
    plugin: number;
    area: AreaId | null;
    context: ContextId | null;
    /** The class or method the row is named after, when it has one. */
    subject: string | null;
}

export interface Picks {
    picks: Pick[];
    /** Cost no row explains. */
    unexplained: number;
    /** The largest pieces that stayed under the limit. */
    leftovers: Array<{ name: string; cost: number }>;
    sparkCost: number;
    /** What could have been a row but is none, largest first. */
    unlisted: Unlisted[];
    ownership: Ownership;
}

/** Whose each sample is, before anything was left out of the list or merged. */
export interface Ownership {
    /** The plugin responsible for each node, or -1. */
    pluginOf: Int32Array;
    /** What a sample waits for, and the plugin that waits. Null when it works. */
    waitOf(sample: number): { kind: WaitProblem; plugin: number } | null;
}

/** A cost that was too small for a row, came after the last one, or is told as part of another. */
export interface Unlisted {
    key: string;
    cost: number;
    /** The rows its samples count in, as positions in `picks`. */
    within: Array<{ pick: number; cost: number }>;
}

/** Where a sample would go, in one stage. */
interface Label {
    key: string;
    kind: ProblemKind;
    plugin: number;
    area: AreaId | null;
    context: ContextId | null;
    subject: string | null;
}

/** Labels by key, so the passes over the tree can compare numbers. */
class LabelSet {
    readonly labels: Label[] = [];
    private readonly ids = new Map<string, number>();

    idOf(key: string, create: () => Omit<Label, 'key'>): number {
        let id = this.ids.get(key);
        if (id === undefined) {
            id = this.labels.length;
            this.labels.push({ key, ...create() });
            this.ids.set(key, id);
        }
        return id;
    }
}

type WaitProblem = Extract<ProblemKind, 'lock' | WaitingFor>;

const WAIT_KINDS: Record<string, WaitProblem> = {
    lock: 'lock',
    chunk: 'chunk',
    future: 'future',
    database: 'database',
    network: 'network',
    file: 'file',
    other: 'other-wait',
};

/**
 * The plugin responsible for each node: the nearest one above it, or -1.
 *
 * A mod that wraps or replaces one of the game's calls sits above all of its work.
 * Where it calls the game again, whoever was responsible before it is again.
 */
export function nearestPlugins(forest: Forest, table: FrameTable): Int32Array {
    const nearest = new Int32Array(forest.count);
    for (let i = 0; i < forest.count; i++) {
        const facts = table.frames[forest.frame[i]!]!;
        const parent = forest.parent[i]!;
        const replaced = parent >= 0 && !facts.library && facts.plugin < 0 && table.frames[forest.frame[parent]!]!.replacement;
        if (facts.unwraps || replaced) {
            let up = parent;
            while (!replaced && up >= 0 && !table.frames[forest.frame[up]!]!.wrapper) {
                up = forest.parent[up]!;
            }
            const before = up >= 0 ? forest.parent[up]! : -1;
            nearest[i] = before >= 0 ? nearest[before]! : -1;
            continue;
        }
        nearest[i] = facts.plugin >= 0 ? facts.plugin : facts.endsPlugin || parent < 0 ? -1 : nearest[parent]!;
    }
    return nearest;
}

/**
 * Splits a group's samples into at most `limit` problems and an honest rest.
 *
 * On threads where a plugin that waits holds others up, `holdUpMs` is how much of
 * it matters. Such waits then come first and stay rows of their own, whatever share
 * they have: what they cost is the time of others, which no share shows.
 */
export function pickProblems(forest: Forest, table: FrameTable, limit: number, holdUpMs: number | null = null): Picks {
    const { count, parent, frame, cost, total } = forest;
    const taken = new Uint8Array(count);
    const plugins = nearestPlugins(forest, table);
    const picks: Pick[] = [];
    const smallest = total * MIN_SHARE;
    /** What each stage had to choose from, to tell afterwards what became of the rest. */
    const stages: Array<{ labels: Label[]; labelOf: Int32Array; costs: Float64Array }> = [];
    /** The stage that took each sample. */
    const takenIn = new Uint8Array(count).fill(255);

    /** Turns every label worth a row into one, and takes its samples. */
    const take = (labels: Label[], labelOf: Int32Array, anchorOf: Int32Array, least: (label: Label) => number): void => {
        const costs = new Float64Array(labels.length);
        for (let i = 0; i < count; i++) {
            if (labelOf[i]! >= 0 && !taken[i]) {
                costs[labelOf[i]!]! += cost[i]!;
            }
        }
        const stage = stages.push({ labels, labelOf, costs }) - 1;
        const chosen = labels.map((label, id): Pick | null =>
            costs[id]! > 0 && costs[id]! >= least(label) ? { ...label, cost: costs[id]!, samples: [], anchors: [] } : null);
        for (let i = 0; i < count; i++) {
            const pick = labelOf[i]! >= 0 && !taken[i] && cost[i]! > 0 ? chosen[labelOf[i]!] : null;
            if (pick) {
                pick.samples.push(i);
                pick.anchors.push(anchorOf[i]!);
                taken[i] = 1;
                takenIn[i] = stage;
            }
        }
        picks.push(...chosen.filter((pick) => pick !== null));
    };

    // ---- waits, by what is waited for ----
    const waitLabelOf = new Int32Array(count).fill(-1);
    const waitsOf: Array<{ kind: WaitProblem; plugin: number }> = [];
    {
        const set = new LabelSet();
        const labelOf = waitLabelOf;
        const anchorOf = new Int32Array(count).fill(-1);
        // the frames above the site are the same for every sample beneath it
        const labelOfSite = new Map<number, number>();
        for (let i = 0; i < count; i++) {
            const owner = forest.owners[i]!;
            const node = forest.index[i]!;
            const state = owner.state[node]!;
            if (cost[i]! <= 0 || owner.waitFrame[node]! < 0 || state === RUNNING) {
                continue;
            }
            const site = forest.positions.get(owner)![owner.waitFrame[node]!]!;
            let label = state === BLOCKED ? labelOfSite.get(site) : undefined;
            if (label === undefined) {
                const wait = describeWait(owner, node);
                if (!wait) {
                    continue;
                }
                const unclear = state === UNCLEAR;
                const kind: WaitProblem = unclear ? 'unclear-wait' : WAIT_KINDS[wait.kind] ?? 'other-wait';
                const siteClass = outerClass(wait.site.className);
                const plugin = plugins[site]!;
                // everybody queueing for one class is one problem. Any other wait belongs to whoever asked
                const subject = kind === 'lock' ? siteClass
                    : plugin >= 0 ? table.plugins[plugin]!.name
                    : `${wait.site.className}#${wait.site.methodName}`;
                label = set.idOf(`${kind}:${stableName(subject)}`, () => ({
                    kind,
                    plugin: kind === 'lock' ? table.frames[forest.frame[site]!]!.plugin : plugin,
                    area: null,
                    context: null,
                    subject: kind === 'lock' || plugin < 0 ? shortClass(subject) : null,
                }));
                waitsOf[label] ??= { kind, plugin };
                if (!unclear) {
                    labelOfSite.set(site, label);
                }
            }
            labelOf[i] = label;
            anchorOf[i] = site;
        }
        take(set.labels, labelOf, anchorOf, (label) => (holdUpMs !== null && isHoldUp(label) ? Math.min(smallest, holdUpMs) : smallest));
    }

    // ---- plugins and mods, with the server work they trigger ----
    let sparkCost = 0;
    {
        const labels = table.plugins.map((plugin, id): Label =>
            ({ key: `plugin:${plugin.name}`, kind: 'plugin', plugin: id, area: null, context: null, subject: null }));
        const anchorOf = new Int32Array(count).fill(-1);
        for (let i = 0; i < count; i++) {
            const above = parent[i]!;
            if (plugins[i]! < 0) {
                continue;
            }
            anchorOf[i] = above >= 0 && plugins[above] === plugins[i] ? anchorOf[above]! : i;
            if (!taken[i] && isSpark(table.plugins[plugins[i]!]!.name)) {
                sparkCost += cost[i]!;
            }
        }
        take(labels, plugins, anchorOf, (label) => (isSpark(table.plugins[label.plugin]!.name) ? total * SPARK_SHARE : smallest));
    }

    // ---- known work inside other work, over all who call it ----
    const inServer = Int32Array.from(plugins, (plugin) => (plugin >= 0 ? -1 : 0));
    for (const area of NESTED_AREAS) {
        const anchorOf = outermostMatch(forest, (id) => {
            const { place } = table.frames[id]!;
            return place?.type === 'area' && place.area === area;
        });
        const labelOf = inServer.map((label, i) => (anchorOf[i]! >= 0 ? label : -1));
        take([{ key: `area:${area}`, kind: 'server', plugin: -1, area, context: null, subject: null }], labelOf, anchorOf, () => smallest);
    }

    // ---- the server's own work ----
    const opened = new Set<number>();
    let units = labelUnits(forest, table, plugins, opened);
    for (let round = 0; round < 24; round++) {
        if (!openLargeUnits(forest, table, units, taken, opened)) {
            break;
        }
        units = labelUnits(forest, table, plugins, opened);
    }

    // one method that is expensive from many places, or the loop's own code
    {
        const holder = ownHolders(forest, table);
        const own = new Map<number, { cost: number; byUnit: Map<number, number> }>();
        for (let i = 0; i < count; i++) {
            const at = holder[i]!;
            if (taken[i] || cost[i]! <= 0 || at < 0) {
                continue;
            }
            const id = table.frames[forest.frame[at]!]!.keyId;
            let entry = own.get(id);
            if (!entry) {
                own.set(id, entry = { cost: 0, byUnit: new Map() });
            }
            entry.cost += cost[i]!;
            entry.byUnit.set(units.labelOf[i]!, (entry.byUnit.get(units.labelOf[i]!) ?? 0) + cost[i]!);
        }
        const hot = new Map<number, number>();
        const labels: Label[] = [];
        for (const [id, entry] of own) {
            const outside = entry.byUnit.get(-1) ?? 0;
            const concentrated = highest([...entry.byUnit].filter(([unit]) => unit >= 0).map(([, value]) => value), 0);
            const facts = table.frames[id]!;
            const scattered = entry.cost >= total * SCATTERED_SHARE && concentrated < entry.cost * DOMINANT;
            const loop = outside >= total * LOOP_OWN_SHARE && facts.plugin < 0;
            if (scattered || loop) {
                hot.set(id, labels.length);
                labels.push({ key: `method:${stableName(facts.key)}`, kind: 'hot-method', plugin: -1, area: null, context: null, subject: shortMethod(facts) });
            }
        }
        if (labels.length) {
            const labelOf = new Int32Array(count).fill(-1);
            for (let i = 0; i < count; i++) {
                labelOf[i] = holder[i]! >= 0 ? hot.get(table.frames[forest.frame[holder[i]!]!]!.keyId) ?? -1 : -1;
            }
            take(labels, labelOf, holder, () => smallest);
        }
    }
    // the same without a name for it: everything beneath one method, asked for by several rows
    for (let i = 0; i < SHARED_ROWS; i++) {
        const rowOf = (at: number): string => {
            const context = units.contextOf[at]!;
            const label = units.labelOf[at]!;
            return TYPED.has(context) || label < 0 ? `rest:${context}` : units.set.labels[label]!.key;
        };
        const id = findShared(forest, table, (at) => !taken[at] && plugins[at]! < 0, rowOf);
        if (id < 0) {
            break;
        }
        const facts = table.frames[id]!;
        const anchorOf = outermostMatch(forest, (frameId) => table.frames[frameId]!.keyId === id);
        const labelOf = inServer.map((label, at) => (anchorOf[at]! >= 0 ? label : -1));
        take([{ key: `shared:${stableName(facts.key)}`, kind: 'shared-method', plugin: -1, area: null, context: null, subject: shortMethod(facts) }], labelOf, anchorOf, () => smallest);
    }

    // a list of ten entity types says less than "entities, mostly these"
    const byContext = new Map<ContextId | null, number>();
    for (let i = 0; i < count; i++) {
        if (!taken[i] && plugins[i]! < 0) {
            byContext.set(units.contextOf[i]!, (byContext.get(units.contextOf[i]!) ?? 0) + cost[i]!);
        }
    }
    take(units.set.labels, units.labelOf, units.anchorOf, (label) =>
        TYPED.has(label.context) ? Math.max(total * TYPE_SHARE, (byContext.get(label.context) ?? 0) * TYPE_DOMINANT) : smallest);

    // ---- what is left of each part of the tick ----
    const leftover = leftoverNames(forest, table, plugins, units);
    {
        const set = new LabelSet();
        const labelOf = new Int32Array(count).fill(-1);
        const anchorOf = new Int32Array(count).fill(-1);
        for (let i = 0; i < count; i++) {
            const context = units.contextOf[i]!;
            if (taken[i] || cost[i]! <= 0) {
                continue;
            }
            if (plugins[i]! >= 0) {
                if (!isSpark(table.plugins[plugins[i]!]!.name)) {
                    labelOf[i] = set.idOf('rest:plugins', () => ({ kind: 'small-plugins', plugin: -1, area: null, context: null, subject: null }));
                }
            } else if (context !== null) {
                labelOf[i] = set.idOf(`rest:${context}`, () => ({ kind: 'rest', plugin: -1, area: null, context, subject: null }));
            }
            anchorOf[i] = units.anchorOf[i]! >= 0 ? units.anchorOf[i]! : i;
        }
        take(set.labels, labelOf, anchorOf, () => smallest);
    }

    const first = (pick: Pick): number => (holdUpMs !== null && isHoldUp(pick) ? 1 : 0);
    const ranked = (holdUpMs === null ? mergeMinorWaits(picks) : picks).sort((a, b) => first(b) - first(a) || b.cost - a.cost);
    const kept = ranked.slice(0, limit).sort((a, b) => first(b) - first(a) || Number(isSpread(a)) - Number(isSpread(b)) || b.cost - a.cost);
    for (const dropped of ranked.slice(limit)) {
        for (const i of dropped.samples) {
            taken[i] = 0;
        }
    }

    /** What was a candidate for a row in some stage and is no row now, and the rows its samples went to. */
    const findUnlisted = (): Unlisted[] => {
        const rowOf = new Int32Array(count).fill(-1);
        kept.forEach((pick, row) => pick.samples.forEach((sample) => rowOf[sample] = row));
        const known = new Set(kept.map(({ key }) => key));
        const found: Unlisted[] = [];
        stages.forEach(({ labels, labelOf, costs }, stage) => {
            const missing = labels.map(({ key, plugin }, id) => {
                if (known.has(key) || costs[id]! < total * UNLISTED_SHARE || costs[id]! <= 0 || (plugin >= 0 && isSpark(table.plugins[plugin]!.name))) {
                    return null;
                }
                known.add(key);
                return { key, cost: costs[id]!, rows: new Map<number, number>() };
            });
            for (let i = 0; i < count; i++) {
                const entry = labelOf[i]! >= 0 && takenIn[i]! >= stage && cost[i]! > 0 && rowOf[i]! >= 0 ? missing[labelOf[i]!] : null;
                entry?.rows.set(rowOf[i]!, (entry.rows.get(rowOf[i]!) ?? 0) + cost[i]!);
            }
            found.push(...missing.flatMap((entry) => (entry ? [{ key: entry.key, cost: entry.cost, within: [...entry.rows].filter(([, value]) => value >= total * UNLISTED_SHARE).map(([pick, value]) => ({ pick, cost: value })) }] : [])));
        });
        return found.sort((a, b) => b.cost - a.cost).slice(0, MAX_UNLISTED);
    };

    let unexplained = 0;
    const byName = new Map<string, number>();
    for (let i = 0; i < count; i++) {
        if (taken[i] || cost[i]! <= 0) {
            continue;
        }
        unexplained += cost[i]!;
        const name = leftover(i);
        byName.set(name, (byName.get(name) ?? 0) + cost[i]!);
    }
    const leftovers = [...byName].map(([name, value]) => ({ name, cost: value })).sort((a, b) => b.cost - a.cost).slice(0, 3);
    return { picks: kept, unexplained, leftovers, sparkCost, unlisted: findUnlisted(), ownership: { pluginOf: plugins, waitOf: (sample) => waitsOf[waitLabelOf[sample]!] ?? null } };
}

/**
 * Whether a row adds up many small costs. Those need many changes to win back, so
 * they follow the rows with one clear cause.
 */
export const isSpread = ({ kind }: Pick): boolean => kind === 'rest' || kind === 'small-plugins';

/** Whether a plugin waits here for something the report can name. */
export const isHoldUp = ({ kind, plugin }: { kind: ProblemKind; plugin: number }): boolean => plugin >= 0 && HOLD_UPS.has(kind);

const HOLD_UPS: ReadonlySet<ProblemKind> = new Set(Object.values(WAIT_KINDS));

/** Parts of the tick whose units are types of things, not methods. */
const TYPED: ReadonlySet<ContextId | null> = new Set<ContextId | null>(['entities', 'block-entities']);

/** Tells a plugin's small waits as part of its own row instead of as a problem beside it. */
function mergeMinorWaits(picks: Pick[]): Pick[] {
    return picks.filter((wait) => {
        const own = picks.find((pick) => pick.kind === 'plugin' && pick.plugin === wait.plugin);
        if (wait.plugin < 0 || !own || own === wait || wait.kind === 'lock' || wait.cost > own.cost * MINOR_WAIT) {
            return true;
        }
        own.cost += wait.cost;
        // one by one, because a list this long does not fit into the arguments of a call
        wait.samples.forEach((sample, i) => {
            own.samples.push(sample);
            own.anchors.push(wait.anchors[i]!);
        });
        return false;
    });
}

interface Units {
    set: LabelSet;
    labelOf: Int32Array;
    anchorOf: Int32Array;
    /** The part of the tick each node is in, named or not. */
    contextOf: Array<ContextId | null>;
}

/**
 * Cuts the server's work into units: the first frame on each path that is neither
 * passed through nor plumbing. An entity's unit is its class, whatever it does,
 * and a feature of a server fork is one unit with all its methods. Players are
 * entities to the server, but what helps against many cows does not help here.
 */
function labelUnits(forest: Forest, table: FrameTable, plugins: Int32Array, opened: ReadonlySet<number>): Units {
    const { count, parent, frame } = forest;
    const set = new LabelSet();
    const labelOf = new Int32Array(count).fill(-1);
    const anchorOf = new Int32Array(count).fill(-1);
    const contextOf = new Array<ContextId | null>(count).fill(null);
    for (let i = 0; i < count; i++) {
        const above = parent[i]!;
        const facts = table.frames[frame[i]!]!;
        const context = above >= 0 ? contextOf[above]! : null;
        contextOf[i] = facts.place?.type === 'pass' && facts.place.context !== null ? facts.place.context : context;
        const player = facts.place?.type === 'area' && facts.place.area === 'players';
        if (player && context === 'entities') {
            contextOf[i] = null;
        }
        if (plugins[i]! >= 0) {
            continue;
        }
        if (above >= 0 && labelOf[above]! >= 0 && !(player && context === 'entities')) {
            labelOf[i] = labelOf[above]!;
            anchorOf[i] = anchorOf[above]!;
            continue;
        }
        if (facts.library || facts.plugin >= 0 || facts.place?.type === 'pass' || opened.has(table.frames[frame[i]!]!.keyId)) {
            continue;
        }
        anchorOf[i] = i;
        if (facts.place?.type === 'area') {
            const area = facts.place.area;
            labelOf[i] = set.idOf(`area:${area}`, () => ({ kind: 'server', plugin: -1, area, context: null, subject: null }));
        } else if (context !== null && TYPED.has(context)) {
            const name = shortClass(outerClass(facts.className));
            labelOf[i] = set.idOf(`${context}:${name}`, () => ({ kind: 'server', plugin: -1, area: null, context, subject: name }));
        } else if (facts.feature) {
            const owner = outerClass(facts.className);
            labelOf[i] = set.idOf(`class:${owner}`, () => ({ kind: 'server', plugin: -1, area: null, context, subject: shortClass(owner) }));
        } else {
            const subject = shortMethod(facts);
            labelOf[i] = set.idOf(`method:${stableName(facts.key)}`, () => ({ kind: 'server', plugin: -1, area: null, context, subject }));
        }
    }
    return { set, labelOf, anchorOf, contextOf };
}

/**
 * Passes through unnamed methods that only wrap other work, so a fork's own
 * scheduler does not become the largest "problem". Returns whether any was found.
 */
function openLargeUnits(forest: Forest, table: FrameTable, units: Units, taken: Uint8Array, opened: Set<number>): boolean {
    const { count, parent, frame, cost, total } = forest;
    const { labels } = units.set;
    const costs = new Float64Array(labels.length);
    /** Cost beneath a frame this module has a name for. */
    const named = new Float64Array(labels.length);
    const isNamed = new Uint8Array(count);
    const child = new Int32Array(count).fill(-1);
    const childCosts = labels.map(() => new Map<number, number>());

    for (let i = 0; i < count; i++) {
        const label = units.labelOf[i]!;
        if (label < 0) {
            continue;
        }
        const above = parent[i]!;
        const anchor = units.anchorOf[i]!;
        const facts = table.frames[frame[i]!]!;
        const inside = i !== anchor;
        isNamed[i] = inside && (isNamed[above] === 1 || facts.place !== null) ? 1 : 0;
        if (inside) {
            const first = table.frames[frame[anchor]!]!;
            // a feature is told as a whole, so only what it calls outside itself can split it
            const same = labels[label]!.key.startsWith('class:') ? outerClass(facts.className) === outerClass(first.className) : facts.key === first.key;
            child[i] = child[above]! >= 0 ? child[above]! : facts.library || same ? -1 : table.frames[frame[i]!]!.keyId;
        }
        if (taken[i] || cost[i]! <= 0) {
            continue;
        }
        costs[label]! += cost[i]!;
        if (isNamed[i]) {
            named[label]! += cost[i]!;
        }
        if (child[i]! >= 0) {
            const map = childCosts[label]!;
            map.set(child[i]!, (map.get(child[i]!) ?? 0) + cost[i]!);
        }
    }

    let changed = false;
    labels.forEach((label, id) => {
        const size = costs[id]!;
        if (!/^(method|class):/.test(label.key) || size < total * MIN_SHARE) {
            return;
        }
        const children = [...childCosts[id]!.values()].sort((a, b) => b - a);
        const large = children.filter((value) => value >= total * MIN_SHARE);
        const splits = large.length >= 2 && large.reduce((all, value) => all + value, 0) >= size * 0.6;
        const wraps = (children[0] ?? 0) >= size * DOMINANT;
        if (named[id]! >= size * 0.5 || (size >= total * SPLIT_SHARE && (splits || wraps))) {
            for (let i = 0; i < count; i++) {
                if (units.labelOf[i] === id && units.anchorOf[i] === i) {
                    opened.add(table.frames[frame[i]!]!.keyId);
                }
            }
            changed = true;
        }
    });
    return changed;
}

/** For each node, the nearest frame above it (or itself) that is not plumbing: whose own cost it is. */
export function ownHolders(forest: Forest, table: FrameTable): Int32Array {
    const holder = new Int32Array(forest.count);
    for (let i = 0; i < forest.count; i++) {
        holder[i] = table.frames[forest.frame[i]!]!.library ? (forest.parent[i]! >= 0 ? holder[forest.parent[i]!]! : -1) : i;
    }
    return holder;
}

/** Names for the cost no row explains, so the rest can still be looked into. */
function leftoverNames(forest: Forest, table: FrameTable, plugins: Int32Array, units: Units): (at: number) => string {
    return (at) => {
        if (plugins[at]! >= 0) {
            return table.plugins[plugins[at]!]!.name;
        }
        const label = units.labelOf[at]!;
        // a scheduler only says that something was started, so what it started is named
        if (label >= 0 && !table.frames[forest.frame[units.anchorOf[at]!]!]!.dispatch) {
            const { subject, area } = units.set.labels[label]!;
            return subject ?? (area ? AREAS[area].title : 'other');
        }
        for (let up = at; up >= 0; up = forest.parent[up]!) {
            const facts = table.frames[forest.frame[up]!]!;
            if (!facts.library && !facts.dispatch) {
                return shortMethod(facts);
            }
        }
        return label >= 0 ? 'Starting tasks and events' : 'Java and native code';
    };
}
