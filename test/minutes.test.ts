/**
 * What is said of one minute: its costs, the work that ran only in it, and a long
 * tick without samples.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { findProblems, type FindingsResult } from '../src/core/findings/index.ts';
import { describeEnvironment } from '../src/core/runtime/environment.ts';
import { IDLE, madeUp, SHOP, ZOMBIE, type Stack } from './support/madeup.ts';

const MINUTES = 20;
const AT = 7;

/** A server of 20 minutes whose eighth has a tick of `longMs`, with `stacks` beside the usual work. */
function findingsOf(longMs: number, stacks: Stack[], lostMs = 0, usualMax = 60): Promise<FindingsResult> {
    const work = new Array<number>(MINUTES).fill(12_000);
    const used = (minute: number): number => stacks.reduce((sum, [, cost]) => sum + (cost as number[])[minute]!, work[minute]!);
    const idle = work.map((_, minute) => 60_000 - used(minute) - (minute === AT ? lostMs : 0) - minute % 3);
    const model = madeUp({ minutes: MINUTES, players: 5, medianMs: 10, p95Ms: 15, maxMs: longMs, stacks: [[ZOMBIE, work], [IDLE, idle], ...stacks] });
    model.windows.forEach((id, minute) => Object.assign(model.windowStats[String(id)]!, {
        start_time: Date.UTC(2026, 0, 1, 10, minute), mspt_max: minute === AT ? longMs : usualMax + minute,
    }));
    return findProblems({
        model,
        environment: describeEnvironment(model.metadata, { hasNativeSymbols: true, engine: 'ASYNC' }),
        classifier: buildClassifier({ codebases: [] }, model.classSources),
        rules: [],
    });
}

const only = (ms: number, elsewhere = 0): number[] => Array.from({ length: MINUTES }, (_, minute) => (minute === AT ? ms : elsewhere));

test('work that ran only in the minute of a long tick and can explain it is a suspect, not a proof', async () => {
    const { minutes } = await findingsOf(200, [[SHOP, only(180)]]);
    assert.equal(minutes.length, MINUTES);
    const minute = minutes[AT]!;
    assert.deepEqual(minute.unusual.map(({ name, plugin, ms, usualMs, suspect }) => [name, plugin, ms, usualMs, suspect]), [['PriceTask#run', 'Shop', 180, 0, true]]);
    assert.match(minute.text!, /took 200 ms\. PriceTask#run \(Shop\) took 180 ms .* That is no proof/);
    assert.ok(minutes.every(({ text }, i) => i === AT || text === null));
    const mobs = minute.costs[0]!;
    assert.ok(mobs.percent < mobs.usualPercent && mobs.ms === 12_000);
});

test('rare work is no suspect in a calm minute, when it is too small, or when it runs elsewhere too', async () => {
    const calm = (await findingsOf(100, [[SHOP, only(180)]])).minutes[AT]!;
    assert.deepEqual([calm.text, calm.unusual.map(({ suspect }) => suspect)], [null, [false]]);
    const small = (await findingsOf(400, [[SHOP, only(60)]])).minutes[AT]!;
    assert.ok(small.unusual.every(({ suspect }) => !suspect));
    const usual = (await findingsOf(200, [[SHOP, only(180, 150)]])).minutes[AT]!;
    assert.deepEqual(usual.unusual, []);
    assert.match(usual.text!, /Nothing that ran almost only in this minute/);
});

test('a tick of half a second without samples is a stop that no plugin is blamed for', async () => {
    const { minutes, machine } = await findingsOf(500, [[SHOP, only(480)]], 490);
    assert.match(minutes[AT]!.text!, /Nothing ran on the server thread for about 0\.5 s.*cannot say which\. No plugin can be blamed/);
    assert.ok(minutes[AT]!.unusual.every(({ suspect }) => !suspect));
    assert.match(machine.find(({ id }) => id === 'process-stopped')!.title, /^Nothing ran on the server thread for about 0\.5 s during the 500 ms tick$/);
    const partly = await findingsOf(500, [], 300);
    assert.ok(!partly.machine.some(({ id }) => id === 'process-stopped'), 'less than 80% of the tick is missing');
});
