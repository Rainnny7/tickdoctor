/**
 * Opens a file someone has: a report of spark, or a result that TickDoctor saved.
 * Runs in a browser too.
 *
 * @author Braydon (Rainnny)
 */
import { looksSaved, readSaved } from '../history/entry.ts';
import { ReportError } from './errors.ts';
import { judgeReport, withoutPaths, type JudgeOptions, type OpenReport } from './judge.ts';

/** Opens the unpacked bytes of a file. */
export async function openFile(bytes: Uint8Array, options: JudgeOptions = {}): Promise<OpenReport> {
    if (!looksSaved(bytes)) {
        return judgeReport(bytes, null, options);
    }
    try {
        return withoutPaths(readSaved(bytes), true);
    } catch (error) {
        throw new ReportError('saved', `this file looks like a saved result, but ${(error as Error).message}`, { cause: error });
    }
}
