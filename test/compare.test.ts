/**
 * Whether a fix worked: what a comparison claims, and above all what it does not,
 * on made-up recordings whose costs per tick are chosen by hand.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after as afterAll, before as beforeAll } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { SAVED_FILE_NOTICE } from '../src/report/saved.ts';
import { renderComparison, runCompare } from '../src/cli/compare.ts';
import { differenceOf, problemUsual, provenOf } from '../src/core/compare/chance.ts';
import { compareResults } from '../src/core/compare/index.ts';
import type { Comparison, ProblemChange, ReportResult } from '../src/core/result/index.ts';
import { createReports } from '../src/mcp/reports.ts';
import { IDLE, madeUpHealth, madeUpReport, PARK, SHOP, TICK, ZOMBIE, type MadeUp, type Stack } from './support/madeup.ts';
import { encode, type RawReport } from './support/raw.ts';

const MINUTES = 5;
const TICKS = MINUTES * 1200;
const DAY = 86_400_000;
const FIRST_DAY = Date.UTC(2026, 0, 1);
const CLI = fileURLToPath(new URL('../src/cli/cli.ts', import.meta.url));

let folder: string;
let made = 0;
const openReport = createReports({ maxBytes: 0 });
beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'tickdoctor-'));
});
afterAll(() => rm(folder, { recursive: true, force: true }));

/** One recording: the day it was made, and what each thing cost in ms per tick. */
interface Recorded extends MadeUp {
    day: number;
    shop?: number;
    zombie?: number;
    more?: Stack[];
    /** Minutes since the server started, at the end of the recording. */
    up?: number;
    /** Without the Shop plugin. */
    withoutShop?: boolean;
}

function reportOf({ day, shop = 10, zombie = 10, more = [], up = 600, withoutShop = false, ...options }: Recorded): RawReport {
    const costs: Stack[] = [[SHOP, shop * TICKS], [ZOMBIE, zombie * TICKS], [IDLE, 10 * TICKS]];
    // a tick takes at least as long as what ran in it
    const medianMs = Math.max(20, shop + zombie);
    const report = madeUpReport({ minutes: MINUTES, players: 40, medianMs, p95Ms: medianMs * 1.5, maxMs: medianMs * 3, stacks: [...costs.filter(([, cost]) => cost), ...more], ...options });
    const metadata = report.metadata!;
    metadata.start_time = FIRST_DAY + day * DAY;
    metadata.end_time = metadata.start_time + MINUTES * 60_000;
    metadata.system_statistics!.uptime = up * 60_000;
    if (withoutShop) {
        metadata.sources = { other: { name: 'Other', version: '1.0' } };
    }
    return report;
}

async function save(content: string | Uint8Array): Promise<string> {
    const path = join(folder, String(made++));
    await writeFile(path, content);
    return path;
}

const fileOf = (recorded: Recorded): Promise<string> => save(encode('spark.SamplerData', reportOf(recorded)));
const recorded = async (options: Recorded): Promise<ReportResult> => (await openReport(await fileOf(options))).result;
const all = (list: Recorded[]): Promise<ReportResult[]> => Promise.all(list.map(recorded));
const compared = async (before: Recorded[], after: Recorded[]): Promise<Comparison> => compareResults(await all(before), await all(after));

const SHOP_ID = 'tick/plugin:Shop';
const ZOMBIE_ID = 'tick/entities:Zombie';
function find({ problems }: Comparison, id: string): ProblemChange {
    const found = problems.find((problem) => problem.id === id);
    assert.ok(found, `${id} is not among ${problems.map((problem) => problem.id).join(', ')}`);
    return found;
}
const outcome = (comparison: Comparison, id: string): string => {
    const { status, reason } = find(comparison, id);
    return reason === null ? status : `${status}: ${reason}`;
};
const claims = ({ server, problems }: Comparison): string[] => [server!, ...problems].map(({ status }) => status).filter((status) => !['unchanged', 'cannot-tell'].includes(status));

