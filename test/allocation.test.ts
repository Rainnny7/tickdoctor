/**
 * Allocation profiles.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { NO_SOURCE } from '../src/core/format/source.ts';
import { buildModel } from '../src/core/tree/tree.ts';
import type { Config, SamplerData } from '../src/core/format/types.ts';

test('allocation mode attributes JVM alloc-stub bytes up to the owning method', async () => {
    const { analyseAllocations } = await import('../src/core/details/alloc.ts');
    const { buildClassifier } = await import('../src/core/classify/attribute.ts');
    const { buildModel } = await import('../src/core/tree/tree.ts');

    // A synthetic ALLOCATION profile: app.Foo#bar -> ArrayList.add -> the JVM
    // allocation stub, which carries ALL the bytes (that's how alloc profiles
    // sample). The stub is a child of jdk code which is a child of our method.
    const raw = {
        metadata: { sampler_mode: 'ALLOCATION', platform_metadata: { name: 'Test' } },
        time_windows: [1],
        time_window_statistics: { '1': { ticks: 10 } },
        threads: [
            {
                name: 'Server thread',
                times: [1000],
                children_refs: [0],
                children: [
                    { class_name: 'app.Foo', method_name: 'bar', line_number: 42, times: [1000], children_refs: [1] },
                    { class_name: 'java.util.ArrayList', method_name: 'add', times: [1000], children_refs: [2] },
                    { class_name: 'libjvm.so', method_name: 'InstanceKlass::allocate_instance', times: [1000], children_refs: [] },
                ],
            },
        ],
    } as unknown as SamplerData;

    const model = buildModel(raw);
    assert.equal(model.mode, 'ALLOCATION');
    const config: Config = { rulePacks: 'auto', codebases: [{ name: 'app', path: '/x', sourceRoots: ['.'], packages: ['app.'], extensions: ['.kt'] }] };
    const classifier = buildClassifier(config, {});
    const report = await analyseAllocations(model, NO_SOURCE, classifier, {});

    assert.equal(report.totalBytes, 1000, 'all sampled bytes counted once');
    // the 1000 bytes on the JVM stub must roll up to app.Foo#bar, NOT stay on the stub
    assert.equal(report.sites.length, 1, 'one owned allocation site');
    const site = report.sites[0]!;
    assert.equal(site.key, 'app.Foo#bar');
    assert.equal(site.bytes, 1000);
    assert.equal(site.bytesPerTick, 100, '1000 bytes / 10 ticks');
    assert.equal(site.via[0]?.frame, 'java.util.ArrayList.add', 'via = what our method called to allocate');
    // owner overview attributes it to our codebase, not to native/jdk
    assert.equal(report.oursShare, 1);
    assert.equal(report.ownerBytes[0]?.owner, 'app');

    // when NO configured codebase matches, fall back to best-effort: blame the
    // nearest application frame (here app.Foo, classified 'other') rather than
    // giving up. Vendored/JDK plumbing is walked through, not blamed.
    const noMatch: Config = { rulePacks: 'auto', codebases: [{ name: 'zzz', path: '/x', sourceRoots: ['.'], packages: ['zzz.'], extensions: ['.kt'] }] };
    const be = await analyseAllocations(model, NO_SOURCE, buildClassifier(noMatch, {}), {});
    assert.equal(be.attribution, 'best-effort');
    assert.equal(be.sites[0]?.key, 'app.Foo#bar', 'best-effort blames the app frame, not java.util.ArrayList or the JVM stub');
    assert.equal(be.sites[0]?.bytes, 1000);
});

/** 3000 bytes by one method over two 30 second windows of 600 ticks each. */
async function allocationReport(engine: 'JAVA' | 'ASYNC', included?: number) {
    const { analyseAllocations } = await import('../src/core/details/alloc.ts');
    const model = buildModel({
        metadata: {
            sampler_mode: 'ALLOCATION',
            sampler_engine: engine,
            ...(included === undefined
                ? {}
                : { data_aggregator: { type: 'TICKED', tick_length_threshold: 100_000, number_of_included_ticks: included } }),
        },
        time_windows: [1, 2],
        time_window_statistics: { 1: { ticks: 600, duration: 30_000 }, 2: { ticks: 600, duration: 30_000 } },
        threads: [
            {
                name: 'Server thread',
                times: [1500, 1500],
                children_refs: [0],
                children: [{ class_name: 'app.Foo', method_name: 'bar', times: [1500, 1500] }],
            },
        ],
    } as unknown as SamplerData);
    const config: Config = { codebases: [] };
    const classifier = buildClassifier(config);
    return { report: await analyseAllocations(model, NO_SOURCE, classifier), classifier };
}

test('allocation per tick uses the ticks sampled, and per second the time sampled', async () => {
    const { report } = await allocationReport('ASYNC');
    assert.equal(report.bytesPerTick, 3000 / 1200);
    assert.equal(report.durationMs, 60_000);
    assert.equal(report.bytesPerSecond, 50);

    const slow = (await allocationReport('ASYNC', 20)).report;
    assert.equal(slow.bytesPerTick, 150, '3000 bytes over the 20 slow ticks, not all 1200');
    assert.equal(slow.sites[0]?.bytesPerTick, 150);
    assert.equal(slow.bytesPerSecond, null, 'slow-tick bytes over the whole duration would be no rate at all');
});

test('allocation text shows the rate, and mentions config only as optional', async () => {
    const { renderAllocation } = await import('../src/cli/report.ts');
    const { report, classifier } = await allocationReport('ASYNC');
    const text = renderAllocation(report, classifier);
    assert.match(text, /per second\s+50B\/s · over 60\.0s/);
    assert.match(text, /Optional: if you have the source/);
    assert.doesNotMatch(text, /code you own|anti-pattern|rule packs/);

    const slow = await allocationReport('ASYNC', 20);
    assert.match(renderAllocation(slow.report, slow.classifier), /only ticks over 100ms were sampled \(20 ticks\)/);
});
