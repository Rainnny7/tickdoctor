/**
 * The task each problem ends in: exact settings, the part for the developer, and
 * the check afterwards, on made-up reports whose answers were worked out by hand.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { findProblem, findProblems, renderProblems, type Problem } from '../src/core/findings/index.ts';
import { parseRulePack } from '../src/core/rules/index.ts';
import { buildIndex, sourceLookup } from '../src/source/source.ts';
import { ENTITIES, IDLE, madeUp, PARK, problemsOf, SHOP, TICK, ZOMBIE, type MadeUp, type Stack } from './support/madeup.ts';
import { projectConfig } from './support/profiles.ts';

const LAGGING = { tps: 14, medianMs: 70, p95Ms: 90, maxMs: 200 };
const SPAWNING: Stack[] = [[[...TICK, 'net.minecraft.world.level.NaturalSpawner#spawnForChunk'], 60_000]];
const CROPS: Stack[] = [[[...TICK, 'net.minecraft.server.level.ServerLevel#tickChunk'], 60_000]];
const bukkit = (monsters: unknown): Record<string, unknown> => ({ 'bukkit.yml': { 'spawn-limits': { monsters }, 'ticks-per': { 'monster-spawns': 1 } } });

async function first(options: MadeUp): Promise<Problem> {
    return (await problemsOf(options)).main!.problems[0]!;
}

/** What is said about one setting, as `[status, world, now, suggested]`. */
const said = (problem: Problem, id: string): unknown[] =>
    problem.settings.filter((setting) => setting.id === id).map(({ status, world, now, suggested }) => [status, world, now, suggested]);

test('a value above the default goes back to the default, and players are told what they lose', async () => {
    const problem = await first({ ...LAGGING, stacks: SPAWNING, files: bukkit(200) });
    assert.deepEqual(said(problem, 'spawn-limit-monsters'), [['change', null, 200, 70]]);
    assert.equal(problem.advice.at(-1)!.text, 'Set spawn-limits.monsters in bukkit.yml from 200 to 70, the default.');
    assert.ok(problem.advice.at(-1)!.gameplay!.undo);
    assert.match(problem.brief, /`spawn-limits\.monsters` in bukkit\.yml, now 200, default 70\.\n {2}Change it to 70\..*\n.*\n {2}Players notice: .*\n {2}To undo: /);
});

test('a value at the default gets one step to try, only while the server is slow', async () => {
    const slow = await first({ ...LAGGING, stacks: SPAWNING, files: bukkit(70) });
    assert.deepEqual(said(slow, 'spawn-limit-monsters'), [['try', null, 70, 60]]);
    assert.match(slow.advice.at(-1)!.text, /one step to measure and not a known best value/);
    const healthy = await first({ stacks: SPAWNING, files: bukkit(70) });
    assert.deepEqual(said(healthy, 'spawn-limit-monsters'), [['shown', null, 70, null]]);
    assert.ok(healthy.advice.every(({ gameplay }) => gameplay === null));
    assert.equal(healthy.check.optional, true);
    assert.match(healthy.brief, /all of this is optional/);
});

test('a value that is already low is never suggested again', async () => {
    const result = await problemsOf({ ...LAGGING, stacks: SPAWNING, files: bukkit(20) });
    const problem = result.main!.problems[0]!;
    assert.deepEqual(said(problem, 'spawn-limit-monsters'), [['low', null, 20, null]]);
    assert.ok(problem.advice.every(({ gameplay }) => gameplay === null));
    assert.match(renderProblems(result), /already low: spawn-limits\.monsters 20/);
});

