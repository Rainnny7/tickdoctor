/**
 * The trend of one server: figures, costs by kind of recording, and what changed
 * between neighbours.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { trendOf, type TrendInput } from '../src/core/trends/trends.ts';
import { made, type Made } from './support/results.ts';

const inputs = (...reports: Made[]): TrendInput[] =>
    reports.map((report, i) => ({ id: `r${i}`, result: made(report) }));

test('costs are lined up by kind of recording, with a gap where there is none', () => {
    const { series, notes } = trendOf(inputs(
        { problems: [['tick/a', 40, 4], ['tick/small', 2, 0.2]] },
        { kind: 'health' },
        { problems: [['tick/a', 20, 2], ['tick/small', 3, 0.3]] },
        { problems: [['tick/a', 50, 90]], slowTicksOverMs: 100 },
        { kind: 'allocation', problems: [['tick/a', 70, null]] },
    ));
    assert.deepEqual(series.map(({ id, kind, slowTicksOverMs, unit, values }) => [id, kind, slowTicksOverMs, unit, values]), [
        ['tick/a', 'allocation', null, 'percent', [null, null, null, null, 70]],
        ['tick/a', 'time', 100, 'ms per tick', [null, null, null, 90, null]],
        ['tick/a', 'time', null, 'ms per tick', [4, null, 2, null, null]],
    ]);
    assert.match(notes.join(' '), /recorded in different ways/);
});

test('a line without a figure for every report turns into shares', () => {
    const { series } = trendOf(inputs({ problems: [['tick/a', 40, 4]] }, { problems: [['tick/a', 20, null]] }));
    assert.deepEqual([series[0]!.unit, series[0]!.values], ['percent', [40, 20]]);
});

test('a plugin is followed as a whole, whether or not a report tells its waits apart', () => {
    const { series } = trendOf(inputs(
        { problems: [['tick/plugin:Shop', 60, 15], ['tick/area:light', 8, 2]], pluginCosts: [['tick/plugin:Shop', 60]] },
        { problems: [['tick/plugin:Shop', 30, 6], ['tick/network:Shop', 20, 4], ['tick/area:light', 10, 2]], pluginCosts: [['tick/plugin:Shop', 50]] },
    ));
    assert.deepEqual(series.map(({ id, unit, values }) => [id, unit, values]), [
        ['tick/plugin:Shop', 'ms per tick', [15, 10]],
        ['tick/area:light', 'ms per tick', [2, 2]],
    ]);
});

test('player counts far apart are pointed out, and close ones are not', () => {
    assert.match(trendOf(inputs({ players: 5 }, { players: 60 })).notes.join(' '), /from 5 to 60/);
    assert.deepEqual(trendOf(inputs({ players: 50 }, { players: 60 })).notes, []);
    assert.deepEqual(trendOf(inputs({ players: 1 }, { players: 3 })).notes, []);
});

test('a change across a report that holds less is still found, and a newer spark-reader is marked', () => {
    const { steps } = trendOf(inputs({ java: '21' }, { kind: 'heap' }, { java: '25', analysis: 'b' }));
    assert.deepEqual(steps.map(({ changes, analysisChanged }) => [changes.map(({ what }) => what), analysisChanged]), [[[], false], [['java-version'], true]]);
    assert.equal(trendOf(inputs({ analysis: null }, { analysis: null })).steps[0]!.analysisChanged, true, 'two unknown states may differ');
});

test('only the newest reports are shown when asked, with older ones still known', () => {
    const trend = trendOf(inputs({ java: '21' }, { kind: 'heap' }, { java: '25' }), 2);
    assert.deepEqual([trend.olderCount, trend.points.map(({ id }) => id), trend.steps.length], [1, ['r1', 'r2'], 1]);
    assert.equal(trend.steps[0]!.changes[0]!.what, 'java-version');
    assert.deepEqual(trendOf([]).points, []);

    const { changes, moreChanges } = trendOf(inputs({ java: '21' }, { java: '25', maxHeap: 2, cpu: ['Any', 4], version: '2' }), 2, 1).steps[0]!;
    assert.equal(changes.length, 1);
    assert.ok(moreChanges > 0);
});
