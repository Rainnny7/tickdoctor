/**
 * Indexing source files and caching that index.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { repoRelative, sourceFiles } from '../src/source/files.ts';
import { buildIndex, loadIndex } from '../src/source/source.ts';
import { withProject } from './support/source-project.ts';
import type { Config } from '../src/core/format/types.ts';

test('the index cache survives a run with no codebases and notices a file swapped for an older one', async () => {
    const { mkdtemp, rm, stat, utimes } = await import('node:fs/promises');
    const dir = await mkdtemp(join(tmpdir(), 'spark-index-'));
    process.env['TICKDOCTOR_HOME'] = join(dir, '.home');
    const cache = join(dir, '.home', 'source-index.json');
    try {
        const file = join(dir, 'A.java');
        await writeFile(file, 'package d;\nclass A {}\n');
        await writeFile(join(dir, 'B.java'), 'package d;\nclass B {}\n');
        const config: Config = { rulePacks: 'auto', codebases: [{ name: 'd', path: dir, sourceRoots: ['.'], packages: ['d.'], extensions: ['.java'] }] };
        assert.ok((await loadIndex(config)).has('d.A'));

        const before = await readFile(cache, 'utf8');
        assert.equal((await loadIndex({ ...config, codebases: [] })).size, 0);
        assert.equal(await readFile(cache, 'utf8'), before, 'the cache is untouched');

        const saved = JSON.parse(before) as { signature: string };
        await writeFile(cache, JSON.stringify({ signature: saved.signature, entries: [['d.FromAnOlderVersion', { file, line: 1 }]] }));
        assert.deepEqual([...(await loadIndex(config)).keys()], ['d.A', 'd.B'], 'a list that an older version saved is not read');
        assert.equal(await readFile(cache, 'utf8'), before, 'and it is replaced');

        await writeFile(file, 'package d;\nclass Renamed {}\n');
        const old = new Date((await stat(join(dir, 'B.java'))).mtimeMs - 60_000);
        await utimes(file, old, old);
        assert.ok((await loadIndex(config)).has('d.Renamed'), 'the older file is indexed again');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

/** The files that are read, by their path below the codebase. */
async function filesRead(config: Config): Promise<string[]> {
    return (await sourceFiles(config)).map(({ file }) => repoRelative(config, file)).sort();
}

const withRoots = (config: Config, ...sourceRoots: string[]): Config => ({ ...config, codebases: config.codebases.map((codebase) => ({ ...codebase, sourceRoots })) });

test('a package named build or target is read, and the output of a build is not', async () => {
    const java = 'class A {}\n';
    await withProject({
        'build.gradle': '',
        'build/generated/sources/Generated.java': java,
        'src/main/java/shop/build/Builder.java': java,
        'src/main/java/shop/target/Aim.java': java,
        'plain/shop/build/Packaged.java': java,
        'maven/pom.xml': '',
        'maven/target/generated-sources/Stub.java': java,
        'named/named.gradle.kts': '',
        'named/build/Out.java': java,
        'configured/build/generated/Gen.java': java,
        'configured/src/Kept.java': java,
    }, async ({ config }) => {
        assert.deepEqual((await filesRead(config)).filter((file) => file.endsWith('.java')), [
            'shop/configured/src/Kept.java',
            'shop/plain/shop/build/Packaged.java',
            'shop/src/main/java/shop/build/Builder.java',
            'shop/src/main/java/shop/target/Aim.java',
        ]);
    });
});

test('worktrees and clones inside a repository are skipped, and submodules are read', async () => {
    const java = 'class A {}\n';
    await withProject({
        '.git/HEAD': '',
        'Menu.java': java,
        '.claude/worktrees/old/.git': 'gitdir: /work/shop/.git/worktrees/old\n',
        '.claude/worktrees/old/Menu.java': java,
        'clone/.git/HEAD': '',
        'clone/Copy.java': java,
        'library/.git': 'gitdir: ../.git/modules/library\n',
        'library/Part.java': java,
    }, async ({ config }) => {
        assert.deepEqual(await filesRead(config), ['shop/Menu.java', 'shop/library/Part.java']);
    });
});

