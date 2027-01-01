/**
 * Long ticks that come back in equal steps are told, and random ones never are.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { findRhythm } from '../src/core/findings/rhythm.ts';
import type { Metrics } from '../src/core/format/types.ts';

const POINTS = 360;
const MINUTE = 60_000;

/** An hour of points, 10 s apart, each with the longest tick of the minute before it. */
function series(ticks: Array<[at: number, ms: number]>): Metrics {
    const values = Array.from({ length: POINTS }, (_, i) => {
        const at = i * 10_000;
        const max = Math.max(30, ...ticks.filter(([when]) => when <= at && when > at - MINUTE).map(([, ms]) => ms));
        return { mean: 10, median: 10, min: 1, percentile95: 20, max };
    });
    return { tick_duration: { start_timestamp_ms: 1_000_000, timestamp_deltas_ms: values.map((_, i) => (i ? 10_000 : 0)), values } };
}

/** The same row of numbers every time, so that a failure can be repeated. */
function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return state / 2_147_483_648;
    };
}

const every = (minutes: number): Array<[number, number]> =>
    Array.from({ length: Math.floor(59 / minutes) }, (_, i) => [(i + 0.6) * minutes * MINUTE, 300 + (i % 3) * 20]);

test('long ticks every 5 minutes are a rhythm, also with a few others between them', () => {
    const found = findRhythm(series([...every(5), [5.5 * MINUTE, 200], [35.5 * MINUTE, 400]]), 50)!;
    assert.ok(Math.abs(found.everyMs - 5 * MINUTE) < 5000, `${found.everyMs}`);
    assert.deepEqual([found.times, found.of], [11, 13]);
    assert.match(found.text, /every 5 minutes: 11 of 13 .* automatic saving of the worlds .* do not prove the cause/);
    const seven = findRhythm(series(every(7)), 50)!;
    assert.ok(Math.abs(seven.everyMs - 7 * MINUTE) < 5000);
    assert.doesNotMatch(seven.text, /saving/);
});

test('few, short or random long ticks are no rhythm', () => {
    assert.equal(findRhythm(undefined, 50), null);
    assert.equal(findRhythm({ tick_duration: {} }, 50), null);
    assert.equal(findRhythm(series(every(15)), 50), null, 'three steps are luck');
    assert.equal(findRhythm(series(every(5).map(([at]) => [at, 90])), 50), null, 'not long for this server');
    let told = 0;
    for (let seed = 1; seed <= 300; seed++) {
        const next = random(seed);
        next();
        const ticks = Array.from({ length: 5 + (seed % 20) }, (): [number, number] => [next() * POINTS * 10_000, 160 + next() * 400]);
        told += Number(findRhythm(series(ticks), 50) !== null);
    }
    assert.ok(told <= 1, `${told} of 300 random hours`);
});