test('one recording on each side proves that a cost is nearly gone, and no more', async () => {
    const before = [{ day: 0, medianMs: 60 }];
    const gone = await compared(before, [{ day: 1, shop: 0.5, medianMs: 15 }]);
    assert.equal(outcome(gone, SHOP_ID), 'fixed');
    assert.equal(outcome(gone, ZOMBIE_ID), 'cannot-tell: chance');
    assert.deepEqual(find(gone, SHOP_ID).cost, { before: 10, after: 0.5 });
    assert.deepEqual(gone.server!.medianMs, { before: 60, after: 15 });
    assert.equal(gone.server!.status, 'better');

    const half = await compared(before, [{ day: 1, shop: 5, medianMs: 30 }]);
    assert.deepEqual(claims(half), [], 'half of it can be chance');
    assert.equal(outcome(half, SHOP_ID), 'cannot-tell: chance');
    assert.match(half.next!.why, /at least 3 recordings from before.*with 3 from after/);

    const back = await compared([{ day: 0, shop: 0.5, medianMs: 15 }], [{ day: 1, medianMs: 60 }]);
    assert.equal(outcome(back, SHOP_ID), 'new');
    assert.equal(back.server!.status, 'worse');
});

test('several steady recordings prove smaller changes, and uneven ones do not', async () => {
    const days = [0, 1, 2, 3, 4];
    const steady = await compared(days.map((day) => ({ day })), days.map((day) => ({ day: day + 5, shop: 4 })));
    assert.equal(outcome(steady, SHOP_ID), 'better');
    assert.deepEqual(claims(steady), ['better']);

    // the same averages, but the server varies by more than that on its own
    const uneven = await compared([3, 25, 4, 14, 4].map((shop, day) => ({ day, shop })), [8, 1, 7, 2, 2].map((shop, day) => ({ day: day + 5, shop })));
    assert.deepEqual([find(uneven, SHOP_ID).cost, find(steady, SHOP_ID).cost], [{ before: 10, after: 4 }, { before: 10, after: 4 }]);
    assert.equal(outcome(uneven, SHOP_ID), 'cannot-tell: chance');
});

test('that nothing changed takes many recordings', async () => {
    const side = (from: number, count: number, shop = 10): Recorded[] => Array.from({ length: count }, (_, i) => ({ day: from + i, shop }));
    assert.equal(outcome(await compared(side(0, 1), side(1, 1)), SHOP_ID), 'cannot-tell: chance');
    const same = await compared(side(0, 10), side(10, 10));
    assert.equal(outcome(same, SHOP_ID), 'unchanged');
    assert.equal(same.server!.status, 'unchanged');
    assert.equal(outcome(await compared(side(0, 10), side(10, 10, 8)), SHOP_ID), 'better', 'a fifth less is found with so many steady ones');
});

test('with other player counts both numbers are shown and nothing is judged', async () => {
    const comparison = await compared([{ day: 0, players: 20, medianMs: 60 }], [{ day: 1, players: 80, shop: 0.5, zombie: 40 }]);
    assert.equal(comparison.load!.status, 'different');
    assert.deepEqual(claims(comparison), []);
    assert.equal(outcome(comparison, SHOP_ID), 'cannot-tell: load');
    assert.deepEqual(find(comparison, SHOP_ID).cost, { before: 10, after: 0.5 });
    assert.match(comparison.next!.why, /about 20 players/);
    const text = renderComparison(comparison).replace(/\s+/g, ' ');
    assert.match(text, /prove no change, for better or worse/);
    assert.match(text, /Shop \(10\.0 ms per tick to 0\.50\)/);

    for (const [before, after, status] of [[40, 32, 'alike'], [40, 28, 'different'], [1, 3, 'alike'], [1, 4, 'different']] as const) {
        assert.equal((await compared([{ day: 0, players: before }], [{ day: 1, players: after }])).load!.status, status, `${before} and ${after}`);
    }
});

test('a server that just started is not compared with one that ran for hours', async () => {
    const comparison = await compared([{ day: 0 }], [{ day: 1, shop: 0.5, up: 6 }]);
    assert.equal(comparison.load!.status, 'starting');
    assert.deepEqual(claims(comparison), []);
    assert.equal(outcome(await compared([{ day: 0, up: 6 }], [{ day: 1, shop: 0.5, up: 6 }]), SHOP_ID), 'fixed', 'both sides started alike');
});

