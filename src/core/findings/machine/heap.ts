/**
 * How full Java's memory is once the garbage is gone.
 *
 * Plain memory use says nothing: a healthy heap fills up, is cleaned, and fills
 * up again. What is still used right after a collection is what the server needs.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../../format/types.ts';
import { parseSize, type Environment } from '../../runtime/environment.ts';
import { lowest } from '../extremes.ts';

const GIB = 1024 ** 3;
const MINUTE_MS = 60_000;
/** Samples this fresh say what is kept now. Older ones can be from before the world was loaded. */
const RECENT_MS = 5 * MINUTE_MS;
/** A fall this large between two samples, as part of the heap, is a collection. */
const COLLECTED = 0.05;
/** A server loads its world and code in this time, so memory rises without a leak. */
export const WARM_UP_MS = 60 * MINUTE_MS;
/** What a rise needs before it is more than chance. */
const RISE_GROUPS = 4;
const RISE_LOWS = 8;
const RISE_SPAN_MS = 30 * MINUTE_MS;
/** Growth of what is kept, as part of the heap, that is worth a warning. */
const RISE = 0.15;
/** Collectors whose old objects have a memory pool of their own size, which they only clean when it fills up. */
const SPLIT_HEAP = new Set(['parallel', 'serial', 'cms']);
/** Room a machine should have left: this part of its memory, or this much. */
const ROOM_LEFT = 0.2;
const ROOM_LEFT_BYTES = 2 * GIB;
/** From 32 GB on, Java needs larger references, so a slightly larger heap holds less: https://docs.oracle.com/en/java/javase/25/vm/java-hotspot-virtual-machine-performance-enhancements.html */
const SMALL_REFERENCES = 32 * GIB;

export const gigabytes = (bytes: number): string => `${(bytes / GIB).toFixed(1)} GB`;

/** Bytes the machine should keep free, below which its memory is short. */
export const roomNeeded = (total: number): number => Math.min(total * ROOM_LEFT, ROOM_LEFT_BYTES);

interface HeapSample {
    /** Milliseconds before the last sample. */
    ageMs: number;
    used: number;
}

/** The most memory Java may use for objects, or null when the report does not say. */
export function heapLimit(environment: Environment): number | null {
    // some versions of spark send 0 here
    return environment.heap?.max || parseSize(environment.flags['Xmx'] ?? '') || null;
}

/** Heap use over the last hour or less, oldest first. */
export function heapSamples(model: Model): HeapSample[] {
    const { timestamp_deltas_ms: deltas = [], values = [] } = model.metadata.metrics?.memory_usage_heap ?? {};
    if (deltas.length !== values.length) {
        return [];
    }
    let time = 0;
    const samples = values.map((value, i) => ({ time: time += Number(deltas[i]), used: value.used ?? 0 }));
    return samples.filter(({ used }) => used > 0).map(({ time: at, used }) => ({ ageMs: time - at, used }));
}

/** The samples taken right after a collection. */
function lowPoints(samples: HeapSample[], max: number): HeapSample[] {
    return samples.filter((sample, i) => {
        const before = samples[i - 1];
        const after = samples[i + 1];
        return before !== undefined && before.used - sample.used >= max * COLLECTED && (after === undefined || after.used >= sample.used);
    });
}

/**
 * Memory still used after a collection, or null when the report cannot say.
 *
 * Every figure here can still hold garbage, so the smallest is closest to the
 * truth. For G1 that matters: its "after collection" figure is also written by
 * steps that free almost nothing (https://bugs.openjdk.org/browse/JDK-8386332).
 */
