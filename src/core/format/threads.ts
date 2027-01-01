/**
 * Decodes the threads of a profile straight into compact call trees.
 *
 * Wire format, confirmed against AbstractNodeExporter.java: ThreadNode.children
 * is a FLAT POOL of every StackTraceNode in the thread. ThreadNode.children_refs
 * index that pool for the thread's direct children; each pooled node's own
 * children_refs index the same pool. StackTraceNode.children is reserved/unused.
 * IndexedListBuilder appends without deduping, so every node has exactly one
 * parent and time cannot be counted twice.
 *
 * times[i] pairs positionally with SamplerData.time_windows[i]. ProtoTimeEncoder
 * emits a full-length array, zero-filled for windows the node was absent from.
 *
 * The threads are nearly all of a report's bytes. The rest is small and changes
 * more often, so it goes through the schema in decode.ts.
 *
 * @author Braydon (Rainnny)
 */
import { FrameInterner } from './intern.ts';
import { Refused } from './refused.ts';
import type { CallTree } from './types.ts';
import { DELIMITED, eachField, FIXED64, VARINT, type WireReader } from './wire.ts';

/**
 * Every thread costs memory even when it is empty, and every node of a stack costs
 * a walk to its root. Real reports hold a few hundred threads and stacks a few
 * hundred frames deep. Java profilers stop at 2048 frames by default.
 */
const MAX_THREADS = 20_000;
const MAX_DEPTH = 4096;

/** Where spark kept a thread's one time before it kept one for every minute. */
const OLD_TIME = 2;

/** Field numbers of ThreadNode in spark_sampler.proto. */
const THREAD = { name: 1, children: 3, times: 4, childrenRefs: 5 } as const;
/** Field numbers of StackTraceNode. */
const NODE = { className: 3, methodName: 4, lineNumber: 6, descriptor: 7, times: 8, childrenRefs: 9 } as const;

/**
 * Times a small report may have room for beyond its own size. Real nodes spend 8
 * bytes on every window, so only made-up or damaged data comes near.
 */
const SMALL_REPORT = 1 << 20;

/** A list of numbers that grows, without an object for each. */
class NumberList {
    values = new Int32Array(1024);
    length = 0;

    push(value: number): void {
        if (this.length === this.values.length) {
            const larger = new Int32Array(this.length * 2);
            larger.set(this.values);
            this.values = larger;
        }
        this.values[this.length++] = value;
    }
}

/** Reads one `repeated double` field. Returns the position after its last value. */
function readTimes(reader: WireReader, wireType: number, limit: number, target: Float64Array, base: number, from: number, windowCount: number): number {
    if (wireType !== DELIMITED && wireType !== FIXED64) {
        throw new Error('times are not numbers');
    }
    const end = wireType === DELIMITED ? reader.fieldEnd(limit) : reader.position + 8;
    if (end > limit || (end - reader.position) % 8 !== 0) {
        throw new Error('times do not fit their field');
    }
    let window = from;
    while (reader.position < end) {
        const value = reader.double();
        if (window < windowCount) {
            target[base + window] = value;
        }
        window++;
    }
    return window;
}

/** Reads one `repeated int32` field of references into the node pool. */
function readRefs(reader: WireReader, wireType: number, limit: number, target: NumberList): void {
    if (wireType === VARINT) {
        target.push(reader.varint());
        return;
    }
    if (wireType !== DELIMITED) {
        throw new Error('references are not numbers');
    }
    const end = reader.fieldEnd(limit);
    while (reader.position < end) {
        target.push(reader.varint());
    }
    if (reader.position !== end) {
        throw new Error('references run past their field');
    }
}

/** The children of every node while the tree is put together: `refs` from `start[node]` to `start[node + 1]`. */
interface Links {
    roots: NumberList;
    refs: NumberList;
    start: Int32Array;
}

/**
 * Sets every node's parent, and returns the nodes with parents before children
 * and siblings in spark's order. Nodes no root leads to come last.
 *
 * Throws unless every node is referenced at most once and no node is its own
 * ancestor, because a walk over such data would never end.
 */
