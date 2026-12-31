/**
 * Finds and reads the source files that a config names.
 *
 * @author Braydon (Rainnny)
 */
import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { SourceLine } from '../core/format/source.ts';
import type { Config } from '../core/format/types.ts';

const SKIP = new Set(['.git', 'node_modules', 'target', '.idea', 'build', '.gradle']);
/** Files read at once. More gains nothing and can run out of file handles. */
const AT_ONCE = 32;

export interface Found {
    file: string;
    /** The source root the file was found under, which is the package root. */
    root: string;
}

async function filesIn(folder: string): Promise<string[]> {
    let entries;
    try {
        entries = await readdir(folder, { withFileTypes: true });
    } catch {
        return []; // a root that does not exist, which the caller reports
    }
    const inside = await Promise.all(entries.filter((entry) => !SKIP.has(entry.name)).map((entry) => {
        const path = join(folder, entry.name);
        return entry.isDirectory() ? filesIn(path) : [path];
    }));
    return inside.flat();
}

/** Every source file, in the order of the config and then of the folders. */
export async function sourceFiles(config: Config): Promise<Found[]> {
    const roots = config.codebases.flatMap(({ path, sourceRoots, extensions }) => sourceRoots.map((root) => ({ root: join(path, root), extensions })));
    const found = await Promise.all(roots.map(async ({ root, extensions }) =>
        (await filesIn(root)).filter((file) => extensions.some((extension) => file.endsWith(extension))).map((file): Found => ({ file, root }))));
    return found.flat();
}

/** Runs a task for each item, a few at once, and keeps the order of the results. */
export async function eachOf<Item, Result>(items: Item[], task: (item: Item) => Promise<Result>): Promise<Result[]> {
    const results = new Array<Result>(items.length);
    let next = 0;
    const work = async (): Promise<void> => {
        while (next < items.length) {
            const i = next++;
            results[i] = await task(items[i]!);
        }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, work));
    return results;
}

/** The text of a file, or null when it cannot be read. */
export async function textOf(file: string): Promise<string | null> {
    try {
        return await readFile(file, 'utf8');
    } catch {
        return null;
    }
}

/** The lines around a line. */
export async function readAround(file: string, line: number, context = 4): Promise<SourceLine[]> {
    const lines = (await textOf(file))?.split(/\r?\n/) ?? [];
    const from = Math.max(0, line - 1 - context);
    return lines.slice(from, line + context).map((text, i) => ({ n: from + i + 1, text }));
}

/** The path shown to people, which begins with the name of the codebase. */
export function repoRelative(config: Config, file: string): string {
    for (const { name, path } of config.codebases) {
        const inside = relative(path, file);
        if (!inside.startsWith('..')) {
            return `${name}/${inside.split(sep).join('/')}`;
        }
    }
    return file;
}
