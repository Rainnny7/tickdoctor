/**
 * What was different in the slow minutes: planted differences have to be found, and
 * minutes that do not belong together must give nothing. The same goes for how many
 * players a server can hold.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { findProblems, renderProblems, type FindingsResult, type PlayerCapacity, type ProblemGroup, type Slowdown } from '../src/core/findings/index.ts';
import type { GroupSamples } from '../src/core/findings/index.ts';
import { CHANCE_LEVEL } from '../src/core/findings/slowdown/chance.ts';
import { estimateCapacity } from '../src/core/findings/slowdown/capacity.ts';
import { findSlowdown } from '../src/core/findings/slowdown/index.ts';
import { modelEnvironment } from '../src/core/runtime/environment.ts';
import type { Model, WindowStatistics } from '../src/core/format/types.ts';
import { madeUp, SHOP, TICK, ZOMBIE, type MadeUp } from './support/madeup.ts';

const SPAWNING = [...TICK, 'net.minecraft.world.level.NaturalSpawner#spawnForChunk'];

/** The same numbers on every run. */
function randomFrom(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
    };
}

/** One entry per letter: `s` for a slow minute, `.` for a calm one. */
const isSlow = (pattern: string): boolean[] => [...pattern].map((letter) => letter === 's');
const HOUR = '......ssss........sssss......ssss..........sss....ssssss.....';

interface Planted {
    pattern?: string;
    /** What Shop costs per tick in a slow minute, in ms. It costs 2 in a calm one. */
    shop?: number;
    /** Players on in a slow minute, against 20. */
    players?: number;
    slowMs?: number;
    /** Ticks the server managed in a slow minute. */
    slowTicks?: number;
    options?: MadeUp;
}

/** A recording where each minute differs a little by chance, and Shop and the players by plan. */
function planted({ pattern = HOUR, shop = 2, players = 20, slowMs = 40, slowTicks = 1200, options = {} }: Planted): Model {
    const random = randomFrom(5);
    const slow = isSlow(pattern);
    const around = (value: number): number => value * (0.85 + random() * 0.3);
    const ticks = slow.map((value) => (value ? slowTicks : 1200));
    const model = madeUp({
        minutes: slow.length,
        stacks: [
            [ZOMBIE, ticks.map((count) => around(8) * count)],
            [SPAWNING, ticks.map((count) => around(6) * count)],
            [SHOP, ticks.map((count, i) => around(slow[i] ? shop : 2) * count)],
        ],
        ...options,
    });
    model.windowStats = Object.fromEntries(model.windows.map((id, i): [string, WindowStatistics] => [String(id), {
        ...model.windowStats[String(id)],
        ticks: ticks[i]!, mspt_median: around(slow[i] ? slowMs : 18), mspt_max: 60,
        players: Math.round(around(slow[i] ? players : 20)), entities: Math.round(around(900)), tile_entities: 400, chunks: Math.round(around(5000)),
        cpu_process: around(0.2), cpu_system: around(0.4),
    }]));
    return model;
}

/** The findings, and what is needed to ask about other minutes without starting over. */
async function judged(model: Model): Promise<{ result: FindingsResult; again: (changed: Model) => Slowdown | null }> {
    let tick: { group: ProblemGroup; samples: GroupSamples } | null = null;
    const result = await findProblems({
        model, environment: modelEnvironment(model), classifier: buildClassifier({ codebases: [] }, model.classSources), rules: [],
        onGroup: (group, samples) => { tick = { group, samples }; },
    });
    const { group, samples } = tick!;
    const costs = { forest: samples.forest, picks: samples.picks, problems: group.problems, samplesPerCost: 1000 / model.metadata.interval! };
    return { result, again: (changed) => findSlowdown({ model: changed, idealMs: 50, longTicks: false, costs }) };
}

