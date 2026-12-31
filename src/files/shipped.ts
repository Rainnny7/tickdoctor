/**
 * Everything the program reads from its own folder. Only this module does so,
 * because a bundle has no such folder: build/shipped.ts puts one with the contents
 * in its place.
 *
 * @author Braydon (Rainnny)
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
/** What judges a report. */
const FOLDERS = ['src/core', 'rules'];
/** These read finished results, so a change in them judges no report differently. */
const LATER = ['src/core/compare/', 'src/core/trends/'];
/** How much of a hash is enough to tell states apart. */
export const HASH_LENGTH = 16;

/** The text of a file that comes with the program, by its path from the root of the project. */
export const readShipped = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

let state: Promise<string> | undefined;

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
    return hash.digest('hex').slice(0, HASH_LENGTH);
}

/** A short hash of the code and rules that judge a report. */
export const analysisState = (): Promise<string> => (state ??= hashAnalysis());
