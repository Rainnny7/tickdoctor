/**
 * Where entities gather: chunks that touch are one place, what counts as crowded
 * follows from the server, and a place is only named for a cost it can bear on.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { findCrowds } from '../src/core/findings/places/index.ts';
import { typesOfClass } from '../src/core/findings/places/kinds.ts';
import type { ProblemPlaces } from '../src/core/findings/places/index.ts';
import { ENTITIES, madeUpWorld, problemsOf, SHOP, TICK, ZOMBIE, type MadeUp, type Stack } from './support/madeup.ts';

const COW = 'minecraft:cow';
const quiet = (count: number, each = 2): Array<[number, number, Record<string, number>]> => Array.from({ length: count }, (_, i) => [i * 3, 500, { 'minecraft:bat': each }]);

test('chunks that touch are one place, with the block coordinates of its fullest chunk', () => {
    const crowds = findCrowds(madeUpWorld({
        world: [
            [10, -4, { [COW]: 40 }], [11, -3, { [COW]: 60, 'minecraft:sheep': 20 }], [12, -3, { [COW]: 30 }],
            // two chunks away, so a farm of its own
            [15, -3, { 'minecraft:sheep': 80 }],
            [40, 40, { [COW]: 10 }],
        ],
        // beside it in numbers, but in another world
        nether: [[13, -3, { [COW]: 60 }]],
    }))!;
    assert.deepEqual([crowds.total, crowds.chunks, crowds.crowdedFrom], [300, 6, 24]);
    assert.deepEqual(crowds.types, [{ type: COW, count: 200 }, { type: 'minecraft:sheep', count: 100 }]);
    assert.deepEqual(crowds.places, [
        { world: 'world', x: 184, z: -40, chunks: 3, entities: 150, types: [{ type: COW, count: 130, percentOfType: 65 }, { type: 'minecraft:sheep', count: 20, percentOfType: 20 }] },
        { world: 'world', x: 248, z: -40, chunks: 1, entities: 80, types: [{ type: 'minecraft:sheep', count: 80, percentOfType: 80 }] },
    ]);
});

test('what is crowded is measured against the server itself', () => {
    // the fullest chunk of a quiet server is no crowd
    assert.deepEqual(findCrowds(madeUpWorld({ world: [...quiet(200), [900, 0, { [COW]: 11 }]] }))!.places, []);
    // 80 in a chunk stand out where 2 are usual, and not where 30 are
    const busy = (usual: number): number => findCrowds(madeUpWorld({ world: [...quiet(200, usual), [900, 0, { [COW]: 80 }]] }))!.places.length;
    assert.deepEqual([busy(2), busy(30)], [1, 0]);
});

test('regions that are reported as worlds keep their own places', () => {
    const regions = Object.fromEntries(Array.from({ length: 30 }, (_, i): [string, Array<[number, number, Record<string, number>]>] => [`region ${i}`, [[i * 100, 0, { [COW]: i === 7 ? 200 : 2 }]]]));
    const { places } = findCrowds(madeUpWorld(regions))!;
    assert.deepEqual(places.map(({ world, x, entities }) => [world, x, entities]), [['region 7', 11_208, 200]]);
});

test('one world with 14,000 chunks is read in little time', () => {
    const chunks = Array.from({ length: 14_000 }, (_, i): [number, number, Record<string, number>] => [i % 140, Math.floor(i / 140), { 'minecraft:bat': 2 }]);
    chunks[5000]![2] = { [COW]: 500 };
    const world = madeUpWorld({ world: chunks });
    const started = performance.now();
    const crowds = findCrowds(world)!;
    // it takes about 10 ms. The bound only catches comparing every chunk with every other
    assert.ok(performance.now() - started < 500);
    assert.deepEqual([crowds.total, crowds.places.length, crowds.places[0]!.entities], [28_498, 1, 500]);
});

test('missing and damaged statistics give no places', () => {
    assert.equal(findCrowds(undefined), null);
    assert.equal(findCrowds({ total_entities: 5000 }), null);
    assert.equal(findCrowds(madeUpWorld({ world: [[0, 0, {}]] })), null);
    assert.equal(findCrowds({ worlds: [{ name: 'world', regions: [{ chunks: [{ x: 2 ** 31 - 1, z: 0, total_entities: 500 }] }] }] }), null);
});

test('a class is matched with the types that run its code, or with none', () => {
    const types = ['minecraft:zombie', 'husk', 'zombie_horse', 'minecraft:item', 'example:cave_beast', 'one:golem', 'two:golem', 'example:zombie'].map((type) => ({ type, count: 5 }));
    const match = (className: string, ofTheGame = true): string[] => typesOfClass(className, ofTheGame, types).map(({ type }) => type);
    assert.deepEqual(match('Zombie'), ['minecraft:zombie', 'husk']);
    assert.deepEqual(match('ItemEntity'), ['minecraft:item']);
    assert.deepEqual(match('ZombieHorse'), ['zombie_horse']);
    assert.deepEqual(match('CaveBeast', false), ['example:cave_beast']);
    assert.deepEqual(match('Golem', false), [], 'two mods have one, and nothing says which');
    assert.deepEqual(match('CaveBeast'), [], 'the game has no such type');
    assert.deepEqual(match('constructor'), []);
});

const FARM = madeUpWorld({
    world: [...quiet(40), [2, 2, { 'minecraft:zombie': 100, 'minecraft:item': 200 }], [300, 0, { [COW]: 400 }]],
});
const placesOf = async (stacks: Stack[], more: MadeUp = {}): Promise<Record<string, ProblemPlaces | null>> => {
    const { main, others } = await problemsOf({ tps: 14, medianMs: 70, world: FARM, stacks, ...more });
    return Object.fromEntries([main, ...others].flatMap((group) => group?.problems ?? []).map(({ id, places }) => [id, places]));
};

test('a costly kind of entity is given the places where that kind is', async () => {
    const { 'entities:Zombie': zombies, 'plugin:Shop': shop } = await placesOf([[ZOMBIE, 60_000], [SHOP, 30_000]]);
    assert.equal(shop, null);
    assert.equal(zombies!.status, 'found');
    assert.match(zombies!.text, /counts 100 of the type zombie\. This place holds 100% of them/);
    // the cows are more, and have nothing to do with it
    assert.deepEqual(zombies!.places.map(({ x, z, types }) => [x, z, types[0]!.type]), [[40, 40, 'minecraft:zombie']]);
});

test('a place is not named for a small cost, without counts, or for anything but time', async () => {
    assert.equal((await placesOf([[ZOMBIE, 2000], [SHOP, 90_000]]))['entities:Zombie'] ?? null, null);
    const without = (await placesOf([[ZOMBIE, 60_000]], { world: {} }))['entities:Zombie']!;
    assert.deepEqual([without.status, without.places], ['cannot-say', []]);
    const allocated = Object.values(await placesOf([[ZOMBIE, 60_000_000]], { mode: 'ALLOCATION' }));
    assert.ok(allocated.length > 0 && allocated.every((places) => places === null));
});

test('spawning, block entities and unknown kinds say why no place is named', async () => {
    const places = await placesOf([
        [[...TICK, 'net.minecraft.world.level.NaturalSpawner#spawnForChunk'], 50_000],
        [[...TICK, 'net.minecraft.world.level.Level#tickBlockEntities', 'net.minecraft.world.level.block.entity.HopperBlockEntity#pushItemsTick'], 50_000],
        [[...ENTITIES, 'net.minecraft.world.entity.monster.Creeper#tick'], 50_000],
    ]);
    const said = Object.entries(places).map(([id, answer]) => `${id} ${answer?.status}: ${answer?.text}`).join('\n');
    assert.match(said, /mob-spawning cannot-say: No place can be named/);
    assert.match(said, /block-entities\S* cannot-say: The report cannot say where these blocks are/);
    assert.match(said, /entities:Creeper cannot-say: .*cannot be matched with Creeper/);
});
