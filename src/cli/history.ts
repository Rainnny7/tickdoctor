/**
 * The `history` command and what is said after `--save`: lists, trends and
 * deleting. Each function returns the text to print.
 *
 * @author Braydon (Rainnny)
 */
import { parseArgs } from 'node:util';
import { refusals } from '../core/compare/comparable.ts';
import { changeText } from '../core/compare/text.ts';
import { cleanText } from '../core/result/clean.ts';
import type { HistoryAnswer, ProblemSeries, ReportResult, SavedServer, Trend, TrendPoint } from '../core/result/types.ts';
import { answerOf, findHistory, historyAnswer } from '../history/answer.ts';
import type { SavedResult } from '../history/entry.ts';
import { deleteResult, deleteServer, historyFolder, saveResult } from '../history/store.ts';
import { bold, dim, wrap } from './style.ts';

const WIDTH = 96;
/** Reports in the table. `--json` holds all of them. */
const SHOWN = 10;
const CHANGES_SHOWN = 15;
const BLOCKS = '▁▂▃▄▅▆▇█';
const LABEL = 44;

const USAGE = `tickdoctor history                               servers with saved results
tickdoctor history <server>                      how it developed, and what changed when
tickdoctor history <server> --json               the same as data, with every report
tickdoctor history <server> --delete <id>        removes one saved result
tickdoctor history <server> --delete-all         removes all of a server
To save a result:  tickdoctor <code|url|file> --save <server>
To compare two:    tickdoctor compare saved:<server>/<id> saved:<server>/<id>`;

const day = (time: string | null | undefined): string => (time ? time.slice(0, 10) : '?');
const cut = (text: string, width: number): string => (text.length > width ? `${text.slice(0, width - 1)}…` : text);
const figure = (value: number | null, digits = 1): string => (typeof value === 'number' ? value.toFixed(digits) : '-');
/** Enough digits to tell small costs apart. */
const short = (value: number): string => (Number.isInteger(value) ? String(value) : value.toFixed(value < 10 ? 2 : 1));
const lines = (text: string): string[] => wrap(text, WIDTH, '  ');

/** Each value as a block, from 0 to the highest of the line, and a gap where there is none. */
function spark(values: Array<number | null>): string {
    const known = values.filter((value) => typeof value === 'number');
    const most = Math.max(0, ...known);
    return values.map((value) => (typeof value !== 'number' ? ' ' : BLOCKS[most > 0 ? Math.max(0, Math.round((value / most) * (BLOCKS.length - 1))) : 0])).join('');
}

function trendLine(label: string, values: Array<number | null>, unit: string): string[] {
    const known = values.filter((value) => typeof value === 'number');
    if (known.length < 2) {
        return [];
    }
    const [low, high] = [Math.min(...known), Math.max(...known)];
    return [`  ${cut(label, LABEL).padEnd(LABEL)}  ${spark(values).padEnd(SHOWN)}  ${low === high ? short(low) : `${short(low)} to ${short(high)}`}${unit}`];
}

function renderTable(points: TrendPoint[]): string[] {
    const row = (cells: string[]): string =>
        `  ${cells[0]!.padEnd(26)}${cells[1]!.padStart(8)}${cells[2]!.padStart(11)}${cells[3]!.padStart(9)}${cells[4]!.padStart(7)}  ${cells[5]!}`;
    return [
        dim(row(['recording (id, UTC)', 'players', 'median ms', 'p95 ms', 'TPS', 'verdict'])),
        ...points.map((point) => row([point.id, figure(point.players, 0), figure(point.medianMs), figure(point.p95Ms), figure(point.tps), point.level ?? '-'])),
    ];
}

function recording({ kind, slowTicksOverMs }: ProblemSeries): string {
    const name = { time: 'Time', 'lock-wait': 'Lock wait', allocation: 'Allocation', heap: 'Heap', health: 'Health', unknown: 'Other' }[kind] ?? 'Other';
    return slowTicksOverMs === null ? `${name} recordings` : `${name} recordings of only the ticks over ${slowTicksOverMs} ms`;
}

function renderTrendLines({ points, series }: Trend): string[] {
    const figures = [
        ...trendLine('players', points.map(({ players }) => players), ''),
        ...trendLine('median tick', points.map(({ medianMs }) => medianMs), ' ms'),
        ...trendLine('95% of ticks under', points.map(({ p95Ms }) => p95Ms), ' ms'),
        ...trendLine('TPS', points.map(({ tps }) => tps), ''),
    ];
    const groups = new Map<string, string[]>();
    for (const one of series) {
        const line = trendLine(`${one.title}`, one.values, one.unit === 'percent' ? '%' : ` ${one.unit.replace(' per tick', '')}`);
        if (line.length) {
            const heading = recording(one);
            groups.set(heading, [...(groups.get(heading) ?? []), ...line]);
        }
    }
    if (!figures.length && !groups.size) {
        return [];
    }
    return [
        '', bold('Trend, oldest to newest'),
        ...lines('Each line starts from 0 and has its own scale. A gap means the report has no figure, not that it was 0.'),
        ...figures,
        ...[...groups].flatMap(([heading, rows]) => ['', `  ${heading}, cost of each problem per tick or as a share`, ...rows]),
    ];
}