export function keptAfterCollection(model: Model, environment: Environment): { used: number; max: number } | null {
    const heapMax = heapLimit(environment);
    const pools = model.metadata.platform_statistics?.memory?.pools ?? [];
    const { collector } = environment;
    // generations of ZGC and Shenandoah share the heap, so only their sum means something
    const wholeHeap = collector === 'zgc' || collector === 'shenandoah';
    const kept = pools.filter(({ name = '' }) => (wholeHeap ? /^(ZGC|ZHeap|Shenandoah)/ : /old gen|tenured/i).test(name));
    const afterCollection = kept.reduce((all, pool) => all + (pool.collection_usage?.used ?? 0), 0);
    // pools without a limit say -1
    const poolMax = SPLIT_HEAP.has(collector ?? '') ? Math.max(0, kept[0]?.collection_usage?.max ?? 0, kept[0]?.usage?.max ?? 0) : 0;
    const max = poolMax || heapMax;
    if (!max) {
        return null;
    }
    const recent = heapSamples(model).filter(({ ageMs }) => ageMs <= RECENT_MS);
    const least = lowest(recent.map(({ used }) => used));
    // a pool of 0 was never collected
    if (afterCollection > 0) {
        return { used: Math.min(afterCollection, least), max };
    }
    // without the pools, use falling several times is the sign of collections. Split heaps fill up with old garbage by design
    const collected = collector !== null && !SPLIT_HEAP.has(collector) && lowPoints(recent, max).length >= 3;
    return collected ? { used: least, max } : null;
}

/** A steady rise of what is kept, in a server that has been up for a while, or null. */
export function heapRise(model: Model, environment: Environment): { from: number; to: number; collections: number; spanMs: number } | null {
    const max = heapLimit(environment);
    const { uptimeMs } = environment;
    // split heaps collect garbage of old objects only when full, and rise until then
    if (!max || uptimeMs === null || environment.collector === null || SPLIT_HEAP.has(environment.collector)) {
        return null;
    }
    const lows = lowPoints(heapSamples(model).filter(({ ageMs }) => uptimeMs - ageMs >= WARM_UP_MS), max);
    const spanMs = lows.length ? lows[0]!.ageMs - lows.at(-1)!.ageMs : 0;
    if (lows.length < RISE_LOWS || spanMs < RISE_SPAN_MS) {
        return null;
    }
    // the lowest of each quarter, because most collections leave some garbage behind
    const size = lows.length / RISE_GROUPS;
    const groups = Array.from({ length: RISE_GROUPS }, (_, i) =>
        lowest(lows.slice(Math.round(i * size), Math.round((i + 1) * size)).map(({ used }) => used)));
    const steady = groups.every((low, i) => i === 0 || low > groups[i - 1]!);
    const from = groups[0]!;
    const to = groups.at(-1)!;
    return steady && to - from >= max * RISE ? { from, to, collections: lows.length, spanMs } : null;
}

/** Whether a larger heap would fit, in words. Never a blank "raise it": a heap that does not fit makes the machine use its disk as memory. */
export function largerHeap(environment: Environment, memoryShort: boolean): string {
    if (memoryShort) {
        return 'Do not raise the heap on this machine: it is already short of memory.';
    }
    const { physical, os, heap } = environment;
    const max = heapLimit(environment);
    // macOS counts its cache as used, so what is free there is unknown
    if (!physical || !max || physical.used <= 0 || !os || /mac ?os|darwin|bsd/i.test(os.name)) {
        return 'Raise the heap only if the machine, or the container the server runs in, has memory to spare: this report does not show it.';
    }
    const quarter = max * 1.25;
    const larger = environment.collector !== 'zgc' && max < SMALL_REFERENCES && quarter >= SMALL_REFERENCES ? SMALL_REFERENCES - GIB : quarter;
    if (larger <= max) {
        return 'A slightly larger heap would not help: from 32 GB on, Java needs more memory for the same objects.';
    }
    const free = physical.total - physical.used;
    // Java has not taken all of the present heap yet, and that comes out of the same free memory
    const takes = larger - (heap?.committed ?? 0);
    if (free - takes < roomNeeded(physical.total)) {
        return `Do not raise the heap on this machine as it is: ${gigabytes(free)} of its memory is free, too little for more than the present ${gigabytes(max)}.`;
    }
    return `The machine has ${gigabytes(free)} of memory free, so a heap of ${gigabytes(larger)} would fit. If the server runs in a container or on a rented plan, check that limit first: this report does not show it.`;
}
