/**
 * Costs that hide between rows, freezes no code explains, and how often lag
 * comes back, on made-up profiles whose answers were worked out by hand.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { findProblems, renderProblems, type FindingsResult } from '../src/core/findings/index.ts';
import type { Model } from '../src/core/format/types.ts';
import { describeEnvironment } from '../src/core/runtime/environment.ts';
import { ENTITIES, IDLE, madeUp, PARK, SHOP, TICK, ZOMBIE, type MadeUp, type Stack } from './support/madeup.ts';

const PLAYER = [...ENTITIES, 'net.minecraft.server.level.ServerPlayer#tick'];
const PLAYER_BODY = [...TICK, 'net.minecraft.server.network.ServerGamePacketListenerImpl#tick', 'net.minecraft.server.level.ServerPlayer#doTick'];
const MENU = [...PLAYER, 'net.minecraft.world.inventory.AbstractContainerMenu#broadcastChanges', 'net.minecraft.world.inventory.AbstractContainerMenu#triggerSlotListeners'];
const EQUIPMENT = [...PLAYER_BODY, 'net.minecraft.world.entity.LivingEntity#detectEquipmentUpdates', 'net.minecraft.world.entity.LivingEntity#equipmentHasChanged'];
const COMPARE = ['net.minecraft.world.item.ItemStack#matches', 'net.minecraft.core.component.PatchedDataComponentMap#equals', 'java.util.AbstractMap#equals'];
const CHUNK_WAIT = [...SHOP, 'org.bukkit.craftbukkit.CraftWorld#getChunkAt', 'net.minecraft.server.level.ServerChunkCache#syncLoad', ...PARK];
const GIGABYTE = 1024 ** 3;

/** The findings without any rules, after `change` turned the model into the case at hand. */
function findingsOf(options: MadeUp, change: (model: Model) => void = () => {}): Promise<FindingsResult> {
    const model = madeUp(options);
    change(model);
    return findProblems({
        model,
        environment: describeEnvironment(model.metadata, { hasNativeSymbols: true, engine: options.engine ?? 'ASYNC' }),
        classifier: buildClassifier({ codebases: [] }, model.classSources),
        rules: [],
    });
}

const titles = (result: FindingsResult): string[] => result.main!.problems.map((problem) => problem.title);
const share = (result: FindingsResult, title: string): number => Math.round(result.main!.problems.find((problem) => problem.title === title)?.cost.percent ?? 0);

/** Sets the longest tick of each minute. */
const peaks = (values: number[]) => (model: Model): void => values.forEach((ms, minute) => {
    model.windowStats[String(model.windows[minute])]!.mspt_max = ms;
});

/** Gives the machine an operating system and memory, in GB. */
function machine(model: Model, name: string, [used, total]: [number, number], [swapUsed, swapTotal]: [number, number]): void {
    Object.assign(model.metadata.system_statistics!, {
        os: { name, version: '1', arch: 'amd64' },
        memory: { physical: { used: used * GIGABYTE, total: total * GIGABYTE }, swap: { used: swapUsed * GIGABYTE, total: swapTotal * GIGABYTE } },
    });
}

test('comparing items is one cost, whoever asks for it, and players are not mobs', async () => {
    const result = await findingsOf({
        stacks: [
            [[...MENU, ...COMPARE], 1000], [[...EQUIPMENT, ...COMPARE], 500],
            [MENU, 700], [EQUIPMENT, 300], [ZOMBIE, 7500],
        ],
    });
    assert.deepEqual(titles(result), ['Entities: Zombie', 'Comparing items to see whether they changed', 'Updating the players themselves']);
    assert.equal(share(result, 'Comparing items to see whether they changed'), 15);
    assert.equal(share(result, 'Updating the players themselves'), 10);
    const [, items, players] = result.main!.problems;
    assert.deepEqual(items!.evidence.callers.map(({ name }) => name), ['AbstractContainerMenu#triggerSlotListeners', 'LivingEntity#equipmentHasChanged']);
    assert.match(items!.advice[0]!.text, /menus.*convert items.*timers/);
    assert.match(items!.advice[1]!.text, /To find out which/);
    assert.deepEqual(players!.evidence.inside.map(({ name, percentOfProblem }) => [name, Math.round(percentOfProblem)]),
        [['keeping the inventory up to date', 70], ['checking equipment for changes', 30]]);
    assert.doesNotMatch(JSON.stringify(players), /activation range|farms/i);
});

test('advancements set off by the inventory are told apart from the players', async () => {
    const result = await findingsOf({
        stacks: [[[...MENU, 'net.minecraft.advancements.critereon.InventoryChangeTrigger#trigger'], 1000], [MENU, 1000], [ZOMBIE, 8000]],
    });
    assert.equal(share(result, 'Checking advancements'), 10);
    assert.equal(share(result, 'Updating the players themselves'), 10);
});

