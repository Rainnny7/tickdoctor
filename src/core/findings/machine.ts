/**
 * Causes that no call stack shows: the garbage collector stopping everything, a
 * full heap, a busy machine. They have their own units and are never given a
 * share of the samples.
 *
 * @author Braydon (Rainnny)
 */
import type { Environment } from '../runtime/environment.ts';
import { isGameClient } from '../classify/threads.ts';
import type { Model } from '../format/types.ts';
import { sparkCommand } from './capture.ts';
import type { MachineCause, Verdict } from './types.ts';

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

/** Everything about the machine and Java that could explain the verdict, likely causes first. */
export function findMachineCauses(model: Model, environment: Environment | null, verdict: Verdict): MachineCause[] {
    if (!environment) {
        return [];
    }
    const causes: MachineCause[] = [];
    const bad = verdict.level === 'overloaded' || verdict.level === 'spikes';
    const { idealMs, maxMs } = verdict.numbers;
    const client = isGameClient(model);
    const host = client ? 'the game' : 'the server';

    for (const collector of environment.gc.filter((gc) => gc.kind === 'pause' && gc.total > 0)) {
        // the count and the interval cover the whole run, so only the average of the whole run goes with them
        const { avgTimeMs, recentAvgTimeMs, everyMs } = collector;
        const latest = recentAvgTimeMs ?? avgTimeMs;
        const period = recentAvgTimeMs !== null ? ' during the recording' : '';
        const sinceStart = `Since ${host} started: ${collector.total === 1 ? 'once' : `${collector.total.toLocaleString('en-US')} times`}`
            + `${everyMs && collector.total > 1 ? `, about every ${interval(everyMs)}` : ''}, ${Math.round(avgTimeMs)} ms${collector.total > 1 ? ' on average' : ''}.`;
        const pausedShare = everyMs ? avgTimeMs / (everyMs + avgTimeMs) : 0;
        if (collector.generation === 'old' && latest >= LONG_FULL_MS) {
            causes.push({
                id: 'full-collections',
                title: `Java stopped everything for ${Math.round(latest)} ms${period} to clean its whole memory`,
                detail: `${sinceStart} Everything freezes meanwhile, and no method in the list is to blame for it.`,
                advice: 'Find what fills the memory: record with --alloc, and compare memory use over a few hours. More heap only delays it if something leaks.',
                // one collection in days does not explain spikes that keep coming
                likelyCause: verdict.level === 'spikes' && collector.total > 1 && latest >= (maxMs ?? Infinity) * 0.3,
            });
        } else if (collector.generation !== 'old' && latest >= LONG_PAUSE_MS) {
            causes.push({
                id: 'long-pauses',
                title: `Java stopped ${host} for ${Math.round(latest)} ms at a time${period} to clean memory`,
                detail: `Each such stop is longer than a tick may take. ${sinceStart}`,
                advice: 'Reduce how much memory is allocated (record with --alloc to see who does), and check that the garbage collector settings suit the heap size.',
                likelyCause: verdict.level === 'spikes' && latest >= idealMs,
            });
        } else if (pausedShare >= PAUSED_SHARE) {
            causes.push({
                id: 'frequent-pauses',
                title: `Java spent ${percent(pausedShare)} of the time since ${host} started stopped to clean memory`,
                detail: `${sinceStart}${recentAvgTimeMs !== null ? ` During the recording a stop took ${Math.round(recentAvgTimeMs)} ms on average.` : ''}`,
                advice: 'Reduce how much memory is allocated (record with --alloc to see who does), or give Java more heap if the machine has room.',
                likelyCause: bad && pausedShare >= 0.15,
            });
        }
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
