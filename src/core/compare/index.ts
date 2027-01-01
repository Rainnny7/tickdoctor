/**
 * Compares reports from before a change with reports from after it. It works on
 * results alone, so saved ones can be compared without their reports.
 *
 * @author Braydon (Rainnny)
 */
import type { BeforeAfter, ComparedReport, Comparison, LoadChange, MethodChange, NextRecording, ProblemChange, ReportResult, ServerChange } from '../result/types.ts';
import { changesBetween } from './changes.ts';
import { loadOf, refusals, weaknesses } from './comparable.ts';
import { problemChanges } from './problems.ts';
import { serverChange } from './server.ts';

/** How many recordings of each side tell a lot more than one. */
const ENOUGH = 3;
/** The averages of the last 5 minutes speak for a recording up to this long. */
const AVERAGED_MS = 6 * 60_000;
/** More entities or chunks than this apart are worth a word. */
const MUCH = 0.25;

const round = (value: number | null): number | null => (value === null || !Number.isFinite(value) ? null : Math.round(value * 1000) / 1000);
const roundBoth = ({ before, after }: BeforeAfter): BeforeAfter => ({ before: round(before), after: round(after) });
const rounded = ({ percent, cost, clearlyBelow }: MethodChange | ProblemChange) => ({ percent: roundBoth(percent), cost: roundBoth(cost), clearlyBelow: round(clearlyBelow) });

function figuresOf({ report, runtime, findings }: ReportResult): ComparedReport {
    const numbers = findings?.verdict.numbers;
    return {
        startedAt: report.startedAt,
        durationMs: report.durationMs,
        players: report.players ?? runtime?.playerCount ?? null,
        entities: report.entities,
        chunks: report.chunks,
        tps: numbers?.tps1m ?? null,
        medianMs: numbers?.medianMs ?? null,
        p95Ms: numbers?.p95Ms ?? null,
    };
}

const inOrder = (results: ReportResult[]): ReportResult[] =>
    [...results].sort((a, b) => (Date.parse(a.report.startedAt ?? '') || 0) - (Date.parse(b.report.startedAt ?? '') || 0));

/** Software that names its classes the same, so that a missing name says something. */
const softwareOf = ({ report: { platform } }: ReportResult): string => JSON.stringify([platform?.brand ?? platform?.name, platform?.minecraftVersion]);

function limitsOf(before: ReportResult[], after: ReportResult[], load: LoadChange, server: ServerChange, judged: boolean): string[] {
    const out = weaknesses(before, after);
    const slowTicks = before[0]!.report.slowTicksOverMs !== null;
    if (server.judgedBy === 'median-tick' && [...before, ...after].some(({ report }) => (report.durationMs ?? 0) > AVERAGED_MS)) {
        out.push('The tick times here are those of the last 5 minutes of each recording, so they say nothing about what the server did before that. The costs of plugins and other problems cover whole recordings.');
    }
    if (before[0]!.report.kind === 'health') {
        out.push('Health reports record no code, so no problem can be compared. Record a profile before and after the change for that.');
    } else if (!judged) {
        out.push(slowTicks && server.status === 'better'
            ? 'So few ticks were slow after the change that there is no saying which problems are left in them. That there are fewer is the result here.'
            : 'At least one recording has too few samples to rank anything, so its problems are not compared.');
    }
    if (before[0]!.report.kind === 'time' && before[0]!.report.engine === 'java') {
        out.push("spark's Java sampler puts time on the wrong methods of a thread, so only whole plugins or mods and waits are judged here. Where the system allows it (Linux or macOS), record with the async sampler, before and after.");
    }
    for (const [name, { before: old, after: now }] of [['entities', load.entities], ['loaded chunks', load.chunks]] as const) {
        if (old !== null && now !== null && Math.abs(now - old) > MUCH * Math.max(old, now)) {
            out.push(`There were many ${now < old ? 'fewer' : 'more'} ${name} after the change (${Math.round(old)} before, ${Math.round(now)} after). Costs that follow their number moved with it. That can be the change itself at work, or only another moment.`);
        }
    }
    if ([before, after].some((side) => side.some((result, i) => i > 0 && changesBetween(side[i - 1]!, result).length > 0))) {
        out.push('The setup also changed between recordings of the same side, so a side does not stand for one state of the server.');
    }
    if (before.length + after.length > 2) {
        out.push('Recordings made right after each other are more alike than those of different days, so spread them over the times you care about.');
    }
    out.push('That something was changed and something got better or worse at the same time does not prove that one caused the other.');
    return out;
}

