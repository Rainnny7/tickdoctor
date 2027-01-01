/**
 * The saved results, one folder for each server name the owner chose and one
 * JSON file for each report. Nothing here follows a link out of that folder, and
 * only files the store wrote are ever removed.
 *
 * @author Braydon (Rainnny)
 */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { cleanText } from '../core/result/clean.ts';
import type { ReportResult } from '../core/result/types.ts';
import { homeFolder } from '../files/home.ts';
import { FORMAT, isOwnFile, readEntry, type SavedResult } from './entry.ts';

export type { SavedResult } from './entry.ts';

const SERVER_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,39}$/;
/** Names Windows keeps for devices, which no folder can have. */
const RESERVED = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;
const ID = /^\d{8}-\d{6}-(?:time|lock-wait|allocation|heap|health|unknown)$/;
/** What an interrupted save leaves behind. */
const UNFINISHED = /^\d{8}-\d{6}-[a-z-]+\.json\.[\da-f-]{36}\.tmp$/;

/** Starts the name of a saved result where a report is asked for. */
const REFERENCE = 'saved:';

/** The results of one server, the earliest recording first, and notes on files that could not be read. */
export interface ServerHistory {
    server: string;
    entries: SavedResult[];
    notes: string[];
}

export interface Saved {
    server: string;
    id: string;
    file: string;
    /** The report was saved before, and that entry is gone now. */
    replaced: boolean;
}

export interface Removed {
    removed: string[];
    /** What is in the folder of the server but was not written by the store. */
    left: string[];
}

/** Where the history is. */
export const historyFolder = (): string => join(homeFolder(), 'history');

/** Throws unless the name can be the folder of a server on every system. */
export function checkServerName(name: string): void {
    if (!SERVER_NAME.test(name) || RESERVED.test(name)) {
        throw new Error(`"${cleanText(name, 60)}" cannot be a server name. Use up to 40 letters, digits, - and _, not starting with -, and not a name Windows reserves such as con or nul.`);
    }
}

const reasonOf = (error: unknown): string => {
    // the message of a system error holds the path, and with it the name of an account
    const { code, message } = error as NodeJS.ErrnoException;
    return code === undefined ? message : `it could not be opened (${code})`;
};

const missing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** What is at a path, without following a link. Null when there is nothing. */
async function kindOf(path: string): Promise<'file' | 'folder' | 'other' | null> {
    try {
        const stats = await lstat(path);
        return stats.isFile() ? 'file' : stats.isDirectory() ? 'folder' : 'other';
    } catch (error) {
        if (missing(error)) {
            return null;
        }
        throw error;
    }
}

async function namesIn(folder: string): Promise<string[]> {
    try {
        return (await readdir(folder)).sort();
    } catch (error) {
        if (missing(error)) {
            return [];
        }
        throw error;
    }
}

/** The folder of a server, under the name it was first saved with. Names differ by more than case. */
async function folderOf(name: string): Promise<{ server: string; folder: string; exists: boolean }> {
    checkServerName(name);
    const root = historyFolder();
    const server = (await namesIn(root)).find((entry) => entry.toLowerCase() === name.toLowerCase()) ?? name;
    const folder = join(root, server);
    const kind = await kindOf(folder);
    if (kind !== null && kind !== 'folder') {
        throw new Error(`${folder} is a link or a file, not a folder of the history, so it is not touched`);
    }
    return { server, folder, exists: kind === 'folder' };
}

/**
 * A time recording that ended at `2026-12-05T02:50:54.150Z` is `20261205-025054-time`. A profiler
 * that keeps running can be saved again and again, and only the end tells those apart.
 */
function idOf({ report }: ReportResult): string {
    const time = new Date(report.endedAt ?? report.startedAt ?? NaN);
    if (Number.isNaN(time.getTime())) {
        throw new Error('this report does not say when it was made, so it has no place in a history. Nothing was saved.');
    }
    const [date, clock] = time.toISOString().split('T') as [string, string];
    const id = `${date.replaceAll('-', '')}-${clock.slice(0, 8).replaceAll(':', '')}-${report.kind}`;
    if (!ID.test(id)) {
        throw new Error('this report has a time or kind that a history cannot hold. Nothing was saved.');
    }
    return id;
}

/**
 * Gives entries that were named by the start of their recording the name they get now. The
 * newest go first: an end is never before its start, so each frees the name the next may need.
 */
async function renameOld(folder: string): Promise<void> {
    for (const fileName of (await namesIn(folder)).reverse()) {
        const path = join(folder, fileName);
        const id = fileName.replace(/\.json$/, '');
        if (id === fileName || !ID.test(id) || await kindOf(path) !== 'file') {
            continue;
        }
        let wanted: string;
        try {
            wanted = `${idOf(readEntry(id, await readFile(path)).result)}.json`;
        } catch {
            // what cannot be read stays as it is, and the list names it
            continue;
        }
        const target = join(folder, wanted);
        const kind = wanted === fileName ? 'other' : await kindOf(target);
        if (kind === null || (kind === 'file' && isOwnFile(await readFile(target)))) {
            await rename(path, target);
        }
    }
}

