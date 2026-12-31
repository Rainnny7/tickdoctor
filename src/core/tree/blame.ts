import { blameFrame, isShadedLibrary, normaliseClass, type Classifier, type Owner } from '../classify/attribute.ts';
import { frameKey, stackOf } from './tree.ts';
import type { Model, Node, Thread, ThreadState } from '../format/types.ts';
import type { WaitKind } from '../classify/waits/classify.ts';
import { describeWait } from '../classify/waits/site.ts';

/**
 * Splits every hot frame by the method it was doing work FOR, per node.
 *
 * The obvious shortcut is to aggregate self time per frame key across the whole
 * profile, then pick the single node carrying the most of it and blame the
 * frame's WHOLE total on whatever sits above that one node. That is wrong by
 * orders of magnitude on a real profile, because the hot leaves are shared:
 * `ConcurrentHashMap#get` occurs in hundreds of unrelated call paths, and on the
 * server profile this was found on, its heaviest node sat under one plugin's
 * cache read. Every sample of it server-wide then read as that plugin's cost, at
 * ~9x its real weight, listing threads the class never ran on.
 *
 * So attribution is per node. Each node's own self time is walked up its own
 * stack to the nearest frame we own and summed there, which is what alloc.ts
 * already does for allocation bytes. A frame with no owned caller keeps
 * aggregating globally, because for platform code the flat total IS the answer.
 *
 * Time spent waiting is charged to the method that waited. Its leaf is always the
 * same futex call, so ranked by leaf every lock on the server would be one row
 * named after the C library.
 */

export interface SelfSeries {
    key: string;
    className: string;
    methodName: string;
    lines: Set<number>;
    selfByWindow: Float64Array;
    selfTotal: number;
    threads: Set<string>;
}

export interface AttributedFrame extends SelfSeries {
    /** Whether this time was spent running or waiting. Idle time has no frame. */
    state: Exclude<ThreadState, 'idle'>;
    /** What it waited for, or null when running. */
    wait: WaitKind | null;
    /** The method we blame this work on, or null for platform/plugin code. */
    blame: { className: string; methodName: string; owner: Owner; viaClosure: boolean } | null;
    /** Groups rows in the report: the blamed method when blamed, else the frame. */
    groupKey: string;
    blameLine: number;
    /** Full stack of the heaviest node in this bucket, innermost first. */
    stack: Node[];
    /** Leaf up to and including the blamed frame. What the rules match against. */
    ownStack: Node[];
}

const SEP = '\u0000';

interface Bucket {
    key: string;
    state: AttributedFrame['state'];
    wait: WaitKind | null;
    groupKey: string;
    className: string;
    methodName: string;
    lines: Set<number>;
    selfByWindow: Float64Array;
    threads: Set<string>;
    repThread: Thread | null;
    repIndex: number;
    repSelf: number;
}

/**
 * For every node, the index of the nearest owned frame at or above it, or -1.
 *
 * Memoised across the whole thread so each node is classified once rather than
 * once per ancestor walk. A server stack is 40+ frames tall and a thread pool
 * runs to tens of thousands of nodes, so the naive walk is quadratic.
 */
function blameTargets(thread: Thread, classifier: Classifier): Int32Array {
    const nodes = thread.nodes;
    const target = new Int32Array(nodes.length).fill(-2);
    const path: number[] = [];

    for (let i = 0; i < nodes.length; i++) {
        if (target[i] !== -2) continue;
        path.length = 0;
        let j = i;
        while (j >= 0 && target[j] === -2) {
            const n = nodes[j]!;
            if (classifier.isOurs(classifier.ownerOf(n.className, n.methodName))) {
                target[j] = j;
                break;
            }
            path.push(j);
            j = n.parent;
        }
        const base = j < 0 ? -1 : target[j]!;
        for (const p of path) target[p] = base;
    }

    return target;
}

function blameDescription(node: Node, owner: Owner): NonNullable<AttributedFrame['blame']> {
    const norm = normaliseClass(node.className);
    return {
        className: norm.className,
        // a closure's `doCall` is not a name anyone searches for, so report the
        // method the closure was written inside
        methodName: norm.declaredIn ?? node.methodName,
        owner,
        viaClosure: norm.synthetic,
    };
}

/**
 * Owners that are never the answer to "what do I go and fix". Time inside them
 * is walked up to whoever called them, which is the same roll-up the allocation
 * report does through the JVM's allocation stubs.
 *
 * Without it a plugin whose cost is entirely inside the collections it calls
 * reads as 0%: a leaderboard burning 74% of a scheduler pool inside
 * `ConcurrentHashMap$EntryIterator#next` has no self time of its own, and the
 * row that does have it says `jdk`, which is not a plugin anyone can uninstall.
 * `native:gc` and `native:jit` terminate instead, because their caller is
 * whatever happened to allocate or compile and says nothing. A native wait is
 * `native`, so time stuck on a lock goes to the code that wanted the lock.
 */
