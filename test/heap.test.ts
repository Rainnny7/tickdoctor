/**
 * Heap summary analysis.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/attribute.ts';
import { decode } from '../src/decode.ts';
import { analyseHeap } from '../src/heap.ts';
import type { HeapData } from '../src/types.ts';
import { projectConfig, heapFixture } from './support/profiles.ts';

test('flags the planted heap suspect', async () => {
    const buf = await heapFixture();
    const decoded = await decode(buf, 'heap');
    assert.equal(decoded.type, 'heap');
    const report = analyseHeap(decoded.data as HeapData, buildClassifier(projectConfig()));

    assert.equal(report.rows.length, 7);
    assert.equal(report.rows[0]?.type, 'byte[]', 'sorted by retained size');

    const closures = report.suspects.find((s) => s.row.type.includes('_buildLore_closure3'));
    assert.ok(closures, '640k retained closures should be flagged');
    assert.match(closures.reason, /addUnloadHook|closures/);

    // ownership survives the array/closure decoration
    assert.ok(report.ours.some((r) => r.type.includes('MenuUtils')));
    assert.ok(report.ours.some((r) => r.type.includes('SpawnedMob')));
});