test('unnamed work of several rows gets one, but looking things up does not', async () => {
    // no single method beneath it is expensive by itself
    const parts = ['BitSet#fill', 'IndexMerger#merge', 'ShapeCache#store', 'CubeRange#split'].map((name) => `net.minecraft.world.phys.shapes.${name}`);
    const from = (method: string): Stack[] => [
        ...['net.minecraft.server.level.ServerLevel#tickThunder', 'net.minecraft.world.level.NaturalSpawner#spawnForChunk']
            .flatMap((caller) => parts.map((part): Stack => [[...TICK, caller, method, part], 250])),
        [ZOMBIE, 8000],
    ];
    const shared = await findingsOf({ stacks: from('net.minecraft.world.phys.shapes.Shapes#joinShapes') });
    const row = shared.main!.problems.find((problem) => problem.kind === 'shared-method');
    assert.match(row!.title, /^Shapes#joinShapes, asked for by several parts/);
    assert.equal(Math.round(row!.cost.percent), 20);
    assert.equal(row!.evidence.callers.length, 2);

    for (const vague of ['net.minecraft.world.level.Level#getBlockState', 'org.bukkit.plugin.SimplePluginManager#callEvent']) {
        const result = await findingsOf({ stacks: from(vague) });
        assert.ok(!result.main!.problems.some((problem) => problem.kind === 'shared-method'), vague);
    }
});

test('a freeze without samples is the process standing still, not code', async () => {
    const minutes = 10;
    const freeze = [50, 50, 50, 50, 50, 50, 50, 50, 50, 4000];
    const working = freeze.map(() => 6000);
    const idle = freeze.map((_ms, minute) => (minute === 9 ? 49_500 : 54_000));
    const options = { minutes, maxMs: 4000, stacks: [[ZOMBIE, working], [IDLE, idle]] as Stack[] };
    const result = await findingsOf(options, (model) => {
        peaks(freeze)(model);
        machine(model, 'Debian GNU/Linux 13', [3.7, 4], [2, 4]);
    });
    assert.deepEqual(result.machine.map(({ id, likelyCause }) => [id, likelyCause]), [['process-stopped', true], ['memory-short', true]]);
    assert.match(result.machine[0]!.detail, /no samples for 4\.5 of the 60\.0 seconds/);
    assert.match(result.machine[0]!.detail, /no memory cleaning by Java/);

    // the same tick with samples all the way through is something the code did
    const worked = await findingsOf({ ...options, stacks: [[ZOMBIE, working], [IDLE, freeze.map(() => 54_000)]] }, peaks(freeze));
    assert.equal(worked.machine.length, 0);
    // a sampler that loses as much every minute says nothing about one of them
    const lossy = await findingsOf({ ...options, stacks: [[ZOMBIE, working], [IDLE, freeze.map(() => 49_500)]] }, peaks(freeze));
    assert.equal(lossy.machine.length, 0);

    const collected = await findingsOf({ ...options, gc: { 'G1 Young Generation': { total: 40, avg_time: 2500, avg_frequency: 90_000 } } }, peaks(freeze));
    assert.match(collected.machine.find(({ id }) => id === 'process-stopped')!.detail, /up to 2500 ms on average, so it can be part of this/);
});

test('memory is short only when it is nearly full and was moved to disk', async () => {
    const shortOf = async (name: string, physical: [number, number], swap: [number, number]): Promise<boolean> =>
        (await findingsOf({ stacks: [[ZOMBIE, 10_000]] }, (model) => machine(model, name, physical, swap))).machine.some(({ id }) => id === 'memory-short');
    assert.equal(await shortOf('Debian GNU/Linux 13', [3.7, 4], [2, 4]), true);
    assert.equal(await shortOf('Debian GNU/Linux 13', [3.7, 4], [0, 4]), false, 'full, but nothing had to leave');
    assert.equal(await shortOf('Debian GNU/Linux 13', [70, 128], [8, 8]), false, 'old pages on disk with plenty free');
    assert.equal(await shortOf('Windows 11', [30, 32], [34, 40]), false, 'Windows counts the memory itself as swap');
    assert.equal(await shortOf('Mac OS X', [31, 32], [6, 8]), false, 'macOS always looks full');
});

test('one freeze is told apart from spikes that keep coming', async () => {
    const minutes = 20;
    const stacks: Stack[] = [[ZOMBIE, 100_000]];
    const single = Array.from({ length: minutes }, (_, minute) => (minute === 5 || minute === 6 ? 3000 : 40 + minute));
    const once = await findingsOf({ minutes, maxMs: 3000, stacks }, peaks(single));
    assert.equal(once.verdict.pattern!.kind, 'once', 'the same figure in two minutes in a row is one tick');
    assert.match(once.verdict.headline, /^One freeze of 3000 ms in 20 minutes/);
    assert.match(renderProblems(once), /^\[ONE FREEZE\]/);
    assert.match(once.main!.title, /not during the freeze/);

    const steady = Array.from({ length: minutes }, (_, minute) => (minute === 3 ? 60 : 190 + minute));
    const repeating = await findingsOf({ minutes, maxMs: 260, stacks }, peaks(steady));
    assert.equal(repeating.verdict.pattern!.kind, 'repeating');
    assert.match(repeating.verdict.headline, /in 19 of 20 minutes/);
    assert.equal(repeating.suspect, null, 'no wait is listed');

    const healthy = await findingsOf({ minutes, stacks }, peaks(single.map(() => 60)));
    assert.equal(healthy.verdict.level, 'healthy');
    assert.equal(healthy.verdict.pattern, null);
});

test('a small wait that fits the slow minutes is a suspect, not proven', async () => {
    const minutes = 10;
    const slow = Array.from({ length: minutes }, (_, minute) => 200 + minute);
    const suspectOf = async (waits: number[]): Promise<FindingsResult> => findingsOf({
        minutes, maxMs: 260,
        stacks: [[ZOMBIE, 50_000], [CHUNK_WAIT, waits], [IDLE, 500_000]],
    }, peaks(slow));
    const result = await suspectOf(slow.map(() => 250));
    const wait = result.main!.problems.find(({ kind }) => kind === 'chunk')!;
    assert.equal(result.suspect!.problem, wait.id);
    assert.match(result.suspect!.text, /In 10 of the 10 minutes.*does not show whether they came at once.*a suspect, not a proven cause/);
    assert.match(renderProblems(result), /Look at this first/);
    // the same amount in one minute cannot explain the other nine
    assert.equal((await suspectOf(slow.map((_ms, minute) => (minute === 0 ? 2500 : 0)))).suspect, null);
    // 5 seconds a minute beside ticks of 200 ms is a little in very many ticks
    assert.equal((await suspectOf(slow.map(() => 5000))).suspect, null);
});

test('what a server fork added is one row, named as its feature', async () => {
    const guard = 'org.examplefork.guard.EntityGuard';
    const stacks: Stack[] = [
        [[...TICK, `${guard}#checkAll`, `${guard}#isValid`], 4000], [[...TICK, `${guard}#cleanUp`], 1000], [ZOMBIE, 5000],
    ];
    const fork = await findingsOf({ stacks, platform: 'ExampleFork' });
    const row = fork.main!.problems[0]!;
    assert.equal(row.title, 'EntityGuard, a feature of ExampleFork');
    assert.equal(Math.round(row.cost.percent), 50);
    assert.deepEqual(row.evidence.inside.map(({ name }) => name), ['EntityGuard#isValid', 'EntityGuard#cleanUp']);
    assert.match(row.advice[0]!.text, /setting.*ExampleFork.*ask its developers.*theirs to answer/);

    const paper = await findingsOf({ stacks });
    assert.ok(!titles(paper).some((title) => /a feature of/.test(title)), 'Paper has no such class, so nothing is known about it');
});

test('two collectors with long stops are one entry with both sets of figures', async () => {
    const result = await findingsOf({
        stacks: [[ZOMBIE, 10_000]],
        gc: {
            'G1 Young Generation': { total: 165, avg_time: 82, avg_frequency: 3000 },
            'G1 Concurrent GC': { total: 20, avg_time: 505, avg_frequency: 22_000 },
        },
    });
    assert.equal(result.machine.length, 1);
    assert.match(result.machine[0]!.title, /82 ms.*505 ms/);
    assert.match(result.machine[0]!.detail, /165 times.*82 ms on average.*20 times.*505 ms on average/);
});

test('in a recording of slow ticks the cost is per recorded slow tick', async () => {
    const result = await findingsOf({ stacks: [[ZOMBIE, 10_000]], ticksOver: { ms: 100, included: 40 } });
    assert.equal(result.main!.slowTicksOverMs, 100);
    assert.match(renderProblems(result), /\(250 ms per recorded slow tick\)/);
    assert.match(renderProblems(await findingsOf({ stacks: [[ZOMBIE, 10_000]] })), /ms per tick\)/);
});

test('what players do between ticks is player actions, and a block says to look for the block', async () => {
    const between = ['net.minecraft.server.MinecraftServer#runServer', 'net.minecraft.server.MinecraftServer#recordTaskExecutionTimeWhileWaiting', 'net.minecraft.server.MinecraftServer#pollTask'];
    const packet = (name: string): string[] => [...between, 'net.minecraft.network.PacketProcessor#executeSinglePacket', `net.minecraft.network.protocol.game.${name}#handle`];
    const result = await findingsOf({
        stacks: [
            [packet('ServerboundMovePlayerPacket'), 3000],
            [[...TICK, 'net.minecraft.server.level.ServerLevel#runBlockEvents', 'net.minecraft.world.level.block.piston.PistonBaseBlock#triggerEvent'], 3000],
            [ZOMBIE, 4000],
        ],
    });
    const shown = JSON.stringify(result.main);
    assert.doesNotMatch(shown, /recordTaskExecutionTimeWhileWaiting/);
    const piston = result.main!.problems.find(({ title }) => title.startsWith('PistonBaseBlock'))!;
    assert.match(piston.advice[0]!.text, /where many of these blocks are active/);
});