test('a plugin that only one side has proves nothing, as it may be another server', async () => {
    const removed = await compared([{ day: 0, players: 20 }], [{ day: 1, players: 80, shop: 0, withoutShop: true }]);
    assert.equal(outcome(removed, SHOP_ID), 'cannot-tell: not-found');
    assert.equal(outcome(removed, ZOMBIE_ID), 'cannot-tell: load');
    const text = renderComparison(removed).replace(/\s+/g, ' ');
    assert.match(text, /Installed on one side only, which proves nothing/);
    assert.doesNotMatch(text, /Proven|is fixed/);
    assert.deepEqual(removed.changes.map(({ what, kind, name }) => [what, kind, name]), [['plugin', 'added', 'Other'], ['plugin', 'removed', 'Shop']]);
    assert.match(removed.limits.join(' '), /does not prove that one caused the other/);
    assert.equal(outcome(await compared([{ day: 0, shop: 0, withoutShop: true }], [{ day: 1 }]), SHOP_ID), 'cannot-tell: not-found');
});

test('a cost that one side does not name is not taken for gone', async () => {
    const method: Stack = [[...TICK, 'net.minecraft.Odd#sweepEverything'], 10 * TICKS];
    const [before, after] = [await recorded({ day: 0, more: [method] }), await recorded({ day: 1 })];
    const odd = before.findings!.main!.problems.find(({ id }) => id.includes('Odd'));
    assert.ok(odd, 'it is a row of its own');
    const comparison = compareResults([before], [after]);
    assert.equal(outcome(comparison, odd.id), 'cannot-tell: not-found');
    assert.equal(find(comparison, odd.id).percent.after, null);

    // the name of an entity says something as long as the software is the same
    assert.equal(outcome(await compared([{ day: 0 }], [{ day: 1, zombie: 0 }]), ZOMBIE_ID), 'fixed');
    assert.equal(outcome(await compared([{ day: 0 }], [{ day: 1, zombie: 0, minecraft: '1.21.9' }]), ZOMBIE_ID), 'cannot-tell: not-found');
});

test('when every cost fell alike, no single one was fixed', async () => {
    const comparison = await compared([{ day: 0 }], [{ day: 1, shop: 0.8, zombie: 0.8 }]);
    assert.equal(outcome(comparison, SHOP_ID), 'cannot-tell: share-disagrees');
    assert.equal(outcome(comparison, ZOMBIE_ID), 'cannot-tell: share-disagrees');
});

test('a cost too small to matter is no success', async () => {
    assert.equal(outcome(await compared([{ day: 0, shop: 0.4 }], [{ day: 1, shop: 0 }]), SHOP_ID), 'cannot-tell: small');
});

const LISTENER = 'com.shop.MoveListener#onMove';
const listener = (ms: number): Stack => [[...TICK, LISTENER], ms * TICKS];
const lookup = (ms: number): Stack => [[...SHOP, ...PARK], ms * TICKS];
const methodsOf = (comparison: Comparison): Record<string, string> =>
    Object.fromEntries(find(comparison, SHOP_ID).methods.map(({ method, waitsFor, status, reason }) => [`${method}${waitsFor ? ` ${waitsFor}` : ''}`, reason ?? status]));

