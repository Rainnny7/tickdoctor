/**
 * Prints a result that someone saved with `--json` and gave as a file: the short
 * result, one problem as a task, or one minute. Its text comes from the file, so
 * every answer says so.
 *
 * @author Braydon (Rainnny)
 */
import { groupsOf } from '../core/compare/costs.ts';
import { listed } from '../core/findings/wording.ts';
import { cleanText, type ReportResult } from '../core/result/index.ts';
import { CAUTION, diagnosisOf, diagnosisText } from '../report/diagnosis.ts';
import { minuteLines, minutesAt, noMinute, problemList } from '../report/lookup.ts';
import { SAVED_FILE_NOTICE } from '../report/saved.ts';

/** Nothing in a file may steer the terminal, and its line breaks stay. */
const printable = (text: string): string => text.split('\n').map((line) => cleanText(line, 10_000)).join('\n');

export interface SavedOptions {
    explain?: string | undefined;
    at?: string | undefined;
    json?: boolean | undefined;
}

/** The answer to print for a saved result. */
export function renderSaved(result: ReportResult, { explain, at, json }: SavedOptions): string {
    if (json) {
        return JSON.stringify(result, null, 2);
    }
    const [main, ...others] = groupsOf(result).map(({ problems }) => listed(problems));
    if (explain !== undefined) {
        const wanted = explain.trim();
        const problem = /^\d+$/.test(wanted) ? main?.[Number(wanted) - 1] : [...(main ?? []), ...others.flat()].find(({ id }) => id === wanted);
        if (!problem) {
            throw new Error(main?.length ? `--explain names no problem of this report. Known:\n${printable(problemList(main, others.flat()))}` : 'nothing was ranked in this report, so there is nothing to explain');
        }
        return `${SAVED_FILE_NOTICE}\n\n${printable(problem.brief)}`;
    }
    if (at !== undefined) {
        const minutes = result.findings?.minutes ?? [];
        const found = minutesAt(minutes, at);
        if (!found.length) {
            throw new Error(noMinute(minutes, at));
        }
        const titleOf = (id: string): string => main?.find((problem) => problem.id === id)?.title ?? id;
        return printable([SAVED_FILE_NOTICE, '', ...found.flatMap((minute) => minuteLines(minute, titleOf))].join('\n'));
    }
    // the first line of the text is meant for an agent
    const text = diagnosisText(diagnosisOf(result, true), result).replace(`${CAUTION}\n`, '');
    return printable(`${text}${main?.length ? '\n\nOne problem as a task: add --explain and its number.' : ''}`);
}
