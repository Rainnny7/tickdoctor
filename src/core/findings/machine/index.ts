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
import { highest } from '../extremes.ts';
import { gigabytes, heapLimit, heapRise, keptAfterCollection, largerHeap, roomNeeded, WARM_UP_MS } from './heap.ts';
import { collectorBehind, fullCollections, ordinaryPauses, settledCollectors } from './pauses.ts';
import { findStall, gapText, type Stall } from './stall.ts';
import type { Verdict } from '../types.ts';
import type { MachineCause } from './types.ts';

/** Part of the heap still full right after a collection. G1 alone keeps a tenth of it in reserve (G1ReservePercent). */
const HEAP_FULL = 0.8;
/** Below this part in use after a collection, a smaller heap is worth a thought. */
const HEAP_MOSTLY_FREE = 0.5;
/** Memory moved to disk, as part of the machine's memory, that shows it really ran out. */
const SWAPPED = 0.1;
/** An average collection this long next to a freeze could have been the freeze. */
const COULD_BE_FREEZE = 0.3;
const CPU_BUSY = 0.85;
const FEW_CORES = 4;
const FEW_CORES_BUSY = 0.7;

const percent = (value: number): string => `${Math.round(value * 100)}%`;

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
    return total - used < roomNeeded(total)
        ? { title: `The machine is short of memory: ${gigabytes(used)} of ${gigabytes(total)} are in use, and ${gigabytes(swapped)} more were moved to disk` }
        : null;
}

/** What the collections in the report say about a freeze without samples. */
function matchCollections(stall: Stall, pauses: GcStats[]): string {
    const longest = highest(pauses.map((gc) => Math.max(gc.avgTimeMs, gc.recentAvgTimeMs ?? 0)), 0);
    if (longest <= 0) {
        return 'The report lists no memory cleaning by Java to compare it with.';
    }
    return longest >= stall.tickMs * COULD_BE_FREEZE
        ? `Java's own memory cleaning took up to ${Math.round(longest)} ms on average, so it can be part of this.`
        : `Java's own memory cleaning took at most ${Math.round(longest)} ms on average. It fits only if one was far longer than the rest.`;
}

/** What the heap has to do with a machine that is short of memory. */
function heapAndMachine(model: Model, environment: Environment): string {
    const limit = heapLimit(environment);
    const total = environment.physical?.total ?? 0;
    const kept = keptAfterCollection(model, environment);
    return [
        ...(limit && limit >= total ? [` Java alone may use ${gigabytes(limit)} for its heap, and more besides. The whole machine has ${gigabytes(total)}.`] : []),
        // a server that just started has not loaded everything yet
        ...(limit && kept && (environment.uptimeMs ?? 0) >= WARM_UP_MS && kept.used < limit * HEAP_MOSTLY_FREE
            ? [` Only ${gigabytes(kept.used)} of the ${gigabytes(limit)} heap was still in use after cleaning, so a smaller one may do. Check that at a busy hour first.`] : []),
    ].join('');
}

