/**
 * Where the cost of a plugin really starts, who is suspected, what kind of mob a
 * shared method worked for, and what the rows say about themselves.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { attributeFrames, ownerSelfTime } from '../src/core/tree/blame.ts';
import { findProblems, type FindingsResult, type Problem } from '../src/core/findings/index.ts';
import { ownerName } from '../src/core/classify/attribute.ts';
import { packetsNote } from '../src/core/findings/packets.ts';
import type { Model } from '../src/core/format/types.ts';
import { resolveRules, PACKS } from '../src/rules/builtin.ts';
import { ENTITIES, madeUpReport, madeUpWorld, TICK, type MadeUp, type Stack } from './support/madeup.ts';
import { modelOf } from './support/raw.ts';

const TASKS = [...TICK, 'org.bukkit.craftbukkit.scheduler.CraftScheduler#mainThreadHeartbeat'];
const EVENTS = [...TICK, 'org.bukkit.plugin.SimplePluginManager#callEvent', 'org.bukkit.plugin.RegisteredListener#callEvent'];
const WORK = 'com.acme.shop.Totals#add';

function acme(options: MadeUp): Model {
    const report = madeUpReport(options);
    report.class_sources = Object.fromEntries(
        ['Runner', 'Timers', 'Prices', 'Hooks', 'Totals', 'Stock', 'Signs', 'Carts', 'Offers', 'Coupons', 'Ledger', 'Labels', 'Taxes', 'Menus']
            .map((name) => [`com.acme.shop.${name}`, 'AcmeShop']));
    report.metadata!.sources = { acmeshop: { name: 'AcmeShop', version: options.sources?.['version']?.version ?? '2.0' } };
    return modelOf(report);
}

const findingsOf = (options: MadeUp): Promise<FindingsResult> => {
    const model = acme(options);
    return findProblems({ model, environment: null, classifier: buildClassifier({ codebases: [] }, model.classSources), rules: resolveRules(PACKS) });
};
const plugin = ({ main }: FindingsResult): Problem => main!.problems.find(({ kind }) => kind === 'plugin')!;

test('the cost of a plugin is told by what starts it, looking through its own helpers', async () => {
    // one helper passes on to ten methods, and all of them end in the same small method
    const jobs = ['Prices', 'Hooks', 'Stock', 'Signs', 'Carts', 'Offers', 'Coupons', 'Ledger', 'Labels', 'Taxes'];
    const stacks: Stack[] = [
        ...jobs.map((name, i): Stack => [[...TASKS, 'com.acme.shop.Runner#guard', `com.acme.shop.${name}#update`, WORK], i === 0 ? 15_000 : 3000]),
        [[...EVENTS, 'com.acme.shop.Menus#onClick', WORK], 18_000],
    ];
    const { starts, evidence, developer } = plugin(await findingsOf({ stacks, medianMs: 50 }));
    assert.deepEqual(starts!.kinds.map(({ kind, percentOfProblem }) => [kind, Math.round(percentOfProblem)]), [['task', 70], ['event', 30]]);
    assert.deepEqual(starts!.entries.slice(0, 2).map(({ name, kind, percentOfProblem }) => [name, kind, Math.round(percentOfProblem)]), [['Menus#onClick', 'event', 30], ['Prices#update', 'task', 25]]);
    assert.equal(starts!.entries.length, 8);
    assert.equal(starts!.more, 3);
    assert.ok(!starts!.entries.some(({ name }) => name === 'Runner#guard'), 'the helper says nothing');
    assert.equal(starts!.entries[0]!.msPerTick, 18_000 / 1200);
    assert.equal(developer?.start?.method ?? evidence.sites[0]!.name, evidence.sites[0]!.name);
});

test('a helper that runs the work of others is looked through even when it has one target', async () => {
    const stacks: Stack[] = [[[...TASKS, 'com.acme.shop.Runner#instrument', 'com.acme.shop.Runner#guard', 'com.acme.shop.Stock#count$lambda$1$0', WORK], 30_000]];
    const { starts, developer } = plugin(await findingsOf({ stacks, medianMs: 50 }));
    assert.deepEqual(starts!.entries.map(({ name }) => name), ['Stock#count']);
    assert.doesNotMatch(developer?.start?.method ?? '', /Runner/);
    // one that works itself is where the cost is
    const own = plugin(await findingsOf({ stacks: [[[...TASKS, 'com.acme.shop.Runner#execute'], 20_000], [[...TASKS, 'com.acme.shop.Runner#execute', WORK], 20_000]], medianMs: 50 }));
    assert.deepEqual(own.starts!.entries.map(({ name }) => name), ['Runner#execute']);
});

test('a start whose kind the stack does not show is called other, and schedulers are no callers', async () => {
    const { starts, evidence } = plugin(await findingsOf({ stacks: [[[...TICK, 'com.acme.shop.Hooks#after', WORK], 30_000]] }));
    assert.deepEqual(starts!.kinds.map(({ kind }) => kind), ['other']);
    const scheduled = plugin(await findingsOf({ stacks: [[[...TASKS, 'com.acme.shop.Timers#run'], 30_000]] }));
    assert.deepEqual(scheduled.evidence.callers, []);
    assert.ok(!evidence.callers.some(({ name }) => /Scheduler/.test(name)));
});

test('a development build is not told to look for a newer version first', async () => {
    const stacks: Stack[] = [[[...TASKS, 'com.acme.shop.Timers#run'], 30_000]];
    const advice = async (version: string): Promise<string> => plugin(await findingsOf({ stacks, sources: { version: { name: 'x', version } } })).advice.map(({ text }) => text).join(' ');
    for (const version of ['1.0-dev-abc1234', '2.1-SNAPSHOT']) {
        assert.match(await advice(version), /looks like a development build\. If it is yours, start with Timers#run/, version);
    }
    assert.match(await advice('2.1'), /Check for a newer AcmeShop \(you run 2\.1\)/);
});

test('plugins that write items are suspects for comparing them, and nothing more', async () => {
    const compare = [...ENTITIES, 'net.minecraft.server.level.ServerPlayer#tick', 'net.minecraft.world.inventory.AbstractContainerMenu#broadcastChanges', 'net.minecraft.world.inventory.AbstractContainerMenu#triggerSlotListeners', 'net.minecraft.world.item.ItemStack#matches'];
    const write = [...TASKS, 'com.acme.shop.Menus#refresh', 'org.bukkit.craftbukkit.inventory.CraftInventory#setItem'];
    const comparing = ({ main }: FindingsResult): Problem => main!.problems.find(({ id }) => id === 'item-comparison' || /item/i.test(id))!;
    const found = comparing(await findingsOf({ stacks: [[compare, 30_000], [write, 300], [[...TASKS, 'com.acme.shop.Timers#run'], 9000]] }));
    assert.deepEqual(found.suspects!.found.map(({ name, plugin: owner }) => [name, owner]), [['Menus#refresh', 'AcmeShop']]);
    assert.match(found.suspects!.text, /suspects only/);
    assert.equal(comparing(await findingsOf({ stacks: [[compare, 30_000]] })).suspects, null);
});

test('shared mob code is named after the mob its stack shows, and the rest is called what it is', async () => {
    const entity = 'net.minecraft.world.entity';
    const shared = [...ENTITIES, `${entity}.Mob#tick`, `${entity}.LivingEntity#tick`];
    const { main } = await findingsOf({
        stacks: [
            [[...shared, `${entity}.monster.Zombie#aiStep`], 800], [[...shared, `${entity}.animal.Cow#aiStep`], 700], [shared, 500],
            [[...TASKS, 'com.acme.shop.Timers#run'], 30_000],
        ],
    });
    const text = JSON.stringify(main!.problems);
    assert.doesNotMatch(text, /of a type the report does not name/);
    const inside = main!.problems.flatMap(({ evidence }) => evidence.inside.map(({ name }) => name));
    assert.ok(inside.includes('Zombie') || main!.problems.some(({ title }) => /Mob|Zombie|Entities|shared mob code/.test(title)), text.slice(0, 500));
});

test('single causes come before rows of many small costs, and each kind is in order of size', async () => {
    const many = Array.from({ length: 30 }, (_, i): Stack => [[...ENTITIES, `net.minecraft.world.entity.animal.Animal${i}#tick`], 900]);
    const { main } = await findingsOf({ stacks: [...many, [[...TASKS, 'com.acme.shop.Timers#run'], 9000], [[...EVENTS, 'com.acme.shop.Menus#onClick'], 2000]] });
    const rows = main!.problems.map(({ spread, cost }) => ({ spread, percent: cost.percent }));
    assert.deepEqual(rows, [...rows].sort((a, b) => Number(a.spread) - Number(b.spread) || b.percent - a.percent));
    assert.ok(rows.some(({ spread }) => spread) && rows.some(({ spread }) => !spread));
});

test('a stub of the JVM is charged to the method that called it', () => {
    const model = acme({ stacks: [[[...TASKS, 'com.acme.shop.Timers#run', 'native#vtable stub'], 1000], [[...TASKS, 'com.acme.shop.Timers#run', 'libjvm.so#itable stub'], 500]] });
    const classifier = buildClassifier({ codebases: [] }, model.classSources);
    assert.equal(ownerSelfTime(model, classifier).get('plugin:AcmeShop'), 1500);
    assert.ok(!attributeFrames(model, classifier).some((frame) => /stub/.test(JSON.stringify(Object.values(frame).filter((value) => typeof value === 'string')))));
});

test('owners are shown with names people know', () => {
    assert.equal(ownerName('plugin:AcmeShop'), 'AcmeShop (plugin)');
    assert.equal(ownerName('native:gc'), "Java's memory cleaning");
});

test('the packets of players are added up in one note, and little is not worth one', async () => {
    const packet = (name: string, cost: number): Stack => [[...TICK, `net.minecraft.network.protocol.game.Serverbound${name}#handle`, 'net.minecraft.server.network.ServerGamePacketListenerImpl#work'], cost];
    const note = async (stacks: Stack[]): Promise<string | null> => {
        const model = acme({ stacks });
        let found: string | null = null;
        await findProblems({ model, environment: null, classifier: buildClassifier({ codebases: [] }, model.classSources), rules: [], onGroup: (_, { forest, table }) => found = packetsNote(forest, table) });
        return found;
    };
    const rest: Stack = [[...TASKS, 'com.acme.shop.Timers#run'], 90_000];
    assert.equal(await note([packet('MovePlayerPacket$Pos', 5000), packet('PlayerActionPacket', 3000), packet('UseItemOnPacket', 2000), rest]),
        'Handling what players send takes 10.0% (moving 5.0%, digging and dropping 3.0%, using items and hitting 2.0%). This is already counted in the rows, so do not add it.');
    assert.equal(await note([packet('MovePlayerPacket$Pos', 1000), rest]), null);
});

const DATA_PACKS = [...TICK.slice(0, 3), 'net.minecraft.server.ServerFunctionManager#tick', 'net.minecraft.server.ServerFunctionManager#executeTagFunctions', 'net.minecraft.commands.execution.ExecutionContext#runCommandQueue'];

test('functions of data packs are named with the installed packs, and not with a guilty one', async () => {
    const world = { ...madeUpWorld({ world: [[0, 0, { 'minecraft:cow': 1 }]] }), data_packs: [{ name: 'acme_crops' }, { name: 'tree_feller' }] };
    const { main } = await findingsOf({ stacks: [[DATA_PACKS, 30_000]], world });
    const [problem] = main!.problems;
    assert.equal(problem!.rule, 'data-pack-functions');
    assert.match(problem!.explanation, /Installed data packs: acme_crops, tree_feller\./);
    assert.match(problem!.limit!, /not which data pack/);
    const unnamed = await findingsOf({ stacks: [[DATA_PACKS, 30_000]] });
    assert.match(unnamed.main!.problems[0]!.explanation, /names no data pack/);
});

test('new land made beside the tick is only a cause when the processor is busy', async () => {
    const generating = ['ca.spottedleaf.concurrentutil.executor.thread.PrioritisedThreadPool$PrioritisedThread#run', 'ca.spottedleaf.moonrise.patches.chunk_system.scheduling.task.ChunkUpgradeGenericStatusTask#run', 'net.minecraft.world.level.chunk.status.ChunkStatusTasks#generateNoise'];
    const rulesAt = async (system: number): Promise<Array<string | null>> => {
        const { others } = await findingsOf({ threads: { 'Server thread': [[[...TASKS, 'com.acme.shop.Timers#run'], 30_000]], 'Paper Common Worker #1': [[generating, 55_000]] }, cpu: { process: system, system } });
        return others.flatMap(({ problems }) => problems.map(({ rule }) => rule));
    };
    assert.ok((await rulesAt(0.95)).includes('chunk-generate-off-tick'));
    assert.ok(!(await rulesAt(0.4)).includes('chunk-generate-off-tick'));
});
