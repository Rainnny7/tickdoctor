/**
 * What is said about memory and garbage collection, for each kind of collector:
 * one server with a problem, and a healthy one that must stay silent.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { modelEnvironment } from '../src/core/runtime/environment.ts';
import { findMachineCauses } from '../src/core/findings/machine/index.ts';
import type { MachineCause } from '../src/core/findings/machine/types.ts';
import type { Verdict } from '../src/core/findings/types.ts';
import { judge } from '../src/core/findings/verdict.ts';
import { madeUp, ZOMBIE } from './support/madeup.ts';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const HOUR = 3_600_000;

type Collections = Record<string, { total: number; avg_time: number; avg_frequency: number }>;

interface Setup {
    gc?: Collections;
    recentGc?: Collections;
    /** Memory in use now and after the last collection, in GB, by pool. */
    pools?: Record<string, [now: number, afterCollection: number, max: number]>;
    /** Largest heap in GB. */
    heap?: number;
    /** Heap use every 10 seconds, in GB. */
    series?: number[];
    /** New objects, in MB a second. */
    rate?: number;
    uptimeHours?: number;
    /** Used and total memory of a Linux machine, and what was moved to disk, in GB. */
    machine?: [used: number, total: number, swapped: number];
    args?: string;
    maxMs?: number;
    /** Time a tick may take. */
    idealMs?: number;
}

function causesOf(setup: Setup): MachineCause[] {
    const { gc = {}, recentGc = {}, pools = {}, heap = 10, series, rate, uptimeHours = 5, machine, args = '', maxMs = 300, idealMs = 50 } = setup;
    const model = madeUp({ stacks: [[ZOMBIE, 60_000]], gc, recentGc, maxMs });
    const { metadata } = model;
    const system = metadata.system_statistics!;
    system.uptime = uptimeHours * HOUR;
    system.java = { vendor: 'Eclipse Adoptium', version: '21.0.5', vm_args: args };
    if (machine) {
        const [used, total, swapped] = machine;
        system.os = { name: 'Debian GNU/Linux 13', arch: 'amd64' };
        system.memory = { physical: { used: used * GIB, total: total * GIB }, swap: { used: swapped * GIB, total: 8 * GIB } };
    }
    metadata.platform_statistics!.memory = {
        heap: { used: heap * 0.95 * GIB, committed: heap * GIB, max: heap * GIB },
        pools: Object.entries(pools).map(([name, [now, after, max]]) => ({
            name,
            usage: { used: now * GIB, committed: max * GIB, max: max < 0 ? -1 : max * GIB },
            collection_usage: { used: after * GIB, committed: max * GIB, max: max < 0 ? -1 : max * GIB },
        })),
    };
    const seriesOf = <Value>(values: Value[]) => ({ start_timestamp_ms: 0, timestamp_deltas_ms: values.map((_, i) => (i ? 10_000 : 0)), values });
    metadata.metrics = {
        ...(series ? { memory_usage_heap: seriesOf(series.map((used) => ({ used: used * GIB }))) } : {}),
        ...(rate ? { memory_allocation: seriesOf([rate * MIB, rate * MIB, rate * MIB]) } : {}),
    };
    const verdict = { level: 'spikes', numbers: { idealMs, maxMs } } as Verdict;
    return findMachineCauses(model, modelEnvironment(model), verdict);
}

const ids = (causes: MachineCause[]): string[] => causes.map(({ id }) => id);

/** Every 60 seconds down to `low`, then up by `climb` in even steps. */
const sawtooth = (lows: number[], climb: number): number[] => lows.flatMap((low) => [0, 1, 2, 3, 4, 5].map((step) => low + (climb * step) / 5));

