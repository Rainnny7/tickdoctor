/**
 * The `compare` command: whether a fix worked, going by reports from before it
 * and after it.
 *
 * @author Braydon (Rainnny)
 */
import { parseArgs } from 'node:util';
import { compareResults } from '../core/compare/index.ts';
import { answerParts, changeText } from '../core/compare/text.ts';
import { cleanText, type Comparison, type ReportResult } from '../core/result/index.ts';
import { createReports } from '../mcp/reports.ts';
import { SAVED_FILE_NOTICE } from '../report/saved.ts';
import { bold, dim, wrap } from './style.ts';

const WIDTH = 96;
const CHANGES_SHOWN = 20;

const USAGE = `tickdoctor compare <before> <after>                      one report on each side
tickdoctor compare --before a --before b --after c --after d   several, which can prove smaller changes
  --json    the same as data, see docs/result.md
Each is a spark code, a link, a downloaded report, a result from --json, or saved:<server>/<id>.`;

const lines = (text: string, indent = '  '): string[] => wrap(text, WIDTH, indent);

/** The comparison as text for the terminal. */
export function renderComparison(comparison: Comparison): string {
    const { refused, server, changes, limits, next, before, after } = comparison;
    if (refused.length || !server) {
        return [bold('These reports cannot be compared'), ...refused.flatMap((reason) => lines(reason))].join('\n');
    }
    return [
        bold(`Comparison of ${before.length} report${before.length === 1 ? '' : 's'} from before with ${after.length} from after`),
        ...answerParts(comparison, (text) => text).flatMap(({ heading, lines: told }) => [
            '', bold(heading), ...told.flatMap(({ text, under }) => [...lines(text), ...under.flatMap((part) => lines(part, '    '))]),
        ]),
        ...(next ? ['', bold('Record next'), ...lines(next.why), ...(next.command ? [`    ${next.command}`] : [])] : []),
        '', bold('What was set up differently'),
        ...(changes.length ? changes.slice(0, CHANGES_SHOWN).map((change) => `  ${cleanText(changeText(change, (text) => text), WIDTH - 2)}`) : ['  Nothing that the reports show.']),
        ...(changes.length > CHANGES_SHOWN ? [`  and ${changes.length - CHANGES_SHOWN} more, see --json`] : []),
        '', bold('Limits'), ...limits.flatMap((limit) => lines(limit)),
    ].join('\n');
}

/** Runs `tickdoctor compare`. `args` are those after the word `compare`. */
export async function runCompare(args: string[]): Promise<string> {
    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { before: { type: 'string', multiple: true }, after: { type: 'string', multiple: true }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    });
    if (values.help) {
        return USAGE;
    }
    const named = values.before !== undefined || values.after !== undefined;
    const [before, after] = named ? [values.before ?? [], values.after ?? []] : [positionals.slice(0, 1), positionals.slice(1)];
    if (!before.length || !after.length || (named ? positionals.length > 0 : after.length > 1)) {
        throw new Error(`compare needs reports from before and from after:\n${USAGE}`);
    }
    // each is read once, so none has to stay in memory
    const openReport = createReports({ maxBytes: 0, sparkOnly: false });
    let anySaved = false;
    const read = async (sides: string[], side: string): Promise<ReportResult[]> => {
        const results: ReportResult[] = [];
        for (const [i, name] of sides.entries()) {
            process.stderr.write(`· reading ${side} ${i + 1} of ${sides.length}\n`);
            try {
                const { result, savedFile } = await openReport(name);
                results.push(result);
                anySaved ||= savedFile;
            } catch (error) {
                throw new Error(`report ${i + 1} from ${side}: ${error instanceof Error ? error.message : 'it could not be read'}`, { cause: error });
            }
        }
        return results;
    };
    const comparison = compareResults(await read(before, 'before'), await read(after, 'after'), anySaved ? [SAVED_FILE_NOTICE] : []);
    return values.json ? JSON.stringify(comparison, null, 2) : renderComparison(comparison);
}