/** The model with the tick figures of minute `at[i]` in minute `i`, and everything else left where it was. */
function moved(model: Model, at: number[], names: Array<keyof WindowStatistics>): Model {
    const all = model.windows.map((id) => model.windowStats[String(id)]!);
    return {
        ...model,
        windowStats: Object.fromEntries(model.windows.map((id, i) => [String(id), { ...all[i], ...Object.fromEntries(names.map((name) => [name, all[at[i]!]![name]])) }])),
    };
}

const slowdownOf = async (model: Model): Promise<Slowdown | null> => (await judged(model)).result.slowdown;

test('a cost that grows in the slow minutes is found, and only that one', async () => {
    const { result } = await judged(planted({ shop: 22 }));
    const { status, slowMinutes, minutes, costs, figures } = result.slowdown!;
    assert.deepEqual([status, slowMinutes, minutes], ['found', isSlow(HOUR).filter(Boolean).length, HOUR.length]);
    assert.deepEqual(costs.map(({ problem }) => problem), ['plugin:Shop']);
    assert.ok(Math.abs(costs[0]!.slowMsPerTick - 22) < 2 && Math.abs(costs[0]!.calmMsPerTick - 2) < 0.3);
    assert.deepEqual(figures, []);
    const text = renderProblems(result).replace(/\s+/g, ' ');
    assert.match(text, /What was different in the slow minutes .*does not prove that it made the ticks slow.*- Shop and the server work it triggers: \d+ ms per tick, against 2\.\d ms/);
    assert.doesNotMatch(text, /caused by/);
    assert.deepEqual(JSON.parse(JSON.stringify(result.slowdown)), result.slowdown);
});

test('it is found as well when the server manages fewer ticks, and in a short recording', async () => {
    const behind = (await slowdownOf(planted({ shop: 60, slowMs: 80, slowTicks: 700, options: { medianMs: 40 } })))!;
    assert.deepEqual(behind.costs.map(({ problem }) => problem), ['plugin:Shop']);
    const short = (await slowdownOf(planted({ pattern: '..sss.....s...ss....', shop: 22 })))!;
    assert.deepEqual(short.costs.map(({ problem }) => problem), ['plugin:Shop']);
});

test('more players in the slow minutes are found, also when the figure comes a minute late', async () => {
    const model = planted({ players: 45 });
    const { figures, costs, text } = (await slowdownOf(model))!;
    assert.deepEqual(figures.map(({ id, unit }) => [id, unit]), [['players', 'count']]);
    assert.deepEqual(costs, []);
    assert.match(text, /No single cost of the list stands out/);
    const late = moved(model, model.windows.map((_, i) => Math.min(i + 1, model.windowCount - 1)), ['players']);
    assert.deepEqual((await slowdownOf(late))!.figures.map(({ id }) => id), ['players']);
});

test('time series are matched by their time stamps', async () => {
    const model = planted({});
    const slow = isSlow(HOUR);
    model.windows.forEach((id, i) => Object.assign(model.windowStats[String(id)]!, { start_time: 1_000_000 + i * 60_000, end_time: 1_060_000 + i * 60_000 }));
    const megabytes = slow.flatMap((value) => new Array<number>(6).fill((value ? 900 : 200) * 1024 ** 2));
    // it began before the recording, as the history of a server does
    const values = [...new Array<number>(30).fill(0), ...megabytes];
    model.metadata.metrics = { memory_allocation: { start_timestamp_ms: 1_000_000 - 30 * 10_000, timestamp_deltas_ms: values.map((_, i) => (i ? 10_000 : 0)), values } };
    const { figures } = (await slowdownOf(model))!;
    assert.deepEqual(figures.map(({ id, slow: inSlow, calm }) => [id, inSlow, calm]), [['allocation', 900, 200]]);
    model.metadata.metrics.memory_allocation!.values!.length = 100;
    assert.deepEqual((await slowdownOf(model))!.figures, [], 'a series that does not fit its time stamps is left out');
});

