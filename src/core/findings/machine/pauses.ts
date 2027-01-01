/**
 * What cleaning Java's memory costs: stops of the whole server, and collectors
 * that run beside it but cannot keep up.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../../format/types.ts';
import { isCostlyFullCollection, latestPauseMs, type Environment, type GcStats } from '../../runtime/environment.ts';
import { highest } from '../extremes.ts';
import type { Verdict } from '../types.ts';
import { heapLimit, heapSamples, keptAfterCollection, largerHeap } from './heap.ts';
import type { MachineCause } from './types.ts';

/** Time a tick may take where the report does not say: a mean pause as long uses up a whole tick. */
const USUAL_TICK_MS = 50;
/** Judgement: a proxy has no tick that a stop could be longer than, and this is a delay players feel. */
const LONG_PROXY_PAUSE_MS = 200;
/** Part of all time spent paused. */
const PAUSED_SHARE = 0.05;
/** Part of all time spent paused that makes every tick later on average, whatever its longest one was. */
const EXPLAINS_LOAD = 0.15;
/** Part of the longest tick a full collection must fill to explain it. */
const EXPLAINS_TICK = 0.3;
/** With less than this in use, a full heap is not what forced a full collection. */
const HALF_EMPTY = 0.5;
/** A heap this full while the collector is still working has no room left to give out. */
const NO_ROOM = 0.95;

const percent = (value: number): string => `${Math.round(value * 100)}%`;
const megabytes = (bytes: number): string => `${Math.round(bytes / 1024 ** 2).toLocaleString('en-US')} MB`;

/** Part of all time a kind of collection has stopped everything since the start. */
const shareOf = ({ avgTimeMs, everyMs }: GcStats): number => (everyMs ? avgTimeMs / (everyMs + avgTimeMs) : 0);

/**
 * The collectors of a proxy, without what ran after the recording. spark reads
 * these figures when it writes the report, and writing it can cause a collection
 * itself, so a single recent one says nothing about the time before.
 */
export const settledCollectors = (collectors: GcStats[]): GcStats[] =>
    collectors.map((gc) => (gc.recentTotal === 1 ? { ...gc, recentTotal: null, recentAvgTimeMs: null } : gc));

/** The collectors that stop a proxy too long or too often. */
export const proxyStops = ({ gc }: Environment): GcStats[] => settledCollectors(gc).filter((stats) =>
    stats.kind === 'pause' && ((stats.total > 1 && latestPauseMs(stats) >= LONG_PROXY_PAUSE_MS) || shareOf(stats) >= PAUSED_SHARE));

/** What the pause checks know about the rest of the report. */
export interface PauseContext {
    model: Model;
    environment: Environment;
    verdict: Verdict;
    /** "the server", "the proxy" or "the game". */
    host: string;
    memoryShort: boolean;
    /** Whether this is a proxy, which has no ticks to compare a stop with. */
    proxy: boolean;
}

/** "second", "20 seconds" or "3 minutes", to follow "every". */
function interval(milliseconds: number): string {
    const seconds = Math.max(1, Math.round(milliseconds / 1000));
    return seconds >= 120 ? `${Math.round(seconds / 60)} minutes` : seconds === 1 ? 'second' : `${seconds} seconds`;
}

/** How often a collector stopped everything. The count and the interval cover the whole run, so only the average of the whole run goes with them. */
function sinceStart({ total, everyMs, avgTimeMs }: GcStats, host: string): string {
    return `Since ${host} started: ${total === 1 ? 'once' : `${total.toLocaleString('en-US')} times`}`
        + `${everyMs && total > 1 ? `, about every ${interval(everyMs)}` : ''}, ${Math.round(avgTimeMs)} ms${total > 1 ? ' on average' : ''}.`;
}

/** Bytes of new objects a second, the middle value of up to an hour, or null. */
function allocationRate(model: Model): number | null {
    const values = (model.metadata.metrics?.memory_allocation?.values ?? []).filter((value) => value > 0).sort((a, b) => a - b);
    const { alloc_bps_last15m: average } = model.metadata.platform_statistics?.memory ?? {};
    return values[values.length >> 1] || average?.median || null;
}

