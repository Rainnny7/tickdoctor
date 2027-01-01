/**
 * What has to come with every copy: the licences inside the single file and beside the
 * page, and the files that the shipped documents link to.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildCli } from '../build/cli.ts';
import { buildPage } from '../build/web.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = async (name: string): Promise<string> => (await readFile(join(ROOT, name), 'utf8')).replaceAll('\r\n', '\n');

test('the single file and the page carry the notice and the whole licence', async () => {
    const notice = await read('NOTICE');
    const licence = await read('LICENSE');
    const copies = { 'tickdoctor.mjs': (await buildCli()).text, 'licences.txt': (await buildPage())['licences.txt']! };
    for (const [name, text] of Object.entries(copies)) {
        assert.ok(text.includes(notice.trimEnd()), `${name} lacks NOTICE`);
        // the end of a comment cannot stand inside the comment of the single file
        assert.ok(text.includes(licence.trimEnd().replaceAll('*/', '* /')), `${name} lacks LICENSE`);
    }
});

test('every relative link in a shipped document leads to a shipped file', async () => {
    const { files } = JSON.parse(await read('package.json')) as { files: string[] };
    // npm adds these to every package
    const shipped = [...files, 'README.md', 'LICENSE', 'package.json'];
    const documents = ['README.md', ...(await readdir(join(ROOT, 'docs'))).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`)];
    for (const document of documents) {
        for (const [, link] of (await read(document)).matchAll(/\]\((?![a-z]+:|#)([^)#]+)/g)) {
            const target = posix.join(dirname(document), link!).replace(/\/$/, '');
            assert.ok(shipped.some((entry) => target === entry || target.startsWith(`${entry}/`)), `${document} links to ${target}, which is not in the package`);
        }
    }
});