test('nothing is said without a real slowdown, and why not when it cannot be told', async () => {
    assert.equal(await slowdownOf(planted({ pattern: 's' })), null, 'one minute');
    assert.equal(await slowdownOf(planted({ shop: 22, slowMs: 18 })), null, 'steady ticks');
    const short = (await slowdownOf(planted({ pattern: '..sss.', shop: 22 })))!;
    assert.equal(short.status, 'cannot-tell');
    assert.match(short.text, /6 minutes are too few/);
    const end = (await slowdownOf(planted({ pattern: '..............ssssssssss', players: 45, shop: 22 })))!;
    assert.deepEqual([end.status, end.costs, end.figures], ['cannot-tell', [], []]);
    assert.match(end.text, /all at the end of the recording/);
    const alike = (await slowdownOf(planted({})))!;
    assert.equal(alike.status, 'nothing');
});

test('one freeze is no slow minute', async () => {
    const model = planted({ slowMs: 18 });
    model.windowStats[String(model.windows[20])]!.mspt_max = 4000;
    const { result } = await judged(model);
    assert.equal(result.verdict.pattern!.kind, 'once');
    assert.equal(result.slowdown, null);
});

test('several tick threads, and recordings of slow ticks, get no cost per minute', async () => {
    const regions = planted({ shop: 22, options: { platform: 'Folia', threads: { 'Folia Region Scheduler Thread #1': [[ZOMBIE, 60_000]], 'Folia Region Scheduler Thread #2': [[ZOMBIE, 60_000]] } } });
    assert.equal(await slowdownOf(regions), null);
    const only = (await slowdownOf(planted({ shop: 22, players: 45, options: { ticksOver: { ms: 100, included: 40 } } })))!;
    assert.deepEqual([only.costs, only.figures.map(({ id }) => id)], [[], ['players']], 'the figures of the server cover all ticks');
});

test('the tick figures of other minutes give findings no more often than stated', async () => {
    const model = planted({ shop: 22, players: 45, slowTicks: 1000 });
    const { again } = await judged(model);
    assert.equal(again(model)!.status, 'found');
    const count = model.windowCount;
    const minutes = model.windows.map((_, i) => i);
    const random = randomFrom(23);
    const shuffled = (): number[] => {
        const order = [...minutes];
        for (let i = order.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [order[i], order[j]] = [order[j]!, order[i]!];
        }
        return order;
    };
    const FIGURES: Array<keyof WindowStatistics> = ['mspt_median', 'mspt_max', 'tps'];
    for (const names of [FIGURES, [...FIGURES, 'ticks' as const]]) {
        for (const orders of [Array.from({ length: 200 }, shuffled), minutes.slice(1).map((shift) => minutes.map((i) => (i + shift) % count))]) {
            const found = orders.filter((order) => again(moved(model, order, names))?.status === 'found').length;
            assert.ok(found <= orders.length * CHANCE_LEVEL, `${found} of ${orders.length}`);
        }
    }
});

test('calling the good minutes bad gives no finding', async () => {
    const model = planted({ shop: 22, players: 45 });
    const { again } = await judged(model);
    const swapped: Model = { ...model, windowStats: Object.fromEntries(Object.entries(model.windowStats).map(([id, stats]) => [id, { ...stats, mspt_median: 60 - stats.mspt_median! }])) };
    assert.equal(again(swapped)!.status, 'nothing');
});

/** An hour in which players come and go, each adding `perPlayer` ms to a tick of 8 ms. */
function visited(perPlayer: number, most = 60, options: MadeUp = {}, count = 60): Model {
    const random = randomFrom(9);
    const model = madeUp({ minutes: count, stacks: [[ZOMBIE, 60_000 * count]], ...options });
    model.windows.forEach((id, i) => {
        const players = Math.round(most * (0.6 + 0.4 * Math.sin(i / 6)));
        Object.assign(model.windowStats[String(id)]!, { players, mspt_median: 8 + perPlayer * players + random() * 2 - 1 });
    });
    return model;
}