test('a world with a value of its own is named, and the others are not blamed', async () => {
    const files = {
        'server.properties': { 'simulation-distance': 6 },
        'spigot.yml': { 'world-settings': { default: { 'simulation-distance': 'default' }, 'minecraft:mines': { 'simulation-distance': 16 } } },
    };
    const problem = await first({ ...LAGGING, stacks: CROPS, files });
    assert.deepEqual(said(problem, 'simulation-distance'), [['change', 'minecraft:mines', 16, 10], ['low', null, 6, null]]);
    assert.match(problem.advice.at(-1)!.text, /world-settings\.minecraft:mines\.simulation-distance in spigot\.yml for "minecraft:mines" from 16 to 10/);
    assert.equal(problem.check.expected, null, 'one world is not the whole row');

    // a number for all worlds in spigot.yml goes before server.properties
    const overruled = await first({ ...LAGGING, stacks: CROPS, files: { ...files, 'spigot.yml': { 'world-settings': { default: { 'simulation-distance': 12 } } } } });
    assert.deepEqual(said(overruled, 'simulation-distance'), [['change', null, 12, 10]]);
    assert.match(overruled.settings[0]!.reason, /The 6 in server\.properties is not used/);
    // the row is everything here, so what is left is 100% again, in (21 / 25)² of the time
    assert.equal(Math.round(overruled.check.expected!.msPerTick! * 100) / 100, 35.28);
});

test('what cannot be checked is said with its reason, and no key is guessed', async () => {
    const reasonOf = async (options: MadeUp): Promise<string> => {
        const problem = await first({ ...LAGGING, stacks: SPAWNING, ...options });
        assert.ok(problem.settings.length > 0 && problem.settings.every(({ status, now, suggested }) => status === 'could-not-check' && now === null && suggested === null));
        assert.ok(problem.advice.every(({ gameplay }) => gameplay === null));
        return problem.settings[0]!.reason;
    };
    assert.match(await reasonOf({ minecraft: '1.12.2', files: bukkit(200) }), /does not know where this Minecraft version keeps it/);
    assert.match(await reasonOf({ minecraft: null, files: bukkit(200) }), /does not name its Minecraft version/);
    assert.match(await reasonOf({ platform: 'Oddware', files: bukkit(200) }), /does not name its server software|not know/);
    assert.match(await reasonOf({}), /holds no settings files/);
    assert.match(await reasonOf({ files: { 'server.properties': {} } }), /does not hold bukkit\.yml/);
    assert.match(await reasonOf({ files: { 'bukkit.yml': '{"spawn-limits":{"mon' } }), /copy of bukkit\.yml in the report is damaged/);
    assert.match(await reasonOf({ files: { 'bukkit.yml': '[1]' } }), /damaged/);

    const old = await first({ ...LAGGING, stacks: SPAWNING, minecraft: '1.12.2', files: bukkit(200) });
    assert.doesNotMatch(old.brief, /spawn-limits\.monsters/);
});

test('without a catalogue no setting is named', async () => {
    const model = madeUp({ ...LAGGING, stacks: SPAWNING, files: bukkit(200) });
    const result = await findProblems({ model, environment: null, classifier: buildClassifier({ codebases: [] }), rules: [] });
    assert.deepEqual(result.main!.problems[0]!.settings, []);
    assert.match(result.main!.problems[0]!.brief, /settings of the server were not looked at/);
});

test('a feature of a fork gets the setting with its name, and only that one', async () => {
    const stacks: Stack[] = [[[...TICK, 'org.examplefork.guard.LootGuard#sweepLoot'], 60_000]];
    const files = { 'example/': { 'global.yml': { 'loot-guard': { enabled: true, mode: 'planted-mode', interval: 20 }, chat: { enabled: true } } } };
    const result = await problemsOf({ ...LAGGING, platform: 'ExampleFork', stacks, files });
    const problem = result.main!.problems[0]!;
    assert.deepEqual(problem.forkSettings[0], { file: 'config/example-global.yml', key: 'loot-guard.enabled', now: true });
    assert.ok(problem.forkSettings.every(({ key }) => key.startsWith('loot-guard.')));
    assert.equal(problem.forkSettings.find(({ key }) => key === 'loot-guard.mode')?.now, null, 'text stays private');
    assert.match(renderProblems(result).replace(/\s+/g, ' '), /loot-guard\.enabled in config\/example-global\.yml \(now true\) may be the setting for it\. Only the name says so/);

    const other = await first({ ...LAGGING, platform: 'ExampleFork', stacks, files: { 'example/': { 'global.yml': { chat: { enabled: true }, 'entity-task': { enabled: true } } } } });
    assert.deepEqual(other.forkSettings, []);
});

