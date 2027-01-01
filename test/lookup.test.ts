/**
 * Looking up one plugin or method by its name: what matches, what is said when a
 * name fits several things, and what is said when there is little to go by.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import type { FindingsInput } from '../src/core/findings/index.ts';
import { lookUp, lookupNames } from '../src/core/result/index.ts';
import { madeUp, SHOP, TICK, type Stack } from './support/madeup.ts';

const TASKS = [...TICK, 'org.bukkit.craftbukkit.scheduler.CraftScheduler#mainThreadHeartbeat'];
const ZOMBIES = 'net.minecraft.world.entity.monster';

function inputOf(stacks: Stack[]): FindingsInput {
    const model = madeUp({ stacks, medianMs: 50, sources: { idle: { name: 'IdlePlugin', version: '3.1' } } });
    return { model, environment: null, classifier: buildClassifier({ codebases: [] }, model.classSources), rules: [] };
}

const INPUT = inputOf([
    [[...SHOP, 'com.shop.PriceTask#read'], 30_000],
    [[...TASKS, 'com.tiny.One#run'], 120],
    [[...TICK, `${ZOMBIES}.Zombie#tick`, `${ZOMBIES}.Zombie#look`], 20_000],
    [[...TICK, `${ZOMBIES}.Husk#tick`, `${ZOMBIES}.Husk#look`], 10_000],
]);

test('a plugin is found by its name in any case, with its starts, version and paths', async () => {
    for (const name of ['Shop', 'shop', ' sho ']) {
        const found = (await lookUp(INPUT, name))!;
        assert.deepEqual([found.name, found.kind, found.version, found.candidates], ['Shop', 'plugin', '2.0', []], name);
        const [group] = found.groups;
        assert.equal(Math.round(group!.percent), 50);
        assert.equal(group!.msPerTick, 25);
        assert.equal(group!.problem, 'tick/plugin:Shop');
        assert.equal(group!.starts!.entries[0]!.name, 'PriceTask#run');
        assert.ok(group!.paths!.above.length && group!.paths!.below.length);
    }
});

test('a plugin that the list only counts among the small ones is found, and few samples are said', async () => {
    const found = (await lookUp(INPUT, 'TinyOne'))!;
    assert.equal(found.groups[0]!.problem, null);
    assert.equal(found.groups[0]!.samples, 30);
    assert.match(found.note!, /Only 30 samples/);
});

test('a method is found by its full name, its short one, with a dot, and by a part', async () => {
    for (const name of [`${ZOMBIES}.Zombie#look`, 'Zombie#look', 'Zombie.look', 'zombie#LOOK', 'zombie#lo']) {
        const found = (await lookUp(INPUT, name))!;
        assert.deepEqual([found.name, found.kind, Math.round(found.groups[0]!.percent)], ['Zombie#look', 'method', 33], name);
        assert.equal(found.groups[0]!.starts, null);
    }
});

test('a name that fits several things is answered with the largest and names the others', async () => {
    const found = (await lookUp(INPUT, 'look'))!;
    assert.equal(found.name, 'Zombie#look');
    assert.deepEqual(found.candidates.map(({ name }) => name), ['Zombie#look', 'Husk#look']);
    assert.match(found.note!, /^2 methods fit that name/);
});

test('an installed plugin without samples is known, and an unknown name is not', async () => {
    const idle = (await lookUp(INPUT, 'IdlePlugin'))!;
    assert.deepEqual([idle.version, idle.groups], ['3.1', []]);
    assert.match(idle.note!, /not recorded/);
    assert.equal(await lookUp(INPUT, 'nothing like this'), null);
    assert.equal(await lookUp(INPUT, '  '), null);
});

test('the names come with the most expensive first, without steps of the tick loop', async () => {
    const names = await lookupNames(INPUT);
    const shares = names.map(({ percent }) => percent);
    assert.deepEqual(shares, [...shares].sort((a, b) => b - a));
    assert.ok(names.some(({ name, kind }) => name === 'Shop' && kind === 'plugin'));
    assert.ok(!names.some(({ name }) => name === 'MinecraftServer#tickServer'));
});
