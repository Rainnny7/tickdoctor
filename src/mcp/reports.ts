/**
 * Loads and judges reports for the tools, and keeps the last ones, since an agent
 * asks several questions about the same report.
 *
 * @author Braydon (Rainnny)
 */
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { load } from '../cli/fetch.ts';
import { looksSaved, readSaved } from '../history/entry.ts';
import { isReference, readReference } from '../history/store.ts';
import { judgeReport, withoutPaths, type OpenReport } from '../report/judge.ts';
import { parseTarget, type Target } from '../report/target.ts';

/** Room for several of the largest reports seen. */
const MAX_KEPT_BYTES = 512 * 1024 * 1024;

async function open(target: Target): Promise<OpenReport> {
    const { buffer, type } = await load(target);
    if (target.kind === 'file' && looksSaved(buffer)) {
        try {
            return withoutPaths(readSaved(buffer));
        } catch (error) {
            throw new Error(`this file looks like a saved result, but ${(error as Error).message}`, { cause: error });
        }
    }
    return judgeReport(buffer, type);
}

/**
 * Makes the function that opens a report by link, code or path, or a result of the
 * history by `saved:<server>/<id>`. It forgets the ones
 * not used for longest. `sparkOnly` is for callers that pass on what others wrote.
 */
export function createReports({ maxBytes = MAX_KEPT_BYTES, sparkOnly = true } = {}): (named: string) => Promise<OpenReport> {
    // a Map keeps the order of insertion, so the first is the one not used for longest
    const kept = new Map<string, { report: Promise<OpenReport>; bytes: number }>();

    const makeRoom = (): void => {
        let total = [...kept.values()].reduce((sum, { bytes }) => sum + bytes, 0);
        for (const [key, { bytes }] of kept) {
            if (total <= maxBytes) {
                break;
            }
            kept.delete(key);
            total -= bytes;
        }
    };

    return async (named) => {
        if (isReference(named.trim())) {
            return withoutPaths(await readReference(named.trim()));
        }
        const target = parseTarget(named.trim(), { sparkOnly });
        let key = target.code;
        if (target.kind === 'file') {
            // a file that was written again is another report
            const info = await stat(target.path).catch(() => null);
            key = `${resolve(target.path)}\n${info?.mtimeMs}\n${info?.size}`;
        }
        let entry = kept.get(key);
        kept.delete(key);
        if (!entry) {
            const created = { report: open(target), bytes: 0 };
            entry = created;
            created.report.then(({ bytes }) => {
                created.bytes = bytes;
                makeRoom();
            }, () => {
                if (kept.get(key) === created) {
                    kept.delete(key);
                }
            });
        }
        kept.set(key, entry);
        return entry.report;
    };
}
