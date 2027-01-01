/**
 * Writes made-up source files to a temporary codebase, for tests that look things up in it.
 *
 * @author Braydon (Rainnny)
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import type { Config } from '../../src/core/format/types.ts';

const SOURCE = new Set(['.java', '.kt', '.kts', '.groovy']);

export interface SourceProject {
    folder: string;
    config: Config;
}

/** Runs a test with the files, given by path below the source root, and removes them afterwards. */
export async function withProject(files: Record<string, string | Uint8Array>, run: (project: SourceProject) => Promise<void>): Promise<void> {
    const folder = await mkdtemp(join(tmpdir(), 'tickdoctor-source-'));
    try {
        for (const [path, text] of Object.entries(files)) {
            await mkdir(dirname(join(folder, path)), { recursive: true });
            await writeFile(join(folder, path), text);
        }
        // build files and `.git` can lie between the sources, and are no source
        const extensions = [...new Set(Object.keys(files).map((path) => extname(path)))].filter((extension) => SOURCE.has(extension));
        await run({ folder, config: { rulePacks: 'auto', codebases: [{ name: 'shop', path: folder, sourceRoots: ['.'], packages: ['shop.'], extensions }] } });
    } finally {
        await rm(folder, { recursive: true, force: true });
    }
}
