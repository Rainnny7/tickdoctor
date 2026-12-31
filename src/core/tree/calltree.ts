/**
 * Reading the compact call tree.
 *
 * A large report has 300,000 nodes, and one object for each took hundreds of
 * megabytes. So a node is only a number: an index into the arrays of its thread.
 * The method it ran is a number too, an index into the names of the report. The
 * functions here turn those numbers back into something to show.
 *
 * @author Braydon (Rainnny)
 */
import type { SourceFrame } from '../format/source.ts';
import type { CallTree, FrameNames, Thread, ThreadState } from '../format/types.ts';

/** Values of `Thread.state`. */
export const RUNNING = 0;
export const IDLE = 1;
export const BLOCKED = 2;
export const UNCLEAR = 3;

const STATES: ThreadState[] = ['running', 'idle', 'blocked', 'unclear'];

/** What the thread was doing at a node, as a word. */
export const stateAt = (thread: Thread, node: number): ThreadState => STATES[thread.state[node]!]!;

/** The method and line of one node, for showing to people. */
export interface FrameRef {
    className: string;
    methodName: string;
    /** 0 when spark did not record one. */
    lineNumber: number;
}

/** Looks up the method and line of a node. */
export function frameAt(tree: CallTree, node: number): FrameRef {
    const frame = tree.frame[node]!;
    return {
        className: tree.names.classNames[frame]!,
        methodName: tree.names.methodNames[frame]!,
        lineNumber: tree.line[node]!,
    };
}

/** What to ask a source lookup for the code of a node. */
export function sourceFrameAt(tree: CallTree, node: number): SourceFrame {
    const { className, methodName, lineNumber: line } = frameAt(tree, node);
    return { className, methodName, line, descriptor: tree.descriptors[tree.descriptor[node]!]! };
}

/** The method as `class#method`, which is how methods are keyed and matched. */
export const frameKey = (names: FrameNames, frame: number): string => `${names.classNames[frame]!}#${names.methodNames[frame]!}`;

/** The method as a person reads it, `class.method`. */
export const frameTitle = (names: FrameNames, frame: number): string => `${names.classNames[frame]!}.${names.methodNames[frame]!}`;

/** The call stack at a node for display, innermost first, cut to a readable length. */
export function displayStack(tree: CallTree, node: number, limit = 24): string[] {
    const stack: string[] = [];
    for (let up = node; up >= 0 && stack.length < limit; up = tree.parent[up]!) {
        const line = tree.line[up]!;
        stack.push(frameTitle(tree.names, tree.frame[up]!) + (line ? `:${line}` : ''));
    }
    return stack;
}

/** Adds a node's own time in each window to `target`. */
export function addSelf(target: Float64Array, tree: CallTree, node: number): void {
    const start = node * tree.windowCount;
    for (let window = 0; window < tree.windowCount; window++) {
        target[window]! += tree.self[start + window]!;
    }
}

/**
 * Answers a question about a method once, however many nodes ran it.
 *
 * Give the result the names of a report, then ask it by frame number. The
 * answers live as long as those names do.
 */
export function perFrame<Answer>(
    answer: (className: string, methodName: string) => Answer,
): (names: FrameNames) => (frame: number) => Answer {
    const lookups = new WeakMap<FrameNames, (frame: number) => Answer>();
    return (names) => {
        let lookup = lookups.get(names);
        if (!lookup) {
            const known: Answer[] = [];
            const asked = new Uint8Array(names.classNames.length);
            lookup = (frame) => {
                if (asked[frame] === 0) {
                    known[frame] = answer(names.classNames[frame]!, names.methodNames[frame]!);
                    asked[frame] = 1;
                }
                return known[frame]!;
            };
            lookups.set(names, lookup);
        }
        return lookup;
    };
}
