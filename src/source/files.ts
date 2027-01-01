/**
 * Finds and reads the source files that a config names.
 *
 * @author Braydon (Rainnny)
 */
import type { Dirent } from 'node:fs';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { SourceLine } from '../core/format/source.ts';
import type { Config } from '../core/format/types.ts';
import { decodeText } from '../files/text.ts';

const SKIP = new Set(['.git', 'node_modules', '.idea', '.gradle']);
/** What Gradle and Maven call their output, which are names that packages have too. */
const OUTPUT = new Set(['build', 'target']);
/** In the standard layout all that is below here is a package. */
const SOURCE_SET = /[/\\]src[/\\][^/\\]+[/\\](?:java|kotlin|groovy)[/\\]/;
const BUILD_FILE = /^(?:pom\.xml|build\.xml|build\.sbt|.+\.gradle(?:\.kts)?)$/;
/** What output holds, for a module that is built by a file in another folder. */
const OUTPUT_HOLDS = new Set(['classes', 'generated', 'generated-sources', 'intermediates', 'libs', 'maven-status', 'tmp']);
/** Files read at once. More gains nothing and can run out of file handles. */
const AT_ONCE = 32;
/** What is larger is data and no code someone wrote, and its tokens can fill the memory. */
const MAX_BYTES = 16 * 1024 * 1024;

export interface Found {
    file: string;
    /** The source root the file was found under, which is the package root. */
    root: string;
}

/** A file with its path without links, which tells whether two paths are one file. */
interface Reached {
    file: string;
    real: string;
}

interface Folder {
    path: string;
    /** The path without links. */
    real: string;
}

/** What a folder needs to know about the one it is in. */
interface Parent {
    hasBuildFile: boolean;
    inRepository: boolean;
    /** Reached through a link, which someone made on purpose. */
    linked: boolean;
}

/** One walk through a source root. */
interface Walk {
    /** Real paths of the folders already read, so that links cannot lead around in circles. */
    visited: Set<string>;
    links: Array<{ path: string; parent: Parent }>;
}