function renderChanges({ steps }: Trend): string[] {
    const shown = steps.flatMap(({ from, to, changes, moreChanges, analysisChanged }) => {
        if (!changes.length && !analysisChanged) {
            return [];
        }
        return [
            `  ${from} -> ${to}`,
            ...changes.map((change) => `    ${cleanText(changeText(change, (text) => text), WIDTH - 4)}`),
            ...(moreChanges ? [`    and ${moreChanges} more, see --json`] : []),
            ...(analysisChanged ? wrap('TickDoctor itself changed between these two, or may have, so a different verdict or cost can come from that.', WIDTH - 4, '    ') : []),
        ];
    });
    if (!steps.length) {
        return [];
    }
    return ['', bold('What changed between the reports'), ...(shown.length ? shown : lines('Nothing that the reports show.'))];
}

/** How to compare the newest two of the shown reports that a comparison accepts, or why it accepts none. */
function renderHint(server: string, entries: SavedResult[]): string[] {
    const shown = entries.slice(-SHOWN).reverse();
    if (shown.length < 2) {
        return [];
    }
    for (const [i, after] of shown.entries()) {
        const before = shown.slice(i + 1).find(({ result }) => !refusals([result], [after.result]).length);
        if (before) {
            return ['', `Compare two: tickdoctor compare saved:${server}/${before.id} saved:${server}/${after.id}`];
        }
    }
    return ['', ...lines(`No two of these reports can be compared. For the newest two: ${refusals([shown[1]!.result], [shown[0]!.result])[0]}`)];
}

const renderSkipped = (skipped: string[]): string[] => (skipped.length ? ['', ...skipped.map((note) => `  ! ${note}`)] : []);

/** The history of one server as text. */
function renderHistory({ server, results }: SavedServer, trend: Trend, skipped: string[], entries: SavedResult[]): string {
    return [
        bold(`History of ${server}`),
        ...(trend.olderCount ? lines(`Showing the newest ${trend.points.length} of ${results} reports. --json holds all of them.`) : []),
        ...(results ? renderTable(trend.points) : lines('No result here could be read.')),
        ...(trend.notes.length ? ['', ...trend.notes.flatMap(lines)] : []),
        ...renderTrendLines(trend),
        ...renderChanges(trend),
        ...renderSkipped(skipped),
        ...renderHint(server, entries),
    ].join('\n');
}

function renderList({ servers, skipped }: HistoryAnswer): string {
    const rows = servers.map(({ server, results, first, last }) => `  ${server.padEnd(40)}${String(results).padStart(8)}  ${day(first)}  ${day(last)}`);
    return [
        ...(rows.length
            ? [dim(`  ${'server'.padEnd(40)}${'results'.padStart(8)}  ${'first'.padEnd(10)}  last`), ...rows]
            : ['No results are saved. Save one with: tickdoctor <code|url|file> --save <server>']),
        ...renderSkipped(skipped),
    ].join('\n');
}

/** Saves a result under the name the owner chose, and says what happened. */
export async function saveReport(name: string, result: ReportResult): Promise<string> {
    const { server, id, file, replaced } = await saveResult(name, result);
    return `${replaced ? `Replaced the earlier entry of this report in the history of ${server}` : `Saved to the history of ${server}`} as ${id}\n  ${file}`;
}

/** Runs `tickdoctor history`. `args` are those after the word `history`. */
export async function runHistory(args: string[]): Promise<string> {
    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { json: { type: 'boolean' }, delete: { type: 'string' }, 'delete-all': { type: 'boolean' }, help: { type: 'boolean' } },
    });
    const [name, ...rest] = positionals;
    const { json, delete: id, 'delete-all': all, help } = values;
    if (help) {
        return USAGE;
    }
    if (rest.length || (id !== undefined && all) || ((id !== undefined || all) && (name === undefined || json))) {
        throw new Error(`that is not a way to call history:\n${USAGE}`);
    }

    if (name !== undefined && id !== undefined) {
        return `Removed the saved result ${id}\n  ${await deleteResult(name, id)}`;
    }
    if (name !== undefined && all) {
        const { removed, left } = await deleteServer(name);
        return [
            `Removed ${removed.length} file(s) from the history in ${historyFolder()}`,
            ...removed.map((path) => `  ${path}`),
            ...(left.length ? ['Left alone, because TickDoctor did not write them:', ...left.map((path) => `  ${path}`)] : []),
        ].join('\n');
    }

    if (json) {
        return JSON.stringify(await historyAnswer(name ?? null), null, 2);
    }
    if (name === undefined) {
        return renderList(await historyAnswer(null));
    }
    const history = await findHistory(name);
    const { servers, trend, skipped } = answerOf(history, { reports: SHOWN, changes: CHANGES_SHOWN });
    return renderHistory(servers[0]!, trend!, skipped, history.entries);
}
