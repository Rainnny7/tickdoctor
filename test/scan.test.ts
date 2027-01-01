/**
 * The static source scan.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { resolveRules } from '../src/rules/builtin.ts';
import { scanCodebase, type ScanReport } from '../src/source/scan.ts';
import { withProject } from './support/source-project.ts';
import type { Config } from '../src/core/format/types.ts';

test('static scan reads the codebase and flags anti-patterns, language-gated', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');

    const dir = await mkdtemp(join(tmpdir(), 'spark-scan-'));
    try {
        await mkdir(join(dir, 'src'), { recursive: true });
        await writeFile(join(dir, 'src', 'A.kt'), 'package d\nfun f(p: List<Player>) {\n  val s = p.toList()\n  runCatching { g() }\n}\n');
        await writeFile(join(dir, 'src', 'B.groovy'), 'package d\nclass B {\n  void f(l) { l.each { x -> x } }\n}\n');

        const config: Config = { rulePacks: 'auto', codebases: [{ name: 'd', path: dir, sourceRoots: ['src'], packages: ['d.'], extensions: ['.kt', '.groovy'] }] };
        const report = await scanCodebase(config, resolveRules(['jvm', 'kotlin', 'groovy']), ['jvm', 'kotlin', 'groovy']);

        assert.equal(report.filesScanned, 2);
        const ids = new Set(report.results.map((r) => r.rule.id));
        assert.ok(ids.has('kotlin-defensive-copy-hot'), 'flags .toList() in the .kt file');
        assert.ok(ids.has('kotlin-runcatching-result'), 'flags runCatching in the .kt file');
        assert.ok(ids.has('groovy-closure-hot-path'), 'flags .each{} in the .groovy file');

        // language gating: the groovy .each{} rule must not have matched the .kt file
        const groovyRule = report.results.find((r) => r.rule.id === 'groovy-closure-hot-path')!;
        assert.ok(groovyRule.matches.every((m) => m.repoPath.endsWith('.groovy')), 'groovy rule only matches .groovy files');
        // and the kotlin rule must not have matched the .groovy file
        const ktRule = report.results.find((r) => r.rule.id === 'kotlin-defensive-copy-hot')!;
        assert.ok(ktRule.matches.every((m) => m.repoPath.endsWith('.kt')), 'kotlin rule only matches .kt files');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('scan suppresses via tickdoctor:ignore and respects source precision', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');

    const dir = await mkdtemp(join(tmpdir(), 'spark-sup-'));
    try {
        await mkdir(join(dir, 'src'), { recursive: true });
        await writeFile(
            join(dir, 'src', 'C.kt'),
            [
                'package d',
                'fun a(uuid: UUID) { val n = Bukkit.getOfflinePlayer(uuid).name }', // safe UUID overload, must NOT flag
                'fun b() { Bukkit.getOfflinePlayer("Notch") }', // real blocking name lookup, must flag
                '// tickdoctor:ignore player-name-lookup',
                'fun c() { Bukkit.getOfflinePlayer("Herobrine") }', // silenced by the comment above
            ].join('\n'),
        );
        const config: Config = { rulePacks: 'auto', codebases: [{ name: 'd', path: dir, sourceRoots: ['src'], packages: [], extensions: ['.kt'] }] };
        const report = await scanCodebase(config, resolveRules(['paper']), ['paper']);

        const pn = report.results.find((r) => r.rule.id === 'player-name-lookup');
        assert.ok(pn, 'the real blocking lookup is flagged');
        // exactly one match: line 3 (the "Notch" literal); NOT the uuid overload, NOT the silenced line
        assert.equal(pn.totalMatches, 1, 'uuid overload and ignored line are both excluded');
        assert.ok(pn.matches[0]!.text.includes('Notch'));
        assert.equal(report.suppressed, 1, 'one match silenced by tickdoctor:ignore');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

/** Where one rule matches, as `line method`. */
function placesOf(report: ScanReport, id: string): string[] {
    const result = report.results.find(({ rule }) => rule.id === id);
    return result?.matches.map(({ line, method }) => `${line} ${method}`) ?? [];
}

