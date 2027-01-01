/**
 * Rule files: the built-in ones hold up, a user's own are read strictly, and a
 * hostile one cannot hang the tool or write to the terminal.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { findSetting, matchesStack, MAX_FILE_LENGTH, outcomesOf, parseRulePack, RuleFileError, selectRules, targetOf, type Platform, type Target } from '../src/core/rules/index.ts';
import { readRuleFiles } from '../src/rules/added.ts';
import { PACKS, readSettings, resolveRules } from '../src/rules/builtin.ts';
import { madeUp } from './support/madeup.ts';

const RULE = `
  - id: shop-price-lookup
    title: Shop prices read again and again
    tags: [paper]
    when:
      frame: { class: com.example.shop.Prices, method: load }
    why: The price list is read for each lookup.
    fix:
      developer: Keep the prices.
    source: https://example.com/shop
    checked: 2026-12-30
    examples:
      match: [[com.example.shop.Prices#load]]
      miss: [[com.example.shop.Prices#save]]
`;
const HEAD = 'pack: mine\nabout: My own rules.\napplies: { platform: any, minecraft: any }\nrules:';
const FILE = HEAD + RULE;

/** The same file with one piece of text swapped. */
function changed(from: string, to: string): string {
    assert.ok(FILE.includes(from), from);
    return FILE.replace(from, to);
}

const target = (changes: Partial<Target>): Target => ({ platform: 'paper', minecraft: '1.21.8', nativeFrames: true, minecraftNames: true, allocation: false, ...changes });