/** The allocation rate as a sentence. It has no good or bad value of its own: the collections it causes do. */
function allocated(model: Model): string {
    const rate = allocationRate(model);
    return rate ? ` Around ${megabytes(rate)} of new objects were made each second, and half of that would need about half as many cleanings.` : '';
}

const SHORTAGE_FIRST = 'Solve the shortage of memory described here first: memory that must be read back from disk makes each stop longer. ';

/** Full collections, which stop everything until the whole heap is clean. */
export function fullCollections({ model, environment, verdict, host, memoryShort, proxy }: PauseContext): MachineCause[] {
    const kept = keptAfterCollection(model, environment);
    // G1 cleans old memory in small steps, and does this only when it has no other way or was told to:
    // https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-garbage-collector-tuning.html
    const g1 = environment.collector === 'g1';
    const asked = g1 && kept !== null && kept.used / kept.max < HALF_EMPTY && environment.vmArgs !== null && environment.flags['DisableExplicitGC'] !== 'true';
    return environment.gc.filter(isCostlyFullCollection).map((collector) => {
        const latest = latestPauseMs(collector);
        return {
            id: 'full-collections',
            title: `Java stopped everything for ${Math.round(latest)} ms${collector.recentAvgTimeMs !== null ? ' during the recording' : ''} to clean its whole memory`,
            detail: `${sinceStart(collector, host)} Everything freezes meanwhile, and no method in the list is to blame for it.`
                + `${collector.recentTotal === 0 ? ' None of them happened during the recording.' : ''}`
                + `${g1 ? ' This collector does it only as a last resort, or when a program asks for it.' : ''}`,
            advice: `${memoryShort ? SHORTAGE_FIRST : ''}${asked
                ? `Only ${percent(kept.used / kept.max)} of the heap was still in use after cleaning, so a full heap is an unlikely reason. A plugin or tool may be asking for it (System.gc(), or a heap summary): add -XX:+DisableExplicitGC to ignore requests from plugins, and see whether it stops. The log of the garbage collector (-Xlog:gc from Java 9 on) names the reason of each one.`
                : 'Find what fills the memory: record with --alloc, and compare memory use over a few hours. More heap only delays it if something leaks.'}`,
            // one collection in days does not explain spikes that keep coming
            likelyCause: proxy ? verdict.proxy?.cause === 'collector' : collector.total > 1 && collector.recentTotal !== 0
                && ((verdict.level === 'spikes' && latest >= (verdict.numbers.maxMs ?? Infinity) * EXPLAINS_TICK)
                    || ((verdict.level === 'spikes' || verdict.level === 'overloaded') && shareOf(collector) >= EXPLAINS_LOAD)),
        };
    });
}

