/**
 * Choosing and comparing one-minute windows.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { analyse } from '../src/analyze.ts';
import { buildClassifier } from '../src/attribute.ts';
import { buildIndex } from '../src/source.ts';
import { splitTime } from '../src/idle.ts';
import { buildModel } from '../src/tree.ts';
import { aggregationMode, diffWindows, hottest, windowInfos } from '../src/windows.ts';
import type { Config, SamplerData } from '../src/types.ts';
import { sampler, projectConfig } from './support/profiles.ts';

test('picks the planted bad window by mspt_max', async () => {
    const model = await sampler();
    const config = projectConfig();
    const index = await buildIndex(config);
    const analysis = await analyse(model, config, index, { badCount: 1 });

    assert.equal(analysis.split.metric, 'mspt_max');
    assert.equal(analysis.split.bad.length, 1);
    assert.equal(analysis.split.bad[0]?.index, 4, 'window index 4 is the planted spike');
    assert.equal(analysis.split.bad[0]?.stats?.mspt_max, 180);
});

test('a single-window profile withholds the regression section instead of inventing deltas', async () => {
    const { renderSampler } = await import('../src/report.ts');

    // An on-demand /spark profiler run is one window. Every frame in it is
    // "new" against an empty baseline, which used to print as 0% -> X%.
    const onDemand = {
        metadata: {},
        time_windows: [1],
        time_window_statistics: { 1: { ticks: 1200, tps: 20, mspt_max: 56, players: 93, start_time: 1_700_000_000_000 } },
        threads: [
            {
                name: 'Server thread',
                times: [100],
                children_refs: [0],
                children: [
                    {
                        class_name: 'net.minecraft.server.level.ServerLevel',
                        method_name: 'tick',
                        times: [100],
                        children_refs: [1],
                        children: [
                            { class_name: 'java.util.ArrayList', method_name: 'contains', times: [60], children_refs: [] },
                        ],
                    },
                ],
            },
        ],
    } as unknown as SamplerData;

    const config: Config = { rulePacks: 'auto', codebases: [] };
    const model = buildModel(onDemand);
    const analysis = await analyse(model, config, await buildIndex(config), {});

    assert.equal(analysis.split.baseline.length, 0, 'one window leaves no baseline');
    assert.equal(analysis.regressions.length, 0, 'nothing can be shown to have grown');
    assert.ok(analysis.hot.length > 0, 'the flat ranking still works');

    const text = renderSampler(analysis, buildClassifier(config), {});
    assert.match(text, /Regressions: withheld/);
    assert.ok(!/\(0% → /.test(text), 'no frame is reported as growth from zero');
    assert.match(text, /the only window · nothing to rank it against/);
});

test('a multi-window profile still reports real regressions', async () => {
    const { renderSampler } = await import('../src/report.ts');
    const config = projectConfig();
    const analysis = await analyse(await sampler(), config, await buildIndex(config), { badCount: 1 });

    assert.ok(analysis.split.baseline.length > 0, 'the fixture has quieter windows to diff against');
    assert.ok(analysis.regressions.length > 0, 'the planted regression is still found');

    const text = renderSampler(analysis, buildClassifier(config), {});
    assert.match(text, /Regressions: what grew when the server got worse/);
    assert.ok(!/Regressions: withheld/.test(text));
});

/**
 * Two windows of one busy method, 1350ms of samples in each, on as many threads
 * named as given. `ticks` is what each window's statistics report.
 */
function ticked(o: { engine: 'JAVA' | 'ASYNC'; ticks: number; included?: number; threads?: string[] }) {
    const names = o.threads ?? ['Server thread'];
    const model = buildModel({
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
    const whole = hottest(model.frames.values(), all)[0]!.badMsPerTick;
    const oneWindow = diffWindows(model.frames.values(), { bad: all.slice(0, 1), baseline: [], metric: 'sampled-time' })[0]!
        .badMsPerTick;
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
});

test('a window starts when spark recorded it, not where its id falls', () => {
    const { all } = ticked({ engine: 'ASYNC', ticks: 1200 });
    assert.equal(all[0]!.start.getTime(), 95_000);
    assert.equal(all[1]!.start.getTime(), 120_000, 'without a recorded time the id is all there is');
});
