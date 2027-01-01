/**
 * How the server comes to run the code of a plugin: its timers, events and commands.
 *
 * The methods nearest to the samples are often small helpers that many features
 * share. What a developer can change is the feature that asked for them, and that
 * is the outermost method of the plugin. Many plugins send all their work through
 * a helper of their own, such as an event manager. Such a helper says nothing, so
 * it is looked through.
 *
 * @author Braydon (Rainnny)
 */
import type { Forest } from './forest.ts';
import { shortMethod, type FrameFacts, type FrameTable } from './frames.ts';
import type { StartKind, WorkStarts } from './types.ts';

const MAX_ENTRIES = 8;
/** A helper is only looked through when this much of the plugin goes through it. */
const HELPER_SHARE = 0.03;
/** A helper does nearly nothing itself: at least this much of its cost is in methods it calls. */
const PASSED_ON = 0.7;
/** It calls this many different methods, and none of them is most of it. */
const HELPER_TARGETS = 8;
const LARGEST_TARGET = 0.4;
/** Targets smaller than this share of the helper do not count. */
const LEAST_TARGET = 0.005;
/** One helper often calls the next. */
const HELPERS_IN_A_ROW = 5;
const ONLY_TARGET = 0.5;
/**
 * Names of methods that take work and run it. One of them is a helper however few
 * targets it has, as long as it does nothing itself. The work handed to a timer in
 * a constructor or a register method shows under the name of that method.
 */
const TAKES_WORK = /#(instrument|guard|wrap|invoke|dispatch|execute|schedule|submit|register|measure|timed|runTask|runAsync|runSync|runLater|runTimer|runFor)([A-Z]\w*)?$|#(new|<init>)$/;
const ALL_PASSED_ON = 0.9;