/** The entry for all collectors whose ordinary stops cost too much, or null. One entry, because the way out is the same. */
export function ordinaryPauses({ model, environment, verdict, host, memoryShort, proxy }: PauseContext): MachineCause | null {
    const pauses = environment.gc.filter((gc) => gc.kind === 'pause' && !isCostlyFullCollection(gc));
    const long = pauses.filter((gc) => gc.generation !== 'old' && gc.total > 1 && latestPauseMs(gc) >= (proxy ? LONG_PROXY_PAUSE_MS : verdict.numbers.idealMs ?? USUAL_TICK_MS));
    const frequent = pauses.filter((gc) => !long.includes(gc) && shareOf(gc) >= PAUSED_SHARE);
    const paused = frequent.reduce((all, gc) => all + shareOf(gc), 0);
    const often = `Java spent ${percent(paused)} of the time since ${host} started stopped to clean memory`;
    const alsoRecent = (gc: GcStats): string => (gc.recentAvgTimeMs !== null ? ` During the recording a stop took ${Math.round(gc.recentAvgTimeMs)} ms on average.` : '');
    const oftenDetail = frequent.map((gc) => `${sinceStart(gc, host)}${alsoRecent(gc)}`).join(' ');
    const first = memoryShort ? SHORTAGE_FIRST : '';
    if (long.length) {
        const stops = long.map((gc) => `${Math.round(latestPauseMs(gc))} ms at a time${gc.recentAvgTimeMs !== null ? ' during the recording' : ''}`);
        const figures = long.map((gc) => (long.length > 1 ? `Those of ${Math.round(latestPauseMs(gc))} ms, ${sinceStart(gc, host).replace('Since', 'since')}` : sinceStart(gc, host)));
        return {
            id: 'long-pauses',
            title: `Java stopped ${host} for ${stops.join(', and for ')} to clean memory`,
            detail: [proxy ? 'Each such stop delays every player at once.' : 'Each such stop is longer than a tick may take.', ...figures, ...(frequent.length ? [`${often}. ${oftenDetail}`] : [])].join(' '),
            // the length follows what survives, and the number follows what is allocated
            advice: `${first}How long a stop takes depends mostly on how much is still in use when it starts, and how often one comes depends on how much is allocated (record with --alloc to see who does).${allocated(model)}`,
            likelyCause: proxy ? verdict.proxy?.cause === 'collector'
                : verdict.level === 'spikes' && long.some((gc) => gc.recentTotal !== 0 && latestPauseMs(gc) >= (verdict.numbers.idealMs ?? Infinity)),
        };
    }
    return frequent.length ? {
        id: 'frequent-pauses',
        title: often,
        detail: oftenDetail,
        advice: `${first}Reduce how much memory is allocated (record with --alloc to see who does).${allocated(model)} More heap would also make stops rarer. ${largerHeap(environment, memoryShort)}`,
        likelyCause: proxy ? verdict.proxy?.cause === 'collector' : (verdict.level === 'overloaded' || verdict.level === 'spikes') && paused >= EXPLAINS_LOAD,
    } : null;
}

/**
 * A collector that runs beside the server and has no room left while it works.
 * Threads that need memory then have to wait for it ("allocation stall"), which
 * no figure in the report counts, so this is never called the cause.
 */
export function collectorBehind({ model, environment, memoryShort }: PauseContext): MachineCause | null {
    const max = heapLimit(environment);
    const kept = keptAfterCollection(model, environment);
    if ((environment.collector !== 'zgc' && environment.collector !== 'shenandoah') || !max || !kept) {
        return null;
    }
    // the cycle that cleans new objects: "Minor" where there are generations, else the only one
    const cycle = environment.gc.find((gc) => gc.kind === 'concurrent' && gc.generation === 'young') ?? environment.gc.find((gc) => gc.kind === 'concurrent');
    const rate = allocationRate(model);
    const peak = highest(heapSamples(model).map(({ used }) => used), 0);
    const fillsInMs = rate ? (Math.max(0, max - kept.used) / rate) * 1000 : null;
    const cycleMs = cycle ? latestPauseMs(cycle) : 0;
    const tooSlow = fillsInMs !== null && cycleMs > 0 && fillsInMs <= cycleMs;
    if (!tooSlow && peak < max * NO_ROOM) {
        return null;
    }
    return {
        id: 'collector-behind',
        title: 'Java may be running out of free memory before it has finished cleaning',
        detail: [
            ...(peak >= max * NO_ROOM ? [`Memory use reached ${percent(peak / max)} of the heap.`] : []),
            ...(tooSlow ? [`At ${megabytes(rate!)} of new objects a second, the free part of the heap lasts ${(fillsInMs! / 1000).toFixed(1)} seconds, and one cleaning takes ${(cycleMs / 1000).toFixed(1)}.`] : []),
            'This collector works beside the server. When it is too late, threads that need memory have to wait for it. The report does not count such waits.',
        ].join(' '),
        advice: `Look for "Allocation Stall" (ZGC) or "Degenerated GC" (Shenandoah) in the log of the garbage collector (-Xlog:gc from Java 9 on). If it is there, reduce how much is allocated (record with --alloc). More heap also gives the collector more time. ${largerHeap(environment, memoryShort)}`,
        likelyCause: false,
    };
}