test('a folder that only holds clones is read whole', async () => {
    await withProject({ 'one/.git/HEAD': '', 'one/A.java': 'class A {}\n', 'two/.git/HEAD': '', 'two/B.java': 'class B {}\n' }, async ({ config }) => {
        assert.deepEqual(await filesRead(config), ['shop/one/A.java', 'shop/two/B.java']);
    });
});

test('linked folders are read once, without going around in circles', async () => {
    await withProject({ 'code/src/A.java': 'class A {}\n', 'shared/B.java': 'class B {}\n', 'C.java': 'class C {}\n' }, async ({ folder, config }) => {
        const link = (target: string, path: string): Promise<void> => symlink(join(folder, target), join(folder, path), 'junction');
        await link('shared', 'code/src/shared');
        await link('shared', 'code/src/again');
        await link('code/src', 'shared/back');
        await link('.', 'code/src/around');
        const codebase = { ...config.codebases[0]!, path: join(folder, 'code') };
        assert.deepEqual(await filesRead({ ...config, codebases: [codebase] }), ['shop/src/A.java', 'shop/src/again/B.java']);
    });
});

test('a file under two source roots is read once, with the deeper root', async () => {
    await withProject({ 'scripts/tools/clean.groovy': 'println 1\n' }, async ({ config }) => {
        const index = await buildIndex(withRoots(config, '.', 'scripts'));
        assert.equal((await sourceFiles(withRoots(config, '.', 'scripts'))).length, 1);
        assert.deepEqual([...index.keys()], ['tools.clean']);
    });
});

test('a path that is shown never says where the code lies on this computer', async () => {
    const config: Config = { rulePacks: 'auto', codebases: [{ name: 'shop', path: join(tmpdir(), 'work', 'shop'), sourceRoots: ['.', '../shared'], packages: [], extensions: ['.java'] }] };
    assert.equal(repoRelative(config, join(tmpdir(), 'work', 'shop', '..data', 'A.java')), 'shop/..data/A.java');
    assert.equal(repoRelative(config, join(tmpdir(), 'work', 'shared', 'b', 'B.java')), 'shop/shared/b/B.java');
    assert.equal(repoRelative(config, join(tmpdir(), 'elsewhere', 'C.java')), 'C.java');
    if (process.platform === 'win32') {
        const onDrives: Config = { ...config, codebases: [{ ...config.codebases[0]!, name: 'a', path: 'C:\\work\\a' }, { ...config.codebases[0]!, name: 'b', path: 'D:\\work\\b' }] };
        assert.equal(repoRelative(onDrives, 'D:\\work\\b\\src\\X.java'), 'b/src/X.java');
        assert.equal(repoRelative(onDrives, 'E:\\other\\Y.java'), 'Y.java');
    }
});

test('a half-written file still lists its class', async () => {
    await withProject({
        'Open.java': 'package shop;\npublic class Open {\n    void go() {}\n    void half(',
        'Ended.java': 'package shop;\nclass Ended {\n    void go()',
        'Large.java': `package shop;\nclass Large {\n${'    void go() { a.b(1); }\n'.repeat(200)}    void half(`,
    }, async ({ config }) => {
        assert.deepEqual([...(await buildIndex(config)).keys()].sort(), ['shop.Ended', 'shop.Large', 'shop.Open']);
    });
});

test('a file that is too large to be code is left out, and the others are read', async () => {
    await withProject({ 'Data.java': `class Data {}\n//${' '.repeat(17 * 1024 * 1024)}`, 'A.java': 'class A {}\n' }, async ({ config }) => {
        assert.deepEqual([...(await buildIndex(config)).keys()], ['A']);
    });
});
