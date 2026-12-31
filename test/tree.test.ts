/**
 * Rebuilding the call tree and self times from spark's flat node pool.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { canonicalClass } from '../src/core/tree/tree.ts';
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

test('generated classes lose the parts that change per run', () => {
    const names: Array<[string, string]> = [
        ['com.example.Foo/0x00007f2a1c3d4e50', 'com.example.Foo'],
        ['com.example.Foo.0x00007f2a1c3d4e50', 'com.example.Foo'],
        ['com.example.Foo$$Lambda$14/0x0000000800c03000', 'com.example.Foo$$Lambda'],
        ['com.example.Foo$$Lambda.0x0000000800c03000', 'com.example.Foo$$Lambda'],
        ['com.example.Foo$$Lambda$14/1284958', 'com.example.Foo$$Lambda'],
        ['com.example.Foo$$Lambda', 'com.example.Foo$$Lambda'],
        ['com.example.Box0x1f', 'com.example.Box0x1f'],
    ];
    for (const [raw, expected] of names) {
        assert.equal(canonicalClass(raw), expected);
    }
});