test('every built-in rule is valid, unique, linked, dated and shown to match and to miss', () => {
    const ids = new Set<string>();
    for (const pack of PACKS) {
        for (const rule of resolveRules([pack])) {
            assert.ok(!ids.has(rule.id), `${rule.id} is in two packs`);
            ids.add(rule.id);
            assert.match(rule.source, /^https:\/\//, rule.id);
            assert.match(rule.checked, /^\d{4}-\d\d-\d\d$/, rule.id);
            assert.deepEqual(rule.origin, { builtIn: true, name: pack });
            if (rule.trace) {
                assert.ok(rule.examples.match.length && rule.examples.miss.length, `${rule.id} needs a stack that matches and one that does not`);
                rule.examples.match.forEach((stack) => assert.ok(matchesStack(rule, stack), `${rule.id}: ${stack[0]}`));
                rule.examples.miss.forEach((stack) => assert.ok(!matchesStack(rule, stack), `${rule.id}: ${stack[0]}`));
            }
            if (rule.scan) {
                assert.ok(rule.codeExamples.match.length && rule.codeExamples.miss.length, `${rule.id} needs code that matches and code that does not`);
                rule.codeExamples.match.forEach((line) => assert.ok(rule.scan!.test(line), `${rule.id}: ${line}`));
                rule.codeExamples.miss.forEach((line) => assert.ok(!rule.scan!.test(line), `${rule.id}: ${line}`));
            }
            assert.ok(rule.trace || rule.wait || rule.scan, `${rule.id} recognises nothing`);
        }
    }
    assert.ok(ids.size > 80);
});

test('a mistake in a rule file names the file, the rule and the field', () => {
    const cases: Array<[text: string, field: RegExp]> = [
        [changed('    why: The price list is read for each lookup.\n', ''), /"why": is missing/],
        [changed('title:', 'titel:'), /"(titel|title)"/],
        [changed('https://example.com/shop', 'http://example.com/shop'), /"source": must be a link/],
        [changed('https://example.com/shop', 'javascript:alert(1)'), /"source": must be a link/],
        [changed('2026-12-30', 'yesterday'), /"checked"/],
        [changed('method: load', 'method: load, regex: x'), /regex/],
        [changed('developer: Keep the prices.', 'everyone: Keep the prices.'), /fix/],
        [changed('tags: [paper]', 'tags: [paper]\n    applies: { platform: papre, minecraft: any }'), /applies\.platform/],
        [changed('tags: [paper]', 'tags: [paper]\n    applies: { platform: any, minecraft: newest }'), /applies\.minecraft/],
        [changed('[[com.example.shop.Prices#save]]', '[[com.example.shop.Prices#load]]'), /examples\.miss/],
    ];
    for (const [text, field] of cases) {
        assert.throws(() => parseRulePack(text, 'mine.yaml'), (error: Error) => {
            assert.ok(error instanceof RuleFileError);
            assert.match(error.message, /^mine\.yaml: rule "shop-price-lookup", field /);
            assert.match(error.message, field);
            return true;
        });
    }
    assert.throws(() => parseRulePack(FILE + RULE, 'mine.yaml'), /mine\.yaml: rule "shop-price-lookup", field "id": is used by an earlier rule/);
    assert.throws(() => parseRulePack(FILE.replace('about:', 'abuot:'), 'mine.yaml'), /mine\.yaml.*(about|abuot)/);
});

test('a hostile rule file fails fast and says why', () => {
    const wide = (text: string): string => text.match(/[^]{1,1900}/g)!.join('\n');
    const cases: Record<string, [text: string, reason: RegExp]> = {
        huge: ['a'.repeat(MAX_FILE_LENGTH + 1), /too large/],
        lines: ['#\n'.repeat(20_000), /more than 10000 lines/],
        'nested brackets': [wide('['.repeat(200_000)), /nested deeper/],
        'nested maps': [wide('{a: '.repeat(50_000)), /nested deeper/],
        'nested lists': ['- '.repeat(900), /nested deeper/],
        'alias bomb': ['a: &a [x, x]\nb: &b [*a, *a]\nc: [*b, *b]\n', /aliases/],
        'code tag': ['pack: !!js/function "x"', /tags/],
        'escape code': ['pack: "\\u001b[2J"', /control character/],
        'raw escape code': ['pack: \u001b[2J', /control character/],
        'text direction': ['pack: "\\u202e"', /control character/],
        'too many rules': [HEAD + Array.from({ length: 600 }, (_, i) => `\n  - id: a-${i}`).join(''), /more than 500/],
    };
    for (const [name, [text, reason]] of Object.entries(cases)) {
        const started = performance.now();
        assert.throws(() => parseRulePack(text, 'bad.yaml'), (error: Error) => error instanceof RuleFileError && reason.test(error.message) && !error.message.includes('\u001b'), name);
        assert.ok(performance.now() - started < 3000, `${name} took too long`);
    }
});

test('no code pattern can be made slow', () => {
    const text = changed("    why: The", `    scan:\n      match: ['${'a ... '.repeat(12)}b', '"${'*a'.repeat(20)}*"']\n      examples:\n        match: ['${'a '.repeat(12)}b']\n        miss: [c]\n    why: The`);
    let rule;
    try {
        [rule] = parseRulePack(text, 'slow.yaml').rules;
    } catch (error) {
        // turning such a pattern down is as good as matching it quickly
        assert.ok(error instanceof RuleFileError);
        return;
    }
    const started = performance.now();
    rule!.scan!.test('a '.repeat(50_000));
    rule!.scan!.test(`"${'a'.repeat(50_000)}`);
    assert.ok(performance.now() - started < 2000);
});

test('a rule from a file is labelled with it and replaces the built-in one', () => {
    const folder = mkdtempSync(join(tmpdir(), 'spark-rules-'));
    try {
        writeFileSync(join(folder, 'mine.yaml'), FILE.replaceAll('shop-price-lookup', 'chunk-load-on-tick'));
        const packs = readRuleFiles(['mine.yaml'], folder);
        const before = resolveRules(['paper']);
        const after = resolveRules(['paper'], packs);
        assert.equal(after.length, before.length);
        const rule = after.find(({ id }) => id === 'chunk-load-on-tick')!;
        assert.deepEqual(rule.origin, { builtIn: false, name: 'mine.yaml' });
        assert.ok(rule.trace!.test('com.example.shop.Prices#load'));
        assert.throws(() => readRuleFiles(['other.yaml'], folder), /rule file not found: other\.yaml/);
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});

test('each rule says whether it was found, not found, or could not be checked and why', () => {
    const rules = resolveRules(PACKS);
    const reasonFor = (id: string, changes: Partial<Target>): string | undefined => {
        const outcome = outcomesOf(selectRules(rules, target(changes)), ['chunk-load-on-tick']).find((entry) => entry.id === id)!;
        return outcome.result === 'could not check' ? outcome.reason : outcome.result;
    };
    assert.equal(reasonFor('chunk-load-on-tick', {}), 'found');
    assert.equal(reasonFor('chunk-generate-on-tick', {}), 'not found');
    assert.equal(reasonFor('chunk-load-on-tick', { minecraftNames: false }), 'names not readable');
    assert.equal(reasonFor('jit-churn', { nativeFrames: false }), 'native frames missing');
    assert.equal(reasonFor('folia-region-ownership-violation', { platform: 'velocity' }), 'wrong platform');

    const [ranged] = parseRulePack(changed('tags: [paper]', 'tags: [paper]\n    applies: { platform: [paper], minecraft: ">=1.21.1 <26.4" }'), 'mine.yaml').rules;
    const reason = (platform: Platform | null, minecraft: string | null) => selectRules([ranged!], target({ platform, minecraft })).unchecked[0]?.reason;
    assert.equal(reason('paper', '1.21.11'), undefined);
    assert.equal(reason('paper', '26.3'), undefined);
    assert.equal(reason('paper', '26.4'), 'version not covered');
    assert.equal(reason('paper', null), 'version unknown');
    assert.equal(reason(null, '26.3'), 'platform unknown');
});

test('a report says what can be checked in it', () => {
    const stacks: Array<[string[], number]> = [[['net.minecraft.server.MinecraftServer#tickServer'], 1]];
    assert.deepEqual(targetOf(madeUp({ stacks })), target({}));
    assert.equal(targetOf(madeUp({ stacks, engine: 'JAVA' })).nativeFrames, false);
    assert.equal(targetOf(madeUp({ stacks: [[['net.minecraft.class_3218#method_18765'], 1]], platform: 'Fabric' })).minecraftNames, false);
});

test('a setting is found in the file its server version keeps it in', () => {
    const settings = readSettings();
    const place = (platform: Platform, minecraft: string | null) => findSetting(settings, 'activation-range-monsters', { platform, minecraft });
    for (const minecraft of ['1.21', '26.3']) {
        assert.equal(place('paper', minecraft).place?.file, 'spigot.yml', minecraft);
    }
    assert.equal(place('paper', '26.4').place?.file, 'config/paper-world-defaults.yml');
    assert.equal(place('spigot', '26.4').place?.file, 'spigot.yml');
    assert.deepEqual({ ...place('folia', '26.4'), setting: null }, { setting: null, place: null, reason: 'version not covered' });
    assert.deepEqual({ ...place('paper', null), setting: null }, { setting: null, place: null, reason: 'version unknown' });
    assert.deepEqual(findSetting(settings, 'no-such-setting', { platform: 'paper', minecraft: '26.4' }), { setting: null, place: null, reason: 'setting unknown' });
});
