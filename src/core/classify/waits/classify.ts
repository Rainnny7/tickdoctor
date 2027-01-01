/**
 * Decides whether a waiting thread had nothing to do or was stuck.
 *
 * The leaf says a thread is asleep. The frames above it say why, so the stack is
 * read outwards from the wait and the first frame that settles the question wins.
 * That order matters: a task run while the server waits for its next tick sits
 * below the tick wait, and a plugin blocking in it is stuck, not idle.
 *
 * @author Braydon (Rainnny)
 */
import type { CallTree, SamplerMode, Thread } from '../../format/types.ts';
import { BLOCKED, IDLE, perFrame, RUNNING, UNCLEAR } from '../../tree/calltree.ts';
import {
    frameTraits,
    NATIVE_ASLEEP,
    NATIVE_FILE,
    NATIVE_MONITOR,
    NATIVE_PAUSE,
    NATIVE_SOCKET,
    NATIVE_UNRESOLVED,
    type FrameTraits,
} from './frames.ts';

/** What a stuck thread was waiting for. */
export const WAIT_KINDS = ['lock', 'chunk', 'future', 'database', 'network', 'file', 'other'] as const;
export type WaitKind = (typeof WAIT_KINDS)[number];

/** The outcome for one node. `waitFrame` is -1 when running or idle. */
export interface WaitVerdict {
    /** One of the state numbers in calltree.ts. */
    state: number;
    waitFrame: number;
    kind: WaitKind | null;
}

/**
 * How strongly the frames read so far suggest a stuck thread.
 *
 *   native   asleep in native code that no Java frame explains
 *   bare     parked, with no hint what for
 *   pending  waiting for a result
 *   socket   reading a socket, for an answer or for whatever comes next
 *   quiet    sleeping, or waiting on a queue: normal unless work is held up
 *   stuck    blocked no matter who called it
 */
type Strength = 'native' | 'bare' | 'pending' | 'socket' | 'quiet' | 'stuck';

const IS_RUNNING: WaitVerdict = { state: RUNNING, waitFrame: -1, kind: null };
const IS_IDLE: WaitVerdict = { state: IDLE, waitFrame: -1, kind: null };

const topLevelClass = (className: string): string => {
    const dollar = className.indexOf('$');
    return dollar > 0 ? className.slice(0, dollar) : className;
};

const traitsOf = perFrame(frameTraits);

/** Looks up the traits of a tree's nodes. */
function traitsIn(tree: CallTree): (node: number) => FrameTraits {
    const ofFrame = traitsOf(tree.names);
    return (node) => ofFrame(tree.frame[node]!);
}

/**
 * The frame a person would name as the thing waited for: the first one that is
 * not JDK or locking plumbing. For a client library it is the outermost library
 * call, because `executeQuery` means more than the socket read inside the driver.
 */
function findWaitSite(tree: CallTree, firstJava: number, kind: WaitKind): number {
    const traitsAt = traitsIn(tree);
    let site = -1;
    for (let up = firstJava; up >= 0; up = tree.parent[up]!) {
        const traits = traitsAt(up);
        if (traits.native || traits.library) {
            continue;
        }
        const client = (kind === 'database' && traits.marker === 'database') || (kind === 'network' && traits.marker === 'request');
        if (client) {
            site = up;
            continue;
        }
        return site < 0 ? up : site;
    }
    return site < 0 ? firstJava : site;
}

/** The innermost Java frame at or above `index`, or -1 on a purely native stack. */
function innermostJava(tree: CallTree, index: number): number {
    const traitsAt = traitsIn(tree);
    let up = index;
    while (up >= 0 && traitsAt(up).native) {
        up = tree.parent[up]!;
    }
    return up;
}

