/**
 * Work that several parts of the server ask for.
 *
 * Checking whether two items are equal is called for inventories, for equipment
 * and more, so each of those rows holds a piece of it and none names it. Such
 * work is found by the cost of everything beneath one method, wherever it is
 * called from.
 *
 * @author Braydon (Rainnny)
 */
import { highest } from './extremes.ts';
import type { Forest } from './forest.ts';
import type { FrameFacts, FrameTable } from './frames.ts';

/** Everything beneath a shared method must be this large to be worth its own row. */
const SHARED_SHARE = 0.08;
/** From here one row, or one caller, already holds nearly all of it and says as much. */
const NEARLY_ALL = 0.8;

/** Methods that hand work on, look something up or announce a change. A row for one of them tells nobody what to change. */
const VAGUE = /#(<\w+>|(get|set|is|has|can|should|tick|run|call|handle|fire|post|notify|invoke|execute|for[A-Z]|forEach|accept|apply|test|update|lambda|access\$|on[A-Z])\w*|\w*(Run|Call|Changed)|(m|func|method)_\d+_?\w*)$/;
/** Reading blocks and announcing events is part of nearly everything. */
const VAGUE_CLASS = /(^|\.)(\w*(Level|World|Chunk|LevelChunkSection|PalettedContainer|BlockState|BlockStateBase|Event|EventFactory)|ExtendedBlockStorage)(\$\w+)?$/;

const isVague = (facts: FrameFacts): boolean =>
    facts.library || facts.plugin >= 0 || facts.place !== null || VAGUE.test(facts.key) || VAGUE_CLASS.test(facts.className);

/**
 * The most expensive method that several rows share, as its `keyId`, or -1.
 *
 * `free` says whose cost still counts, and `rowOf` names the row a node would
 * end up in without this.
 */
export function findShared(forest: Forest, table: FrameTable, free: (at: number) => boolean, rowOf: (at: number) => string): number {
    const { count, parent, end, frame, cost, total } = forest;
    const keys = Int32Array.from(table.frames, (facts) => facts.keyId);
    const inside = new Float64Array(count);
    for (let i = count - 1; i >= 0; i--) {
        inside[i]! += cost[i]! > 0 && free(i) ? cost[i]! : 0;
        if (parent[i]! >= 0) {
            inside[parent[i]!]! += inside[i]!;
        }
    }

    // beneath itself, a method would count twice
    const openUntil = new Int32Array(table.frames.length);
    const outermost: number[] = [];
    const costs = new Float64Array(table.frames.length);
    for (let i = 0; i < count; i++) {
        const key = keys[frame[i]!]!;
        if (inside[i]! > 0 && i >= openUntil[key]!) {
            openUntil[key] = end[i]!;
            outermost.push(i);
            costs[key]! += inside[i]!;
        }
    }

    const candidates = new Map<number, { cost: number; callers: Map<number, number>; rows: Map<string, number> }>();
    costs.forEach((value, key) => {
        if (value > 0 && value >= total * SHARED_SHARE && !isVague(table.frames[key]!)) {
            candidates.set(key, { cost: value, callers: new Map(), rows: new Map() });
        }
    });
    for (const at of outermost) {
        const key = keys[frame[at]!]!;
        const candidate = candidates.get(key);
        if (!candidate) {
            continue;
        }
        let caller = parent[at]!;
        while (caller >= 0 && table.frames[frame[caller]!]!.library) {
            caller = parent[caller]!;
        }
        // called only by its own subclasses, a method is a step on the way and not a job of its own
        const above = caller >= 0 ? table.frames[frame[caller]!]! : null;
        const by = above && above.methodName !== table.frames[key]!.methodName ? above.keyId : -1;
        candidate.callers.set(by, (candidate.callers.get(by) ?? 0) + inside[at]!);
        for (let i = at; i < end[at]!; i++) {
            if (cost[i]! > 0 && free(i)) {
                const row = rowOf(i);
                candidate.rows.set(row, (candidate.rows.get(row) ?? 0) + cost[i]!);
            }
        }
    }

    let best = -1;
    let most = 0;
    for (const [key, candidate] of candidates) {
        const spread = (shares: Iterable<number>): boolean => highest(shares) < candidate.cost * NEARLY_ALL;
        const passedOn = (candidate.callers.get(-1) ?? 0) >= candidate.cost * (1 - NEARLY_ALL);
        if (candidate.cost > most && !passedOn && spread(candidate.callers.values()) && spread(candidate.rows.values())) {
            best = key;
            most = candidate.cost;
        }
    }
    return best;
}

/** For each node the outermost frame above it, or itself, that `matches`; -1 without one. */
export function outermostMatch(forest: Forest, matches: (frame: number) => boolean): Int32Array {
    const match = new Int32Array(forest.count);
    for (let i = 0; i < forest.count; i++) {
        const above = forest.parent[i]! >= 0 ? match[forest.parent[i]!]! : -1;
        match[i] = above >= 0 ? above : matches(forest.frame[i]!) ? i : -1;
    }
    return match;
}
