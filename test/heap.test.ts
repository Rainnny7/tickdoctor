/**
 * Heap summary analysis.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { decode } from '../src/core/format/decode.ts';
import { analyseHeap } from '../src/core/details/heap.ts';
import type { HeapData } from '../src/core/format/types.ts';
import { projectConfig, heapFixture } from './support/profiles.ts';

test('flags the planted heap suspect', async () => {
    const buf = await heapFixture();
    const decoded = decode(buf, 'heap');
    assert.equal(decoded.type, 'heap');
    const report = analyseHeap(decoded.data as HeapData, buildClassifier(projectConfig()));

    assert.equal(report.rows.length, 7);
    assert.equal(report.rows[0]?.type, 'byte[]', 'sorted by shallow size');

    const closures = report.suspects.find((s) => s.row.type.includes('_buildLore_closure3'));
    assert.ok(closures, '640k closures should be flagged');
    assert.match(closures.reason, /closures on the heap/);
    assert.ok(!report.suspects.some((s) => /retain/i.test(s.reason)), 'sizes are shallow, so nothing is called retained');

    // ownership survives the array/closure decoration
    assert.ok(report.ours.some((r) => r.type.includes('MenuUtils')));
    assert.ok(report.ours.some((r) => r.type.includes('SpawnedMob')));
});

test('arrays of primitives belong to Java, not to nobody', () => {
    const classifier = buildClassifier(projectConfig());
    for (const type of ['byte[]', 'long[][]', 'boolean[]']) {
        assert.equal(classifier.ownerOf(type), 'jdk', type);
    }
});
