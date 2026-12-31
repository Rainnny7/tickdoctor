/**
 * Turns threads written out as spark's messages into call trees, through the real
 * bytes and the real decoder.
 *
 * @author Braydon (Rainnny)
 */
import protobuf from 'protobufjs/light.js';
import { decode } from '../../src/core/format/decode.ts';
import { SCHEMA } from '../../src/core/format/schema.ts';
import { buildModel } from '../../src/core/tree/tree.ts';
import type { CallTree, Model, SamplerData } from '../../src/core/format/types.ts';

const ROOT = protobuf.Root.fromJSON(SCHEMA);

/** A StackTraceNode. References are positions in the thread's `children`. */
export interface RawNode {
    class_name?: string;
    method_name?: string;
    line_number?: number;
    times?: number[];
    children_refs?: number[];
}

/** A ThreadNode, with every node of the thread in `children`. */
export interface RawThread {
    name?: string;
    times?: number[];
    children?: RawNode[];
    children_refs?: number[];
}

/** A report as a test writes it. */
export type RawReport = Omit<SamplerData, 'threads'> & { threads?: RawThread[] };

/** Encodes a made-up message, such as `spark.SamplerData`. */
export function encode(message: string, payload: object): Uint8Array {
    const type = ROOT.lookupType(message);
    return type.encode(type.fromObject(payload)).finish();
}

/** The call trees of the given threads. */
export function treesOf(threads: RawThread[], windows: number[] = [1]): CallTree[] {
    const decoded = decode(encode('spark.SamplerData', { metadata: {}, threads, time_windows: windows }), 'sampler');
    return decoded.type === 'sampler' ? decoded.data.threads! : [];
}

/** The model of a report. Only the threads go through bytes, so nothing else gains defaults. */
export function modelOf(report: RawReport): Model {
    return buildModel({ ...report, threads: treesOf(report.threads ?? [], report.time_windows ?? []) });
}
