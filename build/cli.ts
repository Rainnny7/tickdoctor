#!/usr/bin/env node
/**
 * Writes dist/tickdoctor.mjs: the whole command in one file that needs nothing but
 * Node.js. The npm package and the download of a release are both this file.
 *
 * @author Braydon (Rainnny)
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { build } from 'esbuild';
import { bundledLicences } from './licences.ts';
import { packageVersion, ROOT, shippedFiles } from './shipped.ts';

const OUTPUT = join(ROOT, 'dist', 'tickdoctor.mjs');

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
    banner: { js: `// TickDoctor ${packageVersion()} · GPL-3.0-or-later · https://github.com/Rainnny7/tickdoctor\n// The licences of the packages inside are at the end of this file.\nimport { createRequire as createRequireForBundle } from 'node:module';\nconst require = createRequireForBundle(import.meta.url);` },
    plugins: [shippedFiles(['docs/result.schema.json', 'package.json'])],
});
const licences = (await bundledLicences(metafile)).replaceAll('*/', '* /');
await mkdir(join(ROOT, 'dist'), { recursive: true });
await writeFile(OUTPUT, `${outputFiles[0]!.text}\n/*\nPackages inside this file\n\n${licences}\n*/\n`, { mode: 0o755 });
process.stdout.write(`dist/tickdoctor.mjs · ${Math.round(outputFiles[0]!.contents.length / 1024)} KB\n`);
