/**
 * The verdict speaks for the whole recording, and never blames slow ticks for a
 * tick rate they cannot explain. Each case is a made-up server whose minutes are
 * chosen by hand.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { slowTicksExplain } from '../src/core/findings/behind.ts';
import { findProblems, renderProblems, type FindingsResult } from '../src/core/findings/index.ts';
import type { Model, WindowStatistics } from '../src/core/format/types.ts';
import { describeEnvironment } from '../src/core/runtime/environment.ts';
import { madeUp, SHOP, ZOMBIE, type MadeUp } from './support/madeup.ts';

/** Shop's task while the server waits for the next tick, so no tick time includes it. */
const BETWEEN = ['java.lang.Thread#run', 'net.minecraft.server.MinecraftServer#runServer', 'net.minecraft.server.MinecraftServer#waitUntilNextTick',
    'net.minecraft.server.MinecraftServer#pollTask', 'com.shop.PriceTask#run'];

/** The findings on a server whose minutes differ as `minute` says. */
function findingsOf(options: MadeUp, minute: (index: number) => WindowStatistics = () => ({}), change: (model: Model) => void = () => {}): Promise<FindingsResult> {
    const model = madeUp({ stacks: [[ZOMBIE, 60_000]], ...options });
    model.windows.forEach((id, index) => Object.assign(model.windowStats[String(id)]!, minute(index)));
    change(model);
    return findProblems({
        model,
        environment: describeEnvironment(model.metadata, { hasNativeSymbols: true, engine: options.engine ?? 'ASYNC' }),
        classifier: buildClassifier({ codebases: [] }, model.classSources),
        rules: [],
    });
}

const SLOW: WindowStatistics = { tps: 10, ticks: 600, mspt_median: 95, mspt_max: 200 };
const reasons = ({ verdict }: FindingsResult): string => verdict.reasons.join('\n');

test('a server that was bad for most of the recording and is fine at its end reads as that', async () => {
    const result = await findingsOf({ minutes: 20 }, (index) => (index < 15 ? SLOW : {}));
    assert.equal(result.verdict.level, 'overloaded');
    assert.equal(result.verdict.headline, 'Overloaded earlier: the server could not finish its ticks in time in 15 of 20 minutes. In the last 5 minutes it kept up.');
    assert.match(reasons(result), /20\.0 ticks per second in the last 5 minutes, target 20\n.* in the last 5 minutes \(limit 50 ms\)/);

    const atTimes = await findingsOf({ minutes: 20 }, (index) => (index % 4 === 0 ? SLOW : {}));
    assert.match(atTimes.verdict.headline, /^Overloaded at times: .* in 5 of 20 minutes\. In the last 3 minutes it kept up\.$/);
});

test('a server that is bad only at the end of a long recording reads as that', async () => {
    const result = await findingsOf({ minutes: 20, tps: 10, medianMs: 95 }, (index) => (index < 15 ? { tps: 20, mspt_median: 20 } : {}));
    assert.equal(result.verdict.headline, 'Overloaded at the end: the server cannot finish its ticks in time. It fell behind in 5 of 20 minutes.');
});

test('a few bad minutes are told beside a good verdict', async () => {
    const result = await findingsOf({ minutes: 20 }, (index) => (index < 2 ? SLOW : {}));
    assert.equal(result.verdict.level, 'healthy');
    assert.match(result.verdict.headline, /keeps up, except in 2 of 20 minutes\.$/);
});

test('earlier minutes that were behind without slow normal ticks name no cause', async () => {
    const result = await findingsOf({ minutes: 20 }, (index) => (index < 10 ? { tps: 12, mspt_max: 90 } : {}));
    assert.match(result.verdict.headline, /^Overloaded earlier: the server fell behind in 10 of 20 minutes/);
    assert.match(reasons(result), /does not prove whether single long ticks or something outside of ticks/);
    assert.equal(result.verdict.capture, null);
});

