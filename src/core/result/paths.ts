/**
 * The heaviest call paths of one problem: who asked for it, and what it did.
 *
 * Java's own and other library code is left out, and small branches are cut, so
 * that the answer fits on a page. What was cut is part of the answer.
 *
 * @author Braydon (Rainnny)
 */
import type { GroupSamples } from '../findings/index.ts';
import type { Forest } from '../findings/forest.ts';
import { outerClass, shortMethod, type FrameTable } from '../findings/frames.ts';
import type { Pick } from '../findings/pick.ts';
import type { Model, Thread } from '../format/types.ts';
import { IDLE, perFrame, RUNNING } from '../tree/calltree.ts';
import { reportText } from './text.ts';
import type { CallPaths, InsideLock, PathNode } from './types.ts';

/** Methods shown in each of the two trees. */
const MAX_METHODS = 30;
/** Smaller branches than this say nothing about a problem. */
const MIN_PERCENT = 2;
/** Every method is shown this close to the problem. Further away only those where paths part. */
const NEAR = 6;
/** A call that takes this much of its caller's cost is its only way on. */
const ONLY_WAY = 0.98;
const LOCK_METHODS = 5;
const LOCK_CALLERS = 3;

interface Branch {
    /** Frame number, by which equal methods are merged. */
    id: number;
    cost: number;
    own: number;
    skipped: number;
    calls: Map<number, Branch>;
}

const branch = (id: number, skipped: number): Branch => ({ id, cost: 0, own: 0, skipped, calls: new Map() });

/** Adds a cost along a path of frames. The first is always shown, library code after it is not. */
function addPath(root: Branch, path: number[], cost: number, table: FrameTable): Branch {
    let at = root;
    let skipped = 0;
    at.cost += cost;
    for (const frame of path) {
        const { keyId, library } = table.frames[frame]!;
        if (keyId === at.id) {
            continue;
        }
        if (library && at !== root) {
            skipped++;
            continue;
        }
        let next = at.calls.get(keyId);
        if (!next) {
            at.calls.set(keyId, next = branch(keyId, skipped));
        }
        next.cost += cost;
        at = next;
        skipped = 0;
    }
    return at;
}

/** The heaviest methods of a tree, and the percent on branches that were cut. */
function heaviest(root: Branch, table: FrameTable): { nodes: PathNode[]; cut: number } {
    const percentOf = (cost: number): number => Math.round((cost / root.cost) * 1000) / 10;
    const nodes: PathNode[] = [];
    let cut = 0;
    let shown = 0;
    const waiting: Array<{ branch: Branch; into: PathNode[]; depth: number }> = [];
    const offer = (parent: Branch, into: PathNode[], depth: number): void => {
        for (const next of parent.calls.values()) {
            waiting.push({ branch: next, into, depth });
        }
        waiting.sort((a, b) => b.branch.cost - a.branch.cost);
    };
    offer(root, nodes, 0);
    for (let next = waiting.shift(); next; next = waiting.shift()) {
        if (shown >= MAX_METHODS || percentOf(next.branch.cost) < MIN_PERCENT) {
            cut += next.branch.cost;
            continue;
        }
        let { id, cost, own, skipped, calls } = next.branch;
        while (next.depth >= NEAR) {
            const onward = [...calls.values()].find((call) => call.cost >= cost * ONLY_WAY);
            if (!onward) {
                break;
            }
            cut += cost - own - onward.cost;
            skipped += 1 + onward.skipped;
            ({ id, cost, own, calls } = onward);
        }
        const node: PathNode = { method: reportText(shortMethod(table.frames[id]!)), percent: percentOf(cost), ownPercent: percentOf(own), skipped, calls: [] };
        next.into.push(node);
        shown++;
        offer({ id, cost, own, skipped, calls }, node.calls, next.depth + 1);
    }
    return { nodes, cut: percentOf(cut) };
}

/** The frames from `from` up to the start of the thread, or down from `top` to `from`. */
function framesUp(forest: Forest, from: number): number[] {
    const path: number[] = [];
    for (let up = from; up >= 0; up = forest.parent[up]!) {
        path.push(forest.frame[up]!);
    }
    return path;
}