const PRICES = `package shop;

class Prices {
    static final Pattern NAME = Pattern.compile("a");
    static final Pattern LONG =
        Pattern.compile("b");
    // String.format("in a comment");
    /* Math.random() */
    String note = "String.format(x) and Math.random()";
    String block = """
        Math.random()
        """;
    String label(int price) {
        return String.format("%d", price);
    }
    Runnable roll = () -> {
        double chance = Math
            // a comment in between
            .random();
    };
    String clean(String text) {
        return text
            .replaceAll(
                "&[0-9a-f]", "");
    }
    String plain(String text) {
        text.replaceAll(rule,
            "x");
        return text.replaceAll(pattern("y"), "x");
    }
    void quiet() {
        // tickdoctor:ignore regex-recompile
        boolean good = text
            .trim()
            .matches("[a-z]+");
        boolean bad = text.matches("[a-z]+");
        String text = "tickdoctor:ignore"; double chance = Math.random();
    }
}
`;

test('the scan sees code and not comments or strings, also over several lines, and names the method', async () => {
    await withProject({ 'shop/Prices.java': PRICES }, async ({ config }) => {
        const report = await scanCodebase(config, resolveRules(['jvm']), ['jvm']);
        assert.deepEqual(placesOf(report, 'string-concat-hot'), ['14 Prices.label']);
        assert.deepEqual(placesOf(report, 'shared-random-contention'), ['17 null', '37 Prices.quiet'], 'a field is not a method');
        assert.deepEqual(placesOf(report, 'regex-recompile'), ['23 Prices.clean', '36 Prices.quiet']);
        assert.equal(report.suppressed, 1);
    });
});

test('Kotlin chains are followed over lines, and only inside their own statement', async () => {
    const text = `package shop

fun open(shops: List<Shop>) = shops
    .asSequence()
    .filter { it.open }
    .toList()

fun apart(shops: List<Shop>) {
    val all = shops.asSequence()
    val copy = shops.toList()
    println("${'$'}{shops.toList()} .toList()")
}
`;
    await withProject({ 'shop/shops.kt': text }, async ({ config }) => {
        const report = await scanCodebase(config, resolveRules(['jvm', 'kotlin']), ['jvm', 'kotlin']);
        assert.deepEqual(placesOf(report, 'kotlin-sequence-terminal-copy'), ['4 open']);
        assert.deepEqual(placesOf(report, 'kotlin-defensive-copy-hot'), ['10 apart', '11 apart'], 'the code inside a string template counts, its text does not');
    });
});

test('only known ids after tickdoctor:ignore narrow it, and other words are the reason', async () => {
    const text = `class Till {
    void open(String text) {
        // tickdoctor:ignore one-off startup code
        text.matches("a");
        text.matches("b"); // tickdoctor:ignore - re-used rarely
        // tickdoctor:ignore shared-random-contention, made-up-id
        text.matches("c");
        // tickdoctor:ignore atomic-contention
        text.matches("d");
        // tickdoctor:ignore shared-random-contention, regex-recompile: once at startup
        text.matches("e");
    }
}
`;
    await withProject({ 'Till.java': text }, async ({ config }) => {
        const report = await scanCodebase(config, resolveRules(['jvm']), ['jvm']);
        assert.deepEqual(placesOf(report, 'regex-recompile').map((place) => place.split(' ')[0]), ['7', '9']);
        assert.equal(report.suppressed, 3);
    });
});

test('a very long line does not make the scan slow', async () => {
    const table = `class Table {\n    String[] names = {${'"x",'.repeat(250_000)}};\n    boolean odd = ${'text.matches("a") && '.repeat(5_000)}true;\n}\n`;
    await withProject({ 'Table.java': table }, async ({ config }) => {
        const started = performance.now();
        const report = await scanCodebase(config, resolveRules(['jvm']), ['jvm']);
        assert.equal(report.filesScanned, 1);
        assert.ok(performance.now() - started < 8000);
    });
});
