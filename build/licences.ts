/**
 * Collects the licences that have to come with every copy of a bundle: TickDoctor's
 * own, and those of the packages inside.
 *
 * @author Braydon (Rainnny)
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Metafile } from 'esbuild';
import { ROOT } from './shipped.ts';

/** The notice and the full licence of TickDoctor itself, which have to come with every copy of it. */
export async function ownLicence(): Promise<string> {
    const texts = await Promise.all(['NOTICE', 'LICENSE'].map(async (name) => (await readFile(join(ROOT, name), 'utf8')).replaceAll('\r\n', '\n').trimEnd()));
    return texts.join(`\n\n${'-'.repeat(72)}\n\n`);
}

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