/** Saves a result under a server name. Saving the same report again replaces the entry. */
export async function saveResult(name: string, result: ReportResult): Promise<Saved> {
    const { server, folder } = await folderOf(name);
    const id = idOf(result);
    const file = join(folder, `${id}.json`);
    const content = JSON.stringify({ format: FORMAT, version: 1, savedAt: new Date().toISOString(), result: { ...result, private: null } });
    await mkdir(folder, { recursive: true });
    await renameOld(folder);
    const kind = await kindOf(file);
    if (kind !== null && (kind !== 'file' || !isOwnFile(await readFile(file)))) {
        throw new Error(`${file} exists and TickDoctor did not write it, so it is not overwritten. Nothing was saved.`);
    }
    // written beside it first, so that an interrupted save leaves no broken entry
    const unfinished = `${file}.${randomUUID()}.tmp`;
    try {
        await writeFile(unfinished, content, { flag: 'wx' });
        await rename(unfinished, file);
    } finally {
        await rm(unfinished, { force: true });
    }
    return { server, id, file, replaced: kind !== null };
}

/** The history of one server, or null when nothing was saved under the name. */
export async function readServer(name: string): Promise<ServerHistory | null> {
    const { server, folder, exists } = await folderOf(name);
    if (!exists) {
        return null;
    }
    const entries: SavedResult[] = [];
    const notes: string[] = [];
    for (const fileName of await namesIn(folder)) {
        if (UNFINISHED.test(fileName)) {
            continue;
        }
        const path = join(folder, fileName);
        const id = fileName.replace(/\.json$/, '');
        try {
            if (id === fileName || !ID.test(id) || await kindOf(path) !== 'file') {
                throw new Error('TickDoctor did not write it');
            }
            entries.push(readEntry(id, await readFile(path)));
        } catch (error) {
            notes.push(`skipped ${cleanText(`${server}/${fileName}`, 300)}: ${reasonOf(error)}`);
        }
    }
    const time = ({ result }: SavedResult): number => Date.parse(result.report.endedAt ?? result.report.startedAt ?? '') || 0;
    entries.sort((a, b) => time(a) - time(b) || a.id.localeCompare(b.id));
    return { server, entries, notes };
}

/** Whether something named as a report means one of the store. */
export const isReference = (named: string): boolean => named.toLowerCase().startsWith(REFERENCE);

/** The result behind `saved:<server>/<id>`. Its parts are checked as a name and an id, so it never works as a path. */
export async function readReference(reference: string): Promise<ReportResult> {
    const [name, id, ...rest] = reference.slice(REFERENCE.length).split('/');
    if (name === undefined || id === undefined || rest.length) {
        throw new Error('a saved result is named saved:<server>/<id>, as `history <server>` lists them');
    }
    const { server, folder, exists } = await folderOf(name);
    const file = join(folder, `${id}.json`);
    if (!exists || !ID.test(id) || await kindOf(file) !== 'file') {
        throw new Error(`${server} has no saved result ${cleanText(id, 60)}. See: tickdoctor history ${server}`);
    }
    try {
        return readEntry(id, await readFile(file)).result;
    } catch (error) {
        throw new Error(`the saved result ${id} of ${server} cannot be read: ${reasonOf(error)}`, { cause: error });
    }
}

/** Every server with a history. */
export async function listServers(): Promise<{ servers: ServerHistory[]; notes: string[] }> {
    const root = historyFolder();
    const servers: ServerHistory[] = [];
    const notes: string[] = [];
    for (const name of await namesIn(root)) {
        if (!SERVER_NAME.test(name) || RESERVED.test(name) || await kindOf(join(root, name)) !== 'folder') {
            notes.push(`skipped ${cleanText(name, 300)}: it is not a folder of a server`);
            continue;
        }
        const history = (await readServer(name))!;
        servers.push(history);
        notes.push(...history.notes);
    }
    return { servers, notes };
}

async function removeIfOwn(path: string): Promise<boolean> {
    if (await kindOf(path) !== 'file' || !isOwnFile(await readFile(path))) {
        return false;
    }
    await rm(path);
    return true;
}

/** Removes the folder of a server once nothing is left in it. */
async function removeIfEmpty(folder: string): Promise<void> {
    if ((await namesIn(folder)).length === 0) {
        await rmdir(folder);
    }
}

/** Removes one saved result and returns its file. */
export async function deleteResult(name: string, id: string): Promise<string> {
    const { server, folder, exists } = await folderOf(name);
    const file = join(folder, `${id}.json`);
    if (!exists || !ID.test(id) || await kindOf(file) === null) {
        throw new Error(`${server} has no saved result ${cleanText(id, 60)}. See: tickdoctor history ${server}`);
    }
    if (!await removeIfOwn(file)) {
        throw new Error(`${file} was not written by TickDoctor, so it is not removed`);
    }
    await removeIfEmpty(folder);
    return file;
}

/** Removes every saved result of a server, and its folder when nothing else is in it. */
export async function deleteServer(name: string): Promise<Removed> {
    const { server, folder, exists } = await folderOf(name);
    if (!exists) {
        throw new Error(`there is no history for ${server}`);
    }
    const removed: string[] = [];
    const left: string[] = [];
    for (const fileName of await namesIn(folder)) {
        const path = join(folder, fileName);
        let own = false;
        if (UNFINISHED.test(fileName) && await kindOf(path) === 'file') {
            await rm(path);
            own = true;
        } else if (ID.test(fileName.replace(/\.json$/, '')) && fileName.endsWith('.json')) {
            own = await removeIfOwn(path);
        }
        (own ? removed : left).push(cleanText(path, 500));
    }
    await removeIfEmpty(folder);
    return { removed, left };
}
