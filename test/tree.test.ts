/**
 * Rebuilding the call tree and self times from spark's flat node pool.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { sampler } from './support/profiles.ts';

test('rebuilds the flat node pool into a tree', async () => {
    const model = await sampler();
    assert.equal(model.windowCount, 6, 'six one-minute windows');
    assert.equal(model.threads.length, 1);
    assert.equal(model.threads[0]?.nodes.length, 5, 'five nodes in the pool');
    // buildLore -> closure -> {each, minimessage}; ServerLevel#tick is a second root
    assert.equal(model.threads[0]?.roots.length, 2);
});

test('computes self time as own minus children', async () => {
    const model = await sampler();
    // buildLore inclusive 60 in the bad window, its closure child takes 55 -> self 5
    const buildLore = model.frames.get('com.example.menu.MenuUtils#buildLore');
    assert.ok(buildLore, 'buildLore frame exists');
    assert.equal(buildLore.selfByWindow[4], 5);
    assert.equal(buildLore.selfByWindow[0], 1);

    // a leaf's self time is its whole time
    const each = model.frames.get('org.codehaus.groovy.runtime.DefaultGroovyMethods#each');
    assert.equal(each?.selfByWindow[4], 20);
});
