/**
 * World names in settings files are free text from a stranger.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { settingsFor } from '../src/core/findings/settings/dials.ts';
import { worldName } from '../src/core/findings/settings/files.ts';

test('letters nobody can see do not stay in a world name', () => {
    for (const hidden of ['\u3164', '\u115f', '\uffa0', '\u200b']) {
        assert.equal(worldName(`mines${hidden}`), 'mines?');
    }
    assert.equal(worldName('welt_größe-2'), 'welt_größe-2');
    assert.equal(worldName('minecraft:世界'), 'minecraft:世界');
});

test('an entity gets the activation range Paper puts it in, whatever package it is in', () => {
    const ranges = (className: string) => settingsFor({ area: null, context: 'entities', className: `net.minecraft.world.entity.${className}`, rule: null, parts: [] }).main.filter((dial) => dial.startsWith('activation-range'));
    const expected: Record<string, string[]> = {
        'animal.nautilus.Nautilus': ['water'],
        'animal.nautilus.ZombieNautilus': ['water'],
        'animal.frog.Tadpole': ['water'],
        'animal.fish.AbstractFish': ['water'],
        'animal.AgeableWaterCreature': ['water'],
        'animal.Cod': ['water'],
        'animal.frog.Frog': ['animals'],
        'npc.wanderingtrader.WanderingTrader': ['animals'],
        'npc.WanderingTrader': ['animals'],
        'npc.villager.Villager': ['villagers'],
        'npc.Villager': ['villagers'],
        'npc.villager.AbstractVillager': ['villagers', 'animals'],
        'monster.Strider': ['animals'],
        'monster.cubemob.SulfurCube': ['animals'],
        'monster.cubemob.Slime': ['monsters'],
        'monster.cubemob.AbstractCubeMob': ['monsters', 'animals'],
        'ambient.Bat': ['animals'],
        'monster.illager.AbstractIllager': ['raiders'],
        'item.PrimedTnt': [],
        'item.FallingBlockEntity': [],
        'LightningBolt': [],
    };
    for (const [className, kinds] of Object.entries(expected)) {
        assert.deepEqual(ranges(className), kinds.map((kind) => `activation-range-${kind}`), className);
    }
});
