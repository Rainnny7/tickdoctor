/**
 * Knows which file holds a class, and keeps that between runs.
 *
 * Only the outermost classes are listed. What is inside a file is read when a frame
 * points to it, so the list stays small and holds little that a better reader would change.
 *
 * @author Braydon (Rainnny)
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { NO_SOURCE, type SourceLookup } from '../core/format/source.ts';
import type { Config } from '../core/format/types.ts';
import { homeFolder } from '../files/home.ts';
import { eachOf, readAround, repoRelative, sourceFiles, textOf, type Found } from './files.ts';
import { locator } from './locate.ts';
import { groovyTypes, linesOf } from './read/groovy.ts';
import { languageOf, readSource } from './read/read.ts';

/** Raise this whenever the reader names other classes than before, or the saved list changes its shape. */
const INDEX_VERSION = 2;

/** The files that declare each class, in the order of the config. */
export type SourceIndex = Map<string, string[]>;

/**
 * A Groovy file without a class still becomes one: GroovyScriptEngine names it after
 * its path below the script root, so tools/cleanup.groovy runs as `tools.cleanup`.
 */
function scriptName({ root, file }: Found): string {
    return relative(root, file).replace(/\.[^./\\]+$/, '').split(sep).join('.');
}

async function classesIn(found: Found): Promise<string[]> {
    const text = await textOf(found.file);
    if (text === null) {
        return [];
    }
    if (languageOf(found.file) === 'groovy') {
        return [...groovyTypes(linesOf(text)).keys(), scriptName(found)];
    }
    const names: string[] = [];
    for (const { name, within } of readSource(text, found.file)?.types ?? []) {
        // a dollar alone does not make a class an inner one
        if (within === null && !names.some((outer) => name.startsWith(`${outer}$`))) {
            names.push(name);
        }
    }
    // the parts of a Kotlin class made from several files, which callers see as one
    return names.flatMap((name) => (name.includes('__') ? [name, name.slice(0, name.indexOf('__'))] : [name]));
}

/** Reads every source file and lists its classes. */
export async function buildIndex(config: Config): Promise<SourceIndex> {
    return indexOf(await sourceFiles(config));
}

async function indexOf(files: Found[]): Promise<SourceIndex> {
    const index: SourceIndex = new Map();
    const classes = await eachOf(files, classesIn);
    classes.forEach((names, i) => {
        const { file } = files[i]!;
        for (const name of new Set(names)) {
            const known = index.get(name);
            if (!known) {
                index.set(name, [file]);
            } else if (!known.includes(file)) {
                known.push(file);
            }
        }
    });
    return index;
}

const cacheFile = (): string => join(homeFolder(), 'source-index.json');

/** Changes with the path, size and date of any file. Cheap enough to work out on every run. */
async function signature(files: Found[]): Promise<string> {
    const hash = createHash('sha1');
    const lines = await eachOf(files, async ({ root, file }) => {
        const { size, mtimeMs } = await stat(file).catch(() => ({ size: 0, mtimeMs: 0 }));
        return `${root}\0${file}\0${size}\0${mtimeMs}\n`;
    });
    return hash.update(lines.join('')).digest('hex');
}

/** With no codebases the index is empty and the cache is left alone, so such a run does not wipe it. */
export async function loadIndex(config: Config, { refresh = false }: { refresh?: boolean } = {}): Promise<SourceIndex> {
    if (!config.codebases.length) {
        return new Map();
    }
    const files = await sourceFiles(config);
    const state = await signature(files);
    if (!refresh) {
        try {
            const saved = JSON.parse(await readFile(cacheFile(), 'utf8')) as { version?: number; signature: string; classes: Array<[string, string[]]> };
            if (saved.version === INDEX_VERSION && saved.signature === state) {
                return new Map(saved.classes);
            }
        } catch {
            // no usable cache, so read the files again
        }
    }
    const index = await indexOf(files);
    try {
        await mkdir(homeFolder(), { recursive: true });
        await writeFile(cacheFile(), JSON.stringify({ version: INDEX_VERSION, signature: state, classes: [...index] }));
    } catch {
        // the cache saves time and nothing depends on it
    }
    return index;
}

/** Lets the core look up frames in the user's files. */
export function sourceLookup(config: Config, index: SourceIndex): SourceLookup {
    if (!index.size) {
        return NO_SOURCE;
    }
    const locate = locator(index);
    return {
        async locate(frame) {
            const found = await locate(frame);
            return found && { ...found, repoPath: repoRelative(config, found.file) };
        },
        readAround,
    };
}