function framesDown(forest: Forest, top: number, from: number): number[] {
    const path: number[] = [];
    for (let up = from; up >= 0; up = forest.parent[up]!) {
        path.push(forest.frame[up]!);
        if (up === top) {
            break;
        }
    }
    return path.reverse();
}

/** What every thread did inside a class other than queue for its lock. */
function insideLock(model: Model, table: FrameTable, lockedClass: string): InsideLock {
    interface Work { cost: number; threads: Map<string, number>; thread: Thread; node: number; most: number }
    const works = new Map<number, Work>();
    const factsOf = perFrame((className, methodName) => table.frames[table.idOf(className, methodName)]!);
    let working = 0;
    for (const thread of model.threads) {
        const facts = factsOf(thread.names);
        const isLocked = (node: number): boolean => outerClass(facts(thread.frame[node]!).className) === lockedClass;
        /** The outermost method of the class above each node, or -1. */
        const entry = new Int32Array(thread.count).fill(-1);
        for (const node of thread.order) {
            const parent = thread.parent[node]!;
            entry[node] = parent >= 0 && entry[parent]! >= 0 ? entry[parent]! : isLocked(node) ? node : -1;
            const cost = thread.selfTotal[node]!;
            const state = thread.state[node]!;
            const queues = state !== RUNNING && thread.waitFrame[node]! >= 0 && isLocked(thread.waitFrame[node]!);
            if (entry[node]! < 0 || cost <= 0 || state === IDLE || queues) {
                continue;
            }
            working += cost;
            const { keyId } = facts(thread.frame[entry[node]!]!);
            let work = works.get(keyId);
            if (!work) {
                works.set(keyId, work = { cost: 0, threads: new Map(), thread, node: entry[node]!, most: 0 });
            }
            work.cost += cost;
            work.threads.set(thread.name, (work.threads.get(thread.name) ?? 0) + cost);
            if (cost > work.most) {
                Object.assign(work, { thread, node: entry[node]!, most: cost });
            }
        }
    }
    const callers = ({ thread, node }: Work): string[] => {
        const names: string[] = [];
        for (let up = thread.parent[node]!; up >= 0 && names.length < LOCK_CALLERS; up = thread.parent[up]!) {
            const facts = factsOf(thread.names)(thread.frame[up]!);
            if (!facts.library) {
                names.push(shortMethod(facts));
            }
        }
        return names;
    };
    return {
        lockedClass: reportText(lockedClass),
        workingMs: Math.round(working),
        methods: [...works].sort(([, a], [, b]) => b.cost - a.cost).slice(0, LOCK_METHODS).map(([id, work]) => ({
            method: reportText(shortMethod(table.frames[id]!)),
            percent: Math.round((work.cost / working) * 1000) / 10,
            callers: callers(work).map(reportText),
            threads: [...work.threads].sort((a, b) => b[1] - a[1]).slice(0, LOCK_CALLERS).map(([name]) => reportText(name)),
        })),
    };
}

/** The call paths of a picked problem. */
export function callPaths(model: Model, { forest, table }: GroupSamples, pick: Pick): CallPaths {
    const above = branch(-1, 0);
    const below = branch(-1, 0);
    const pathsUp = new Map<number, number[]>();
    pick.samples.forEach((sample, i) => {
        const anchor = pick.anchors[i]!;
        const cost = forest.cost[sample]!;
        let up = pathsUp.get(anchor);
        if (!up) {
            const own = table.frames[forest.frame[anchor]!]!.keyId;
            up = framesUp(forest, forest.parent[anchor]!).filter((frame) => !table.frames[frame]!.library && table.frames[frame]!.keyId !== own);
            pathsUp.set(anchor, up);
        }
        addPath(above, up, cost, table);
        addPath(below, framesDown(forest, anchor, sample), cost, table).own += cost;
    });
    const callers = heaviest(above, table);
    const calls = heaviest(below, table);
    const site = table.frames[forest.frame[pick.anchors[0]!]!]!;
    return {
        above: callers.nodes,
        below: calls.nodes,
        cut: { underPercent: MIN_PERCENT, abovePercent: callers.cut, belowPercent: calls.cut },
        insideLock: pick.kind === 'lock' && model.mode === 'EXECUTION' ? insideLock(model, table, outerClass(site.className)) : null,
    };
}
