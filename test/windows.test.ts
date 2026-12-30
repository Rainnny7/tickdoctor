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
import { buildModel } from '../src/tree.ts';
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