test('a low tick rate without slow ticks is not blamed on them', async () => {
    const low = { minutes: 10, tps: 15, ticks: 900, medianMs: 10, p95Ms: 15, maxMs: 30 };
    const unclear = await findingsOf(low);
    assert.equal(unclear.verdict.level, 'overloaded');
    assert.match(unclear.verdict.headline, /falls behind, but slow ticks are not the reason/);
    assert.match(reasons(unclear), /does not prove what held the server up/);
    assert.equal(unclear.verdict.capture, null, 'no recording of slow ticks can catch it');
    assert.doesNotMatch(renderProblems(unclear), /--only-ticks-over/);

    const between = await findingsOf({ ...low, stacks: [[BETWEEN, 200_000], [ZOMBIE, 50_000]] });
    assert.match(reasons(between), /80% of the recorded work ran between ticks.*look at the rows that run between ticks first/);

    const started = await findingsOf(low, undefined, ({ metadata }) => {
        metadata.system_statistics!.uptime = 3 * 60_000;
    });
    assert.match(reasons(started), /only just started, and falling behind is normal/);

    const onlySlow = await findingsOf({ ...low, ticksOver: { ms: 20, included: 50 } });
    assert.match(onlySlow.verdict.capture!.command, /--thread \*/);
    assert.doesNotMatch(onlySlow.verdict.capture!.command, /--only-ticks-over/);
});

test('slow ticks explain a low tick rate only when they can add up to it', () => {
    // 10 a second loses 50 ms on every tick
    assert.equal(slowTicksExplain(10, 20, 50, { mean: 31, median: 30, p95: 45, max: 60 }), false);
    assert.equal(slowTicksExplain(15, 20, 50, { mean: 27, median: 10, p95: 15, max: 15_000 }), true, 'one stop of 15 seconds');
    assert.equal(slowTicksExplain(15, 20, 50, { mean: 60, median: 30, p95: 180, max: 300 }), true, 'many slow ones');
});

test('a low tick rate is more than one freeze, and one freeze is not "some"', async () => {
    const minutes = 10;
    const peaks = (index: number): WindowStatistics => ({ mspt_max: index === 4 ? 900 : 40 + index });
    const once = await findingsOf({ minutes, maxMs: 900 }, peaks);
    assert.match(once.verdict.headline, /^One freeze of 900 ms/);
    const lowAtTheEnd = await findingsOf({ minutes, maxMs: 900 }, peaks, ({ metadata }) => {
        metadata.platform_statistics!.tps!.last1m = 13;
        metadata.platform_statistics!.mspt!.last1m = { mean: 60, median: 20, percentile95: 200, max: 900, min: 1 };
    });
    assert.equal(lowAtTheEnd.verdict.level, 'spikes');
    assert.doesNotMatch(lowAtTheEnd.verdict.headline, /One freeze/);

    const short = await findingsOf({ minutes: 3, maxMs: 260 });
    assert.equal(short.verdict.headline, 'At least one tick took 260 ms, and most ticks are fine.');
    assert.doesNotMatch(reasons(short), /only just started/);
    const started = await findingsOf({ minutes: 3, maxMs: 900 }, undefined, ({ metadata }) => {
        metadata.system_statistics!.uptime = 4 * 60_000;
    });
    assert.match(reasons(started), /only just started, and long ticks are normal/);
    // most of these minutes came after the start
    const long = await findingsOf({ minutes: 20, maxMs: 300 }, (index) => ({ mspt_max: 300 + index }), ({ metadata }) => {
        metadata.system_statistics!.uptime = 20 * 60_000;
    });
    assert.equal(long.verdict.level, 'spikes');
    assert.doesNotMatch(reasons(long), /only just started/);
});

test('a recording of slow ticks is only offered with a limit that a tick went over', async () => {
    const limitOf = async (options: MadeUp): Promise<number> => Number(/--only-ticks-over (\d+)/.exec((await findingsOf(options)).verdict.capture!.command)![1]);
    assert.equal(await limitOf({ p95Ms: 120, maxMs: 400 }), 150);
    assert.equal(await limitOf({ p95Ms: 70, maxMs: 90 }), 50, 'no tick took 100 ms');
});

test('the cost of a plugin in a recording of slow ticks is per slow tick', async () => {
    const text = renderProblems(await findingsOf({ ticksOver: { ms: 100, included: 100 }, stacks: [[SHOP, 20_000], [[...SHOP, 'net.minecraft.world.level.Level#getEntities'], 20_000], [ZOMBIE, 20_000]] }));
    assert.match(text.replace(/\s+/g, ' '), /own code 33\.3% \(\d+ ms per recorded slow tick\)/);
    assert.doesNotMatch(text, /ms per tick/);
});