/** For each family: pools of a heap that stays full, the same heap in good health, and one collector that is quick. */
const FAMILIES: Array<{ name: string; quick: string; full: Setup['pools']; healthy: Setup['pools'] }> = [
    { name: 'G1', quick: 'G1 Young Generation', full: { 'G1 Eden Space': [0.5, 0, -1], 'G1 Old Gen': [9, 8.5, 10] }, healthy: { 'G1 Eden Space': [4, 0, -1], 'G1 Old Gen': [5.5, 4, 10] } },
    // each generation may use the whole heap, so 3 + 5.5 of 10 GB is 85%
    { name: 'generational ZGC', quick: 'ZGC Minor Pauses', full: { 'ZGC Young Generation': [3.5, 3, 10], 'ZGC Old Generation': [6, 5.5, 10] }, healthy: { 'ZGC Young Generation': [6, 1, 10], 'ZGC Old Generation': [3.5, 3, 10] } },
    { name: 'older ZGC', quick: 'ZGC Pauses', full: { ZHeap: [9.5, 8.5, 10] }, healthy: { ZHeap: [9.5, 4, 10] } },
    { name: 'Shenandoah', quick: 'Shenandoah Pauses', full: { Shenandoah: [9.5, 8.5, 10] }, healthy: { Shenandoah: [9.5, 4, 10] } },
    // the old pool is smaller than the heap here: 5.95 of 7 GB is 85%
    { name: 'Parallel', quick: 'PS Scavenge', full: { 'PS Old Gen': [6.9, 5.95, 7] }, healthy: { 'PS Old Gen': [6.9, 2, 7] } },
    { name: 'CMS', quick: 'ParNew', full: { 'CMS Old Gen': [6.9, 5.95, 7] }, healthy: { 'CMS Old Gen': [6.9, 2, 7] } },
    { name: 'Serial', quick: 'Copy', full: { 'Tenured Gen': [6.9, 5.95, 7] }, healthy: { 'Tenured Gen': [6.9, 2, 7] } },
];

for (const { name, quick, full, healthy } of FAMILIES) {
    test(`${name}: a heap is full by what is left after a collection`, () => {
        // 1,000 stops of 10 ms, 18 seconds apart
        const gc = { [quick]: { total: 1000, avg_time: 10, avg_frequency: 17_990 } };
        const [cause, ...others] = causesOf({ gc, pools: full! });
        assert.equal(others.length, 0);
        assert.equal(cause!.id, 'heap-nearly-full');
        assert.match(cause!.title, /85% full/);
        // quick stops do not explain slow ticks
        assert.equal(cause!.likelyCause, false);

        // 95% in use at the moment, and nothing wrong
        assert.deepEqual(causesOf({ gc, pools: healthy! }), []);
    });
}

test('a pool that was never collected says nothing', () => {
    const gc = { 'PS Scavenge': { total: 1000, avg_time: 10, avg_frequency: 17_990 } };
    assert.deepEqual(causesOf({ gc, pools: { 'PS Old Gen': [6.9, 0, 7] } }), []);
    // old garbage piles up until the pool is full, so high lows are normal here
    assert.deepEqual(causesOf({ gc, series: sawtooth([8.5, 8.6, 8.5, 8.6], 1) }), []);
});

test('a later low of the heap beats an older figure of the pool', () => {
    const gc = { 'G1 Young Generation': { total: 1000, avg_time: 10, avg_frequency: 17_990 } };
    assert.deepEqual(causesOf({ gc, pools: { 'G1 Old Gen': [9, 8.5, 10] }, series: sawtooth([6, 6, 6], 3) }), []);
});

test('what a server needed while it was starting does not count', () => {
    const gc = { 'G1 Young Generation': { total: 1000, avg_time: 10, avg_frequency: 17_990 } };
    const series = sawtooth([1, 2, 4, 6, 8.5, 8.6, 8.5, 8.6, 8.5, 8.6], 0.8);
    assert.deepEqual(ids(causesOf({ gc, pools: { 'G1 Old Gen': [9, 8.5, 10] }, series, uptimeHours: 0.2 })), ['heap-nearly-full']);
});

test('without pools the lows of the heap decide, after several collections', () => {
    const gc = { 'G1 Young Generation': { total: 1000, avg_time: 10, avg_frequency: 17_990 } };
    assert.deepEqual(ids(causesOf({ gc, series: sawtooth([8.4, 8.5, 8.4, 8.5], 1) })), ['heap-nearly-full']);
    assert.deepEqual(causesOf({ gc, series: sawtooth([8.4, 8.5], 1) }), [], 'one collection seen');
    assert.deepEqual(causesOf({ gc, series: sawtooth([4, 4.1, 4, 4.1], 5.5) }), [], 'fills up and is cleaned again');
    assert.deepEqual(causesOf({ series: sawtooth([8.4, 8.5, 8.4, 8.5], 1) }), [], 'an unknown collector');
});

