/**
 * World names in settings files are free text from a stranger.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { worldName } from '../src/core/findings/settings/files.ts';

test('letters nobody can see do not stay in a world name', () => {
    for (const hidden of ['\u3164', '\u115f', '\uffa0', '\u200b']) {
        assert.equal(worldName(`mines${hidden}`), 'mines?');
    }
    assert.equal(worldName('welt_größe-2'), 'welt_größe-2');
    assert.equal(worldName('minecraft:世界'), 'minecraft:世界');
});