/** Everything about the machine and Java that could explain the verdict, likely causes first. */
export function findMachineCauses(model: Model, measured: Environment | null, verdict: Verdict): MachineCause[] {
    if (!measured) {
        return [];
    }
    const proxy = model.metadata.platform_metadata?.type === 'PROXY';
    const environment = proxy ? { ...measured, gc: settledCollectors(measured.gc) } : measured;
    const causes: MachineCause[] = [];
    // the verdict on a proxy names its cause, and nothing else here is likely then
    const bad = proxy ? verdict.proxy?.cause === 'collector' : verdict.level === 'overloaded' || verdict.level === 'spikes';
    const client = isGameClient(model);
    const host = client ? 'the game' : proxy ? 'the proxy' : 'the server';

    const pauses = environment.gc.filter((gc) => gc.kind === 'pause' && gc.total > 0);

    const shortage = memoryShortage(model);
    const stall = findStall(model);
    if (stall) {
        const seconds = (milliseconds: number): string => (milliseconds / 1000).toFixed(1);
        causes.push({
            id: 'process-stopped',
            title: `${stall.missingMs < 1000 ? `Nothing ran on the server thread for about ${seconds(stall.missingMs)} s` : 'The whole process stood still'} during the ${Math.round(stall.tickMs)} ms tick${stall.times > 1 ? `, and during ${stall.times - 1} other long one${stall.times > 2 ? 's' : ''}` : ''}`,
            detail: `The tick thread has no samples for ${seconds(stall.missingMs)} of the ${seconds(stall.windowMs)} seconds around it. Code that works or waits for something would have left some, so nothing in the list explains it. ${gapText(stall)} ${matchCollections(stall, pauses)}`,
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
            detail: 'Memory on disk must be read back before the code that needs it can go on, and until then everything can stand still. The disk cache of the system is not counted here.' + heapAndMachine(model, environment),
            advice: 'Give the machine more memory, stop other programs on it, or give Java less heap if it does not need it all. To see it happen, run "vmstat 1" on the machine during a freeze: si and so are memory moving from and to the disk.',
            likelyCause: bad && stall !== null,
        });
    }

    const context = { model, environment, verdict, host, memoryShort: shortage !== null, proxy };
    const stops = [...fullCollections(context), ordinaryPauses(context)].filter((cause) => cause !== null);
    const behind = collectorBehind(context);
    causes.push(...stops, ...(behind ? [behind] : []));

    const kept = keptAfterCollection(model, environment);
    if (kept && kept.used / kept.max >= HEAP_FULL) {
        causes.push({
            id: 'heap-nearly-full',
            title: `Memory stays ${percent(kept.used / kept.max)} full even after cleaning`,
            detail: `${gigabytes(kept.used)} of ${gigabytes(kept.max)} was still in use after a collection. Some of it can be garbage that the collector had not reached yet. The less is free, the more often Java has to clean.`,
            advice: `Lower what is kept loaded. ${largerHeap(environment, shortage !== null)} If it fills up again after every restart, look for a leak with ${sparkCommand(model.metadata)} heapsummary.`,
            // a full heap hurts only through the stops it causes
            likelyCause: bad && kept.used / kept.max >= 0.9 && stops.length > 0,
        });
    }
    const rise = heapRise(model, environment);
    if (rise) {
        causes.push({
            id: 'heap-rising',
            title: 'Memory use after each cleaning keeps rising',
            detail: `From ${gigabytes(rise.from)} to ${gigabytes(rise.to)} in ${Math.round(rise.spanMs / 60_000)} minutes, over ${rise.collections} cleanings. That can be a leak, but also more players and loaded chunks, or old garbage that is cleaned later.`,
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
                ? `Only ${percent(cpu.process!)} is ${client ? 'the game' : proxy ? 'this proxy' : 'this server'}. Other programs use the rest, and take time from it.`
                : 'Threads have to wait for a free core, which makes everything in the list look slower than it is.',
            advice: others ? 'Move the other programs elsewhere or limit them.' : 'Reduce the load of the largest costs, or move to a machine with more or faster cores.',
            likelyCause: proxy ? verdict.proxy?.cause === 'machine-busy' : bad && (others || cpu.system >= 0.95),
        });
    } else if (cpu && cpu.threads > 0 && cpu.threads <= FEW_CORES && (cpu.system ?? cpu.process ?? 0) >= FEW_CORES_BUSY) {
        causes.push({
            id: 'few-cores',
            title: `Only ${cpu.threads} processor threads, and they are ${percent(cpu.system ?? cpu.process ?? 0)} busy`,
            detail: proxy ? 'The network threads, plugins and garbage collection all share them.' : 'Ticking, chunk loading, the network and garbage collection all share them.',
            advice: 'Settings that add worker threads will not help here. Lower the load, or use a machine with more cores.',
            likelyCause: false,
        });
    }
    return causes.sort((a, b) => Number(b.likelyCause) - Number(a.likelyCause));
}
