/**
 * Causes that no call stack shows: the garbage collector stopping everything, a
 * full heap, a busy machine. They have their own units and are never given a
 * share of the samples.
 *
 * @author Braydon (Rainnny)
 */
import type { Environment, GcStats } from '../../runtime/environment.ts';
import { isGameClient } from '../../classify/threads.ts';
import type { Model } from '../../format/types.ts';
import { sparkCommand } from '../capture.ts';
import { findStall, type Stall } from './stall.ts';
import type { Verdict } from '../types.ts';
import type { MachineCause } from './types.ts';

/** Mean pause that costs several ticks at once. */
const LONG_FULL_MS = 200;
/** Mean ordinary pause that uses up a whole tick. */
const LONG_PAUSE_MS = 50;
/** Part of all time spent paused. */
const PAUSED_SHARE = 0.05;
/** Part of the heap still full right after a collection. */
const HEAP_FULL = 0.8;
/** Growth of what survives, as part of the heap, that is worth a warning. */
const HEAP_RISE = 0.15;
/** Memory left on the machine: below this part of it, and below this much, it is short. */
const MEMORY_LEFT = 0.2;
const MEMORY_LEFT_BYTES = 2 * 1024 ** 3;
/** Memory moved to disk, as part of the machine's memory, that shows it really ran out. */
const SWAPPED = 0.1;
/** An average collection this long next to a freeze could have been the freeze. */
const COULD_BE_FREEZE = 0.3;
const CPU_BUSY = 0.85;
const FEW_CORES = 4;
const FEW_CORES_BUSY = 0.7;

const percent = (value: number): string => `${Math.round(value * 100)}%`;
const gigabytes = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** "second", "20 seconds" or "3 minutes", to follow "every". */
function interval(milliseconds: number): string {
    const seconds = Math.max(1, Math.round(milliseconds / 1000));
    return seconds >= 120 ? `${Math.round(seconds / 60)} minutes` : seconds === 1 ? 'second' : `${seconds} seconds`;
}

/** Heap use right after each large drop, which is when garbage was cleared away. */
function lowPoints(model: Model, max: number): number[] {
    const used = (model.metadata.metrics?.memory_usage_heap?.values ?? []).map((value) => value.used ?? 0).filter((value) => value > 0);
    const lows: number[] = [];
    for (let i = 1; i < used.length; i++) {
        if (used[i - 1]! - used[i]! >= max * 0.15) {
            lows.push(used[i]!);
        }
    }
    return lows;
}

/** Fullness of the heap after a collection, or null when the report cannot say. */
function fullAfterCollection(model: Model, environment: Environment): { used: number; max: number } | null {
    const pools = model.metadata.platform_statistics?.memory?.pools ?? [];
    const old = pools.find((pool) => /old gen|tenured/i.test(pool.name ?? ''));
    const used = old?.collection_usage?.used ?? 0;
    const max = old?.collection_usage?.max || old?.usage?.max || environment.heap?.max || 0;
    if (used > 0 && max > 0) {
        return { used, max };
    }
    const heapMax = environment.heap?.max ?? 0;
    const lows = heapMax > 0 ? lowPoints(model, heapMax) : [];
    return lows.length >= 3 ? { used: [...lows].sort((a, b) => a - b)[lows.length >> 1]!, max: heapMax } : null;
}

/**
 * Whether the machine ran out of memory. Judged on Linux only, where spark counts
 * as used what the system cannot free, so its cache is no false alarm. Windows
 * reports its swap including the memory itself, and macOS always looks full.
 */
function memoryShortage(model: Model): { title: string } | null {
    const system = model.metadata.system_statistics;
    const { physical, swap } = system?.memory ?? {};
    const total = physical?.total ?? 0;
    const used = physical?.used ?? 0;
    const swapped = swap?.used ?? 0;
    if (!system?.os?.name || /windows|mac ?os|darwin|bsd/i.test(system.os.name) || total <= 0 || used <= 0 || swapped < total * SWAPPED) {
        return null;
    }
    if (swapped >= total) {
        return { title: `The machine is short of memory: it moved ${gigabytes(swapped)} to disk, more than the ${gigabytes(total)} it has` };
    }
    return total - used < Math.min(total * MEMORY_LEFT, MEMORY_LEFT_BYTES)
        ? { title: `The machine is short of memory: ${gigabytes(used)} of ${gigabytes(total)} are in use, and ${gigabytes(swapped)} more were moved to disk` }
        : null;
}