test('a method can be fixed while nothing is proven about its plugin', async () => {
    const comparison = await compared([{ day: 0, more: [listener(5)] }], [{ day: 1 }]);
    assert.equal(outcome(comparison, SHOP_ID), 'cannot-tell: chance');
    assert.deepEqual(methodsOf(comparison), { 'com.shop.PriceTask#run': 'chance', [LISTENER]: 'fixed' });
    assert.equal(comparison.problems.filter(({ title }) => title === 'Shop').length, 1);
    assert.match(renderComparison(comparison), /Proven\n {2}Shop: MoveListener#onMove is fixed \(5\.00 ms per tick to 0\)\n {4}Shop as a whole: 15\.0 ms per tick to 10\.0/);

    const wait = await compared([{ day: 0, more: [lookup(5)] }], [{ day: 1 }]);
    assert.equal(methodsOf(wait)['com.shop.PriceTask#run other-wait'], 'fixed');
    assert.deepEqual(wait.problems.map(({ id }) => id).filter((id) => id.includes('Shop')), [SHOP_ID], 'its waits stand under the plugin');
});

test("with spark's Java sampler only whole plugins and waits are judged", async () => {
    const java = (options: Recorded): Recorded => ({ ...options, engine: 'JAVA' });
    const comparison = await compared([java({ day: 0, more: [listener(5), lookup(5)] })], [java({ day: 1, zombie: 0 })]);
    assert.deepEqual(methodsOf(comparison), { 'com.shop.PriceTask#run': 'sampler', [LISTENER]: 'sampler', 'com.shop.PriceTask#run other-wait': 'fixed' });
    assert.equal(outcome(comparison, ZOMBIE_ID), 'cannot-tell: sampler');
    assert.match(comparison.limits.join(' '), /async sampler/);
    assert.equal(outcome(await compared([java({ day: 0 })], [java({ day: 1, shop: 0.2 })]), SHOP_ID), 'fixed');
});

test('entities and chunks stand beside the players and block nothing', async () => {
    const withEntities = async (options: Recorded, entities: number): Promise<ReportResult> => {
        const report = reportOf(options);
        for (const minute of Object.values(report.time_window_statistics!)) {
            Object.assign(minute, { entities, chunks: 400 });
        }
        return (await openReport(await save(encode('spark.SamplerData', report)))).result;
    };
    const comparison = compareResults([await withEntities({ day: 0 }, 1000)], [await withEntities({ day: 1, zombie: 0.3 }, 300)]);
    assert.deepEqual([comparison.load!.status, comparison.load!.entities, comparison.load!.chunks], ['alike', { before: 1000, after: 300 }, { before: 400, after: 400 }]);
    assert.equal(outcome(comparison, ZOMBIE_ID), 'fixed');
    assert.match(comparison.limits.join(' '), /many fewer entities after the change \(1000 before, 300 after\)/);
    assert.doesNotMatch(comparison.limits.join(' '), /chunks/);
});

test('the check of a method promises what the comparison then says', async () => {
    const before = await recorded({ day: 0, shop: 1, more: [listener(8)] });
    const { method } = before.findings!.main!.problems.find(({ id }) => id === SHOP_ID)!.check;
    assert.equal(method?.method, LISTENER);
    assert.ok(method.clearlyBelowMsPerTick);
    for (const [factor, proven] of [[0.9, true], [1.25, false]] as const) {
        const comparison = compareResults([before], [await recorded({ day: 1, shop: 1, more: [listener(method.clearlyBelowMsPerTick * factor)] })]);
        assert.equal(['fixed', 'better'].includes(methodsOf(comparison)[LISTENER]!), proven, `${factor} of the limit`);
    }
});

test('the check of a problem promises what the comparison then says', async () => {
    for (const shop of [3, 10, 30]) {
        const before = await recorded({ day: 0, shop });
        const { clearlyBelowMsPerTick, clearlyBelowPercent } = before.findings!.main!.problems.find(({ id }) => id === SHOP_ID)!.check;
        assert.ok(clearlyBelowMsPerTick !== null && clearlyBelowPercent !== null, `${shop}`);
        for (const [factor, proven] of [[0.9, true], [1.25, false]] as const) {
            const comparison = compareResults([before], [await recorded({ day: 1, shop: clearlyBelowMsPerTick * factor })]);
            assert.equal(['fixed', 'better'].includes(find(comparison, SHOP_ID).status), proven, `${shop} ms, ${factor} of the limit`);
        }
    }
});

test('chance alone rarely leads to a claim', () => {
    // a fixed sequence, so that the test always sees the same numbers
    let seed = 7;
    const random = (): number => {
        seed = (seed * 48_271) % 2_147_483_647;
        return seed / 2_147_483_647;
    };
    const normal = (): number => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
    const usual = problemUsual(40);
    const spread = Math.hypot(usual.machine, 1.4 * usual.minutes);
    for (const count of [1, 2, 3, 5]) {
        let wrong = 0;
        for (let comparison = 0; comparison < 1000; comparison++) {
            const side = () => Array.from({ length: count }, () => ({ value: Math.exp(spread * normal()), counted: 0, uneven: null }));
            const claimed = provenOf(Array.from({ length: 20 }, () => differenceOf(side(), side(), usual))).includes(true);
            wrong += claimed ? 1 : 0;
        }
        assert.ok(wrong <= 50, `${wrong} of 1000 with ${count} on each side`);
    }
});

test('reports that cannot be compared are refused with the reason', async () => {
    const one = await recorded({ day: 0 });
    const other = await recorded({ day: 1 });
    const cases: Array<[ReportResult[], ReportResult[], RegExp]> = [
        [[], [other], /at least one report/],
        [Array<ReportResult>(11).fill(one), [other], /At most 10/],
        [[one], [one], /same report is given twice/],
        [[one, one], [other], /same report is given twice/],
        [[other], [one], /two sides swapped/],
        [[one], [await recorded({ day: 0.001, shop: 3 })], /cover the same minutes/],
        [[one], await all([{ day: 1, mode: 'LOCK' }]), /different things/],
        [[one], await all([{ day: 1, engine: 'JAVA' }]), /different samplers/],
        [[one], await all([{ day: 1, ticksOver: { ms: 100, included: 400 } }]), /same ticks/],
        [await all([{ day: 0, ticksOver: { ms: 50, included: 400 } }]), await all([{ day: 1, ticksOver: { ms: 100, included: 400 } }]), /same ticks/],
        [[one], await all([{ day: 1, type: 'PROXY', platform: 'Velocity', threads: { 'Netty epoll Worker #1': [[['java.lang.Thread#run', 'com.velocitypowered.proxy.connection.MinecraftConnection#channelRead'], 100_000]] } }]), /server and a proxy/],
        [await all([{ day: 0, mode: 'LOCK' }]), [{ ...one, report: { ...one.report, kind: 'heap' } }], /different things/],
        [[{ ...one, report: { ...one.report, kind: 'heap' } }], [{ ...other, report: { ...other.report, kind: 'heap' } }], /heap summaries/],
    ];
    for (const [before, after, reason] of cases) {
        const comparison = compareResults(before, after);
        assert.match(comparison.refused.join(' '), reason);
        assert.deepEqual([comparison.server, comparison.problems, comparison.load], [null, [], null]);
        assert.match(renderComparison(comparison), /cannot be compared/);
    }
});

test('what weakens a comparison is said', async () => {
    const interval = await compared([{ day: 0 }], [{ day: 1, interval: 10_000 }]);
    assert.match(interval.limits.join(' '), /different intervals/);
    const few = await compared([{ day: 0 }], [{ day: 1, shop: 0.02, zombie: 0.02 }]);
    assert.deepEqual(few.problems, []);
    assert.match(few.limits.join(' '), /too few samples/);
    const mixed = await compared([{ day: 0 }, { day: 1, minecraft: '1.21.9' }], [{ day: 2 }]);
    assert.match(mixed.limits.join(' '), /setup also changed between recordings of the same side/);

    const health = async (day: number, medianMs: number): Promise<ReportResult> => {
        const data = madeUpHealth({ medianMs, players: 40 });
        (data.metadata as { generated_time: number }).generated_time = FIRST_DAY + day * DAY;
        return (await openReport(await save(encode('spark.HealthData', data)))).result;
    };
    const healthy = compareResults([await health(0, 90)], [await health(1, 10)]);
    assert.deepEqual([healthy.refused, healthy.problems, healthy.server!.status], [[], [], 'cannot-tell']);
    assert.match(healthy.limits.join(' '), /record no code/);
});

test('without tick times the busy threads are judged, and slow ticks by their number', async () => {
    const REGION = ['java.lang.Thread#run', 'io.papermc.paper.threadedregions.TickRegionScheduler$RegionScheduleHandle#runTick', 'net.minecraft.server.level.ServerLevel#tick'];
    const folia = (day: number, busy: number): Recorded => ({ day, platform: 'Folia', ticks: 0, threads: { 'Folia Region Scheduler Thread #1': [[[...REGION, 'com.shop.PriceTask#run'], busy], [[...REGION, 'net.minecraft.world.entity.monster.Zombie#tick'], 60_000]] } });
    const [before, after] = await Promise.all([folia(0, 200_000), folia(1, 6000)].map(async (options) => {
        const report = reportOf(options);
        delete report.metadata!.platform_statistics!.mspt;
        delete report.metadata!.platform_statistics!.tps;
        report.time_window_statistics = {};
        return (await openReport(await save(encode('spark.SamplerData', report)))).result;
    }));
    const regions = compareResults([before!], [after!]);
    assert.equal(regions.server!.judgedBy, 'busy-threads');
    assert.deepEqual([outcome(regions, SHOP_ID), find(regions, SHOP_ID).unit], ['fixed', 'ms per second']);

    const slow = (day: number, included: number): Recorded => ({ day, ticksOver: { ms: 100, included } });
    const ticks = await compared([slow(0, 400)], [slow(1, 40)]);
    assert.deepEqual([ticks.server!.judgedBy, ticks.server!.status, ticks.server!.slowTicksPer10Minutes], ['slow-ticks', 'better', { before: 800, after: 80 }]);
    // none at all is the best answer, not a missing one
    const none = await compared([slow(0, 400)], [{ ...slow(1, 0), shop: 0, zombie: 0 }]);
    assert.deepEqual([none.server!.status, none.server!.slowTicksPer10Minutes.after, none.problems], ['better', 0, []]);
    assert.match(none.limits.join(' '), /there are fewer is the result/);
});

test('a saved result gives the same comparison as its report, and follows the schema', async () => {
    const paths = [await fileOf({ day: 0 }), await fileOf({ day: 1, shop: 0.5 })] as const;
    const results = await Promise.all(paths.map(async (path) => (await openReport(path)).result));
    const saved = [
        await save(JSON.stringify(results[0])),
        // what `>` writes in PowerShell
        await save(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JSON.stringify(results[1], null, 2), 'utf16le')])),
    ] as const;
    const direct = JSON.parse(await runCompare([...paths, '--json'])) as Comparison;
    const fromFile = { ...direct, limits: [SAVED_FILE_NOTICE, ...direct.limits] };
    assert.deepEqual(JSON.parse(await runCompare([...saved, '--json'])), fromFile);
    assert.deepEqual(JSON.parse(await runCompare(['--before', saved[0], '--after', paths[1], '--json'])), fromFile);
    assert.deepEqual(JSON.parse(await runCompare([await save(JSON.stringify({ format: 'tickdoctor-history', version: 1, savedAt: '', result: results[0] })), paths[1], '--json'])), fromFile);

    const schema = JSON.parse(await readFile(new URL('../docs/result.schema.json', import.meta.url), 'utf8')) as { $defs: object };
    const validate = new Ajv2020({ allowUnionTypes: true }).compile({ $defs: schema.$defs, $ref: '#/$defs/Comparison' });
    for (const comparison of [direct, await compared([{ day: 0 }], [{ day: 0 }])]) {
        assert.ok(validate(comparison), JSON.stringify(validate.errors));
    }
});

