/**
 * Whether reports can be compared at all, and whether as many players were on.
 *
 * @author Braydon (Rainnny)
 */
import type { BeforeAfter, LoadChange, ReportResult } from '../result/types.ts';

/** More than this on one side is no longer a comparison of two moments. */
export const MAX_REPORTS = 10;
/**
 * When player counts differ by more than a quarter, costs that depend on players
 * are not judged. That is a judgement: nobody can say how a server's costs grow
 * with its players, and up to a quarter the comparison allows for it. On a nearly
 * empty server one or two players more are not a different load.
 */
const PLAYERS_DIFFER = 0.25;
const PLAYERS_APART = 2;
/** For so long after its start a server still loads chunks and warms up its code. */
const STARTING_MS = 5 * 60_000;

/** Clocks and the end of a minute are not exact, so recordings made right after each other can seem to touch. */
const TOUCHING_MS = 5000;

const time = (text: string | null): number | null => {
    const value = text === null ? NaN : Date.parse(text);
    return Number.isNaN(value) ? null : value;
};

/** The average of a number over the reports, or null when one of them lacks it. */
export function average(results: ReportResult[], read: (result: ReportResult) => number | null | undefined): number | null {
    const values = results.map(read).filter((value) => typeof value === 'number');
    return results.length > 0 && values.length === results.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

/** Reports hold no id, so the same recording is known by when it was made and what it measured. */
const signature = ({ report, findings, heap }: ReportResult): string =>
    JSON.stringify([report.kind, report.startedAt, report.endedAt, report.durationMs, findings?.main?.total, findings?.verdict.numbers.medianMs, heap?.totalBytes]);

/** Whether all reports say the same. One that does not say is no difference. */
function same(results: ReportResult[], read: (result: ReportResult) => string | number | null | undefined): boolean {
    return new Set(results.map(read).filter((value) => value !== null && value !== undefined)).size <= 1;
}

function overlap(results: ReportResult[]): boolean {
    const spans = results.flatMap(({ report }) => {
        const start = time(report.startedAt);
        const end = time(report.endedAt) ?? (start === null ? null : start + (report.durationMs ?? 0));
        return start === null || end === null ? [] : [{ start, end }];
    }).sort((a, b) => a.start - b.start);
    return spans.some(({ start }, i) => i > 0 && start < spans[i - 1]!.end - TOUCHING_MS);
}

/** Every reason not to compare these reports. */
export function refusals(before: ReportResult[], after: ReportResult[]): string[] {
    if (!before.length || !after.length) {
        return ['A comparison needs at least one report from before the change and one from after it.'];
    }
    if (before.length > MAX_REPORTS || after.length > MAX_REPORTS) {
        return [`At most ${MAX_REPORTS} reports fit on each side.`];
    }
    const all = [...before, ...after];
    const out: string[] = [];
    const kinds = new Set(all.map(({ report }) => report.kind));
    if (kinds.size > 1) {
        out.push(`The reports measure different things (${[...kinds].join(', ')}). Compare reports of one kind.`);
    } else if (kinds.has('heap')) {
        out.push('These are heap summaries. Each shows one moment, and how much garbage happened to lie around then, so a difference proves nothing. Compare recordings instead.');
    } else if (kinds.has('unknown')) {
        out.push('It is not known what these reports measured.');
    }
    if (new Set(all.map(signature)).size < all.length) {
        out.push('The same report is given twice.');
    } else if (overlap(all)) {
        out.push('Two of the recordings cover the same minutes, so they are not separate evidence.');
    }
    const starts = [before, after].map((side) => side.flatMap(({ report }) => time(report.startedAt) ?? []));
    if (starts[0]!.length && starts[1]!.length && Math.max(...starts[0]!) > Math.min(...starts[1]!)) {
        out.push('A report from before is later than one from after. Are the two sides swapped?');
    }
    if (!same(all, ({ report }) => report.platform?.type)) {
        out.push('The reports are from different kinds of software, such as a server and a proxy.');
    } else if (!same(all, ({ findings }) => findings?.main?.id)) {
        out.push('The reports recorded different kinds of threads.');
    }
    if (new Set(all.map(({ report }) => report.slowTicksOverMs)).size > 1) {
        out.push('Not all reports recorded the same ticks: some hold only slow ones, or slow ones over another limit.');
    }
    if (!same(all, ({ report }) => report.engine)) {
        out.push('The reports were made with different samplers (Java and async), which see different code.');
    }
    // no state is known to be the same as one that was not noted
    if (all.some(({ analysis }) => analysis === null) || new Set(all.map(({ analysis }) => analysis)).size > 1) {
        out.push('The results were not all judged by the same state of spark-reader and its config, or one does not say, so a difference between them can come from that. Compare the original reports instead of saved results.');
    }
    return out;
}

/** What makes the answer weaker without ruling it out. */
export function weaknesses(before: ReportResult[], after: ReportResult[]): string[] {
    const all = [...before, ...after];
    const out: string[] = [];
    if (!same(all, ({ report }) => report.intervalMs)) {
        out.push('The reports sampled at different intervals. Costs in ms can still be compared, but the longer interval is rougher.');
    }
    if (all.some(({ report }) => time(report.startedAt) === null)) {
        out.push('A report does not say when it was made, so nothing here shows that it is on the right side.');
    }
    return out;
}

const played = ({ report, runtime }: ReportResult): number | null => report.players ?? runtime?.playerCount ?? null;

const isStarting = ({ report, runtime }: ReportResult): boolean =>
    typeof runtime?.uptimeMs === 'number' && report.durationMs !== null && runtime.uptimeMs - report.durationMs < STARTING_MS;

/** Compares how many players were on, and whether the server had just started. */
export function loadOf(before: ReportResult[], after: ReportResult[]): LoadChange {
    const both = (read: Parameters<typeof average>[1]): BeforeAfter => ({ before: average(before, read), after: average(after, read) });
    const players = both(played);
    const around = { entities: both(({ report }) => report.entities), chunks: both(({ report }) => report.chunks) };
    if (before[0]!.report.platform?.type === 'client') {
        return { status: 'not-needed', players: { before: null, after: null }, ...around };
    }
    const starting = [...before, ...after].filter(isStarting).length;
    if (starting > 0 && starting < before.length + after.length) {
        return { status: 'starting', players, ...around };
    }
    if (players.before === null || players.after === null) {
        return { status: 'unknown', players, ...around };
    }
    const apart = Math.abs(players.before - players.after);
    return { status: apart > PLAYERS_APART && apart > PLAYERS_DIFFER * Math.max(players.before, players.after) ? 'different' : 'alike', players, ...around };
}

/** Why this load rules out a judgement, as the end of a sentence. Null when it does not. */
export function unfairLoad({ status }: LoadChange): string | null {
    const why = { different: 'player counts differ too much', unknown: 'it is not known how many players were on', starting: 'only some of the recordings began right after the server started', alike: null, 'not-needed': null };
    return why[status];
}

/** How much a cost may have moved by the players alone, as the logarithm of a ratio: at most as much as their number did. */
export const loadAllowance = ({ players: { before, after } }: LoadChange): number =>
    (before && after ? Math.abs(Math.log(after / before)) : before === after ? 0 : 1);
