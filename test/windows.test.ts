/**
 * Choosing and comparing one-minute windows.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { analyse } from '../src/core/details/analyze.ts';
import { buildIndex, sourceLookup } from '../src/source/source.ts';
import { splitTime } from '../src/core/classify/idle.ts';
import { aggregationMode, hottest, profileDurationMs, splitWindows, windowInfos } from '../src/core/tree/windows.ts';
import { sampler, projectConfig } from './support/profiles.ts';
import { modelOf } from './support/raw.ts';

test('picks the planted bad window by mspt_max', async () => {
    const model = await sampler();
    const config = projectConfig();
    const index = await buildIndex(config);
    const analysis = await analyse(model, config, sourceLookup(config, index), { badCount: 1 });

    assert.equal(analysis.split.metric, 'mspt_max');
    assert.equal(analysis.split.bad.length, 1);
    assert.equal(analysis.split.bad[0]?.index, 4, 'window index 4 is the planted spike');
    assert.equal(analysis.split.bad[0]?.stats?.mspt_max, 180);
});

/** One busy method sampled 100ms in each window, with the statistics given per window. */
function windowed(statistics: Array<Record<string, number>>, metadata: Record<string, unknown> = {}) {
    return modelOf({
        metadata,
        time_windows: statistics.map((_, i) => i + 1),
        time_window_statistics: Object.fromEntries(statistics.map((stats, i) => [i + 1, stats])),
        threads: [
            {
                name: 'Server thread',
                times: statistics.map(() => 100),
                children_refs: [0],
                children: [{ class_name: 'com.example.Slow', method_name: 'work', times: statistics.map(() => 100) }],
            },
        ],
    });
}

const worst = (model: ReturnType<typeof windowed>) => splitWindows(model, splitTime(model)).bad.map((w) => w.index);

test('a window with missing statistics is never the worst', () => {
    // 0 TPS means spark had nothing to report, not a frozen server
    assert.deepEqual(worst(windowed([{ tps: 0 }, { tps: 20 }, { tps: 15 }])), [2]);
    assert.deepEqual(worst(windowed([{}, { mspt_max: 40 }, { mspt_max: 90 }])), [2]);
    assert.deepEqual(worst(windowed([{ tps: 0 }, { tps: 20 }])), [], 'one measured window has nothing to be worse than');
    assert.deepEqual(worst(windowed([{}, {}])), []);
});

test('the duration comes from the windows, not from when a background profiler started', () => {
    const times = { start_time: 1_000_000, end_time: 25_000_000 };
    assert.equal(profileDurationMs(windowed([{ duration: 60_000 }, { duration: 30_000 }], times)), 90_000);
    assert.equal(profileDurationMs(windowed([{ duration: 60_000 }, {}], times)), 120_000, 'capped at the windows kept');
    assert.equal(profileDurationMs(windowed([{}, {}], { start_time: 1_000, end_time: 31_000 })), 30_000);
    assert.equal(profileDurationMs(windowed([{}])), null);

    const unlisted = windowed([{ duration: 60_000 }]);
    unlisted.windowStats['9'] = { duration: 60_000 };
    assert.equal(profileDurationMs(unlisted), 120_000, 'a window with no slow tick has statistics only');
});

/**
 * Two windows of one busy method, 1350ms of samples in each, on as many threads
 * named as given. `ticks` is what each window's statistics report.
 */
function ticked(o: { engine: 'JAVA' | 'ASYNC'; ticks: number; included?: number; threads?: string[] }) {
    const names = o.threads ?? ['Server thread'];
    const model = modelOf({
        metadata: {
            sampler_engine: o.engine,
            ...(o.included === undefined
                ? {}
                : {
                      // spark stores the threshold in microseconds: 100000 is 100ms
                      data_aggregator: { type: 'TICKED', tick_length_threshold: 100_000, number_of_included_ticks: o.included },
                  }),
        },
        time_windows: [1, 2],
        time_window_statistics: {
            1: { ticks: o.ticks, start_time: 95_000 },
            2: { ticks: o.ticks },
        },
        threads: names.map((name) => ({
            name,
            times: [1350 / names.length, 1350 / names.length],
            children_refs: [0],
            children: [
                {
                    class_name: 'com.example.Slow',
                    method_name: 'work',
                    times: [1350 / names.length, 1350 / names.length],
                },
            ],
        })),
    });
    const all = windowInfos(model, splitTime(model));
    const whole = hottest(model.frames.values(), all)[0]!.msPerTick;
    const oneWindow = hottest(model.frames.values(), all.slice(0, 1))[0]!.msPerTick;
    return { model, all, whole, oneWindow };
}