/** What a frame of the server above a plugin says about why it runs. */
const KINDS: Array<[StartKind, RegExp]> = [
    ['event', /(RegisteredListener|PluginManager\w*|EventManager|EventBus)#(callEvent|post|fire\w*)$|^org\.bukkit\.plugin\.(RegisteredListener|EventExecutor)\b/],
    ['task', /Scheduler\w*#|(Scheduled|Craft|Universe)Task#/],
    ['mob-goal', /GoalSelector|WrappedGoal#/],
    ['command', /^net\.minecraft\.commands\.|^com\.mojang\.brigadier\.|^org\.bukkit\.command\./],
    ['packet', /PacketListener|PacketHandler|Serverbound\w+Packet#|^io\.netty\./],
];

/** Reads the kind of a start from the nearest frame above it that shows one. */
function createKindReader(forest: Forest, table: FrameTable): (top: number) => StartKind {
    const ofFrame = new Map<number, StartKind | null>();
    const ofTop = new Map<number, StartKind>();
    return (top) => {
        const known = ofTop.get(top);
        if (known) {
            return known;
        }
        let found: StartKind = 'other';
        for (let up = forest.parent[top]!; up >= 0; up = forest.parent[up]!) {
            const facts = table.frames[forest.frame[up]!]!;
            let kind = ofFrame.get(facts.id);
            if (kind === undefined) {
                kind = facts.plugin >= 0 ? null
                    : KINDS.find(([, pattern]) => pattern.test(facts.key))?.[0] ?? (facts.place?.type === 'pass' && facts.place.context === 'events' ? 'event' : null);
                ofFrame.set(facts.id, kind);
            }
            if (kind) {
                found = kind;
                break;
            }
        }
        ofTop.set(top, found);
        return found;
    };
}

/** The plugin's own methods above each sample, outermost first, as positions in the forest. */
function pathsOf(forest: Forest, table: FrameTable, plugin: number, samples: number[]): Array<{ path: number[]; cost: number }> {
    return samples.flatMap((sample) => {
        const path: number[] = [];
        let last = -1;
        for (let up = sample; up >= 0; up = forest.parent[up]!) {
            const facts: FrameFacts = table.frames[forest.frame[up]!]!;
            if (facts.plugin === plugin) {
                if (facts.keyId !== last) {
                    path.push(up);
                }
                last = facts.keyId;
            } else if (facts.endsPlugin && path.length) {
                break;
            }
        }
        return path.length ? [{ path: path.reverse(), cost: forest.cost[sample]! }] : [];
    });
}

/** The methods of a plugin that only pass work on to many others. */
function findHelpers(keyAt: (at: number) => number, table: FrameTable, paths: Array<{ path: number[]; cost: number }>, total: number): Set<number> {
    const sums = new Map<number, number>();
    const targets = new Map<number, Map<number, number>>();
    for (const { path, cost } of paths) {
        const seen = new Set<number>();
        path.forEach((at, i) => {
            const key = keyAt(at);
            if (seen.has(key)) {
                return;
            }
            seen.add(key);
            sums.set(key, (sums.get(key) ?? 0) + cost);
            const next = path[i + 1];
            if (next !== undefined) {
                const map = targets.get(key) ?? new Map<number, number>();
                map.set(keyAt(next), (map.get(keyAt(next)) ?? 0) + cost);
                targets.set(key, map);
            }
        });
    }
    const passesOn = (key: number, depth = 0): boolean => {
        const sum = sums.get(key)!;
        const called = [...targets.get(key) ?? []].sort((a, b) => b[1] - a[1]);
        const passedOn = called.reduce((all, [, cost]) => all + cost, 0);
        if (!called.length || passedOn < sum * PASSED_ON) {
            return false;
        }
        if (passedOn >= sum * ALL_PASSED_ON && TAKES_WORK.test(table.frames[key]!.key)) {
            return true;
        }
        const [target, largest] = called[0]!;
        const counted = called.filter(([, cost]) => cost > sum * LEAST_TARGET);
        if (counted.length >= HELPER_TARGETS && largest < sum * LARGEST_TARGET) {
            return true;
        }
        return depth < HELPERS_IN_A_ROW && largest >= sum * ONLY_TARGET && target !== key && passesOn(target, depth + 1);
    };
    return new Set([...sums].filter(([key, cost]) => cost >= total * HELPER_SHARE && passesOn(key)).map(([key]) => key));
}

/** The starts of the samples given, which belong to one plugin. Null when there are none. `ticks` is null where no figure per tick can be given. */
export function workStarts(forest: Forest, table: FrameTable, plugin: number, samples: number[], ticks: number | null): WorkStarts | null {
    const paths = pathsOf(forest, table, plugin, samples);
    const total = paths.reduce((all, { cost }) => all + cost, 0);
    if (total <= 0) {
        return null;
    }
    const keyAt = (at: number): number => table.frames[forest.frame[at]!]!.keyId;
    const helpers = findHelpers(keyAt, table, paths, total);
    const kindOf = createKindReader(forest, table);
    const kinds = new Map<StartKind, number>();
    const entries = new Map<string, { name: string; kind: StartKind; cost: number }>();
    for (const { path, cost } of paths) {
        let at = 0;
        while (at + 1 < path.length && helpers.has(keyAt(path[at]!))) {
            at++;
        }
        const kind = kindOf(path[0]!);
        const name = shortMethod(table.frames[keyAt(path[at]!)]!);
        kinds.set(kind, (kinds.get(kind) ?? 0) + cost);
        const entry = entries.get(`${kind} ${name}`) ?? { name, kind, cost: 0 };
        entry.cost += cost;
        entries.set(`${kind} ${name}`, entry);
    }
    const ranked = [...entries.values()].sort((a, b) => b.cost - a.cost);
    return {
        kinds: [...kinds].sort((a, b) => b[1] - a[1]).map(([kind, cost]) => ({ kind, percentOfProblem: (cost / total) * 100 })),
        entries: ranked.slice(0, MAX_ENTRIES).map(({ name, kind, cost }) => ({
            name, kind, percentOfProblem: (cost / total) * 100, msPerTick: ticks ? cost / ticks : null,
        })),
        more: Math.max(0, ranked.length - MAX_ENTRIES),
    };
}
