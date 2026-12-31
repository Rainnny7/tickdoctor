import protobuf from 'protobufjs';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';
import type { HeapData, PlatformMetadata, SamplerData, SparkType } from './types.ts';

const PROTO_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'proto');

let rootPromise: Promise<protobuf.Root> | null = null;

function loadRoot(): Promise<protobuf.Root> {
    if (!rootPromise) {
        const root = new protobuf.Root();
        // resolve `import "spark/spark.proto"` against our vendored proto dir.
        // protobufjs runs this for the entry files too, which already carry an
        // absolute path, so leave those alone.
        root.resolvePath = (_origin, target) => (isAbsolute(target) ? target : join(PROTO_DIR, target));
        rootPromise = root.load(
            [join(PROTO_DIR, 'spark', 'spark_sampler.proto'), join(PROTO_DIR, 'spark', 'spark_heap.proto')],
            { keepCase: true },
        );
    }
    return rootPromise;
}

const MESSAGES = {
    sampler: 'spark.SamplerData',
    heap: 'spark.HeapData',
} as const;

export type Decoded =
    | { type: 'sampler'; data: SamplerData }
    | { type: 'heap'; data: HeapData };

const HEALTH_UNSUPPORTED = 'health reports are not supported yet. Pass a profiler or heap dump.';
const UNREADABLE = 'could not read this spark report: the data is damaged, truncated or not a spark report';

/** One protobuf field as it sits on the wire. `bytes` is null unless it is length-delimited. */
interface WireField {
    id: number;
    wireType: number;
    bytes: Uint8Array | null;
}

/**
 * The fields of one message, read without a schema. Throws on a field that does
 * not fit the buffer, which catches damaged input before the much looser
 * generated decoder can turn it into half a report.
 */
function wireFields(buffer: Uint8Array): WireField[] {
    const reader = protobuf.Reader.create(buffer);
    const fields: WireField[] = [];
    while (reader.pos < reader.len) {
        const tag = reader.uint32();
        const id = tag >>> 3;
        const wireType = tag & 7;
        // spark never writes groups, so 3 and 4 only come from junk
        if (id === 0 || wireType === 3 || wireType === 4 || wireType > 5) {
            throw new Error(UNREADABLE);
        }
        let bytes: Uint8Array | null = null;
        if (wireType === 2) {
            bytes = reader.bytes();
        } else {
            reader.skipType(wireType);
        }
        if (reader.pos > reader.len) {
            throw new Error(UNREADABLE);
        }
        fields.push({ id, wireType, bytes });
    }
    return fields;
}

/**
 * Which report a buffer holds. The three share field numbers, and a health report
 * decodes "successfully" as a heap dump, so the shape of field 2 has to decide:
 * a thread (string name), a heap entry (numbers), or a window id to statistics.
 */
function sniff(fields: WireField[]): SparkType | null {
    const second = fields.find((field) => field.id === 2)?.bytes;
    if (second) {
        const inner = wireFields(second);
        const has = (id: number, wireType: number) => inner.some((field) => field.id === id && field.wireType === wireType);
        if (has(1, 2) || has(3, 2)) {
            return 'sampler';
        }
        return has(1, 0) && has(2, 2) ? 'health' : 'heap';
    }

    // A health report without any window: only its metadata has the upload time
    // as a number in field 5, where a profile has a message.
    const metadata = fields.find((field) => field.id === 1)?.bytes;
    if (metadata && wireFields(metadata).some((field) => field.id === 5 && field.wireType === 0)) {
        return 'health';
    }
    return null;
}

/** protobufjs hands an enum value this schema does not know back as its raw number. */
function known(holder: object | null | undefined, field: string): void {
    const record = holder as Record<string, unknown> | null | undefined;
    if (record && typeof record[field] === 'number') {
        record[field] = 'UNKNOWN';
    }
}

/** Newer spark builds can add enum values. Name them so nothing downstream meets a number. */
function normaliseEnums(data: SamplerData | HeapData): void {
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

/**
 * Decode a raw spark protobuf buffer. When `type` is null (a local file carries
 * no content-type) the wire shape decides what it is. Every way of failing ends
 * in one message a user can act on.
 */
export async function decode(buffer: Buffer, type: SparkType | null): Promise<Decoded> {
    const root = await loadRoot();

    if (type === 'health') {
        throw new Error(HEALTH_UNSUPPORTED);
    }

    let kind: SparkType | null;
    let data: SamplerData | HeapData;
    try {
        const fields = wireFields(buffer);
        kind = type ?? sniff(fields);
        if (kind === 'health') {
            throw new Error(HEALTH_UNSUPPORTED);
        }
        if (!kind || !(kind in MESSAGES)) {
            throw new Error(UNREADABLE);
        }
        const Message = root.lookupType(MESSAGES[kind]);
        data = Message.toObject(Message.decode(buffer), {
            longs: Number,
            enums: String,
            defaults: true,
            arrays: true,
        }) as SamplerData | HeapData;
    } catch (error) {
        if (error instanceof Error && error.message === HEALTH_UNSUPPORTED) {
            throw error;
        }
        throw new Error(UNREADABLE, { cause: error });
    }

    const content = kind === 'sampler' ? (data as SamplerData).threads : (data as HeapData).entries;
    // a named report type may legitimately be empty, but it still says what made it
    if (!content?.length && (!type || !data.metadata)) {
        throw new Error(UNREADABLE);
    }

    normaliseEnums(data);
    return kind === 'sampler'
        ? { type: 'sampler', data: data as SamplerData }
        : { type: 'heap', data: data as HeapData };
}
