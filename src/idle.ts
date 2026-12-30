/**
 * Splits sampled time into idle, blocked, unclear and running.
 *
 * spark's async engine samples every thread in wall-clock mode, and a real server
 * has hundreds of threads that are almost always parked. On a 221-thread sample,
 * 99.8% of the profile was threads with nothing to do. Dividing real work by that
 * total rounds everything to 0.0%, so idle time leaves the denominator.
 *
 * Blocked time stays in it. A tick thread stuck behind a lock burns no CPU, but it
 * burns the tick, and leaving that out once hid a lock that took a third of a
 * server's tick time. How the two are told apart is in waits/classify.ts.
 *
 * Native is not the same as idle either. The JVM's GC and JIT frames are native and
 * real work, which is exactly what allocation pressure looks like.
 *
 * @author Braydon (Rainnny)
 */
import { parseThreadLabel, threadRole, type ThreadRole } from './threads.ts';
import type { Model, Node } from './types.ts';
import { frameTraits, NATIVE_ASLEEP, NATIVE_PAUSE, NATIVE_UNRESOLVED } from './waits/frames.ts';

/** Native frames that are real work, by what the JVM was doing. The first match wins. */
const NATIVE_WORK: Array<{ pattern: RegExp; kind: 'gc' | 'jit' | 'vm' }> = [
    // the whole Graal compiler in one library
    { pattern: /^libjvmcicompiler\.(so|dylib|dll)#/, kind: 'jit' },
    // reads a compiled method's constants. Neither compiling nor collecting
    { pattern: /^libjvm\.(so|dylib)#CompiledMethod::/, kind: 'vm' },
    {
        pattern:
            /^libjvm\.(so|dylib)#.*(G1|OopOopIterate|CardSet|CardTable|HeapRegion|ParallelGC|ParallelCompact|PSParallel|PSPromotion|PSScavenge|PSCardTable|Shenandoah|ZCollect|ZBarrier|ZStoreBarrier|ZMark|ZRelocat|ZHeap|ZPage|ZObjectAllocator|ZGeneration|ZDriver|DefNew|TenuredGeneration|SerialHeap|GenMarkSweep|MarkSweep|Rem[Ss]et|markWord|CollectedHeap|MemAllocator)/,
        kind: 'gc',
    },
    {
        pattern:
            /^libjvm\.(so|dylib)#.*(Compile|C2Compiler|C1_|Matcher|Phase[A-Z]\w*|CodeHeap|nmethod|Assembler|Parse::|GraphKit|GraphBuilder|LinearScan|LIRGenerator|JVMCI)/,
        kind: 'jit',
    },
    { pattern: /^native#(itable stub|vtable stub|.*stub.*)$/, kind: 'vm' },
    { pattern: /^libjvm\.(so|dylib)#/, kind: 'vm' },
];

/**
 * Whether a frame is a wait when seen on its own. It cannot tell idle from
 * blocked, so use Node.state for anything about time.
 */
export function isWaiting(className: string, methodName: string): boolean {
    const traits = frameTraits(className, methodName);
    if (traits.native) {
        return (traits.nativeBits & (NATIVE_ASLEEP | NATIVE_PAUSE | NATIVE_UNRESOLVED)) !== 0;
    }
    return traits.wait === 'park' || traits.wait === 'sleep' || traits.wait === 'select' || traits.wait === 'listen';
}

/** What the JVM was doing in a native frame, or null for waits and Java frames. */
export function nativeWorkKind(className: string, methodName: string): 'gc' | 'jit' | 'vm' | null {
    if (!frameTraits(className, methodName).native || isWaiting(className, methodName)) {
        return null;
    }
    const key = `${className}#${methodName}`;
    return NATIVE_WORK.find(({ pattern }) => pattern.test(key))?.kind ?? null;
}

/** Sampled time by thread state. Every figure adds up: active = blocked + unclear + running. */
export interface TimeSplit {
    /** Everything spark sampled, idle threads included. Rarely the number you want. */
    total: number;
    /** Threads with nothing to do. Not a cost, and not optimisable. */
    idle: number;
    /** Threads that had work but were stuck behind a lock, a chunk, a future or I/O. */
    blocked: number;
    /** Waiting, but the frames do not show whether work was held up. */
    unclear: number;
    running: number;
    /** total - idle. The denominator for every share this tool reports. */
    active: number;
    idleByWindow: Float64Array;
    blockedByWindow: Float64Array;
    unclearByWindow: Float64Array;
    runningByWindow: Float64Array;
    activeByWindow: Float64Array;
    /** Same as `idle`. Only until cli.ts and report.ts read that instead. */
    waiting: number;
    /** Real native work, already counted inside `running`. */
    gc: number;
    jit: number;
}

/** How one thread, or one pool of threads, spent its time. */
export interface ThreadTime {
    name: string;
    role: ThreadRole;
    /** Threads behind this entry. spark merges a pool into one. */
    threadCount: number;
    /** Everything sampled on this thread, idle included. */
    total: number;
    /** total - idle. What this thread actually cost. */
    active: number;
    blocked: number;
    unclear: number;
    running: number;
}

const sum = (values: Float64Array): number => {
    let total = 0;
    for (let i = 0; i < values.length; i++) {
        total += values[i]!;
    }
    return total;
};

/**
 * Time per thread, most active first.
 *
 * The owner breakdown answers "which code", this answers "which thread", and the
 * two disagree in the way that matters: on the profile this was built against,
 * the netty IO pool burned as much CPU as the tick thread, spread thin enough
 * across packet handlers that no single owner row showed it.
 */
export function activeByThread(model: Model): ThreadTime[] {
    const rows = model.threads.map((thread): ThreadTime => {
        const spent = { idle: 0, blocked: 0, unclear: 0, running: 0 };
        for (const node of thread.nodes) {
            if (node.state !== 'running') {
                spent[node.state] += sum(node.selfTimes);
            }
        }
        const total = sum(thread.totalByWindow);
        const active = Math.max(0, total - spent.idle);
        return {
            name: thread.name,
            role: threadRole(thread),
            threadCount: parseThreadLabel(thread.name).count,
            total,
            active,
            blocked: spent.blocked,
            unclear: spent.unclear,
            running: Math.max(0, active - spent.blocked - spent.unclear),
        };
    });

    return rows.sort((a, b) => b.active - a.active);
}

/**
 * GC or JIT work at a node, looking through the native frames above it. A memory
 * copy inside a collector is collector time, and the owner table counts it so too.
 */
function jvmWorkKind(nodes: Node[], node: Node): 'gc' | 'jit' | null {
    let current: Node | undefined = node;
    while (current && frameTraits(current.className, current.methodName).native) {
        const kind = nativeWorkKind(current.className, current.methodName);
        if (kind === 'gc' || kind === 'jit') {
            return kind;
        }
        current = nodes[current.parent];
    }
    return null;
}

/**
 * Splits the profile's time by state.
 *
 * Self time is the right basis: a parked thread's whole stack is waiting, but only
 * the leaf holds the time, so adding up self time counts it once.
 */
export function splitTime(model: Model): TimeSplit {
    const windowCount = model.windowCount;
    const byState = {
        idle: new Float64Array(windowCount),
        blocked: new Float64Array(windowCount),
        unclear: new Float64Array(windowCount),
    };
    let gc = 0;
    let jit = 0;

    for (const thread of model.threads) {
        for (const node of thread.nodes) {
            if (node.state !== 'running') {
                const target = byState[node.state];
                for (let i = 0; i < windowCount; i++) {
                    target[i]! += node.selfTimes[i] ?? 0;
                }
                continue;
            }
            const kind = jvmWorkKind(thread.nodes, node);
            if (kind === 'gc') {
                gc += sum(node.selfTimes);
            } else if (kind === 'jit') {
                jit += sum(node.selfTimes);
            }
        }
    }

    const activeByWindow = new Float64Array(windowCount);
    const runningByWindow = new Float64Array(windowCount);
    for (let i = 0; i < windowCount; i++) {
        activeByWindow[i] = Math.max(0, (model.totalByWindow[i] ?? 0) - byState.idle[i]!);
        runningByWindow[i] = Math.max(0, activeByWindow[i]! - byState.blocked[i]! - byState.unclear[i]!);
    }

    const idle = sum(byState.idle);
    return {
        total: model.total,
        idle,
        blocked: sum(byState.blocked),
        unclear: sum(byState.unclear),
        running: sum(runningByWindow),
        active: sum(activeByWindow),
        idleByWindow: byState.idle,
        blockedByWindow: byState.blocked,
        unclearByWindow: byState.unclear,
        runningByWindow,
        activeByWindow,
        waiting: idle,
        gc,
        jit,
    };
}