const holds = (range: { low: number; high: number } | null, value: number): boolean => range !== null && range.low <= value && value <= range.high;

test('a known cost per player is found within its range', () => {
    const near = estimateCapacity(visited(0.5), 50)!;
    assert.equal(near.status, 'estimate');
    assert.ok(holds(near.msPerPlayer, 0.5) && holds(near.emptyMs, 8), near.text);
    assert.ok(near.limit!.low <= 84 && near.limit!.high! >= 84 && near.limit!.low > 70 && near.limit!.high! <= near.farthest, near.text);
    assert.match(near.text, /near \d+ to \d+ players.*assumes that players keep doing the same things.*load chunks/);

    const far = estimateCapacity(visited(0.2), 50)!;
    assert.deepEqual([far.status, far.limit, far.farthest], ['estimate', null, 90]);
    assert.match(far.text, /is past 90 players, which is too far beyond the 60 seen/);
    assert.deepEqual(JSON.parse(JSON.stringify(near)), near);
});

test('the estimate is part of the findings, and its text of the list', async () => {
    const { result } = await judged(visited(0.5));
    assert.equal(result.capacity!.status, 'estimate');
    assert.match(renderProblems(result).replace(/\s+/g, ' '), /How many players it can hold, roughly Each player adds/);
});

test('there is no estimate without players who come and go, and one line says why', async () => {
    const steady = visited(0.5);
    Object.values(steady.windowStats).forEach((stats, i) => stats.players = 40 + (i % 3));
    assert.match(estimateCapacity(steady, 50)!.text, /changed too little \(40 to 42\)/);
    const once = visited(0.5);
    Object.values(once.windowStats).forEach((stats, i) => Object.assign(stats, i < 25 ? { players: 10, mspt_median: 13 } : { players: 50, mspt_median: 33 }));
    assert.match(estimateCapacity(once, 50)!.text, /rose or fell only once/);
    const unrelated = estimateCapacity(visited(0), 50)!;
    assert.deepEqual([unrelated.status, unrelated.msPerPlayer, unrelated.emptyMs, unrelated.limit], ['cannot-tell', null, null, null]);
    assert.match(unrelated.text, /did not follow the player count/);
    assert.equal(estimateCapacity(visited(0.5, 60, {}, 12), 50), null, 'a short recording');
    assert.equal(estimateCapacity(visited(0.5, 0), 50), null, 'nobody on');
    const regions = visited(0.5, 60, { platform: 'Folia', threads: { 'Folia Region Scheduler Thread #1': [[ZOMBIE, 60_000]], 'Folia Region Scheduler Thread #2': [[ZOMBIE, 60_000]] } });
    assert.equal((await judged(regions)).result.capacity, null);
});

test('the player counts of other minutes give an estimate no more often than stated', () => {
    const model = visited(0.5);
    const random = randomFrom(31);
    const minutes = model.windows.map((_, i) => i);
    const estimates = (orders: number[][]): number => orders.filter((order) => (estimateCapacity(moved(model, order, ['players']), 50) as PlayerCapacity).status === 'estimate').length;
    const shuffles = Array.from({ length: 200 }, () => minutes.map((i) => [random(), i]).sort((a, b) => a[0]! - b[0]!).map(([, i]) => i!));
    assert.ok(estimates(shuffles) <= 200 * CHANCE_LEVEL);
    // a minute or two of shift is still nearly the truth, so blocks of ten change places instead
    const blocks = Array.from({ length: 60 }, () => {
        const order = [0, 1, 2, 3, 4, 5].map((i) => [random(), i]).sort((a, b) => a[0]! - b[0]!).map(([, i]) => i!);
        return minutes.map((i) => order[Math.floor(i / 10)]! * 10 + (i % 10));
    });
    assert.ok(estimates(blocks) <= 60 * CHANCE_LEVEL);
});