const PASS_THROUGH = new Set<Owner>(['jdk', 'netty', 'native', 'unknown', 'other']);

export function ownerSelfTime(model: Model, classifier: Classifier): Map<Owner, number> {
    const out = new Map<Owner, number>();

    for (const thread of model.threads) {
        const nodes = thread.nodes;
        const owners: Owner[] = nodes.map((n) => classifier.ownerOf(n.className, n.methodName));

        for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i]!;
            if (node.state === 'idle') continue;

            let self = 0;
            for (let w = 0; w < node.selfTimes.length; w++) self += node.selfTimes[w]!;
            if (self <= 0) continue;

            let owner = owners[i]!;
            let j = i;
            while (
                (PASS_THROUGH.has(owner) || isShadedLibrary(nodes[j]!.className)) &&
                nodes[j]!.parent >= 0
            ) {
                j = nodes[j]!.parent;
                owner = owners[j]!;
            }

            out.set(owner, (out.get(owner) ?? 0) + self);
        }
    }

    return out;
}

export function attributeFrames(model: Model, classifier: Classifier): AttributedFrame[] {
    const buckets = new Map<string, Bucket>();

    for (const thread of model.threads) {
        const targets = blameTargets(thread, classifier);
        const groupKeys = new Map<number, string>();

        for (let i = 0; i < thread.nodes.length; i++) {
            const node = thread.nodes[i]!;
            if (node.state === 'idle') continue;

            let self = 0;
            for (let w = 0; w < node.selfTimes.length; w++) self += node.selfTimes[w]!;
            if (self <= 0) continue;

            const wait = describeWait(thread.nodes, i);
            const charged = wait?.site ?? node;
            const fkey = frameKey(charged.className, charged.methodName);
            const blameIndex = targets[i]!;

            let groupKey: string;
            if (blameIndex < 0) {
                groupKey = fkey;
            } else {
                let g = groupKeys.get(blameIndex);
                if (g === undefined) {
                    const bn = thread.nodes[blameIndex]!;
                    const d = blameDescription(bn, classifier.ownerOf(bn.className, bn.methodName));
                    g = `${d.className}#${d.methodName}`;
                    groupKeys.set(blameIndex, g);
                }
                groupKey = g;
            }

            // one bucket per (method we blame, hot frame it ran). Rolling every
            // call path of the same pair together keeps the bucket count near the
            // frame count, so a method split across 50 call sites still ranks on
            // its total rather than on its largest single path.
            // The same method running and waiting are two rows of one group.
            const place = blameIndex < 0 ? fkey : `${groupKey}${SEP}${fkey}`;
            const key = wait ? `${place}${SEP}${node.state}:${wait.kind}` : place;

            let b = buckets.get(key);
            if (!b) {
                b = {
                    key,
                    state: node.state,
                    wait: wait?.kind ?? null,
                    groupKey,
                    className: charged.className,
                    methodName: charged.methodName,
                    lines: new Set<number>(),
                    selfByWindow: new Float64Array(model.windowCount),
                    threads: new Set<string>(),
                    repThread: null,
                    repIndex: -1,
                    repSelf: -1,
                };
                buckets.set(key, b);
            }

            for (let w = 0; w < b.selfByWindow.length; w++) b.selfByWindow[w]! += node.selfTimes[w] ?? 0;
            if (charged.lineNumber) b.lines.add(charged.lineNumber);
            b.threads.add(thread.name);
            if (self > b.repSelf) {
                b.repSelf = self;
                b.repThread = thread;
                b.repIndex = i;
            }
        }
    }

    const out: AttributedFrame[] = [];
    for (const b of buckets.values()) {
        const stack = b.repThread ? stackOf(b.repThread, b.repIndex) : [];
        const blamed = blameFrame(stack, classifier);

        out.push({
            key: b.key,
            state: b.state,
            wait: b.wait,
            className: b.className,
            methodName: b.methodName,
            lines: b.lines,
            selfByWindow: b.selfByWindow,
            selfTotal: b.selfByWindow.reduce((a, v) => a + v, 0),
            threads: b.threads,
            blame: blamed ? blameDescription(blamed.node, blamed.owner) : null,
            groupKey: b.groupKey,
            blameLine: blamed?.node.lineNumber ?? 0,
            stack,
            ownStack: blamed ? stack.slice(0, blamed.depth + 1) : stack,
        });
    }

    return out;
}