test('a larger heap is advised only when it fits', () => {
    const adviceOn = (machine?: Setup['machine'], heap = 10): string => causesOf({
        gc: { 'G1 Young Generation': { total: 1000, avg_time: 10, avg_frequency: 17_990 } },
        heap, pools: { 'G1 Old Gen': [heap * 0.9, heap * 0.85, heap] }, ...(machine ? { machine } : {}),
    }).find(({ id }) => id === 'heap-nearly-full')!.advice;
    // a quarter more is 2.5 GB, and leaves 17.5 of the 20 GB
    assert.match(adviceOn([12, 32, 0]), /20\.0 GB of memory free, so a heap of 12\.5 GB would fit.*container/);
    // 2.5 of 4 GB free leaves 1.5, and 2 are needed
    assert.match(adviceOn([28, 32, 0]), /Do not raise the heap.*4\.0 GB of its memory is free/);
    assert.match(adviceOn([31, 32, 8]), /already short of memory/);
    assert.match(adviceOn(), /only if the machine, or the container/);
    // 28 GB and a quarter would cross 32 GB
    assert.match(adviceOn([30, 64, 0], 28), /a heap of 31\.0 GB/);
    assert.match(adviceOn([30, 64, 0], 31), /would not help/);
});

test('a very long report is read like any other', () => {
    const gc = { 'G1 Young Generation': { total: 1000, avg_time: 10, avg_frequency: 17_990 } };
    const lows = Array.from({ length: 34_000 }, (_, i) => 8.5 + (i % 2) / 10);
    assert.deepEqual(ids(causesOf({ gc, series: sawtooth(lows, 0.8), uptimeHours: 600 })), ['heap-nearly-full']);

    const model = madeUp({ stacks: [[ZOMBIE, 60_000]] });
    const [window] = Object.values(model.windowStats);
    model.windowStats = Object.fromEntries(Array.from({ length: 200_000 }, (_, i) => [i + 1, { ...window, mspt_max: 40 + (i % 5) }]));
    assert.equal(judge(model, modelEnvironment(model), false).numbers.worstWindowMs, 44);
});

test('rising memory needs a steady rise, long after the start', () => {
    const gc = { 'G1 Young Generation': { total: 1000, avg_time: 10, avg_frequency: 17_990 } };
    // 40 collections a minute apart, from 2 GB up by 0.1 each
    const rising = sawtooth(Array.from({ length: 40 }, (_, i) => 2 + i * 0.1), 1.5);
    const [cause] = causesOf({ gc, series: rising });
    assert.equal(cause!.id, 'heap-rising');
    // the first low follows a collection, so it is the second: 2.1. The last quarter starts at the 31st: 5.0
    assert.match(cause!.detail, /From 2\.1 GB to 5\.[01] GB in 38 minutes, over 39 cleanings/);
    assert.equal(cause!.likelyCause, false);

    assert.deepEqual(causesOf({ gc, series: rising, uptimeHours: 1 }), [], 'still loading its world');
    assert.deepEqual(causesOf({ gc, series: rising.slice(0, 90) }), [], 'fifteen minutes');
    assert.deepEqual(causesOf({ gc, series: sawtooth(Array.from({ length: 40 }, (_, i) => 2 + (i % 10) * 0.3), 1.5) }), [], 'old garbage that is cleaned in turn');
    assert.deepEqual(causesOf({ gc: { Copy: gc['G1 Young Generation'] }, series: rising }), [], 'this collector clears old objects only when full');
});

test('full collections count when they are long or keep coming', () => {
    const cases: Array<[name: string, total: number, ms: number, everyMs: number, found: boolean]> = [
        ['G1 Old Generation', 12, 900, 1_499_100, true],
        ['PS MarkSweep', 4, 400, 4_499_600, true],
        ['MarkSweepCompact', 1, 1500, 17_998_500, true],
        // 60 ms every 3 minutes
        ['PS MarkSweep', 100, 60, 179_940, true],
        ['G1 Old Generation', 1, 350, 17_999_650, false],
        ['MarkSweepCompact', 5, 60, 3_599_940, false],
        // its time is that of cycles beside the server
        ['ConcurrentMarkSweep', 50, 2000, 358_000, false],
    ];
    for (const [name, total, avg_time, avg_frequency, found] of cases) {
        assert.deepEqual(ids(causesOf({ gc: { [name]: { total, avg_time, avg_frequency } } })), found ? ['full-collections'] : [], `${name} ${total} x ${avg_time} ms`);
    }
});

test('a full collection with an empty heap was probably asked for', () => {
    const gc = { 'G1 Old Generation': { total: 12, avg_time: 900, avg_frequency: 1_499_100 } };
    const pools = { 'G1 Old Gen': [3, 2, 10] as [number, number, number] };
    assert.match(causesOf({ gc, pools, args: '-Xmx10G' })[0]!.advice, /Only 20% of the heap.*System\.gc\(\).*DisableExplicitGC/);
    assert.doesNotMatch(causesOf({ gc, pools, args: '-Xmx10G -XX:+DisableExplicitGC' })[0]!.advice, /System\.gc/);
});