/** What the collections in the report say about a freeze without samples. */
function matchCollections(stall: Stall, pauses: GcStats[]): string {
    const longest = Math.max(0, ...pauses.map((gc) => Math.max(gc.avgTimeMs, gc.recentAvgTimeMs ?? 0)));
    if (longest <= 0) {
        return 'The report lists no memory cleaning by Java to compare it with.';
    }
    return longest >= stall.tickMs * COULD_BE_FREEZE
        ? `Java's own memory cleaning took up to ${Math.round(longest)} ms on average, so it can be part of this.`
        : `Java's own memory cleaning took at most ${Math.round(longest)} ms on average. It fits only if one was far longer than the rest.`;
}

/** The entry for all collectors whose stops cost too much, or null. One entry, because the way out is the same. */
function pauseCause(pauses: GcStats[], host: string, verdict: Verdict): MachineCause | null {
    const latestOf = (gc: GcStats): number => gc.recentAvgTimeMs ?? gc.avgTimeMs;
    const shareOf = (gc: GcStats): number => (gc.everyMs ? gc.avgTimeMs / (gc.everyMs + gc.avgTimeMs) : 0);
    const long = pauses.filter((gc) => gc.generation !== 'old' && latestOf(gc) >= LONG_PAUSE_MS);
    const frequent = pauses.filter((gc) => !long.includes(gc) && shareOf(gc) >= PAUSED_SHARE);
    const paused = frequent.reduce((all, gc) => all + shareOf(gc), 0);
    const often = `Java spent ${percent(paused)} of the time since ${host} started stopped to clean memory`;
    const alsoRecent = (gc: GcStats): string => (gc.recentAvgTimeMs !== null ? ` During the recording a stop took ${Math.round(gc.recentAvgTimeMs)} ms on average.` : '');
    const oftenDetail = frequent.map((gc) => `${sinceStart(gc, host)}${alsoRecent(gc)}`).join(' ');
    if (long.length) {
        const stops = long.map((gc) => `${Math.round(latestOf(gc))} ms at a time${gc.recentAvgTimeMs !== null ? ' during the recording' : ''}`);
        const figures = long.map((gc) => (long.length > 1 ? `Those of ${Math.round(latestOf(gc))} ms, ${sinceStart(gc, host).replace('Since', 'since')}` : sinceStart(gc, host)));
        return {
            id: 'long-pauses',
            title: `Java stopped ${host} for ${stops.join(', and for ')} to clean memory`,
            detail: [`Each such stop is longer than a tick may take.`, ...figures, ...(frequent.length ? [`${often}. ${oftenDetail}`] : [])].join(' '),
            advice: 'Reduce how much memory is allocated (record with --alloc to see who does), and check that the garbage collector settings suit the heap size.',
            likelyCause: verdict.level === 'spikes' && long.some((gc) => latestOf(gc) >= verdict.numbers.idealMs),
        };
    }
    return frequent.length ? {
        id: 'frequent-pauses',
        title: often,
        detail: oftenDetail,
        advice: 'Reduce how much memory is allocated (record with --alloc to see who does), or give Java more heap if the machine has room.',
        likelyCause: (verdict.level === 'overloaded' || verdict.level === 'spikes') && paused >= 0.15,
    } : null;
}

/** How often a collector stopped everything. The count and the interval cover the whole run, so only the average of the whole run goes with them. */
function sinceStart({ total, everyMs, avgTimeMs }: GcStats, host: string): string {
    return `Since ${host} started: ${total === 1 ? 'once' : `${total.toLocaleString('en-US')} times`}`
        + `${everyMs && total > 1 ? `, about every ${interval(everyMs)}` : ''}, ${Math.round(avgTimeMs)} ms${total > 1 ? ' on average' : ''}.`;
}