/** Whether a path is the folder or lies below it. */
function isInside(folder: string, path: string): boolean {
    const inside = relative(folder, path);
    return inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/**
 * Whether a `.git` below another repository marks code that is not part of it: a worktree, and
 * unless a link leads there any other checkout. A submodule is part of it.
 */
async function isOtherCheckout(git: Dirent, folder: string, linked: boolean): Promise<boolean> {
    if (git.isDirectory()) {
        return !linked;
    }
    const target = /^gitdir:(.*)$/m.exec((await textOf(join(folder, git.name))) ?? '')?.[1]?.trim();
    if (target === undefined) {
        return false;
    }
    const isWorktree = /[/\\]worktrees[/\\][^/\\]+[/\\]?$/.test(target);
    return isWorktree || (!linked && !/[/\\]modules[/\\]/.test(target));
}

function isBuildOutput(path: string, entries: Dirent[], parent: Parent): boolean {
    return OUTPUT.has(basename(path)) && !SOURCE_SET.test(path + sep) &&
        (parent.hasBuildFile || entries.some((entry) => entry.isDirectory() && OUTPUT_HOLDS.has(entry.name)));
}

/**
 * The files of a folder and of those in it. Links to folders are only noted, and followed later.
 * A source root is read whatever it is called and holds.
 */
async function filesIn({ path, real }: Folder, parent: Parent, walk: Walk, isRoot = false): Promise<Reached[]> {
    if (walk.visited.has(real)) {
        return [];
    }
    walk.visited.add(real);
    let entries;
    try {
        entries = await readdir(path, { withFileTypes: true });
    } catch {
        return []; // a root that does not exist, which the caller reports, or a folder that may not be read
    }
    const git = entries.find((entry) => entry.name === '.git');
    if (!isRoot && (isBuildOutput(path, entries, parent) || (git && parent.inRepository && (await isOtherCheckout(git, path, parent.linked))))) {
        return [];
    }
    const here: Parent = {
        // asked only where it can matter, as most folders hold neither name
        hasBuildFile: entries.some((entry) => OUTPUT.has(entry.name)) && entries.some((entry) => BUILD_FILE.test(entry.name)),
        inRepository: git !== undefined || parent.inRepository,
        linked: false,
    };
    const follow = async (child: Folder): Promise<Reached[]> => {
        const target = await stat(child.path).catch(() => null);
        if (target?.isDirectory()) {
            walk.links.push({ path: child.path, parent: { ...here, linked: true } });
            return [];
        }
        return target ? [{ file: child.path, real: await realpath(child.path).catch(() => child.real) }] : [];
    };
    // only what has to be waited for gets a promise: one for every file makes the walk several times slower
    const inside = entries.filter((entry) => !SKIP.has(entry.name)).map((entry): Reached | Promise<Reached[]> => {
        const file = join(path, entry.name);
        const child = { path: file, real: real === path ? file : join(real, entry.name) };
        if (entry.isDirectory()) {
            return filesIn(child, here, walk);
        }
        return entry.isSymbolicLink() ? follow(child) : { file, real: child.real };
    });
    return (await Promise.all(inside)).flat();
}

/** Whether a folder between the codebase and a source root, without the root itself, is a repository. */
async function isInRepository(codebase: string, root: string): Promise<boolean> {
    for (let folder = dirname(root); isInside(codebase, folder); folder = dirname(folder)) {
        if (await stat(join(folder, '.git')).then(() => true, () => false)) {
            return true;
        }
        if (folder === dirname(folder)) {
            break;
        }
    }
    return false;
}

/** All files of a source root, those behind links to folders too. */
async function filesOfRoot(codebase: string, root: string): Promise<Reached[]> {
    const real = await realpath(root).catch(() => null);
    if (real === null) {
        return [];
    }
    const walk: Walk = { visited: new Set(), links: [] };
    const around: Parent = { hasBuildFile: false, inRepository: await isInRepository(codebase, root), linked: false };
    const found = await filesIn({ path: root, real }, around, walk, true);
    // one at a time and in the order of their names, so that the same path wins on every run.
    // The list grows while it is read, by the links behind links
    for (let i = 0; i < walk.links.length; i++) {
        const { path, parent } = walk.links[i]!;
        const target = await realpath(path).catch(() => null);
        // a link to a folder around the root would read all that happens to lie beside the code
        if (target !== null && !isInside(target, real)) {
            found.push(...(await filesIn({ path, real: target }, parent, walk)));
        }
    }
    return found;
}

/** Every source file once, in the order of the config and then of the folders. */
export async function sourceFiles(config: Config): Promise<Found[]> {
    const roots = config.codebases.flatMap(({ path, sourceRoots, extensions }) => sourceRoots.map((root) => ({ codebase: path, root: join(path, root), extensions })));
    const found = await Promise.all(roots.map(async ({ codebase, root, extensions }) =>
        (await filesOfRoot(codebase, root)).filter(({ file }) => extensions.some((extension) => file.endsWith(extension))).map((reached) => ({ ...reached, root }))));
    // roots can overlap and links can lead to the same place. The deeper root says better where packages begin
    const files = new Map<string, Found>();
    for (const { file, real, root } of found.flat()) {
        const known = files.get(real);
        if (!known || root.length > known.root.length) {
            files.set(real, { file, root });
        }
    }
    return [...files.values()];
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

/** The text of a file with a line feed at the end of every line. */
function sourceText(bytes: Buffer): string {
    // the shared reader knows the byte order that Windows writes, and this is the other one
    const text = bytes[0] === 0xfe && bytes[1] === 0xff ? new TextDecoder('utf-16be').decode(bytes) : decodeText(bytes);
    // javac and kotlinc also take CR alone for the end of a line, and all that reads the text counts line feeds
    return text.includes('\n') ? text : text.replaceAll('\r', '\n');
}

/** The text of a file, or null when it cannot be read or is too large to be code. */
export async function textOf(file: string): Promise<string | null> {
    try {
        const bytes = await readFile(file);
        return bytes.length > MAX_BYTES ? null : sourceText(bytes);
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

const withSlashes = (path: string): string => path.split(sep).join('/');

/** The path shown to people, which begins with the name of the codebase and never says where that lies. */
export function repoRelative(config: Config, file: string): string {
    for (const { name, path } of config.codebases) {
        if (isInside(path, file)) {
            return `${name}/${withSlashes(relative(path, file))}`;
        }
    }
    // a source root can lie outside its codebase, as `../shared` does
    for (const { name, path, sourceRoots } of config.codebases) {
        for (const root of sourceRoots.map((sourceRoot) => join(path, sourceRoot))) {
            if (isInside(root, file)) {
                return [name, basename(root), withSlashes(relative(root, file))].filter(Boolean).join('/');
            }
        }
    }
    return basename(file);
}
