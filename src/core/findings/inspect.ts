/**
 * Looks inside one picked problem: which methods hold its samples, who called
 * them, and whether it was there the whole time.
 *
 * @author Braydon (Rainnny)
 */
import type { Rule } from '../rules/index.ts';
import { addSelf } from '../tree/calltree.ts';
import { highest, lowest } from './extremes.ts';
import type { Forest } from './forest.ts';
import { outerClass, shortMethod, type FrameFacts, type FrameTable } from './frames.ts';
import type { Pick } from './pick.ts';
import type { Deviation, Evidence, Part } from './types.ts';

/** Parts smaller than this say nothing about a problem. */
const MIN_PART = 0.05;
/** A window needs this many samples before a share of it means anything. */
const MIN_WINDOW_SAMPLES = 100;
/** A frame holding this much of a problem is on "nearly every" path. */
const DOMINANT = 0.8;
/** A rule must match more than this much of a problem to explain it. */
export const RULE_COVERAGE = 0.6;
/** Methods below this share cannot make a rule cover most of a problem. */
const RULE_FRAME_SHARE = 0.02;

/** Adds up a problem's cost by a name. Largest first, at most three. */
export function tally(forest: Forest, pick: Pick, nameOf: (sample: number, anchor: number) => string | null): Part[] {
    const costs = new Map<string, number>();
    pick.samples.forEach((sample, i) => {
        const name = nameOf(sample, pick.anchors[i]!);
        if (name !== null) {
            costs.set(name, (costs.get(name) ?? 0) + forest.cost[sample]!);
        }
    });
    return [...costs]
        .map(([name, cost]) => ({ name, percentOfProblem: (cost / pick.cost) * 100 }))
        .filter((part) => part.percentOfProblem >= MIN_PART * 100)
        .sort((a, b) => b.percentOfProblem - a.percentOfProblem)
        .slice(0, 3);
}

/** What some samples cost in each minute. */
export function costByWindow(forest: Forest, samples: number[], windowCount: number): Float64Array {
    const byWindow = new Float64Array(windowCount);
    for (const sample of samples) {
        addSelf(byWindow, forest.owners[sample]!, forest.index[sample]!);
    }
    return byWindow;
}

/** The nearest method above `at` a person would name, outside the class of `at`. */
export function callerOf(forest: Forest, table: FrameTable, at: number): FrameFacts | null {
    const own = outerClass(table.frames[forest.frame[at]!]!.className);
    for (let up = forest.parent[at]!; up >= 0; up = forest.parent[up]!) {
        const facts = table.frames[forest.frame[up]!]!;
        if (!facts.library && !facts.dispatch && outerClass(facts.className) !== own) {
            return facts;
        }
    }
    return null;
}

/** Samples and the sum of their costs. */
export interface SampledCost {
    cost: number;
    samples: number[];
}

/** Scratch space shared by the problems of one group. */
export interface Inspector {
    /** The method nearly all of the problem goes through, and what it splits into. */
    breakdown(pick: Pick): { deepest: FrameFacts | null; parts: Part[]; frames: Array<{ id: number; share: number }> };
    /** How much of the problem a rule matches, 0..1. */
    coverage(pick: Pick, rule: Rule, frames: Array<{ id: number; share: number }>): number;
    /** Whether the problem was there in each minute. */
    windows(pick: Pick): Evidence['windows'];
    /** How much the problem differs between minutes. Null with fewer than two. */
    deviation(cost: SampledCost): Deviation | null;
}

/** Standard error of the mean. Null with fewer than two values. */
export function standardError(values: number[]): number | null {
    if (values.length < 2) {
        return null;
    }
    const mean = values.reduce((all, value) => all + value, 0) / values.length;
    const variance = values.reduce((all, value) => all + (value - mean) ** 2, 0) / (values.length - 1);
    return Math.sqrt(variance / values.length);
}

/**
 * Prepares the passes over a group's call trees. `samplesPerCost` turns cost into
 * samples, and `lengths` holds the ticks or ms of each minute.
 */