/** Everything about the machine and Java that could explain the verdict, likely causes first. */
export function findMachineCauses(model: Model, environment: Environment | null, verdict: Verdict): MachineCause[] {
    if (!environment) {
        return [];
    }
    const causes: MachineCause[] = [];
    const bad = verdict.level === 'overloaded' || verdict.level === 'spikes';
    const { maxMs } = verdict.numbers;
    const client = isGameClient(model);
    const host = client ? 'the game' : 'the server';

    const pauses = environment.gc.filter((gc) => gc.kind === 'pause' && gc.total > 0);

    const shortage = memoryShortage(model);
    const stall = findStall(model);
    if (stall) {
        const seconds = (milliseconds: number): string => (milliseconds / 1000).toFixed(1);
        causes.push({
            id: 'process-stopped',
            title: `The whole process stood still during the ${Math.round(stall.tickMs)} ms tick${stall.times > 1 ? `, and during ${stall.times - 1} other long one${stall.times > 2 ? 's' : ''}` : ''}`,
            detail: `The tick thread has no samples for ${seconds(stall.missingMs)} of the ${seconds(stall.windowMs)} seconds around it. Code that works or waits for something would have left some, so no plugin and nothing in the list explains it. ${matchCollections(stall, pauses)}`,
            advice: shortage
                ? 'The most likely reason is the shortage of memory described here. A paused virtual machine would look the same.'
                : 'Check whether the machine ran out of memory at that time, whether its virtual machine was paused or moved (ask the host), and the log of the garbage collector for one very long stop.',
            likelyCause: bad,
        });
    }
    if (shortage) {
        causes.push({
            id: 'memory-short',
            title: shortage.title,
            detail: 'Memory on disk must be read back before the code that needs it can go on, and until then everything can stand still. The disk cache of the system is not counted here.',
            advice: 'Give the machine more memory, stop other programs on it, or give Java less heap if it does not need it all. To see it happen, run "vmstat 1" on the machine during a freeze: si and so are memory moving from and to the disk.',
            likelyCause: bad && stall !== null,
        });
    }

    for (const collector of pauses) {
        const latest = collector.recentAvgTimeMs ?? collector.avgTimeMs;
        if (collector.generation === 'old' && latest >= LONG_FULL_MS) {
            causes.push({
                id: 'full-collections',
                title: `Java stopped everything for ${Math.round(latest)} ms${collector.recentAvgTimeMs !== null ? ' during the recording' : ''} to clean its whole memory`,
                detail: `${sinceStart(collector, host)} Everything freezes meanwhile, and no method in the list is to blame for it.`,
                advice: 'Find what fills the memory: record with --alloc, and compare memory use over a few hours. More heap only delays it if something leaks.',
                // one collection in days does not explain spikes that keep coming
                likelyCause: verdict.level === 'spikes' && collector.total > 1 && latest >= (maxMs ?? Infinity) * 0.3,
            });
        }
    }
    const paused = pauseCause(pauses.filter((gc) => gc.generation !== 'old' || (gc.recentAvgTimeMs ?? gc.avgTimeMs) < LONG_FULL_MS), host, verdict);
    if (paused) {
        causes.push(paused);
    }

    const kept = fullAfterCollection(model, environment);
    if (kept && kept.used / kept.max >= HEAP_FULL) {
        causes.push({
            id: 'heap-nearly-full',
            title: `Memory stays ${percent(kept.used / kept.max)} full even after cleaning`,
            detail: `${gigabytes(kept.used)} of ${gigabytes(kept.max)} is still in use after a collection, so Java has to clean more and more often.`,
            advice: `Raise the heap if the machine has memory to spare, and lower what is kept loaded. If it fills up again after every restart, look for a leak with ${sparkCommand(model.metadata)} heapsummary.`,
            likelyCause: bad && kept.used / kept.max >= 0.9,
        });
    }
    const heapMax = environment.heap?.max ?? 0;
    const lows = heapMax > 0 ? lowPoints(model, heapMax) : [];
    const rising = lows.length >= 4 && lows.every((low, i) => i === 0 || low >= lows[i - 1]! * 0.98);
    if (rising && lows.at(-1)! - lows[0]! >= heapMax * HEAP_RISE) {
        causes.push({
            id: 'heap-rising',
            title: 'Memory use after each cleaning keeps rising',
            detail: `From ${gigabytes(lows[0]!)} to ${gigabytes(lows.at(-1)!)} over ${lows.length} cleanings. That can be a leak, or ${client ? 'the game' : 'a server'} still filling up after a start.`,
            advice: `Look again after a few hours. If it still rises, take two ${sparkCommand(model.metadata)} heapsummary reports an hour apart and compare what grew.`,
            likelyCause: false,
        });
    }

    const cpu = environment.cpu;
    if (cpu && cpu.system !== null && cpu.system >= CPU_BUSY) {
        const others = cpu.process !== null && cpu.system - cpu.process >= 0.25;
        causes.push({
            id: 'cpu-busy',
            title: `The machine's processor is ${percent(cpu.system)} busy`,
            detail: others
                ? `Only ${percent(cpu.process!)} is ${client ? 'the game' : 'this server'}. Other programs use the rest, and take time from it.`
                : 'Threads have to wait for a free core, which makes everything in the list look slower than it is.',
            advice: others ? 'Move the other programs elsewhere or limit them.' : 'Reduce the load of the largest costs, or move to a machine with more or faster cores.',
            likelyCause: bad && (others || cpu.system >= 0.95),
        });
    } else if (cpu && cpu.threads > 0 && cpu.threads <= FEW_CORES && (cpu.system ?? cpu.process ?? 0) >= FEW_CORES_BUSY) {
        causes.push({
            id: 'few-cores',
            title: `Only ${cpu.threads} processor threads, and they are ${percent(cpu.system ?? cpu.process ?? 0)} busy`,
            detail: 'Ticking, chunk loading, the network and garbage collection all share them.',
            advice: 'Settings that add worker threads will not help here. Lower the load, or use a machine with more cores.',
            likelyCause: false,
        });
    }
    return causes.sort((a, b) => Number(b.likelyCause) - Number(a.likelyCause));
}
