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
import type { Node, ThreadState } from '../../format/types.ts';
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
export type WaitKind = 'lock' | 'chunk' | 'future' | 'database' | 'network' | 'file' | 'other';

/** The outcome for one node. `waitFrame` is -1 when running or idle. */
export interface WaitVerdict {
    state: ThreadState;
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

const RUNNING: WaitVerdict = { state: 'running', waitFrame: -1, kind: null };
const IDLE: WaitVerdict = { state: 'idle', waitFrame: -1, kind: null };

const topLevelClass = (className: string): string => {
    const dollar = className.indexOf('$');
    return dollar > 0 ? className.slice(0, dollar) : className;
};

const traitsAt = (nodes: Node[], index: number): FrameTraits => frameTraits(nodes[index]!.className, nodes[index]!.methodName);

/**
 * The frame a person would name as the thing waited for: the first one that is
 * not JDK or locking plumbing. For a client library it is the outermost library
 * call, because `executeQuery` means more than the socket read inside the driver.
 */
export function findWaitSite(nodes: Node[], firstJava: number, kind: WaitKind): number {
    let site = -1;
    for (let up = firstJava; up >= 0; up = nodes[up]!.parent) {
        const traits = traitsAt(nodes, up);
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
export function innermostJava(nodes: Node[], index: number): number {
    let up = index;
    while (up >= 0 && traitsAt(nodes, up).native) {
        up = nodes[up]!.parent;
    }
    return up;
}

/** Reads one stack. The kind is only known here, because nodes store the state and the frame. */
export function classifyWait(nodes: Node[], index: number): WaitVerdict {
    let nativeBits = 0;
    let firstJava = index;
    while (firstJava >= 0) {
        const traits = traitsAt(nodes, firstJava);
        if (!traits.native) {
            break;
        }
        nativeBits |= traits.nativeBits;
        firstJava = nodes[firstJava]!.parent;
    }

    if (firstJava < 0) {
        // the JVM's own threads: compiler, GC and VM threads asleep between jobs
        return nativeBits & (NATIVE_ASLEEP | NATIVE_UNRESOLVED | NATIVE_PAUSE) ? IDLE : RUNNING;
    }

    const top = traitsAt(nodes, firstJava);
    if (nativeBits === 0 && top.wait === null) {
        return RUNNING;
    }
    if (nativeBits & NATIVE_PAUSE) {
        return IDLE;
    }

    const blocked = (kind: WaitKind): WaitVerdict => ({ state: 'blocked', waitFrame: findWaitSite(nodes, firstJava, kind), kind });

    let strength: Strength;
    let kind: WaitKind = 'other';
    switch (top.wait) {
        case 'spin':
            return RUNNING;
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
            } else if (nativeBits & NATIVE_ASLEEP || (nativeBits & NATIVE_UNRESOLVED && !top.copiesMemory)) {
                strength = 'native';
            } else {
                return RUNNING;
            }
            break;
    }

    let locked = false;
    let firstOwn = -1;
    let lastOwn = -1;

    /** A thread parked inside its own loop, with nobody's work below it, is waiting for something to do. */
    const inOwnLoop = (): boolean =>
        firstOwn < 0 || topLevelClass(nodes[firstOwn]!.className) === topLevelClass(nodes[lastOwn]!.className);
    const unclear = (): WaitVerdict => ({ state: 'unclear', waitFrame: findWaitSite(nodes, firstJava, kind), kind });

    for (let up = firstJava; up >= 0; up = nodes[up]!.parent) {
        const traits = traitsAt(nodes, up);
        if (locked) {
            // an idle pool worker briefly queues for the lock of its own task queue
            if (traits.marker === 'idle' && nodes[up]!.className.startsWith('java.')) {
                return IDLE;
            }
            if (!traits.library || traits.marker === 'task') {
                return blocked('lock');
            }
            continue;
        }

        switch (traits.marker) {
            case 'idle':
                return IDLE;
            case 'nonblocking':
                // a Java file method is a real file, such as a log written from a network thread
                if (strength !== 'quiet' && (kind === 'network' || top.wait === null)) {
                    return RUNNING;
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
                return strength === 'quiet' || firstOwn < 0 ? IDLE : unclear();
            case 'loop':
                if (strength === 'native') {
                    return unclear();
                }
                return strength === 'bare' || strength === 'quiet' ? IDLE : blocked(kind);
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
        return IDLE;
    }
    return strength !== 'pending' && inOwnLoop() ? IDLE : unclear();
}

/**
 * Sets `state` and `waitFrame` on every node of a thread.
 *
 * Parents must be linked first. A lock-mode report holds nothing but lock waits,
 * already measured as such by the profiler, so every stack in it is blocked. In
 * an allocation report the numbers are bytes, where waiting has no meaning.
 */
export function classifyThread(nodes: Node[], mode: string): void {
    if (mode === 'ALLOCATION') {
        return;
    }
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]!;
        if (mode === 'LOCK') {
            node.state = 'blocked';
            node.waitFrame = findWaitSite(nodes, Math.max(innermostJava(nodes, i), 0), 'lock');
            continue;
        }
        const traits = frameTraits(node.className, node.methodName);
        if (!traits.native && traits.wait === null) {
            continue;
        }
        const verdict = classifyWait(nodes, i);
        node.state = verdict.state;
        node.waitFrame = verdict.waitFrame;
    }
}
