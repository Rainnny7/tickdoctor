/**
 * What became of the server as a whole: its tick time, or what stands in for it
 * where nothing ticks.
 *
 * @author Braydon (Rainnny)
 */
import type { BeforeAfter, LoadChange, ReportResult, ServerChange } from '../result/types.ts';
import { countingError, differenceOf, SERVER_USUAL, STRICT, UNSEEN_SAMPLES, type Measured } from './chance.ts';
import { average, loadAllowance, unfairLoad } from './comparable.ts';
import { amount } from './judge.ts';

/** Costs that stay within a tenth did not change in a way anyone notices. */
const SAME_WITHIN = Math.log(1.1);

const numbers = (result: ReportResult) => result.findings?.verdict.numbers;
const slowTicks = ({ report: { slowTicks: count, durationMs } }: ReportResult): number | null => (count !== null && durationMs ? (count * 600_000) / durationMs : null);
const lockWaits = ({ report: { kind, durationMs }, findings }: ReportResult): number | null =>
    (kind === 'lock-wait' && durationMs && findings?.recorded ? (findings.recorded.total * 1000) / durationMs : null);
const busyThreads = ({ findings }: ReportResult): number | null => findings?.recorded?.averageBusyThreads ?? null;

/** What can be judged, best first. */
interface Figure {
    judgedBy: NonNullable<ServerChange['judgedBy']>;
    read(result: ReportResult): number | null | undefined;
    /** Stands in for none at all, which has no ratio. */
    least(result: ReportResult): number;
    /** Its error within the recording, as a part of it. */
    error(result: ReportResult, value: number): number;
    /** A smaller change does not matter. */
    smallest: number;
    text(value: number): string;
    subject: string;
}

const FIGURES: { [Name in NonNullable<ServerChange['judgedBy']>]: Figure } = {
    'median-tick': {
        judgedBy: 'median-tick', smallest: 1, subject: 'A normal tick took', text: (value) => `${amount(value)} ms`,
        read: (result) => numbers(result)?.medianMs, least: () => 1e-3,
        error: (result, value) => (numbers(result)?.medianDeviationMs ?? 0) / value,
    },
    'slow-ticks': {
        judgedBy: 'slow-ticks', smallest: 1, subject: 'Slow ticks per 10 minutes:', text: (value) => value.toFixed(0),
        read: slowTicks,
        // none in one recording can still mean this many
        least: ({ report }) => (UNSEEN_SAMPLES * 600_000) / (report.durationMs ?? 600_000),
        error: ({ report }, value) => countingError((value * (report.durationMs ?? 0)) / 600_000),
    },
    'busy-threads': {
        judgedBy: 'busy-threads', smallest: 0.02, subject: 'Its main threads kept busy, on average,', text: (value) => `${value.toFixed(2)} of a processor thread`,
        read: busyThreads, least: () => 1e-3,
        error: () => 0,
    },
};

function judge(figure: Figure, before: ReportResult[], after: ReportResult[], load: LoadChange): Pick<ServerChange, 'status' | 'text'> {
    const old = average(before, figure.read)!;
    const now = average(after, figure.read)!;
    const numbersText = `${figure.subject} ${figure.text(old)} before and ${figure.text(now)} after.`;
    const cannotTell = (why: string): Pick<ServerChange, 'status' | 'text'> => ({ status: 'cannot-tell', text: `${numbersText} ${why}` });
    if (before[0]!.report.kind === 'health') {
        return cannotTell('Health reports show one moment, which cannot prove a change.');
    }
    const unfair = unfairLoad(load);
    if (unfair) {
        return cannotTell(`This does not say whether the server got better or worse, because ${unfair}.`);
    }
    const measured = (side: ReportResult[]): Measured[] => side.map((result) => {
        const value = Math.max(figure.least(result), figure.read(result) ?? 0);
        return { value, counted: figure.error(result, value), uneven: null };
    });
    const { change, allowance, range } = differenceOf(measured(before), measured(after), SERVER_USUAL, loadAllowance(load));
    if (Math.abs(change) > allowance(STRICT) && Math.abs(now - old) >= figure.smallest) {
        return { status: change < 0 ? 'better' : 'worse', text: `${numbersText} That is ${change < 0 ? 'better' : 'worse'}, by more than chance explains.` };
    }
    if (Math.abs(change) + range <= SAME_WITHIN) {
        return { status: 'unchanged', text: `${numbersText} That is about the same.` };
    }
    return cannotTell('A server nobody changed can differ by this much, so this proves nothing.');
}

/** Judges the server as a whole. */
export function serverChange(before: ReportResult[], after: ReportResult[], load: LoadChange): ServerChange {
    const both = (read: Figure['read']): BeforeAfter => ({ before: average(before, read), after: average(after, read) });
    const all = [...before, ...after];
    const has = (read: Figure['read']): boolean => all.every((result) => typeof read(result) === 'number');
    const slow = before[0]!.report.slowTicksOverMs !== null;
    const figure = [...(slow ? [FIGURES['slow-ticks']] : []), FIGURES['median-tick'], FIGURES['busy-threads']].find(({ read }) => has(read));
    return {
        ...(figure ? judge(figure, before, after, load) : { status: 'cannot-tell', text: 'The reports have no figure in common that says how the server as a whole did.' }),
        judgedBy: figure?.judgedBy ?? null,
        tps: both((result) => numbers(result)?.tps1m),
        medianMs: both((result) => numbers(result)?.medianMs),
        p95Ms: both((result) => numbers(result)?.p95Ms),
        slowTicksPer10Minutes: both(slowTicks),
        busyThreads: both(busyThreads),
        lockWaitMsPerSecond: both(lockWaits),
    };
}
