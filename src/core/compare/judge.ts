/**
 * What became of each cost. The danger is a false claim, so everything that is
 * not clearly more than chance stays 'cannot-tell'.
 *
 * All costs of a group of threads are judged together, because every one more is
 * one more chance to be wrong.
 *
 * @author Braydon (Rainnny)
 */
import type { LoadChange, ProblemChange, ProblemGroup, ReportResult } from '../result/types.ts';
import { AGREEING, claimLimit, countingError, differenceOf, problemUsual, provenOf, type Difference, type Usual } from './chance.ts';
import { loadAllowance, MAX_REPORTS, unfairLoad } from './comparable.ts';
import type { Located, Scale } from './costs.ts';

/** What is left of a problem that counts as fixed. */
const FIXED_PART = 0.1;
/** Costs that stay within a quarter of what they were did not change in a way that matters. */
const SAME_WITHIN = Math.log(1.25);

/** One side of the comparison, seen from one group of threads. */
export interface Side {
    results: ReportResult[];
    /** Null where a report has no such group. */
    groups: Array<ProblemGroup | null>;
    /** The ids of the problems listed there. */
    rows: ReadonlySet<string>;
}

/** What it takes to judge the costs of one group. */
export interface Context {
    before: Side;
    after: Side;
    scale: Scale;
    load: LoadChange;
    sameSoftware: boolean;
    /** How many groups are judged. They share the chance of a false claim. */
    groupCount: number;
}

/** One cost to judge. */
export interface Subject {
    /** In every report of a side. Null when one of them cannot say. */
    was: Located[] | null;
    is: Located[] | null;
    /** Whether the plugin behind it was only installed on one side, so that its code cannot run on the other. */
    installed: 'removed' | 'added' | null;
    /** Whether the sampler puts this kind of cost in the right place. */
    trusted: boolean;
    /** Percent in every report of a side that the other side cannot place, and so may hold what is missing there. */
    strangers(side: 'before' | 'after'): number[];
}

export type Judged = Pick<ProblemChange, 'status' | 'reason' | 'text' | 'percent' | 'cost' | 'clearlyBelow' | 'recordingsNeeded'>;
type Judgement = Pick<Judged, 'status' | 'reason' | 'text'>;

const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The number with enough digits to tell small costs apart. */
export const amount = (value: number): string => (value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2));

const cannotTell = (reason: ProblemChange['reason'], text: string): Judgement => ({ status: 'cannot-tell', reason, text });

/** The words for a proven change. */
function proven(rose: boolean, ratio: number): Judgement {
    if (rose) {
        return ratio >= 1 / FIXED_PART
            ? { status: 'new', reason: null, text: 'There was next to nothing of it before, and now it costs far more than chance explains.' }
            : { status: 'worse', reason: null, text: 'It costs more than before, by more than chance explains.' };
    }
    return ratio <= FIXED_PART
        ? { status: 'fixed', reason: null, text: 'At most a tenth of it is left, which is more than chance explains.' }
        : { status: 'better', reason: null, text: 'It costs less than before, by more than chance explains.' };
}

const NONE = (): number[] => [];

/** The cost on every recording of a side, per tick or second. */
const ratesOf = ({ scale }: Context, side: Side, found: Located[], more: number[] = []): number[] =>
    found.map(({ percent }, i) => (scale.of(side.results[i]!, side.groups[i]!) * Math.min(100, percent + (more[i] ?? 0))) / 100);

/** The averages of both sides. What a report does not name has no number, only an upper end, and reads 0. */
function averagesOf({ was, is }: Subject, context: Context): Pick<Judged, 'percent' | 'cost'> & { upper: { before: number | null; after: number | null } } {
    const { before, after } = context;
    const shown = (found: Located[] | null): number | null => found && mean(found.map(({ percent, named }) => (named ? percent : 0)));
    const upper = { before: was && mean(ratesOf(context, before, was)), after: is && mean(ratesOf(context, after, is)) };
    const percent = { before: shown(was), after: shown(is) };
    return { percent, upper, cost: { before: percent.before === 0 ? 0 : upper.before, after: percent.after === 0 ? 0 : upper.after } };
}

/** The smallest change that matters: 1% of the group where nothing better is known. */
const smallestOf = ({ before, after, scale }: Context): number =>
    scale.smallest ?? 0.01 * Math.max(...[before, after].map((side) => mean(side.results.map((result, i) => scale.of(result, side.groups[i]!)))));

/** Why nothing is claimed about the cost of something only one side has. It may be the one server before and after, or two. */
export const ONE_SIDE_ONLY = {
    removed: 'It is not installed in the reports from after, so it costs nothing there. That is no sign that a problem was fixed, and what it did may cost time elsewhere.',
    added: 'It is not installed in the reports from before, so it could cost nothing there. That is no sign that something got worse.',
};

/** The answer where nothing has to be tested. Null for a cost that has to be. */
function knownWithoutTest({ was, is, installed, trusted }: Subject, larger: number, context: Context): Judgement | null {
    if (!was || !is) {
        return cannotTell('not-found', 'One side does not list it. It may have been too small, or counted under another name, so this does not show that it is gone or new.');
    }
    if (larger < smallestOf(context)) {
        return cannotTell('small', 'It is too small on both sides to matter.');
    }
    if (installed === 'removed' && is.every(({ named }) => !named)) {
        return cannotTell('not-found', ONE_SIDE_ONLY.removed);
    }
    if (installed === 'added' && was.every(({ named }) => !named)) {
        return cannotTell('not-found', ONE_SIDE_ONLY.added);
    }
    if (!trusted) {
        return cannotTell('sampler', "spark's Java sampler puts time on the wrong methods of a thread, so a change of this number can come from the recording alone.");
    }
    const unfair = unfairLoad(context.load);
    return unfair ? cannotTell('load', `It cannot be judged, because ${unfair}.`) : null;
}

