import { isShadedLibrary, normaliseClass, type Classifier, type Owner } from '../classify/attribute.ts';
import type { SourceFrame } from '../format/source.ts';
import type { FrameNames, Model, Thread, ThreadState } from '../format/types.ts';
import { WAIT_KINDS, type WaitKind } from '../classify/waits/classify.ts';
import { addSelf, frameKey, IDLE, perFrame, sourceFrameAt, stateAt } from './calltree.ts';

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
    /** The blamed method as the report names it, for finding its source. Null when nothing is blamed. */
    blamed: SourceFrame | null;
    /** The heaviest node in this bucket, whose stack stands for all of it. */
    thread: Thread;
    node: number;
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
    repThread: Thread;
    repIndex: number;
    repSelf: number;
    /** The owned frame above the representative node, or -1. */
    repBlame: number;
}

/**
 * For every node, the index of the nearest owned frame at or above it, or -1.
 *
 * Memoised across the whole thread so each node is classified once rather than
 * once per ancestor walk. A server stack is 40+ frames tall and a thread pool
 * runs to tens of thousands of nodes, so the naive walk is quadratic.
 */
function blameTargets(thread: Thread, isOurs: (frame: number) => boolean): Int32Array {
    const target = new Int32Array(thread.count).fill(-2);
    const path: number[] = [];

    for (let i = 0; i < thread.count; i++) {
        if (target[i] !== -2) continue;
        path.length = 0;
        let j = i;
        while (j >= 0 && target[j] === -2) {
            if (isOurs(thread.frame[j]!)) {
                target[j] = j;
                break;
            }
            path.push(j);
            j = thread.parent[j]!;
        }
        const base = j < 0 ? -1 : target[j]!;
        for (const p of path) target[p] = base;
    }

    return target;
}