test('collections outside the recording are not its cause', () => {
    const gc = { 'G1 Old Generation': { total: 12, avg_time: 900, avg_frequency: 1_499_100 } };
    assert.equal(causesOf({ gc })[0]!.likelyCause, true);
    const [cause] = causesOf({ gc, recentGc: { 'G1 Old Generation': { total: 0, avg_time: 0, avg_frequency: 0 } } });
    assert.equal(cause!.likelyCause, false);
    assert.match(cause!.detail, /None of them happened during the recording/);
    // 4 seconds after every 12 are a quarter of the time, next to one tick of 70 seconds
    const constant = { 'G1 Old Generation': { total: 1125, avg_time: 4000, avg_frequency: 12_000 } };
    assert.equal(causesOf({ gc: constant, maxMs: 70_000 })[0]!.likelyCause, true);
});

test('cycles beside the server are no stops', () => {
    const cycles = { total: 1000, avg_time: 4000, avg_frequency: 14_000 };
    const pauses = { total: 3000, avg_time: 0.1, avg_frequency: 5999 };
    assert.deepEqual(causesOf({ gc: { 'ZGC Minor Cycles': cycles, 'ZGC Minor Pauses': pauses } }), []);
    assert.deepEqual(causesOf({ gc: { 'Shenandoah Cycles': cycles, 'Shenandoah Pauses': pauses } }), []);
    // despite its name this one only counts stops
    assert.deepEqual(ids(causesOf({ gc: { 'G1 Concurrent GC': { total: 40, avg_time: 120, avg_frequency: 449_880 } } })), ['long-pauses']);
});

test('the allocation rate is given with the stops it causes', () => {
    // 48 of every 600 ms is 8%
    const [cause] = causesOf({ gc: { 'G1 Young Generation': { total: 30_000, avg_time: 48, avg_frequency: 552 } }, rate: 1200, machine: [12, 32, 0] });
    assert.equal(cause!.id, 'frequent-pauses');
    assert.match(cause!.title, /8%/);
    assert.match(cause!.advice, /1,200 MB of new objects were made each second/);
    assert.deepEqual(causesOf({ gc: { 'G1 Young Generation': { total: 1000, avg_time: 10, avg_frequency: 17_990 } }, rate: 4000 }), [], 'a high rate alone is no fault');
});

test('a collector is behind when memory runs out before its cycle ends', () => {
    const gc = { 'ZGC Minor Cycles': { total: 1000, avg_time: 4000, avg_frequency: 14_000 } };
    const pools = { 'ZGC Young Generation': [2, 1, 10] as [number, number, number], 'ZGC Old Generation': [6, 5, 10] as [number, number, number] };
    // 4 GB free / 1,024 MB a second = 4 seconds, as long as a cycle
    const [cause] = causesOf({ gc, pools, rate: 1024 });
    assert.equal(cause!.id, 'collector-behind');
    assert.equal(cause!.likelyCause, false);
    assert.match(cause!.detail, /lasts 4\.0 seconds, and one cleaning takes 4\.0.*does not count such waits/);
    assert.deepEqual(causesOf({ gc, pools, rate: 512 }), [], 'eight seconds');

    assert.match(causesOf({ gc, pools, series: sawtooth([6, 6, 6], 3.7) })[0]!.detail, /reached 97% of the heap/);
    assert.deepEqual(causesOf({ gc, pools, series: sawtooth([6, 6, 6], 3) }), []);
    // G1 uses its whole heap by design
    assert.deepEqual(causesOf({ gc: { 'G1 Young Generation': { total: 1000, avg_time: 10, avg_frequency: 17_990 } }, pools: { 'G1 Old Gen': [6, 4, 10] }, series: sawtooth([5, 5, 5], 4.7) }), []);
});

test('a machine short of memory is told what its heap has to do with it', () => {
    const [cause] = causesOf({ heap: 4, machine: [3.8, 4, 2], pools: { 'G1 Old Gen': [2, 1, 4] }, gc: { 'G1 Young Generation': { total: 1000, avg_time: 10, avg_frequency: 17_990 } } });
    assert.equal(cause!.id, 'memory-short');
    assert.match(cause!.detail, /may use 4\.0 GB for its heap, and more besides\. The whole machine has 4\.0 GB.*Only 1\.0 GB of the 4\.0 GB heap/);
});

test('a stop is long when it uses up a tick of this server', () => {
    const gc = { 'G1 Young Generation': { total: 1000, avg_time: 70, avg_frequency: 30_000 } };
    assert.deepEqual(ids(causesOf({ gc })), ['long-pauses']);
    assert.deepEqual(causesOf({ gc, idealMs: 100 }), [], 'ten ticks a second leave room for it');
});