/** The three ways to look at one cost. */
interface Test {
    /** Per tick, or per second. */
    rate: Difference;
    /** As a share of everything on these threads, set against the rest. */
    share: Difference;
    /** Slow ticks alone say how long they are and not how many there were. Null for other recordings. */
    perSecond: Difference | null;
}

function testOf({ was, is }: Subject, context: Context, usual: Usual, more: { before: number[]; after: number[] } = { before: [], after: [] }): Test {
    const { before, after, load } = context;
    const slowTicks = (result: ReportResult): number | null => (result.report.slowTicksOverMs === null ? null : result.report.slowTicks);
    const difference = (valueOf: (side: Side, found: Located[], extra: number[]) => number[], ofEvents: boolean): Difference => {
        const measured = (side: Side, found: Located[], extra: number[]) => {
            const values = valueOf(side, found, extra);
            return found.map(({ counted, uneven }, i) => {
                const count = ofEvents ? slowTicks(side.results[i]!) : null;
                return { value: Math.max(1e-9, values[i]!), counted: count === null ? counted : Math.hypot(counted, countingError(count)), uneven };
            });
        };
        return differenceOf(measured(before, was!, more.before), measured(after, is!, more.after), usual, loadAllowance(load));
    };
    const rates = (side: Side, found: Located[], extra: number[]): number[] => ratesOf(context, side, found, extra);
    return {
        rate: difference(rates, false),
        share: difference((_, found, extra) => found.map(({ percent }, i) => {
            const part = Math.min(99, percent + (extra[i] ?? 0));
            return part / (100 - part);
        }), false),
        perSecond: before.results[0]!.report.slowTicksOverMs === null ? null
            : difference((side, found, extra) => rates(side, found, extra).map((rate, i) => {
                const { durationMs } = side.results[i]!.report;
                return durationMs ? (rate * (slowTicks(side.results[i]!) ?? 0)) / durationMs : 0;
            }), true),
    };
}

/** Whether a difference goes the same way and is past a limit of its own. */
const agrees = ({ change, allowance }: Difference, rose: boolean, limit: number): boolean => change > 0 === rose && Math.abs(change) > allowance(limit);

/** Judges the costs of one group of threads together. */
export function judgeAll(subjects: Subject[], context: Context): Judged[] {
    const { load: { players }, groupCount, scale } = context;
    const usual = problemUsual(players.before === null || players.after === null ? null : Math.min(players.before, players.after));
    const smallest = smallestOf(context);
    const all = subjects.map((subject) => {
        const { upper, ...averages } = averagesOf(subject, context);
        const known = knownWithoutTest(subject, Math.max(upper.before ?? 0, upper.after ?? 0), context);
        return { subject, averages, upper, known, test: known ? null : testOf(subject, context, usual) };
    });
    const tested = all.flatMap(({ test }) => test ?? []);
    const past = provenOf(tested.map(({ rate }) => rate), groupCount);
    const strict = claimLimit(tested.length * groupCount);

    return all.map(({ subject, averages, upper, known, test }): Judged => {
        if (!test) {
            return { ...known!, ...averages, clearlyBelow: null, recordingsNeeded: null };
        }
        const { rate, share, perSecond } = test;
        const rose = rate.change > 0;
        const below = Math.exp(-rate.allowance(strict)) * upper.before!;
        const clearlyBelow = upper.before! - below >= smallest ? below : null;
        const moved = Math.abs(upper.after! - upper.before!);
        const answer = (judgement: Judgement, recordingsNeeded: number | null = null): Judged => ({ ...judgement, ...averages, clearlyBelow, recordingsNeeded });
        if (past[tested.indexOf(test)] && moved >= smallest) {
            if (!agrees(share, rose, AGREEING)) {
                return answer(cannotTell('share-disagrees', 'Its cost moved, but the other costs moved along with it or its share says something else. Then the machine or the load can be behind it, and not this problem.'));
            }
            if (perSecond && !agrees(perSecond, rose, strict)) {
                return answer(cannotTell('fewer-slow-ticks', 'Its cost per slow tick moved, but not what it cost over the whole recording. Then other ticks were slow this time, and that alone can be behind it.'));
            }
            const hidden = { before: rose ? subject.strangers('before') : NONE(), after: rose ? NONE() : subject.strangers('after') };
            const whole = testOf(subject, context, usual, hidden);
            if (!agrees(whole.rate, rose, strict) || !agrees(whole.share, rose, AGREEING)) {
                return answer(cannotTell('not-found', 'Its cost moved, but a part of it may be listed under another name on the other side.'));
            }
            return answer(proven(rose, Math.exp(rate.change)));
        }
        if (Math.abs(rate.change) + rate.range <= SAME_WITHIN && Math.abs(share.change) <= share.range) {
            return answer({ status: 'unchanged', reason: null, text: 'It costs about the same. A change by more than a quarter is very unlikely.' });
        }
        return answer(cannotTell('chance', clearlyBelow === null
            ? 'A server nobody changed can differ by this much, and these recordings could not prove any fall of it.'
            : `A server nobody changed can differ by this much. With these recordings only a cost below ${amount(clearlyBelow)} ${scale.unit} would prove a fall.`),
        moved >= smallest ? rate.needed(strict, MAX_REPORTS) : null);
    });
}