/** Reads one stack. */
function classifyWait(tree: CallTree, index: number): WaitVerdict {
    const traitsAt = traitsIn(tree);
    const classAt = (node: number): string => tree.names.classNames[tree.frame[node]!]!;
    let nativeBits = 0;
    let firstJava = index;
    while (firstJava >= 0) {
        const traits = traitsAt(firstJava);
        if (!traits.native) {
            break;
        }
        nativeBits |= traits.nativeBits;
        firstJava = tree.parent[firstJava]!;
    }

    if (firstJava < 0) {
        // the JVM's own threads: compiler, GC and VM threads asleep between jobs
        return nativeBits & (NATIVE_ASLEEP | NATIVE_UNRESOLVED | NATIVE_PAUSE) ? IS_IDLE : IS_RUNNING;
    }

    const top = traitsAt(firstJava);
    if (nativeBits === 0 && top.wait === null) {
        return IS_RUNNING;
    }
    if (nativeBits & NATIVE_PAUSE) {
        return IS_IDLE;
    }

    const blocked = (kind: WaitKind): WaitVerdict => ({ state: BLOCKED, waitFrame: findWaitSite(tree, firstJava, kind), kind });

    let strength: Strength;
    let kind: WaitKind = 'other';
    switch (top.wait) {
        case 'spin':
            return IS_RUNNING;
        case 'park':
            strength = 'bare';
            break;
        case 'sleep':
            strength = 'quiet';
            break;
        case 'listen':
        case 'select':
            strength = 'quiet';
            kind = 'network';
            break;
        case 'network':
            strength = 'socket';
            kind = 'network';
            break;
        case 'file':
            strength = 'stuck';
            kind = 'file';
            break;
        case null:
            if (nativeBits & NATIVE_MONITOR) {
                return blocked('lock');
            }
            if (nativeBits & NATIVE_SOCKET) {
                strength = 'socket';
                kind = 'network';
            } else if (nativeBits & NATIVE_FILE) {
                strength = 'stuck';
                kind = 'file';
            // an unnamed frame of the C library proves no wait here: making an object ends in one too
            } else if (nativeBits & NATIVE_ASLEEP) {
                strength = 'native';
            } else {
                return IS_RUNNING;
            }
            break;
    }

    let locked = false;
    let firstOwn = -1;
    let lastOwn = -1;

    /** A thread parked inside its own loop, with nobody's work below it, is waiting for something to do. */
    const inOwnLoop = (): boolean =>
        firstOwn < 0 || topLevelClass(classAt(firstOwn)) === topLevelClass(classAt(lastOwn));
    const unclear = (): WaitVerdict => ({ state: UNCLEAR, waitFrame: findWaitSite(tree, firstJava, kind), kind });

    for (let up = firstJava; up >= 0; up = tree.parent[up]!) {
        const traits = traitsAt(up);
        if (locked) {
            // an idle pool worker briefly queues for the lock of its own task queue
            if (traits.marker === 'idle' && classAt(up).startsWith('java.')) {
                return IS_IDLE;
            }
            if (!traits.library || traits.marker === 'task') {
                return blocked('lock');
            }
            continue;
        }

        switch (traits.marker) {
            case 'idle':
                return IS_IDLE;
            case 'housekeeping':
                if (strength === 'bare' || strength === 'quiet') {
                    return IS_IDLE;
                }
                break;
            case 'nonblocking':
                // a Java file method is a real file, such as a log written from a network thread
                if (strength !== 'quiet' && (kind === 'network' || top.wait === null)) {
                    return IS_RUNNING;
                }
                break;
            case 'lock':
                if (strength === 'bare') {
                    locked = true;
                }
                break;
            case 'permit':
            case 'future':
            case 'producer':
                if (strength === 'bare' || (strength === 'quiet' && traits.marker === 'producer')) {
                    strength = 'pending';
                    kind = traits.marker === 'permit' ? 'lock' : traits.marker === 'future' ? 'future' : 'other';
                }
                break;
            case 'queue':
                if (strength === 'bare') {
                    strength = 'quiet';
                }
                break;
            case 'receive':
                strength = 'quiet';
                break;
            case 'chunk':
                return blocked(kind === 'file' || kind === 'database' ? kind : 'chunk');
            case 'database':
                strength = 'stuck';
                kind = 'database';
                break;
            case 'request':
                if (strength !== 'stuck') {
                    strength = 'stuck';
                    kind = 'network';
                }
                break;
            case 'foreground':
                return strength === 'native' ? unclear() : blocked(kind);
            case 'task':
                if (strength === 'stuck' || strength === 'pending') {
                    return blocked(kind);
                }
                return strength === 'quiet' || firstOwn < 0 ? IS_IDLE : unclear();
            case 'loop':
                if (strength === 'native') {
                    return unclear();
                }
                return strength === 'bare' || strength === 'quiet' ? IS_IDLE : blocked(kind);
            case null:
                break;
        }
        if (!traits.native && !traits.library) {
            if (firstOwn < 0) {
                firstOwn = up;
            }
            lastOwn = up;
        }
    }

    if (locked) {
        return blocked('lock');
    }
    if (strength === 'stuck') {
        return blocked(kind);
    }
    if (strength === 'quiet' || firstOwn < 0) {
        return IS_IDLE;
    }
    return strength !== 'pending' && inOwnLoop() ? IS_IDLE : unclear();
}

/**
 * Says what a thread was doing at every node of its tree.
 *
 * A lock-mode report holds nothing but lock waits, already measured as such by
 * the profiler, so every stack in it is blocked. In an allocation report the
 * numbers are bytes, where waiting has no meaning.
 */
export function classifyThread(tree: CallTree, mode: SamplerMode): Pick<Thread, 'state' | 'waitFrame' | 'waitKind'> {
    const state = new Uint8Array(tree.count);
    const waitFrame = new Int32Array(tree.count).fill(-1);
    const waitKind = new Uint8Array(tree.count);
    const result = { state, waitFrame, waitKind };
    if (mode === 'ALLOCATION') {
        return result;
    }
    const traitsAt = traitsIn(tree);
    for (let node = 0; node < tree.count; node++) {
        const traits = traitsAt(node);
        const waits = traits.native || traits.wait !== null;
        if (!waits && mode !== 'LOCK') {
            continue;
        }
        const verdict = waits ? classifyWait(tree, node) : IS_RUNNING;
        if (mode === 'LOCK') {
            state[node] = BLOCKED;
            waitFrame[node] = findWaitSite(tree, Math.max(innermostJava(tree, node), 0), 'lock');
        } else {
            state[node] = verdict.state;
            waitFrame[node] = verdict.waitFrame;
        }
        // only a lock-mode report marks frames blocked that show no wait of their own
        waitKind[node] = WAIT_KINDS.indexOf(verdict.kind ?? 'lock');
    }
    return result;
}
