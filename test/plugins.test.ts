/**
 * Overlapping plugins: the built-in groups hold up, names only match in full,
 * and the text says what both do without blaming them.
 *
 * @author Braydon (Rainnny)
 */
import { readOverlapGroups } from '../src/rules/builtin.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { findOverlaps, parseOverlapGroups } from '../src/core/plugins/overlaps.ts';
import { RuleFileError } from '../src/core/rules/yaml.ts';

/** A class of each plugin, as the report lists them. */
const CLASSES = {
    'net.coreprotect.listener.BlockListener': 'CoreProtect', 'de.diddiz.LogBlock.Consumer': 'LogBlock',
    'org.dynmap.DynmapCore': 'dynmap', 'de.bluecolored.bluemap.common.Plugin': 'bluemap',
};
const none = new Map<string, number>();
const sources = (...names: string[]) => Object.fromEntries(names.map((name) => [name, { name, version: '1.0' }]));

test('every built-in group is valid, linked, dated, and no plugin is in two', () => {
    const groups = readOverlapGroups();
    const names = groups.flatMap((group) => group.plugins.flatMap((member) => [member.name, ...member.also])).map((name) => name.toLowerCase());
    assert.equal(new Set(names).size, names.length);
    for (const group of groups) {
        assert.match(group.checked, /^\d{4}-\d\d-\d\d$/, group.id);
        assert.doesNotMatch(`${group.why} ${group.action}`, /\b(remove|uninstall|delete|lag)\b/i, group.id);
    }
});

test('two of a group are reported with their names, whatever their case', () => {
    const [overlap, ...others] = findOverlaps(readOverlapGroups(), sources('coreprotect', 'LogBlock', 'Chunky'), 'paper', none, CLASSES);
    assert.equal(others.length, 0);
    assert.deepEqual(overlap!.plugins, ['coreprotect', 'LogBlock']);
    assert.match(overlap!.text, /^coreprotect and LogBlock both log block changes.*Check whether you need both\./);
    assert.doesNotMatch(overlap!.text, /remove|lag|Measured/);
    assert.equal(overlap!.sources.length, 2);
});

test('a measured cost is given when the caller has one', () => {
    const [overlap] = findOverlaps(readOverlapGroups(), sources('CoreProtect', 'LogBlock'), 'paper', new Map([['coreprotect', 4.24]]), CLASSES);
    assert.match(overlap!.text, /Measured in this report, as a share of busy time: CoreProtect 4\.2%\./);
});

test('one of a group, part of a name, another platform and built-in entries give nothing', () => {
    const groups = readOverlapGroups();
    assert.deepEqual(findOverlaps(groups, sources('CoreProtect'), 'paper', none, CLASSES), []);
    assert.deepEqual(findOverlaps(groups, sources('CoreProtect', 'LogBlockQuestioner'), 'paper', none, CLASSES), []);
    assert.deepEqual(findOverlaps(groups, sources('CoreProtect', 'LogBlock'), 'velocity', none, CLASSES), []);
    assert.deepEqual(findOverlaps(groups, { a: { name: 'CoreProtect', builtin: true }, b: { name: 'LogBlock' } }, 'paper', none, CLASSES), []);
    assert.deepEqual(findOverlaps(groups, undefined, null), []);
    assert.equal(findOverlaps(groups, sources('dynmap', 'bluemap'), null, none, CLASSES).length, 1);
});

test('a plugin that only shares the name of a known one is not claimed', () => {
    const installed = sources('CoreProtect', 'LogBlock');
    const other = { ...CLASSES, 'de.diddiz.LogBlock.Consumer': 'Another', 'com.example.acme.Log': 'LogBlock' };
    assert.deepEqual(findOverlaps(readOverlapGroups(), installed, 'paper', none, other), []);
});

test('a report that names no class at all goes by the names, and says so', () => {
    const [overlap] = findOverlaps(readOverlapGroups(), sources('CoreProtect', 'LogBlock'), 'paper');
    assert.match(overlap!.text, /This goes by the names alone/);
    assert.doesNotMatch(findOverlaps(readOverlapGroups(), sources('CoreProtect', 'LogBlock'), 'paper', none, CLASSES)[0]!.text, /names alone/);
});

test('a file with an unknown field, one plugin or a bad platform is refused', () => {
    const file = (platforms: string, extra: string, plugins = '[{ name: A, packages: [com.a], source: "https://example.com" }, { name: B, packages: [com.b], source: "https://example.com" }]') =>
        `groups:\n  - { id: a, job: b, platforms: [${platforms}], plugins: ${plugins}, why: c, action: d, checked: "2026-12-30"${extra} }\n`;
    assert.equal(parseOverlapGroups(file('paper', ''), 'x.yaml').length, 1);
    assert.throws(() => parseOverlapGroups(file('paper', ', pattern: x'), 'x.yaml'), RuleFileError);
    assert.throws(() => parseOverlapGroups(file('bukkit', ''), 'x.yaml'), /field "platforms"/);
    assert.throws(() => parseOverlapGroups(file('paper', '', '[{ name: A, packages: [com.a], source: "https://example.com" }]'), 'x.yaml'), /at least two/);
});
