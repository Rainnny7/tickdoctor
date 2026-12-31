/**
 * Rebuilding the call tree and self times from spark's flat node pool.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { queryObjects } from 'node:v8';
import { attributeFrames, ownerSelfTime } from '../src/core/tree/blame.ts';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { decode } from '../src/core/format/decode.ts';
import { buildModel } from '../src/core/tree/tree.ts';
import { canonicalClass } from '../src/core/tree/names.ts';
import { sampler } from './support/profiles.ts';
import { encode, type RawNode } from './support/raw.ts';

test('rebuilds the flat node pool into a tree', async () => {
    const model = await sampler();
    assert.equal(model.windowCount, 6, 'six one-minute windows');
    assert.equal(model.threads.length, 1);
    assert.equal(model.threads[0]?.count, 5, 'five nodes in the pool');
    // buildLore -> closure -> {each, minimessage}; ServerLevel#tick is a second root
    assert.deepEqual([...model.threads[0]!.parent], [2, 2, 3, -1, -1]);
    assert.deepEqual([...model.threads[0]!.order], [3, 2, 0, 1, 4]);
});

test('computes self time as own minus children', async () => {
    const model = await sampler();
    // buildLore inclusive 60 in the bad window, its closure child takes 55 -> self 5
    const buildLore = model.frames.get('com.example.menu.MenuUtils#buildLore');
    assert.ok(buildLore, 'buildLore frame exists');
    assert.equal(buildLore.selfByWindow[4], 5);
    assert.equal(buildLore.selfByWindow[0], 1);

    // a leaf's self time is its whole time
    const each = model.frames.get('org.codehaus.groovy.runtime.DefaultGroovyMethods#each');
    assert.equal(each?.selfByWindow[4], 20);
});

test('generated classes lose the parts that change per run', () => {
    const names: Array<[string, string]> = [
        ['com.example.Foo/0x00007f2a1c3d4e50', 'com.example.Foo'],
        ['com.example.Foo.0x00007f2a1c3d4e50', 'com.example.Foo'],
        ['com.example.Foo$$Lambda$14/0x0000000800c03000', 'com.example.Foo$$Lambda'],
        ['com.example.Foo$$Lambda.0x0000000800c03000', 'com.example.Foo$$Lambda'],
        ['com.example.Foo$$Lambda$14/1284958', 'com.example.Foo$$Lambda'],
        ['com.example.Foo$$Lambda', 'com.example.Foo$$Lambda'],
        ['com.example.Box0x1f', 'com.example.Box0x1f'],
    ];
    for (const [raw, expected] of names) {
        assert.equal(canonicalClass(raw), expected);
    }
});

/** The bytes of a report whose one thread has this many nodes, 40 deep, over 50 methods. */
function largeReport(nodes: number): Uint8Array {
    const children = Array.from({ length: nodes }, (_, i): RawNode => ({
        class_name: `com.example.Part${i % 50}`,
        method_name: 'run',
        line_number: i % 90,
        times: [40 - (i % 40)],
        children_refs: i % 40 < 39 && i + 1 < nodes ? [i + 1] : [],
    }));
    const roots = children.flatMap((_, i) => (i % 40 === 0 ? [i] : []));
    return encode('spark.SamplerData', { time_windows: [1], threads: [{ name: 'Server thread', children, children_refs: roots }] });
}

test('a large report costs arrays, never an object for each node', () => {
    // An object for each node took 650 MB on a real report, too much for a browser
    // tab. Objects are counted, because time and heap size vary between machines.
    const nodes = 60_000;
    const bytes = largeReport(nodes);
    const objectsBefore = queryObjects(Object, { format: 'count' });
    const arraysBefore = process.memoryUsage().arrayBuffers;

    const decoded = decode(bytes, null);
    assert.equal(decoded.type, 'sampler');
    const model = buildModel(decoded.data);
    const classifier = buildClassifier({ codebases: [] });
    const results = [attributeFrames(model, classifier), ownerSelfTime(model, classifier)];

    const objects = queryObjects(Object, { format: 'count' }) - objectsBefore;
    const arrays = process.memoryUsage().arrayBuffers - arraysBefore;
    assert.ok(objects < nodes / 10, `${objects} new objects for ${nodes} nodes`);
    assert.ok(arrays / nodes < 100, `${arrays / nodes} bytes for each node`);
    // keeps everything alive until it has been counted
    assert.equal(model.threads[0]!.count, nodes);
    assert.equal(results.length, 2);
});
