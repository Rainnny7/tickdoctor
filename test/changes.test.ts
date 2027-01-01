/**
 * What differs in how a server was set up, and what is only unknown.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { changesBetween, TARGET_TICK_RATE, type Change } from '../src/core/compare/changes.ts';
import { made } from './support/results.ts';

const brief = (changes: Change[]) => changes.map(({ what, kind, name, before, after }) => [what, kind, name, before, after]);

test('plugins added, removed and updated, with the order of versions only where it can be told', () => {
    const before = made({ plugins: [['Gone', '1.0'], ['Down', '2.0'], ['Odd', 'blue'], ['Same', '1'], ['Unknown', null], ['Up', '1.0']] });
    const after = made({ plugins: [['Down', '1.9'], ['New', '3'], ['Odd', 'green'], ['Same', '1'], ['Unknown', '2'], ['Up', '1.1']] });
    const changes = changesBetween(before, after);
    assert.deepEqual(changes.map(({ name, kind, newer }) => [name, kind, newer]), [
        ['Down', 'changed', false], ['Gone', 'removed', null], ['New', 'added', null], ['Odd', 'changed', null], ['Up', 'changed', true],
    ]);
});

test('a cut or empty list of plugins proves nothing about what is missing', () => {
    const cutList = made({ plugins: [['A', '1']], pluginCount: 700 });
    const other = made({ plugins: [['B', '1']] });
    assert.deepEqual(brief(changesBetween(cutList, other)), [['plugin', 'removed', 'A', '1', null]]);
    assert.deepEqual(brief(changesBetween(other, cutList)), [['plugin', 'added', 'A', null, '1']]);
    assert.deepEqual(changesBetween(made(), other), []);
});

test('settings are compared by id and world, and only where both reports have them', () => {
    const before = made({ settings: [['view-distance', null, 10], ['view-distance', 'mine', 6], ['gone', null, 1]] });
    const after = made({ settings: [['view-distance', null, 8], ['view-distance', 'arena', 4], ['new', null, 1]] });
    assert.deepEqual(changesBetween(before, after).map(({ setting, world, before: was, after: is }) => [setting, world, was, is]), [['view-distance', null, 10, 8]]);
    assert.deepEqual(changesBetween(before, made()), []);
});

test('Java, memory, server software and the machine', () => {
    const before = made({ java: '21', cpu: ['Old', 8], maxHeap: 100, flags: ['-Xmx4G', '-XX:+UseG1GC'], version: '1' });
    const after = made({ java: '25', cpu: ['New', 16], maxHeap: 200, flags: ['-Xmx8G', '-XX:+UseG1GC', '-XX:+AlwaysPreTouch'], version: '2', software: 'Purpur' });
    assert.deepEqual(brief(changesBetween(before, after)), [
        ['server-software', 'changed', null, 'Paper', 'Purpur'],
        ['server-version', 'changed', null, '1', '2'],
        ['processor', 'changed', null, 'Old', 'New'],
        ['processor-threads', 'changed', null, 8, 16],
        ['java-version', 'changed', null, '21', '25'],
        ['maximum-heap', 'changed', null, 100, 200],
        ['memory-flag', 'added', 'AlwaysPreTouch', null, '-XX:+AlwaysPreTouch'],
        ['memory-flag', 'changed', 'Xmx', '-Xmx4G', '-Xmx8G'],
    ]);
});

test('what a report does not hold is unknown, not removed', () => {
    const full = made({ java: '21', cpu: ['Old', 8], maxHeap: 100, flags: ['-Xmx4G'], plugins: [['A', '1']], settings: [['x', null, 1]] });
    assert.deepEqual(changesBetween(full, made({ kind: 'heap' })), []);
    assert.deepEqual(changesBetween(full, made()), []);
});

test('another target tick rate is a change of the setup', () => {
    const at = (targetTps: number | null): ReturnType<typeof made> => {
        const result = made({ problems: [] });
        result.findings!.verdict.numbers.targetTps = targetTps;
        return result;
    };
    assert.deepEqual(brief(changesBetween(at(20), at(10))), [['setting', 'changed', TARGET_TICK_RATE, 20, 10]]);
    assert.deepEqual(changesBetween(at(20), at(20)), []);
    assert.deepEqual(changesBetween(at(null), at(20)), [], 'an older result does not say');
});
