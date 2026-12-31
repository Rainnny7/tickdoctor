/**
 * The call trees of threads with one job, laid out for fast passes.
 *
 * Nodes are stored parents first, and the nodes beneath one follow it directly up
 * to its `end`. Every question the ranking asks is then one loop over arrays,
 * which keeps a report with 300,000 nodes well under a second.
 *
 * @author Braydon (Rainnny)
 */
import { SPARK_THREAD } from '../classify/threads.ts';
import type { Thread } from '../format/types.ts';
import { IDLE, perFrame, RUNNING } from '../tree/calltree.ts';
import { isSpark, type FrameTable } from './frames.ts';

export interface Forest {
    count: number;
    /** The thread each node belongs to, which holds its state, line and time per window. */
    owners: Thread[];
    /** Each node's number in that thread. */
    index: Int32Array;
    /** Position of each node in this layout, per thread. */
    positions: Map<Thread, Int32Array>;
    frame: Int32Array;
    parent: Int32Array;
    /** Frames above this one. */
    depth: Int32Array;
    /** One past the last node beneath this one. */
    end: Int32Array;
    /** The node's own cost, 0 for idle time. */
    cost: Float64Array;
    /** Sum of `cost`: the 100% of the ranking. */
    total: number;
    /** Time a game client spent waiting for the next frame, left out of `cost`. */
    pacing: number;
    /** Processor time in `total`, without any waiting. */
    working: number;
    /** Time spark needed to record, when it was left out of `cost`. */
    spark: number;
    /** 1 for nodes that ran while the server waited for its next tick. */
    between: Uint8Array;
    /** The part of `total` in those nodes. */
    betweenTotal: number;
}

export interface ForestOptions {
    /** Which waiting counts as cost: all of it, none, so that the total is processor time, or what a test picks. */
    waits: 'all' | 'none' | ((thread: Thread, node: number) => boolean);
    /** Leaves out what spark does to record, which ends with the recording. */
    skipSpark: boolean;
    /** Treats waiting for the next frame as idle, for game clients. */
    skipPacing: boolean;
}

/** Lays out the call trees of the given threads. */
export function buildForest(threads: Thread[], table: FrameTable, options: ForestOptions): Forest {
    const size = threads.reduce((count, thread) => count + thread.count, 0);
    const forest: Forest = {
        count: 0,
        owners: new Array<Thread>(size),
        index: new Int32Array(size),
        positions: new Map(),
        frame: new Int32Array(size),
        parent: new Int32Array(size),
        depth: new Int32Array(size),
        end: new Int32Array(size),
        cost: new Float64Array(size),
        total: 0,
        pacing: 0,
        working: 0,
        spark: 0,
        between: new Uint8Array(size),
        betweenTotal: 0,
    };
    const paced = new Uint8Array(size);
    const recording = new Uint8Array(size);

    const idOf = perFrame((className, methodName) => table.idOf(className, methodName));

    for (const thread of threads) {
        const position = new Int32Array(thread.count).fill(-1);
        const idOfFrame = idOf(thread.names);
        const sparkThread = options.skipSpark && SPARK_THREAD.test(thread.name);
        forest.positions.set(thread, position);
        for (const node of thread.order) {
            const at = forest.count++;
            const parent = thread.parent[node]! >= 0 ? position[thread.parent[node]!]! : -1;
            const frame = idOfFrame(thread.frame[node]!);
            position[node] = at;
            forest.owners[at] = thread;
            forest.index[at] = node;
            forest.parent[at] = parent;
            forest.depth[at] = parent >= 0 ? forest.depth[parent]! + 1 : 0;
            forest.frame[at] = frame;

            const between = (parent >= 0 && forest.between[parent] === 1) || table.frames[frame]!.betweenTicks;
            forest.between[at] = between ? 1 : 0;
            const isPaced = options.skipPacing && ((parent >= 0 && paced[parent] === 1) || table.frames[frame]!.pacing);
            paced[at] = isPaced ? 1 : 0;
            const { plugin } = table.frames[frame]!;
            const isSparks = sparkThread || (options.skipSpark && ((parent >= 0 && recording[parent] === 1) || (plugin >= 0 && isSpark(table.plugins[plugin]!.name))));
            recording[at] = isSparks ? 1 : 0;
            const state = thread.state[node]!;
            const counted = state === RUNNING || (state !== IDLE && (typeof options.waits === 'function' ? options.waits(thread, node) : options.waits === 'all'));
            const own = counted ? thread.selfTotal[node]! : 0;
            if (isPaced) {
                forest.pacing += own;
            } else if (isSparks) {
                forest.spark += own;
            } else {
                forest.cost[at] = own;
                forest.total += own;
                forest.working += state === RUNNING ? own : 0;
                forest.betweenTotal += between ? own : 0;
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