function link(links: Links, parent: Int32Array): { order: Int32Array; reached: number } {
    const count = parent.length;
    const { roots, refs, start } = links;
    const referenced = new Uint8Array(count);
    const claim = (list: NumberList, at: number, by: number): void => {
        const node = list.values[at]!;
        if (node < 0 || node >= count) {
            return;
        }
        if (referenced[node]) {
            throw new Error('a node has two parents');
        }
        referenced[node] = 1;
        parent[node] = by;
    };
    parent.fill(-1);
    for (let i = 0; i < roots.length; i++) {
        claim(roots, i, -1);
    }
    for (let node = 0; node < count; node++) {
        for (let i = start[node]!; i < start[node + 1]!; i++) {
            claim(refs, i, node);
        }
    }

    const order = new Int32Array(count);
    // an explicit stack, because an hour long profile nests deeper than recursion can
    const stack = new Int32Array(count);
    let visited = 0;
    let waiting = 0;
    const push = (node: number): void => {
        if (node >= 0 && node < count) {
            stack[waiting++] = node;
        }
    };
    const walk = (): void => {
        while (waiting > 0) {
            const node = stack[--waiting]!;
            order[visited++] = node;
            for (let i = start[node + 1]! - 1; i >= start[node]!; i--) {
                push(refs.values[i]!);
            }
        }
    };
    for (let i = roots.length - 1; i >= 0; i--) {
        push(roots.values[i]!);
    }
    walk();
    const reached = visited;
    for (let node = 0; node < count; node++) {
        if (!referenced[node]) {
            push(node);
            walk();
        }
    }
    if (visited !== count) {
        throw new Error('a node is its own ancestor');
    }
    const depth = new Int32Array(count);
    for (const node of order) {
        depth[node] = parent[node]! < 0 ? 1 : depth[parent[node]!]! + 1;
        if (depth[node]! > MAX_DEPTH) {
            throw new Refused(`this spark report holds a stack more than ${MAX_DEPTH} frames deep, and cannot be read`);
        }
    }
    return { order, reached };
}

/** Turns the time beneath each node into its own time: what its children do not account for. */
function subtractChildren(times: Float64Array, windowCount: number, links: Links, order: Int32Array): void {
    const { refs, start } = links;
    const count = order.length;
    // parents first, so that a child still holds its full time when it is subtracted
    for (let i = 0; i < count; i++) {
        const node = order[i]!;
        const base = node * windowCount;
        for (let at = start[node]!; at < start[node + 1]!; at++) {
            const child = refs.values[at]!;
            if (child < 0 || child >= count) {
                continue;
            }
            for (let window = 0; window < windowCount; window++) {
                times[base + window]! -= times[child * windowCount + window]!;
            }
        }
        for (let window = 0; window < windowCount; window++) {
            // spark's own rounding leaves tiny negatives
            if (times[base + window]! < 0) {
                times[base + window] = 0;
            }
        }
    }
}

/** Decodes every thread between the given positions. `spans` holds a start and an end for each. */
export function decodeThreads(reader: WireReader, spans: number[], windowCount: number): CallTree[] {
    if (spans.length / 2 > MAX_THREADS) {
        throw new Refused(`this spark report holds ${spans.length / 2} threads, and more than ${MAX_THREADS} cannot be read`);
    }
    const interner = new FrameInterner(reader.bytes);
    let room = Math.max(SMALL_REPORT, reader.bytes.length);
    const threads: CallTree[] = [];
    for (let i = 0; i < spans.length; i += 2) {
        let count = 0;
        eachField(reader, spans[i]!, spans[i + 1]!, (id) => {
            count += id === THREAD.children ? 1 : 0;
        });
        // a few damaged bytes must not ask for gigabytes
        room -= (count + 1) * windowCount;
        if (room < 0) {
            throw new Error('more times than the data can hold');
        }
        threads.push(decodeThread(reader, spans[i]!, spans[i + 1]!, count, windowCount, interner));
    }
    return threads;
}

