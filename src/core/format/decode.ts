/**
 * Turns the bytes of a report into data, or says in one message why it cannot.
 *
 * Nothing here needs files or Node, so it also runs in a browser. The schema is a
 * module generated from `proto/` (`npm run schema`). Threads are nearly all of a
 * profile and are decoded by hand, see threads.ts.
 *
 * protobufjs compiles its decoders with `Function`, which the web page forbids:
 * build/web.ts compiles them beforehand.
 *
 * @author Braydon (Rainnny)
 */
import protobuf from 'protobufjs/light.js';
import { Refused } from './refused.ts';
import { SCHEMA } from './schema.ts';
import { decodeThreads } from './threads.ts';
import type { HealthData, HeapData, PlatformMetadata, SamplerData, SparkType } from './types.ts';
import { DELIMITED, eachField, VARINT, WireReader } from './wire.ts';

const ROOT = protobuf.Root.fromJSON(SCHEMA);
const MESSAGES = {
    sampler: ROOT.lookupType('spark.SamplerData'),
    heap: ROOT.lookupType('spark.HeapData'),
    health: ROOT.lookupType('spark.HealthData'),
};
/** Field number of SamplerData.threads. */
const THREADS = 2;

export type Decoded =
    | { type: 'sampler'; data: SamplerData }
    | { type: 'heap'; data: HeapData }
    | { type: 'health'; data: HealthData };

/** A week of minutes. A longer list was made to keep this tool busy, and no comparison of minutes is quick on it. */
const MAX_WINDOWS = 10_000;

/**
 * Nearly all top-level fields are heap entries, or the classes a profile names.
 * The largest reports hold some 40,000. A small file can unpack to millions of
 * tiny ones, which would take all the memory before anything could be said.
 */
const MAX_ENTRIES = 500_000;

const UNREADABLE = 'could not read this spark report: the data is damaged, truncated or not a spark report';

/** One top-level field as it sits on the wire. */
interface WireField {
    id: number;
    wireType: number;
    /** Where the tag starts, where the value starts, and where both end. */
    start: number;
    value: number;
    end: number;
}

/**
 * The top-level fields of a report, read without a schema. Throws on a field that
 * does not fit the data, which catches damaged input before the much looser
 * generated decoder can turn it into half a report.
 */
function topLevelFields(reader: WireReader): WireField[] {
    const fields: WireField[] = [];
    eachField(reader, 0, reader.bytes.length, (id, wireType, start, end) => {
        if (wireType === DELIMITED) {
            reader.fieldEnd(end);
        }
        if (fields.length === MAX_ENTRIES) {
            throw new Refused(`this spark report holds more than ${MAX_ENTRIES} entries, and cannot be read`);
        }
        fields.push({ id, wireType, start, value: reader.position, end });
    });
    return fields;
}

/**
 * Which report the data holds. The three share field numbers, and a health report
 * decodes "successfully" as a heap dump, so the shape of field 2 has to decide:
 * a thread (string name), a heap entry (numbers), or a window id to statistics.
 */
function sniff(reader: WireReader, fields: WireField[]): SparkType | null {
    const message = (id: number) => fields.find((field) => field.id === id && field.wireType === DELIMITED);
    /** Whether a message holds a field that satisfies the test. Stops at the first. */
    const has = ({ value, end }: WireField, test: (id: number, wireType: number) => boolean): boolean => {
        let found = false;
        eachField(reader, value, end, (id, wireType) => (found = test(id, wireType)));
        return found;
    };

    const second = message(2);
    if (second) {
        if (has(second, (id, wireType) => (id === 1 || id === 3) && wireType === DELIMITED)) {
            return 'sampler';
        }
        const window = has(second, (id, wireType) => id === 1 && wireType === VARINT);
        return window && has(second, (id, wireType) => id === 2 && wireType === DELIMITED) ? 'health' : 'heap';
    }

    // A health report without any window: only its metadata has the upload time
    // as a number in field 5, where a profile has a message.
    const metadata = message(1);
    return metadata && has(metadata, (id, wireType) => id === 5 && wireType === VARINT) ? 'health' : null;
}