function nextFor(before: ReportResult[], load: LoadChange, open: ProblemChange[], serverOpen: boolean, counts: number[]): NextRecording | null {
    // records in the same way as the reports from before. A good one may hold too little for a problem and its command
    const command = [...before].reverse().flatMap(({ findings }) => findings?.main?.problems ?? [])[0]?.check.command ?? null;
    if (load.status === 'different') {
        const wanted = Math.round(load.players.before!);
        return { why: `Record again with about ${wanted} player${wanted === 1 ? '' : 's'}, as before the change.`, command };
    }
    if (load.status === 'starting') {
        return { why: 'Record again once the server has run for at least 5 minutes, with about as many players each time.', command };
    }
    if (load.status === 'unknown') {
        return null;
    }
    const isOpen = ({ reason }: MethodChange | ProblemChange): boolean => reason === 'chance' || reason === 'share-disagrees';
    if (!serverOpen && !open.some((problem) => isOpen(problem) || problem.methods.some(isOpen))) {
        return null;
    }
    return {
        why: Math.min(...counts) < ENOUGH
            ? `Compare at least ${ENOUGH} recordings from before the change with ${ENOUGH} from after it, at different times with about as many players. If there are too few from before, undo the change for a while and record it again.`
            : 'Compare more or longer recordings, with about as many players each time.',
        command,
    };
}

/**
 * Says for each problem, and for the server as a whole, what became of it. `notices` are
 * what the caller knows of the reports and results do not say, such as that one is a saved file.
 */
export function compareResults(before: ReportResult[], after: ReportResult[], notices: string[] = []): Comparison {
    const refused = refusals(before, after);
    const [old, now] = [inOrder(before), inOrder(after)];
    const answer: Comparison = {
        format: 'tickdoctor', version: 1, refused,
        before: old.map(figuresOf), after: now.map(figuresOf),
        load: null, server: null, problems: [], changes: [], limits: notices, next: null,
    };
    if (refused.length) {
        return answer;
    }

    const all = [...old, ...now];
    const load = loadOf(old, now);
    const server = serverChange(old, now, load);
    const judged = all.every(({ findings }) => findings?.main && findings.answerable.ok);
    const problems = judged ? problemChanges(old, now, load, new Set(all.map(softwareOf)).size === 1) : [];
    return {
        ...answer,
        load: { ...load, players: roundBoth(load.players), entities: roundBoth(load.entities), chunks: roundBoth(load.chunks) },
        server: {
            ...server,
            tps: roundBoth(server.tps), medianMs: roundBoth(server.medianMs), p95Ms: roundBoth(server.p95Ms),
            slowTicksPer10Minutes: roundBoth(server.slowTicksPer10Minutes), busyThreads: roundBoth(server.busyThreads),
            lockWaitMsPerSecond: roundBoth(server.lockWaitMsPerSecond),
        },
        problems: problems.map((problem) => ({ ...problem, ...rounded(problem), methods: problem.methods.map((method) => ({ ...method, ...rounded(method) })) })),
        changes: changesBetween(old.at(-1)!, now[0]!),
        limits: [...notices, ...limitsOf(old, now, load, server, judged)],
        next: nextFor(old, load, problems, server.status === 'cannot-tell', [old.length, now.length]),
    };
}
