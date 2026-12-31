/**
 * Names the state of the analysis. A newer spark-reader can judge the same report
 * differently, and that must not look like a change of the server.
 *
 * @author Braydon (Rainnny)
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Codebase } from '../core/format/types.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** What judges a report. */
const FOLDERS = ['src/core', 'rules'];
/** These read finished results, so a change in them judges no report differently. */
const LATER = ['src/core/compare/', 'src/core/trends/'];
const LENGTH = 16;

let digest: Promise<string> | undefined;

async function hashAnalysis(): Promise<string> {
    const files: string[] = [];
    for (const folder of FOLDERS) {
        for (const entry of await readdir(join(ROOT, folder), { recursive: true, withFileTypes: true })) {
            const file = relative(ROOT, join(entry.parentPath, entry.name)).split(sep).join('/');
            if (entry.isFile() && !LATER.some((later) => file.startsWith(later))) {
                files.push(file);
            }
        }
    }
    const hash = createHash('sha256');
    for (const file of files.sort()) {
        // a checkout on Windows may have other line endings than one elsewhere
        hash.update(`${file}\n${(await readFile(join(ROOT, file), 'utf8')).replaceAll('\r\n', '\n')}\0`);
    }
    return hash.digest('hex').slice(0, LENGTH);
}

/**
 * A short hash of the code and rules that make a result. The user's own packages
 * count too when a config names some, because they get rows of their own. The paths
 * of the source do not, since they only add links.
 */
export async function analysisDigest(codebases: Codebase[] = []): Promise<string> {
    const code = await (digest ??= hashAnalysis());
    return codebases.length === 0 ? code
        : createHash('sha256').update(JSON.stringify([code, codebases.map(({ name, packages, exclude = [] }) => [name, packages, exclude])])).digest('hex').slice(0, LENGTH);
}