test('time per tick divides by the ticks the samples actually came from', () => {
    // every tick sampled: 1350 / 1200 = 1.125ms
    const normal = ticked({ engine: 'ASYNC', ticks: 1200 });
    assert.equal(normal.whole, 1.125);
    assert.deepEqual(aggregationMode(normal.model.metadata), { kind: 'all' });

    // Java keeps 10 slow ticks in each window and counts only those: 1350 / 10
    const java = ticked({ engine: 'JAVA', ticks: 10, included: 20 });
    assert.equal(java.whole, 135);
    assert.equal(java.oneWindow, 135);
    assert.deepEqual(aggregationMode(java.model.metadata), { kind: 'ticks-over', thresholdMs: 100, includedTicks: 20 });
    // meant to keep slow ticks only, but it holds all of them, although most were fast
    const all = { ...java.model.metadata, start_time: 1000, end_time: 61_000, platform_statistics: { tps: { last1m: 20 }, mspt: { last1m: { median: 25 } } } };
    const kept = (number_of_included_ticks: number): string => aggregationMode({ ...all, data_aggregator: { ...all.data_aggregator, number_of_included_ticks } }).kind;
    assert.deepEqual([kept(1200), kept(300)], ['all', 'ticks-over']);

    // async counts all 1200 ticks per window but kept 20 overall: 2700 / 20,
    // and no single window can say how many of the 20 were its own
    const native = ticked({ engine: 'ASYNC', ticks: 1200, included: 20 });
    assert.equal(native.whole, 135);
    assert.equal(native.oneWindow, null);
});

test('time per tick is withheld when it cannot be known', () => {
    assert.equal(ticked({ engine: 'ASYNC', ticks: 0 }).whole, null);
    assert.equal(ticked({ engine: 'ASYNC', ticks: 1200, included: 0 }).whole, null);
    const folia = ticked({ engine: 'ASYNC', ticks: 1200, threads: ['Region Scheduler Thread (x44)'] });
    assert.equal(folia.whole, null);
    const two = ticked({ engine: 'ASYNC', ticks: 1200, included: 20, threads: ['Region Thread #1', 'Region Thread #2'] });
    assert.equal(two.whole, null);
    // one pooled entry and one single thread of the same pool still count as several
    const mixed = ticked({ engine: 'ASYNC', ticks: 1200, threads: ['Region Thread (x1)', 'Region Scheduler Thread (x2)'] });
    assert.equal(mixed.whole, null);
});

test('a window starts when spark recorded it, not where its id falls', () => {
    const { all } = ticked({ engine: 'ASYNC', ticks: 1200 });
    assert.equal(all[0]!.start.getTime(), 95_000);
    assert.equal(all[1]!.start.getTime(), 120_000, 'without a recorded time the id is all there is');
});

test('a share is time over time, so a quiet minute counts for what it held', () => {
    const model = modelOf({
        time_windows: [1, 2],
        threads: [{
            name: 'Server thread',
            times: [10, 990],
            children_refs: [0, 1],
            children: [
                { class_name: 'com.example.Slow', method_name: 'work', times: [10, 0] },
                { class_name: 'com.example.Other', method_name: 'work', times: [0, 990] },
            ],
        }],
    });
    const rows = hottest(model.frames.values(), windowInfos(model, splitTime(model)));
    assert.equal(rows.find((row) => row.className === 'com.example.Slow')!.share, 0.01);
});

test('time on a thread that does not tick has no time per tick', () => {
    assert.equal(ticked({ engine: 'ASYNC', ticks: 1200, threads: ['Netty Server IO #1'] }).whole, null);
    assert.equal(ticked({ engine: 'ASYNC', ticks: 1200, threads: ['Server thread', 'Netty Server IO #1'] }).whole, null);
});
