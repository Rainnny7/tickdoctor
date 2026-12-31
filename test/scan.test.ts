/**
 * The static source scan and method lookup.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { buildIndex } from '../src/source/source.ts';
import type { Config } from '../src/core/format/types.ts';

test('static scan reads the codebase and flags anti-patterns, language-gated', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { scanCodebase } = await import('../src/source/scan.ts');
    const { resolveRules } = await import('../src/core/rules/index.ts');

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

test('scan suppresses via spark-reader:ignore and respects source precision', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { scanCodebase } = await import('../src/source/scan.ts');
    const { resolveRules } = await import('../src/core/rules/index.ts');

    const dir = await mkdtemp(join(tmpdir(), 'spark-sup-'));
    try {
        await mkdir(join(dir, 'src'), { recursive: true });
        await writeFile(
            join(dir, 'src', 'C.kt'),
            [
                'package d',
                'fun a(uuid: UUID) { val n = Bukkit.getOfflinePlayer(uuid).name }', // safe UUID overload, must NOT flag
                'fun b() { Bukkit.getOfflinePlayer("Notch") }', // real blocking name lookup, must flag
                '// spark-reader:ignore player-name-lookup',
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
        assert.equal(report.suppressed, 1, 'one match silenced by spark-reader:ignore');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('an async-engine frame with no line number points at the method, not the class header', async () => {
    const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { locate } = await import('../src/source/source.ts');

    const dir = await mkdtemp(join(tmpdir(), 'spark-locate-'));
    try {
        await mkdir(join(dir, 'src'), { recursive: true });
        await writeFile(
            join(dir, 'src', 'S.kt'),
            'package d\nimport java.io.File\nclass S(val f: File) {\n    var lastModified = 0L\n    fun reload() {\n        if (f.lastModified() != lastModified) return\n    }\n    fun lastModified(): Long {\n        return f.lastModified()\n    }\n}\n',
        );
        await writeFile(join(dir, 'src', 'G.groovy'), 'package d\nclass G {\n    static void main(String[] args) {\n        sendInfo(1)\n    }\n    static void sendInfo(int n) {}\n}\n');
        const config: Config = { rulePacks: 'auto', codebases: [{ name: 'd', path: dir, sourceRoots: ['src'], packages: ['d.'], extensions: ['.kt', '.groovy'] }] };
        const index = await buildIndex(config);

        assert.equal((await locate(index, 'd.S', 'lastModified'))!.line, 8, 'skips the property and the call, lands on the fun');
        assert.equal((await locate(index, 'd.S', 'reload$lambda$17'))!.line, 5, 'kotlinc lambda names resolve to their enclosing method');
        assert.equal((await locate(index, 'd.S', 'lambda$reload$3'))!.line, 5, 'javac lambda names resolve too');
        assert.equal((await locate(index, 'd.G', 'sendInfo'))!.line, 6, 'a bare call is not a declaration');
        assert.equal((await locate(index, 'd.S', '<init>'))!.line, 3, 'constructors fall back to the class');
        assert.equal((await locate(index, 'd.S', 'missing'))!.line, 3, 'unknown methods fall back to the class');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
