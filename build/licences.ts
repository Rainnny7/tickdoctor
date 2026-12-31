/**
 * Collects the licences of the packages inside a bundle, which have to come with
 * every copy of them.
 *
 * @author Braydon (Rainnny)
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Metafile } from 'esbuild';
import { ROOT } from './shipped.ts';

/** The licence texts of all packages that ended up in the bundle. Throws if one has none. */
export async function bundledLicences(metafile: Metafile): Promise<string> {
    const used = new Set<string>();
    for (const output of Object.values(metafile.outputs)) {
        for (const [input, { bytesInOutput }] of Object.entries(output.inputs)) {
            const folder = /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(input)?.[0];
            if (folder && bytesInOutput > 0) {
                used.add(folder);
            }
        }
    }
    const texts = await Promise.all([...used].sort().map(async (folder) => {
        const { name, version, license } = JSON.parse(await readFile(join(ROOT, folder, 'package.json'), 'utf8')) as Record<string, string>;
        const file = (await readdir(join(ROOT, folder))).find((entry) => /^licen[cs]e/i.test(entry));
        if (!file) {
            throw new Error(`${name} comes with no licence text`);
        }
        return `${name} ${version} (${license})\n\n${(await readFile(join(ROOT, folder, file), 'utf8')).replaceAll('\r\n', '\n').trim()}`;
    }));
    return texts.join(`\n\n${'-'.repeat(72)}\n\n`);
}
