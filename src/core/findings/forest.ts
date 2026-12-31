/**
 * The call trees of threads with one job, laid out for fast passes.
 *
 * Nodes are stored parents first, and the nodes beneath one follow it directly up
 * to its `end`. Every question the ranking asks is then one loop over arrays,
 * which keeps a report with 300,000 nodes well under a second.
 *
 * @author Braydon (Rainnny)
 */
import type { Node, Thread } from '../format/types.ts';
import type { FrameTable } from './frames.ts';

export interface Forest {
    count: number;
    nodes: Node[];
    /** The thread's own node list, which `waitFrame` indexes. */
    owners: Node[][];
    /** Each node's index in that list. */
    index: Int32Array;
    /** Position of each node in this layout, per thread list. */
    positions: Map<Node[], Int32Array>;
    frame: Int32Array;
    parent: Int32Array;
    /** One past the last node beneath this one. */
    end: Int32Array;
    /** The node's own cost, 0 for idle time. */
    cost: Float64Array;
    /** Sum of `cost`: the 100% of the ranking. */
    total: number;
    /** Time a game client spent waiting for the next frame, left out of `cost`. */
    pacing: number;
    /** 1 for nodes that ran while the server waited for its next tick. */
    between: Uint8Array;
    /** The part of `total` in those nodes. */
    betweenTotal: number;
}

export interface ForestOptions {
    /** Leaves out all waiting, so that the total is processor time. */
    runningOnly: boolean;
    /** Treats waiting for the next frame as idle, for game clients. */
    skipPacing: boolean;
}

const sum = (values: Float64Array): number => {
    let total = 0;
    for (let i = 0; i < values.length; i++) {
        total += values[i]!;
    }
    return total;
};

/** Lays out the call trees of the given threads. */
export function buildForest(threads: Thread[], table: FrameTable, options: ForestOptions): Forest {
    const size = threads.reduce((count, thread) => count + thread.nodes.length, 0);
    const forest: Forest = {
        count: 0,
        nodes: new Array<Node>(size),
        owners: new Array<Node[]>(size),
        index: new Int32Array(size),
        positions: new Map(),
        frame: new Int32Array(size),
        parent: new Int32Array(size),
        end: new Int32Array(size),
        cost: new Float64Array(size),
        total: 0,
        pacing: 0,
        between: new Uint8Array(size),
        betweenTotal: 0,
    };
    const paced = new Uint8Array(size);

    for (const thread of threads) {
        const position = new Int32Array(thread.nodes.length).fill(-1);
        forest.positions.set(thread.nodes, position);
        const stack = [...thread.roots].reverse();
        while (stack.length) {
            const index = stack.pop()!;
            const node = thread.nodes[index];
            if (!node || position[index] !== -1) {
                continue;
            }
            const at = forest.count++;
            const parent = node.parent >= 0 ? position[node.parent]! : -1;
            position[index] = at;
            forest.nodes[at] = node;
            forest.owners[at] = thread.nodes;
            forest.index[at] = index;
            forest.parent[at] = parent;
            forest.frame[at] = table.idOf(node.className, node.methodName);

            const between = (parent >= 0 && forest.between[parent] === 1) || table.frames[forest.frame[at]!]!.betweenTicks;
            forest.between[at] = between ? 1 : 0;
            const isPaced = options.skipPacing && ((parent >= 0 && paced[parent] === 1) || table.frames[forest.frame[at]!]!.pacing);
            paced[at] = isPaced ? 1 : 0;
            const counted = node.state === 'running' || (node.state !== 'idle' && !options.runningOnly);
            const own = counted ? sum(node.selfTimes) : 0;
            if (isPaced) {
                forest.pacing += own;
            } else {
                forest.cost[at] = own;
                forest.total += own;
                forest.betweenTotal += between ? own : 0;
            }
            for (let i = node.childrenRefs.length - 1; i >= 0; i--) {
                stack.push(node.childrenRefs[i]!);
            }
        }
    }

    for (let i = 0; i < forest.count; i++) {
        forest.end[i] = i + 1;
    }
    for (let i = forest.count - 1; i >= 0; i--) {
        const parent = forest.parent[i]!;
        if (parent >= 0 && forest.end[i]! > forest.end[parent]!) {
            forest.end[parent] = forest.end[i]!;
        }
    }
    return forest;
}