function decodeThread(reader: WireReader, threadStart: number, threadEnd: number, count: number, windowCount: number, interner: FrameInterner): CallTree {
    const empty = interner.stringAt(0, 0);
    const frame = new Int32Array(count);
    const line = new Int32Array(count);
    const descriptor = new Int32Array(count);
    const parent = new Int32Array(count);
    const self = new Float64Array(count * windowCount);
    const totalByWindow = new Float64Array(windowCount);
    const links: Links = { roots: new NumberList(), refs: new NumberList(), start: new Int32Array(count + 1) };
    let name = '';
    let node = 0;
    let threadWindow = 0;

    const readNode = (end: number): void => {
        let className = empty;
        let methodName = empty;
        let window = 0;
        links.start[node] = links.refs.length;
        while (reader.position < end) {
            const tag = reader.varint();
            const id = tag >>> 3;
            const wireType = tag & 7;
            if (id === NODE.times) {
                window = readTimes(reader, wireType, end, self, node * windowCount, window, windowCount);
            } else if (id === NODE.childrenRefs) {
                readRefs(reader, wireType, end, links.refs);
            } else if ((id === NODE.className || id === NODE.methodName) && wireType === DELIMITED) {
                const stringEnd = reader.fieldEnd(end);
                const text = interner.stringAt(reader.position, stringEnd);
                reader.position = stringEnd;
                if (id === NODE.className) {
                    className = text;
                } else {
                    methodName = text;
                }
            } else if (id === NODE.descriptor && wireType === DELIMITED) {
                const stringEnd = reader.fieldEnd(end);
                descriptor[node] = interner.descriptorOf(interner.stringAt(reader.position, stringEnd));
                reader.position = stringEnd;
            } else if (id === NODE.lineNumber && wireType === VARINT) {
                line[node] = reader.varint();
            } else if (id === 0) {
                throw new Error('a field has no number');
            } else {
                reader.skip(wireType, end);
            }
        }
        if (reader.position !== end) {
            throw new Error('a node runs past its field');
        }
        frame[node] = interner.frameOf(className, methodName);
        node++;
    };

    eachField(reader, threadStart, threadEnd, (id, wireType) => {
        if (id === THREAD.children) {
            if (wireType !== DELIMITED) {
                throw new Error('a node is not a message');
            }
            readNode(reader.fieldEnd(threadEnd));
        } else if (id === THREAD.name && wireType === DELIMITED) {
            const end = reader.fieldEnd(threadEnd);
            name = new TextDecoder('utf-8', { ignoreBOM: true }).decode(reader.bytes.subarray(reader.position, end));
        } else if (id === OLD_TIME && wireType === FIXED64) {
            // its nodes are nested and would all be skipped, which would read as a server that did nothing
            throw new Refused('this spark report was made by a version of spark too old to read: update spark and record again');
        } else if (id === THREAD.times) {
            threadWindow = readTimes(reader, wireType, threadEnd, totalByWindow, 0, threadWindow, windowCount);
        } else if (id === THREAD.childrenRefs) {
            readRefs(reader, wireType, threadEnd, links.roots);
        }
    });
    links.start[count] = links.refs.length;

    // older data can omit the thread's own times, so fall back to its outermost frames
    if (totalByWindow.every((value) => value === 0)) {
        for (let i = 0; i < links.roots.length; i++) {
            const root = links.roots.values[i]!;
            for (let window = 0; root >= 0 && root < count && window < windowCount; window++) {
                totalByWindow[window]! += self[root * windowCount + window]!;
            }
        }
    }

    const { order, reached } = link(links, parent);
    subtractChildren(self, windowCount, links, order);

    const selfTotal = new Float64Array(count);
    for (let i = 0; i < count; i++) {
        let total = 0;
        for (let window = 0; window < windowCount; window++) {
            total += self[i * windowCount + window]!;
        }
        selfTotal[i] = total;
    }
    return { name, names: interner.names, count, windowCount, totalByWindow, order: order.subarray(0, reached), frame, line, descriptor, descriptors: interner.descriptors, parent, self, selfTotal };
}