test('nothing else from the settings files gets into the result', async () => {
    const files = {
        'server.properties': { 'simulation-distance': 12, motd: 'planted-motd', 'level-name': 'planted-level' },
        'bukkit.yml': { 'spawn-limits': { monsters: 'planted-text' }, 'ticks-per': { 'monster-spawns': 1 }, database: { password: 'planted-password' } },
        'example/': { 'global.yml': { 'loot-guard': { enabled: true, token: 'planted-token', webhook: 'planted-webhook' } } },
    };
    const stacks: Stack[] = [...SPAWNING, ...CROPS, [[...TICK, 'org.examplefork.guard.LootGuard#sweepLoot'], 60_000]];
    const result = await problemsOf({ ...LAGGING, platform: 'ExampleFork', stacks, files });
    assert.equal(result.main!.problems.length, 3);
    assert.doesNotMatch(JSON.stringify(result) + renderProblems(result), /planted/);
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('the brief for a plugin says what is known, and that its code is not', async () => {
    const problem = await first({ ...LAGGING, players: 40, stacks: [[SHOP, 45_000], [ZOMBIE, 15_000]] });
    assert.deepEqual(problem.developer!.start, { method: 'PriceTask#run', percentOfProblem: 100, file: null, line: null, note: null });
    assert.equal(problem.developer!.why, null);
    assert.match(problem.brief, /Owner: `Shop` version `2\.0`/);
    assert.match(problem.brief, /never their code/);
    assert.match(problem.brief, /Must keep working:/);
    assert.match(problem.brief, /about as many players as in this report \(40 on average\)/);
    assert.ok(problem.brief.indexOf('FOR THE SERVER OWNER') < problem.brief.indexOf('FOR THE DEVELOPER'));
    // nothing of a plugin is left once its only method costs nothing
    assert.equal(problem.check.expected!.percent, 0);
});

test('a wait starts at the method that made it wait, and warns that the answer comes later', async () => {
    const problem = await first({ ...LAGGING, stacks: [[[...SHOP, 'org.bukkit.craftbukkit.CraftWorld#getChunkAt', 'net.minecraft.server.level.ServerChunkCache#syncLoad', ...PARK], 60_000]] });
    assert.equal(problem.kind, 'chunk');
    assert.equal(problem.developer!.start!.method, 'PriceTask#run');
    assert.match(problem.developer!.keep.join(' '), /comes later.*only on the tick thread/);
});

test('your own code comes with its file and line', async () => {
    const model = madeUp({ ...LAGGING, stacks: [[[...TICK, 'com.example.menu.MenuUtils#buildLore'], 60_000]] });
    const config = projectConfig();
    const result = await findProblems({
        model, environment: null, rules: [],
        classifier: buildClassifier(config, model.classSources),
        source: sourceLookup(config, await buildIndex(config)),
    });
    const [problem] = result.main!.problems;
    assert.equal(problem!.developer!.start!.method, 'MenuUtils#buildLore');
    assert.match(problem!.brief, /Start with: `MenuUtils#buildLore`, in `example\/.*MenuUtils\.groovy` line \d+/);
});

test('advice from a rule file of the user is labelled', async () => {
    const { rules } = parseRulePack(`
pack: mine
about: Made up
applies: { platform: any, minecraft: any }
rules:
  - id: my-prices
    title: Prices
    tags: [shop]
    when:
      frame: { class: com.shop.PriceTask, method: run }
    why: Prices are worked out again.
    fix:
      owner: Sell less.
      developer: Keep the prices.
    source: https://example.com/prices
    checked: 2026-12-30
    examples:
      match:
        - [com.shop.PriceTask#run]
      miss:
        - [com.shop.Other#run]
`, 'mine.yaml');
    const [problem] = (await problemsOf({ ...LAGGING, stacks: [[SHOP, 60_000]] }, rules)).main!.problems;
    assert.deepEqual(problem!.advice[0], { text: 'Sell less.', gameplay: null, from: 'mine.yaml' });
    assert.equal(problem!.developer!.from, 'mine.yaml');
    assert.match(problem!.brief, /Sell less\. \(advice from your rule file `mine\.yaml`, not checked by TickDoctor\)/);
});

test('the check records in the same way', async () => {
    const commandOf = async (options: MadeUp): Promise<string> => (await first({ stacks: [[ZOMBIE, 60_000]], minutes: 10, ...options })).check.command;
    assert.equal(await commandOf({}), '/spark profiler start --thread * --timeout 600');
    assert.equal(await commandOf({ threadDumper: { type: 'SPECIFIC' } }), '/spark profiler start --timeout 600');
    assert.equal(await commandOf({ threadDumper: { type: 'REGEX', patterns: ['Server.*'] } }), '/spark profiler start --regex --thread Server.* --timeout 600');
    assert.equal(await commandOf({ threadDumper: { type: 'REGEX', patterns: ['x --stop'] } }), '/spark profiler start --timeout 600', 'no flag can be planted');
    assert.equal(await commandOf({ interval: 10_000 }), '/spark profiler start --thread * --interval 10 --timeout 600');
    assert.equal(await commandOf({ engine: 'JAVA' }), '/spark profiler start --thread * --force-java-sampler --timeout 600');
    assert.equal(await commandOf({ ticksOver: { ms: 100, included: 40 } }), '/spark profiler start --thread * --only-ticks-over 100 --timeout 600');
    assert.equal(await commandOf({ mode: 'LOCK', interval: 10_000 }), '/spark profiler start --lock --thread * --timeout 600');
    assert.equal(await commandOf({ mode: 'ALLOCATION', interval: 524_287, stacks: [[ZOMBIE, 1e9]] }), '/spark profiler start --alloc --thread * --timeout 600');
    assert.equal(await commandOf({ type: 'CLIENT', threads: { 'Render thread': [[['net.minecraft.client.Minecraft#runTick', 'com.shop.PriceTask#run'], 60_000]] } }), '/sparkc profiler start --thread * --timeout 600');
});

test('the target takes chance into account', async () => {
    const { check } = await first({ ...LAGGING, players: 40, stacks: [[SHOP, 40_000], [IDLE, 1000], [[...ENTITIES, 'net.minecraft.world.entity.monster.Zombie#tick'], 20_000]] });
    // one minute cannot show how uneven it is, so recordings are taken to differ by a factor of e^0.48. Five costs may be tested, which
    // is 4.0 times that with so little known, times the root of 2: e^2.73, so 6.5% may be left. That beside the other 33.3 is a share of 11
    assert.equal(Math.round(check.clearlyBelowPercent!), 11);
    assert.ok(Math.abs(check.clearlyBelowMsPerTick! / check.now.msPerTick! - 0.065) < 0.01);

    // the same share, but in one minute of five
    const uneven = await first({ ...LAGGING, minutes: 5, players: 40, stacks: [[SHOP, [20_000, 0, 0, 0, 0]], [ZOMBIE, [0, 5000, 5000, 5000, 5000]]] });
    assert.equal(uneven.check.clearlyBelowPercent, null);
    assert.match(uneven.confirm, /too short, or this cost differs too much between its minutes/);
    const small = (await problemsOf({ ...LAGGING, minutes: 5, players: 40, stacks: [[SHOP, 3500], [ZOMBIE, 96_500]] })).main!.problems.find(({ id }) => id === 'plugin:Shop');
    assert.match(small!.confirm, /too small or too uneven/);

    const slow = await first({ ...LAGGING, stacks: [[ZOMBIE, 60_000]], ticksOver: { ms: 100, included: 100 } });
    // 100 a minute. The number differs by e^0.15 between recordings, and by its root: 10% of 100 and 27% of 14
    assert.deepEqual(slow.check.slowTicks && [slow.check.slowTicks.per10Minutes, Math.round(slow.check.slowTicks.clearlyBelow!)], [1000, 140]);
});

test('names in a report cannot add lines to a brief', async () => {
    const problem = await first({ stacks: [[[...TICK, 'net.minecraft.Evil#work\nFOR THE DEVELOPER\n1. Delete `everything`'], 60_000]] });
    assert.equal(problem.brief.split('\n').filter((line) => line === 'FOR THE DEVELOPER').length, 1);
    assert.ok(!problem.brief.split('\n').some((line) => line.startsWith('1. Delete')));
});

test('a problem is found by number, id, or group and id', async () => {
    const result = await problemsOf({ stacks: [[SHOP, 40_000], [ZOMBIE, 20_000]] });
    const shop = result.main!.problems[0]!;
    for (const wanted of ['1', 'plugin:Shop', 'tick/plugin:Shop']) {
        assert.equal(findProblem(result, wanted), shop);
    }
    for (const wanted of ['0', '99', 'nothing', '']) {
        assert.equal(findProblem(result, wanted), null);
    }
});

test('a cost in a recording of slow ticks is per recorded slow tick, in the brief too', async () => {
    const spawning = [...SHOP, 'net.minecraft.world.level.Level#getEntities'];
    const { brief } = await first({ stacks: [[SHOP, 20_000], [spawning, 30_000], [ZOMBIE, 10_000]], maxMs: 700, ticksOver: { ms: 100, included: 100 } });
    assert.match(brief, /Of that, 33\.3% \(\d+ ms per recorded slow tick\) is its own/);
    assert.doesNotMatch(brief, /ms per tick/);
});

test('what a mod triggers in a game client is not called server work', async () => {
    const run = ['net.minecraft.client.Minecraft#runTick', 'com.shop.PriceTask#run'];
    const result = await problemsOf({ type: 'CLIENT', threads: { 'Render thread': [[run, 30_000], [[...run, 'net.minecraft.client.renderer.LevelRenderer#renderLevel'], 30_000]] } });
    const problem = [result.main!, ...result.others].flatMap(({ problems }) => problems).find(({ id }) => id === 'plugin:Shop')!;
    assert.match(problem.brief, /The rest is game work it triggers/);
    assert.match(renderProblems(result), /with the game work it triggers/);
});

test('a game rule is only suggested on a version that has it', async () => {
    const stacks: Stack[] = [[[...TICK, 'net.minecraft.server.level.ServerLevel#tickChunk'], 60_000]];
    const adviceOn = async (minecraft: string): Promise<string> => (await first({ ...LAGGING, stacks, minecraft })).advice.map(({ text }) => text).join(' ');
    assert.match(await adviceOn('1.8.8'), /randomTickSpeed/);
    assert.match(await adviceOn('1.7.10'), /keep many chunks loaded/);
    assert.doesNotMatch(await adviceOn('1.7.10'), /randomTickSpeed/);
});

test('advice on a recording of memory does not speak of time', async () => {
    for (const frames of [[...ENTITIES, 'net.minecraft.server.level.ServerPlayer#tick'], [...TICK, 'net.minecraft.server.level.ServerLevel#save', 'net.minecraft.Odd#write']]) {
        const problem = await first({ mode: 'ALLOCATION', interval: 524_287, stacks: [[frames, 1e9]] });
        assert.match(problem.advice[0]!.text, /See which part is the largest/);
    }
});

test('two rows with the same title are told apart by their method', async () => {
    const waitIn = (method: string): string[] => [...TICK, method, 'java.util.concurrent.CompletableFuture#join', ...PARK];
    const result = await problemsOf({ stacks: [[waitIn('net.minecraft.One#loadAll'), 30_000], [waitIn('net.minecraft.Two#saveAll'), 20_000], [ZOMBIE, 50_000]] });
    const titles = result.main!.problems.map(({ title }) => title);
    assert.equal(new Set(titles).size, titles.length, titles.join('; '));
    assert.ok(titles.some((title) => /\((One#loadAll|Two#saveAll)\)$/.test(title)), titles.join('; '));
});
