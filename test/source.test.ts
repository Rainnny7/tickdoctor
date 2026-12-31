/**
 * Indexing source files and caching that index.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadIndex } from '../src/source/source.ts';
import type { Config } from '../src/core/format/types.ts';

test('the index cache survives a run with no codebases and notices a file swapped for an older one', async () => {
    const { mkdtemp, rm, stat, utimes } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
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