export function createInspector(forest: Forest, table: FrameTable, windowCount: number, samplesPerCost: number, lengths: number[] = []): Inspector {
    const inside = new Float64Array(forest.count);
    const own = new Float64Array(forest.count);
    const openUntil = new Int32Array(table.frames.length);
    const child = new Int32Array(forest.count);
    const lastMatch = new Int32Array(forest.count);

    const totalByWindow = new Float64Array(windowCount);
    for (let i = 0; i < forest.count; i++) {
        if (forest.cost[i]! > 0) {
            addSelf(totalByWindow, forest.owners[i]!, forest.index[i]!);
        }
    }

    /** The outermost stretches of the tree that hold the problem. */
    const stretches = (pick: Pick): Array<[number, number]> => {
        const starts = [...new Set(pick.anchors)].sort((a, b) => a - b);
        const out: Array<[number, number]> = [];
        for (const start of starts) {
            if (!out.length || start >= out.at(-1)![1]) {
                out.push([start, forest.end[start]!]);
            }
        }
        return out;
    };

    /** The problem's share in each minute with enough data, in percent, and its cost per tick or ms. */
    const minutesOf = (pick: SampledCost): { shares: number[]; rates: number[] } => {
        const byWindow = costByWindow(forest, pick.samples, windowCount);
        const shares: number[] = [];
        const rates: number[] = [];
        for (let w = 0; w < windowCount; w++) {
            if (totalByWindow[w]! * samplesPerCost >= MIN_WINDOW_SAMPLES) {
                shares.push((byWindow[w]! / totalByWindow[w]!) * 100);
                if (lengths[w]) {
                    rates.push(byWindow[w]! / lengths[w]!);
                }
            }
        }
        return { shares, rates };
    };

    const loadSamples = (pick: Pick): void => {
        for (const sample of pick.samples) {
            own[sample] = forest.cost[sample]!;
        }
    };
    const clearSamples = (pick: Pick): void => {
        for (const sample of pick.samples) {
            own[sample] = 0;
        }
    };

    return {
        breakdown(pick) {
            const ranges = stretches(pick);
            loadSamples(pick);
            const costs = new Map<number, number>();
            for (const [start, end] of ranges) {
                for (let i = start; i < end; i++) {
                    inside[i] = own[i]!;
                }
                for (let i = end - 1; i > start; i--) {
                    inside[forest.parent[i]!]! += inside[i]!;
                }
                for (let i = start; i < end; i++) {
                    const id = forest.frame[i]!;
                    // beneath itself, a method would count twice
                    if (inside[i]! > 0 && i >= openUntil[id]!) {
                        openUntil[id] = forest.end[i]!;
                        costs.set(id, (costs.get(id) ?? 0) + inside[i]!);
                    }
                }
            }
            for (const id of costs.keys()) {
                openUntil[id] = 0;
            }

            const frames = [...costs].map(([id, cost]) => ({ id, share: cost / pick.cost })).filter(({ share }) => share >= RULE_FRAME_SHARE);
            const dominant = frames.filter(({ id, share }) => share >= DOMINANT && !table.frames[id]!.library);
            const deepest = dominant.reduce<(typeof frames)[number] | null>((best, frame) => (!best || frame.share <= best.share ? frame : best), null);

            // what the deepest shared method calls, looking through plumbing
            const parts = new Map<string, number>();
            for (const [start, end] of deepest ? ranges : []) {
                for (let i = start; i < end; i++) {
                    const above = i > start ? child[forest.parent[i]!]! : -2;
                    const id = forest.frame[i]!;
                    // -2 above the method, -1 in it, otherwise the part
                    child[i] = above >= 0 ? above : id === deepest!.id ? -1 : above === -1 && !table.frames[id]!.library ? id : above;
                    if (own[i]! > 0 && child[i]! >= 0) {
                        const name = shortMethod(table.frames[child[i]!]!);
                        parts.set(name, (parts.get(name) ?? 0) + own[i]!);
                    }
                }
            }
            clearSamples(pick);
            return {
                deepest: deepest ? table.frames[deepest.id]! : null,
                parts: [...parts]
                    .map(([name, cost]) => ({ name, percentOfProblem: (cost / pick.cost) * 100 }))
                    .filter((part) => part.percentOfProblem >= MIN_PART * 100)
                    .sort((a, b) => b.percentOfProblem - a.percentOfProblem)
                    .slice(0, 3),
                frames,
            };
        },

        coverage(pick, rule, frames) {
            if (rule.wait && rule.wait === pick.kind) {
                return 1;
            }
            const { trace, under } = rule;
            if (!trace) {
                return 0;
            }
            const keyOf = (id: number): string => `${table.frames[id]!.className}#${table.frames[id]!.methodName}`;
            const matching = new Set(frames.filter(({ id }) => trace.test(keyOf(id))).map(({ id }) => id));
            const most = frames.reduce((all, { id, share }) => all + (matching.has(id) ? share : 0), 0);
            if (most < RULE_COVERAGE) {
                return 0;
            }
            const callers = new Map<number, boolean>();
            const isCalled = (at: number): boolean => {
                for (let up = forest.parent[at]!; under && up >= 0; up = forest.parent[up]!) {
                    const id = forest.frame[up]!;
                    let matches = callers.get(id);
                    if (matches === undefined) {
                        callers.set(id, matches = under.test(keyOf(id)));
                    }
                    if (matches) {
                        return true;
                    }
                }
                return !under;
            };

            loadSamples(pick);
            let covered = 0;
            for (const [start, end] of stretches(pick)) {
                for (let i = start; i < end; i++) {
                    // depth of the innermost match on the path, or -1
                    lastMatch[i] = matching.has(forest.frame[i]!) && isCalled(i) ? forest.depth[i]! : i > start ? lastMatch[forest.parent[i]!]! : -1;
                    if (own[i]! > 0 && lastMatch[i]! >= 0 && forest.depth[i]! - lastMatch[i]! < (rule.maxDepth ?? Infinity)) {
                        covered += own[i]!;
                    }
                }
            }
            clearSamples(pick);
            return covered / pick.cost;
        },

        windows(pick) {
            const { shares } = minutesOf(pick);
            if (shares.length < 2) {
                return null;
            }
            // half of its usual share still counts as being there
            const needed = (pick.cost / forest.total) * 100 * 0.5;
            return {
                present: shares.filter((share) => share >= needed).length,
                of: shares.length,
                lowestPercent: lowest(shares),
                highestPercent: highest(shares),
            };
        },

        deviation(pick) {
            const { shares, rates } = minutesOf(pick);
            const percent = standardError(shares);
            if (percent === null) {
                return null;
            }
            const mean = rates.reduce((all, rate) => all + rate, 0) / rates.length;
            const ofRate = standardError(rates);
            // without the length of the minutes, the share is the best guess
            const relative = ofRate !== null && mean > 0 ? ofRate / mean : percent / ((pick.cost / forest.total) * 100);
            return { percent, ratePercent: relative * 100 };
        },
    };
}
