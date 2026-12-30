/**
 * Allocation profiles.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/attribute.ts';
import { buildModel } from '../src/tree.ts';
import type { Config, SamplerData } from '../src/types.ts';

test('allocation mode attributes JVM alloc-stub bytes up to the owning method', async () => {
    const { analyseAllocations } = await import('../src/alloc.ts');
    const { buildClassifier } = await import('../src/attribute.ts');
    const { buildModel } = await import('../src/tree.ts');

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
    const report = await analyseAllocations(model, config, new Map(), classifier, [], ['jvm'], {});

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
    const be = await analyseAllocations(model, noMatch, new Map(), buildClassifier(noMatch, {}), [], ['jvm'], {});
    assert.equal(be.attribution, 'best-effort');
    assert.equal(be.sites[0]?.key, 'app.Foo#bar', 'best-effort blames the app frame, not java.util.ArrayList or the JVM stub');
    assert.equal(be.sites[0]?.bytes, 1000);
});