/** The method to name for a blamed frame. A closure is named after the method it was written inside. */
function blameDescription(names: FrameNames, frame: number, classifier: Classifier): NonNullable<AttributedFrame['blame']> {
    const className = names.classNames[frame]!;
    const methodName = names.methodNames[frame]!;
    const norm = normaliseClass(className);
    return {
        className: norm.className,
        // a closure's `doCall` is not a name anyone searches for
        methodName: norm.declaredIn ?? methodName,
        owner: classifier.ownerOf(className, methodName),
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
    const ownerOf = perFrame((className, methodName) => classifier.ownerOf(className, methodName));
    const passesThrough = perFrame((className, methodName) => PASS_THROUGH.has(classifier.ownerOf(className, methodName)) || isShadedLibrary(className));

    for (const thread of model.threads) {
        const owner = ownerOf(thread.names);
        const passes = passesThrough(thread.names);

        for (let i = 0; i < thread.count; i++) {
            const self = thread.selfTotal[i]!;
            if (thread.state[i] === IDLE || self <= 0) {
                continue;
            }
            let up = i;
            while (thread.parent[up]! >= 0 && passes(thread.frame[up]!)) {
                up = thread.parent[up]!;
            }
            const responsible = owner(thread.frame[up]!);
            out.set(responsible, (out.get(responsible) ?? 0) + self);
        }
    }

    return out;
}

/** Pieces of machine code the JVM makes to get from one method to another. They belong to the call. */
const JVM_STUB = /^(?:[iv]table stub|(?:I2C\/C2I|MethodHandle) adapters|Interpreter|\w+[ _]stub|\w+Blob)$/;

/** Room for every state and wait kind in the number of a bucket. */
const WAIT_CODES = 32;

export function attributeFrames(model: Model, classifier: Classifier): AttributedFrame[] {
    const buckets = new Map<string, Bucket>();
    const isOurs = perFrame((className, methodName) => classifier.isOurs(classifier.ownerOf(className, methodName)));

    const isStub = perFrame((className, methodName) => JVM_STUB.test(methodName) && classifier.ownerOf(className, methodName).startsWith('native'));

    // The same methods meet again and again, so the names are only put together
    // the first time. Two pairs of frames can still share one bucket: a method
    // and a closure inside it are blamed as one.
    const known = new Map<number, Bucket>();
    const bucketOf = (thread: Thread, node: number, at: number, blamed: number): Bucket => {
        const { names } = thread;
        const waiting = thread.waitFrame[node]! >= 0;
        const charged = thread.frame[at]!;
        const blamedFrame = blamed < 0 ? -1 : thread.frame[blamed]!;
        const waitCode = waiting ? 1 + thread.state[node]! * 8 + thread.waitKind[node]! : 0;
        const number = ((blamedFrame + 1) * names.classNames.length + charged) * WAIT_CODES + waitCode;
        let bucket = known.get(number);
        if (bucket) {
            return bucket;
        }

        const fkey = frameKey(names, charged);
        const blame = blamed < 0 ? null : blameDescription(names, blamedFrame, classifier);
        const groupKey = blame ? `${blame.className}#${blame.methodName}` : fkey;
        const state = stateAt(thread, node) as AttributedFrame['state'];
        const wait = waiting ? WAIT_KINDS[thread.waitKind[node]!]! : null;
        // one bucket per (method we blame, hot frame it ran). Rolling every
        // call path of the same pair together keeps the bucket count near the
        // frame count, so a method split across 50 call sites still ranks on
        // its total rather than on its largest single path.
        // The same method running and waiting are two rows of one group.
        const place = blame ? `${groupKey}${SEP}${fkey}` : fkey;
        const key = wait ? `${place}${SEP}${state}:${wait}` : place;
        bucket = buckets.get(key);
        if (!bucket) {
            bucket = {
                key,
                state,
                wait,
                groupKey,
                className: names.classNames[charged]!,
                methodName: names.methodNames[charged]!,
                lines: new Set<number>(),
                selfByWindow: new Float64Array(model.windowCount),
                threads: new Set<string>(),
                repThread: thread,
                repIndex: node,
                repSelf: -1,
                repBlame: blamed,
            };
            buckets.set(key, bucket);
        }
        known.set(number, bucket);
        return bucket;
    };

    for (const thread of model.threads) {
        const targets = blameTargets(thread, isOurs(thread.names));
        const stub = isStub(thread.names);

        for (let i = 0; i < thread.count; i++) {
            const self = thread.selfTotal[i]!;
            if (thread.state[i] === IDLE || self <= 0) {
                continue;
            }
            // the method this time is charged to: the one that waits, or the one that ran
            let at = thread.waitFrame[i]! >= 0 ? thread.waitFrame[i]! : i;
            while (stub(thread.frame[at]!) && thread.parent[at]! >= 0) {
                at = thread.parent[at]!;
            }
            const bucket = bucketOf(thread, i, at, targets[i]!);
            addSelf(bucket.selfByWindow, thread, i);
            const line = thread.line[at]!;
            if (line) {
                bucket.lines.add(line);
            }
            bucket.threads.add(thread.name);
            if (self > bucket.repSelf) {
                bucket.repSelf = self;
                bucket.repThread = thread;
                bucket.repIndex = i;
                bucket.repBlame = targets[i]!;
            }
        }
    }

    return [...buckets.values()].map((bucket): AttributedFrame => {
        const { repThread: thread, repBlame: blamed } = bucket;
        return {
            key: bucket.key,
            state: bucket.state,
            wait: bucket.wait,
            className: bucket.className,
            methodName: bucket.methodName,
            lines: bucket.lines,
            selfByWindow: bucket.selfByWindow,
            selfTotal: bucket.selfByWindow.reduce((total, value) => total + value, 0),
            threads: bucket.threads,
            blame: blamed < 0 ? null : blameDescription(thread.names, thread.frame[blamed]!, classifier),
            groupKey: bucket.groupKey,
            blamed: blamed < 0 ? null : sourceFrameAt(thread, blamed),
            thread,
            node: bucket.repIndex,
        };
    });
}
