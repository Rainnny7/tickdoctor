/**
 * Gives every distinct method of a report a number.
 *
 * The same few thousand names repeat over hundreds of thousands of nodes. They
 * are compared as bytes, so each becomes a string only once.
 *
 * @author Braydon (Rainnny)
 */
import { canonicalClass } from '../tree/names.ts';
import type { FrameNames } from './types.ts';

/** Finds byte ranges that were seen before. */
class ByteStrings {
    readonly values: string[] = [];
    private readonly bytes: Uint8Array;
    private readonly view: DataView;
    // keeps a byte order mark, which protobufjs keeps too
    private readonly decoder = new TextDecoder('utf-8', { ignoreBOM: true });
    /** Open addressing: the id at each slot, or -1. Its length is a power of two. */
    private slots = new Int32Array(1 << 14).fill(-1);
    private readonly starts: number[] = [];
    private readonly lengths: number[] = [];
    private readonly hashes: number[] = [];

    constructor(bytes: Uint8Array) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    idOf(start: number, end: number): number {
        const { bytes, view } = this;
        // FNV-1a, but four bytes at a time: names are long and this runs twice for each node
        let hash = 0x811c9dc5;
        let at = start;
        for (; at + 4 <= end; at += 4) {
            hash = Math.imul(hash ^ view.getInt32(at, true), 0x01000193);
            hash ^= hash >>> 15;
        }
        for (; at < end; at++) {
            hash = Math.imul(hash ^ bytes[at]!, 0x01000193);
        }
        hash ^= hash >>> 15;

        const mask = this.slots.length - 1;
        let slot = hash & mask;
        for (let id = this.slots[slot]!; id >= 0; id = this.slots[slot]!) {
            if (this.hashes[id] === hash && this.isAt(id, start, end)) {
                return id;
            }
            slot = (slot + 1) & mask;
        }

        const id = this.values.length;
        this.values.push(this.decoder.decode(bytes.subarray(start, end)));
        this.starts.push(start);
        this.lengths.push(end - start);
        this.hashes.push(hash);
        this.slots[slot] = id;
        if (this.values.length * 2 > this.slots.length) {
            this.grow();
        }
        return id;
    }

    private isAt(id: number, start: number, end: number): boolean {
        if (this.lengths[id] !== end - start) {
            return false;
        }
        const { bytes, view } = this;
        let known = this.starts[id]!;
        let at = start;
        for (; at + 4 <= end; at += 4, known += 4) {
            if (view.getInt32(known, true) !== view.getInt32(at, true)) {
                return false;
            }
        }
        for (; at < end; at++, known++) {
            if (bytes[known] !== bytes[at]) {
                return false;
            }
        }
        return true;
    }

    private grow(): void {
        const slots = new Int32Array(this.slots.length * 2).fill(-1);
        const mask = slots.length - 1;
        for (let id = 0; id < this.hashes.length; id++) {
            let slot = this.hashes[id]! & mask;
            while (slots[slot]! >= 0) {
                slot = (slot + 1) & mask;
            }
            slots[slot] = id;
        }
        this.slots = slots;
    }
}

/** Such as `(ILjava/lang/String;)V`. */
const DESCRIPTOR = /^\([^\s()]*\)[^\s()]+$/;

/** Numbers the methods of one report. Classes that differ only in a generated part are one. */
export class FrameInterner {
    readonly names: FrameNames = { classNames: [], methodNames: [] };
    private readonly strings: ByteStrings;
    /** The first string id with the same class name, by string id. */
    private readonly classIds: number[] = [];
    private readonly firstWithName = new Map<string, number>();
    /** The distinct descriptors, after the empty one. Anything else in their place counts as none. */
    readonly descriptors: string[] = [''];
    /** Places in `descriptors`, by string id. */
    private readonly descriptorIds: number[] = [];
    /** Frame numbers by the pair of string ids. */
    private readonly pairs = new Map<number, number>();
    /** The pair and frame last seen at each place of a small cache, which spares most lookups in the map. */
    private readonly recentPairs = new Float64Array(1 << 16).fill(-1);
    private readonly recentFrames = new Int32Array(1 << 16);

    constructor(bytes: Uint8Array) {
        this.strings = new ByteStrings(bytes);
    }

    /** The id of a name, to pass to `frameOf`. */
    stringAt(start: number, end: number): number {
        return this.strings.idOf(start, end);
    }

    frameOf(classString: number, methodString: number): number {
        const classId = this.classIds[classString] ?? this.nameClass(classString);
        // both ids stay far below 2^26, so the pair fits a double exactly
        const pair = classId * 0x4000000 + methodString;
        const place = (Math.imul(classId, 0x9e3779b1) ^ Math.imul(methodString, 0x85ebca6b)) >>> 16;
        if (this.recentPairs[place] === pair) {
            return this.recentFrames[place]!;
        }
        let frame = this.pairs.get(pair);
        if (frame === undefined) {
            frame = this.names.classNames.length;
            this.names.classNames.push(canonicalClass(this.strings.values[classId]!));
            this.names.methodNames.push(this.strings.values[methodString]!);
            this.pairs.set(pair, frame);
        }
        this.recentPairs[place] = pair;
        this.recentFrames[place] = frame;
        return frame;
    }

    descriptorOf(descriptorString: number): number {
        let id = this.descriptorIds[descriptorString];
        if (id === undefined) {
            const text = this.strings.values[descriptorString]!;
            id = DESCRIPTOR.test(text) ? this.descriptors.push(text) - 1 : 0;
            this.descriptorIds[descriptorString] = id;
        }
        return id;
    }

    private nameClass(classString: number): number {
        const name = canonicalClass(this.strings.values[classString]!);
        const first = this.firstWithName.get(name) ?? classString;
        this.firstWithName.set(name, first);
        this.classIds[classString] = first;
        return first;
    }
}
