/**
 * Game rules beside the cost they bear on, and settings that are worth a look when
 * nothing measured them.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { SettingAdvice } from '../src/core/findings/index.ts';
import type { WorldStatistics } from '../src/core/format/types.ts';
import { stateOf } from '../src/core/health/index.ts';
import { readOverlapGroups, readSettings } from '../src/rules/builtin.ts';
import { madeUp, madeUpWorld, problemsOf, SHOP, TICK, ZOMBIE, type MadeUp } from './support/madeup.ts';

type Rules = NonNullable<WorldStatistics['game_rules']>;

const SLOW: MadeUp = { tps: 14, medianMs: 70, p95Ms: 90 };
const RANDOM_TICKS: MadeUp = { ...SLOW, stacks: [[[...TICK, 'net.minecraft.server.level.ServerLevel#tickChunk'], 60_000]] };
const withRules = (rules: Rules): WorldStatistics => madeUpWorld({}, rules);

async function advised(options: MadeUp, id: string): Promise<SettingAdvice[]> {
    const { main } = await problemsOf(options);
    return main!.problems.flatMap(({ settings }) => settings).filter((setting) => setting.id === id);
}

test('a raised game rule is named beside its cost, for each world and by the name of its version', async () => {
    for (const [minecraft, name] of [['1.21.8', 'randomTickSpeed'], ['26.4', 'random_tick_speed'], ['26.4', 'minecraft:random_tick_speed']] as const) {
        const world = withRules([{ name, default_value: '3', world_values: { world: '3', nether: '3', farms: '30' } }]);
        const [farms, shared, ...rest] = await advised({ ...RANDOM_TICKS, minecraft, world }, 'random-tick-speed');
        assert.deepEqual([shared!.status, shared!.now, shared!.world], ['shown', 3, null], name);
        assert.deepEqual([farms!.status, farms!.now, farms!.world, farms!.suggested, farms!.key], ['change', 30, 'farms', 3, name.replace('minecraft:', '')]);
        assert.deepEqual(rest, []);
    }
});

test('the default is the one the server names, not the one of the plain game', async () => {
    const world = withRules([{ name: 'randomTickSpeed', default_value: '10', world_values: { world: '10' } }]);
    const [setting] = await advised({ ...RANDOM_TICKS, world }, 'random-tick-speed');
    assert.deepEqual([setting!.status, setting!.default], ['shown', 10]);
});

test('a game rule that is not there or not readable could not be checked', async () => {
    const reasons = await Promise.all([
        [], [{ name: 'random_tick_speed', default_value: '3', world_values: { world: '30' } }],
        [{ name: 'randomTickSpeed', default_value: '', world_values: { world: '30' } }],
        [{ name: 'randomTickSpeed', default_value: '3', world_values: { world: 'many' } }],
    ].map(async (rules) => {
        const [setting] = await advised({ ...RANDOM_TICKS, world: withRules(rules) }, 'random-tick-speed');
        return [setting!.status, setting!.reason];
    }));
    assert.deepEqual(reasons, [
        ['could-not-check', 'the report lists no game rules'],
        ['could-not-check', 'the report does not list this game rule'],
        ['could-not-check', 'the report does not say what its default is'],
        ['could-not-check', 'the report lists no value of it that TickDoctor can read'],
    ]);
});

test('no limit on entity cramming is named beside the cost of mobs, and a usual one is not', async () => {
    const cramming = (value: string, chunk: Record<string, number>): Promise<SettingAdvice[]> => advised({
        ...SLOW, stacks: [[ZOMBIE, 60_000]],
        world: madeUpWorld({ world: [[0, 0, chunk]], empty: [[0, 0, { 'minecraft:zombie': 2 }]] }, [{ name: 'maxEntityCramming', default_value: '24', world_values: { world: value, empty: value === '0' ? '5000' : value } }]),
    }, 'max-entity-cramming');
    const crowd = { 'minecraft:zombie': 60 };
    const advice = await cramming('0', crowd);
    assert.deepEqual(advice.filter(({ suggested }) => suggested !== null).map(({ status, suggested, now }) => [status, suggested, now]), [['change', 24, 0]], 'the empty world has no crowd');
    assert.deepEqual(await cramming('24', crowd), []);
    const suggestions = async (chunk: Record<string, number>): Promise<unknown[]> => (await cramming('0', chunk)).filter(({ suggested }) => suggested !== null);
    assert.deepEqual(await suggestions({ 'minecraft:zombie': 20 }), [], 'no chunk holds more mobs than the limit');
    assert.deepEqual(await suggestions({ 'minecraft:zombie': 10, 'minecraft:block_display': 200 }), [], 'displays push nobody');
});

async function worth(options: MadeUp): Promise<SettingAdvice[]> {
    const model = madeUp(options);
    return stateOf(model, await problemsOf(options), { catalogue: readSettings(), files: model.metadata.server_configurations, overlapGroups: readOverlapGroups() }).worthChecking;
}

test('settings far from the default are worth checking only while something is wrong and no problem names them', async () => {
    const world = withRules([{ name: 'randomTickSpeed', default_value: '3', world_values: { world: '30' } }]);
    const files = { 'bukkit.yml': { 'spawn-limits': { monsters: 280, animals: 11 } } };
    const slow = await worth({ ...SLOW, stacks: [[SHOP, 60_000]], world, files });
    // 30 is 10 times 3, and 280 is 4 times 70. 11 animals instead of 10 are a matter of taste
    assert.deepEqual(slow.map(({ id, now, default: usual }) => [id, now, usual]), [['random-tick-speed', 30, 3], ['spawn-limit-monsters', 280, 70]]);
    assert.match(slow[0]!.reason, /up to 10 times the work.*nothing in the report shows that it costs much here/);

    assert.deepEqual(await worth({ stacks: [[SHOP, 60_000]], world, files }), [], 'the server keeps up');
    const named = await worth({ ...RANDOM_TICKS, world, files });
    assert.deepEqual(named.map(({ id }) => id), ['spawn-limit-monsters'], 'the problem names the other one');
});