/** Decodes the given fields through the schema. */
function decodeWithSchema(type: protobuf.Type, bytes: Uint8Array, fields: WireField[]): object {
    const kept = new Uint8Array(fields.reduce((size, { start, end }) => size + end - start, 0));
    let size = 0;
    for (const { start, end } of fields) {
        kept.set(bytes.subarray(start, end), size);
        size += end - start;
    }
    return type.toObject(type.decode(kept), { longs: Number, enums: String, defaults: true, arrays: true });
}

function decodeSampler(reader: WireReader, fields: WireField[]): SamplerData {
    const data: SamplerData = decodeWithSchema(MESSAGES.sampler, reader.bytes, fields.filter(({ id }) => id !== THREADS));
    const spans: number[] = [];
    for (const { id, wireType, value, end } of fields) {
        if (id === THREADS) {
            if (wireType !== DELIMITED) {
                throw new Error('a thread is not a message');
            }
            spans.push(value, end);
        }
    }
    data.threads = decodeThreads(reader, spans, data.time_windows?.length ?? 0);
    return data;
}

/** protobufjs hands an enum value this schema does not know back as its raw number. */
function known(holder: object | null | undefined, field: string): void {
    const record = holder as Record<string, unknown> | null | undefined;
    if (record && typeof record[field] === 'number') {
        record[field] = 'UNKNOWN';
    }
}

/** Newer spark builds can add enum values. Name them so nothing downstream meets a number. */
function normaliseEnums(data: Decoded['data']): void {
    const metadata = data.metadata as
        | (NonNullable<SamplerData['metadata']> & { platform_metadata?: PlatformMetadata })
        | null
        | undefined;
    known(metadata, 'sampler_mode');
    known(metadata, 'sampler_engine');
    known(metadata?.platform_metadata, 'type');
    known(metadata?.platform_statistics, 'online_mode');
    known(metadata?.thread_dumper, 'type');
    known(metadata?.data_aggregator, 'type');
    known(metadata?.data_aggregator, 'thread_grouper');
    known(metadata?.creator, 'type');
}

/** Whether there is anything to say about a report. A named type may be empty, as long as it says what made it. */
function hasContent(decoded: Decoded, named: boolean): boolean {
    const { metadata } = decoded.data;
    if (decoded.type === 'health') {
        return Boolean(metadata?.platform_metadata ?? metadata?.platform_statistics ?? metadata?.system_statistics) || Object.keys(decoded.data.time_window_statistics ?? {}).length > 0;
    }
    const content = decoded.type === 'sampler' ? decoded.data.threads : decoded.data.entries;
    return Boolean(content?.length) || (named && Boolean(metadata));
}

/**
 * Decode a raw spark protobuf buffer. When `type` is null (a local file carries
 * no content-type) the wire shape decides what it is. Every way of failing ends
 * in one message a user can act on.
 */
export function decode(bytes: Uint8Array, type: SparkType | null): Decoded {
    let decoded: Decoded | null = null;
    let cause: unknown;
    let kind = type;
    try {
        const reader = new WireReader(bytes);
        const fields = topLevelFields(reader);
        kind ??= sniff(reader, fields);
        if (kind === 'sampler') {
            decoded = { type: 'sampler', data: decodeSampler(reader, fields) };
        } else if (kind === 'heap') {
            decoded = { type: 'heap', data: decodeWithSchema(MESSAGES.heap, bytes, fields) };
        } else if (kind === 'health') {
            decoded = { type: 'health', data: decodeWithSchema(MESSAGES.health, bytes, fields) };
        }
    } catch (error) {
        if (error instanceof Refused) {
            throw error;
        }
        cause = error;
    }
    if (!decoded || !hasContent(decoded, type !== null)) {
        throw new Error(UNREADABLE, { cause });
    }
    const windows = Math.max(
        decoded.type === 'sampler' ? decoded.data.time_windows?.length ?? 0 : 0,
        decoded.type === 'heap' ? 0 : Object.keys(decoded.data.time_window_statistics ?? {}).length,
    );
    if (windows > MAX_WINDOWS) {
        throw new Error(`this spark report holds ${windows} minutes, and more than ${MAX_WINDOWS} cannot be read`);
    }
    normaliseEnums(decoded.data);
    return decoded;
}
