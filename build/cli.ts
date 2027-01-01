#!/usr/bin/env node
/**
 * Writes dist/tickdoctor.mjs: the whole command in one file that needs nothing but
 * Node.js. The npm package and the download of a release are both this file.
 *
 * @author Braydon (Rainnny)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { build } from 'esbuild';
import { bundledLicences, ownLicence } from './licences.ts';
import { packageVersion, ROOT, shippedFiles } from './shipped.ts';

const OUTPUT = join(ROOT, 'dist', 'tickdoctor.mjs');

/** The text of the single file, with the size of its code in bytes. */
export async function buildCli(): Promise<{ text: string; codeBytes: number }> {
    const { outputFiles, metafile } = await build({
        absWorkingDir: ROOT,
        entryPoints: ['src/cli/cli.ts'],
        outfile: OUTPUT,
        bundle: true,
        write: false,
        metafile: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        // readable on purpose: people should be able to see what they run
        minify: false,
        legalComments: 'none',
        // some packages load Node's own modules with require, which an ES module lacks
        banner: { js: `// TickDoctor ${packageVersion()} · GPL-3.0-or-later · https://github.com/Rainnny7/tickdoctor\n// Its licence and those of the packages inside are at the end of this file.\nimport { createRequire as createRequireForBundle } from 'node:module';\nconst require = createRequireForBundle(import.meta.url);` },
        plugins: [shippedFiles(['docs/result.schema.json', 'package.json'])],
    });
    const licences = `${await ownLicence()}\n\n${'-'.repeat(72)}\n\nPackages inside this file\n\n${await bundledLicences(metafile)}`.replaceAll('*/', '* /');
    return { text: `${outputFiles[0]!.text}\n/*\n${licences}\n*/\n`, codeBytes: outputFiles[0]!.contents.length };
}

if (process.argv[1]?.endsWith(`build${sep}cli.ts`)) {
    const { text, codeBytes } = await buildCli();
    await mkdir(join(ROOT, 'dist'), { recursive: true });
    await writeFile(OUTPUT, text, { mode: 0o755 });
    process.stdout.write(`dist/tickdoctor.mjs · ${Math.round(codeBytes / 1024)} KB\n`);
}