test('a saved result is as untrusted as a report', async () => {
    const good = await recorded({ day: 0 });
    const path = await fileOf({ day: 1 });
    const { verdict, ...withoutVerdict } = good.findings!;
    assert.ok(verdict);
    for (const [content, reason] of [
        ['{"password": "hunter2"', /it is not valid JSON/],
        ['{"password": "hunter2"}', /TickDoctor did not write it/],
        [JSON.stringify({ ...good, version: 2, comment: 'hunter2' }), /another version/],
        [JSON.stringify({ ...good, report: 'hunter2' }), /missing or damaged/],
        [JSON.stringify({ ...good, findings: withoutVerdict }), /missing or damaged/],
        [`${'{"hunter2":'.repeat(200_000)}`, /JSON/],
        [JSON.stringify({ ...good, findings: { ...good.findings, others: Array(30).fill(good.findings!.main) } }), /more problems/],
    ] as const) {
        await assert.rejects(runCompare([await save(content), path]), (error: Error) => reason.test(error.message) && /report 1 from before/.test(error.message) && !error.message.includes('hunter2'));
    }

    const hostile = structuredClone(good);
    const [problem] = hostile.findings!.main!.problems;
    assert.ok(problem);
    problem.title = '\u001b]0;owned\u0007Shop\u001b[2J\u202e' as typeof problem.title;
    problem.id = 'tick/plugin:\u001b[31mEvil' as typeof problem.id;
    const text = await runCompare([await save(JSON.stringify({ ...hostile, extra: 'planted' })), path]);
    assert.doesNotMatch(text.replace(/\u001b\[\d+m/g, ''), /[\u0000-\u0009\u000b-\u001f\u202e]|owned|planted/);
});

test('results judged by different states of TickDoctor are not compared', async () => {
    const [before, after] = await all([{ day: 0 }, { day: 1, shop: 0.5 }]) as [ReportResult, ReportResult];
    assert.deepEqual(compareResults([before], [after]).refused, []);
    assert.equal(compareResults([before], [after], ['One side is a saved file.']).limits[0], 'One side is a saved file.');
    for (const analysis of ['another', null]) {
        const { refused, problems } = compareResults([{ ...before, analysis }], [after]);
        assert.match(refused.join(), /not all judged by the same state[^]*original reports/);
        assert.deepEqual(problems, []);
    }
    assert.equal(compareResults([{ ...before, analysis: null }], [{ ...after, analysis: null }]).refused.length, 1, 'two unknown states are not the same one');
});

test('the command explains itself', async () => {
    assert.match(await runCompare(['--help']), /compare <before> <after>/);
    for (const args of [[], ['one'], ['one', 'two', 'three'], ['--before', 'one'], ['--before', 'one', '--after', 'two', 'three']]) {
        await assert.rejects(runCompare(args), /needs reports from before and from after/);
    }
    const { stdout } = await promisify(execFile)(process.execPath, [CLI, 'compare', await fileOf({ day: 0 }), await fileOf({ day: 1, shop: 0.5 })]);
    assert.match(stdout, /Proven[^]*is fixed[^]*A normal tick took 20\.0 ms before and 20\.0 ms after[^]*Cannot be told[^]*Record next[^]*What was set up differently[^]*Limits/);
});

const plain = (comparison: Comparison): string => renderComparison(comparison).replace(/\s+/g, ' ');

test('reports that may be of two servers say so first', async () => {
    assert.match(plain(await compared([{ day: 0 }], [{ day: 1, platform: 'Purpur' }])), /These may be different servers.*server software.*not what a change did.*(Proven|Result)/);
    assert.doesNotMatch(plain(await compared([{ day: 0 }], [{ day: 1 }])), /different servers/);
});

test('a tick rate stands beside its target when that changed', async () => {
    const [before, after] = await all([{ day: 0 }, { day: 1, tps: 10 }]) as [ReportResult, ReportResult];
    after.findings!.verdict.numbers.targetTps = 10;
    assert.match(plain(compareResults([before], [after])), /TPS in the last minute: 20\.0 of 20 before, 10\.0 of 10 after/);
});

test('a method that a fork keeps in another package is still the same one', async () => {
    const sweep = (holder: string): Stack => [[...TICK, `${holder}#sweepEverything`], 10 * TICKS];
    const named = ({ problems }: Comparison): ProblemChange[] => problems.filter(({ id }) => id.includes('sweepEverything'));
    const moved = named(await compared([{ day: 0, more: [sweep('net.minecraft.one.Odd')] }], [{ day: 1, platform: 'Purpur', more: [sweep('net.minecraft.two.Odd')] }]));
    assert.equal(moved.length, 1);
    assert.ok(moved[0]!.percent.before !== null && moved[0]!.percent.after !== null);
    // two of the same name on one side leave it open which is meant
    const unclear = named(await compared([{ day: 0, more: [sweep('net.minecraft.one.Odd')] }], [{ day: 1, platform: 'Purpur', more: [sweep('net.minecraft.two.Odd'), sweep('net.minecraft.three.Odd')] }]));
    assert.equal(unclear.length, 3);
});

test('the tick times of a long recording are those of its end', async () => {
    const limit = /The tick times here are those of the last 5 minutes/;
    const reports = await all([{ day: 0 }, { day: 1 }]) as [ReportResult, ReportResult];
    assert.doesNotMatch(compareResults([reports[0]], [reports[1]]).limits.join(' '), limit);
    reports[1].report.durationMs = 60 * 60_000;
    assert.match(compareResults([reports[0]], [reports[1]]).limits.join(' '), limit);
});
