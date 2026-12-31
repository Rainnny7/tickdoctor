/**
 * How one server developed over its saved results: the figures of each report,
 * the cost of the problems that matter, and what was set up differently between
 * neighbours. Figures and changes stand side by side. Nothing here says that
 * something got better or worse, which is the job of a comparison, or why.
 *
 * @author Braydon (Rainnny)
 */
import { changesBetween } from '../compare/changes.ts';
import type { Problem, ProblemGroup, ProblemSeries, ReportInfo, ReportResult, Runtime, Trend, TrendPoint, TrendStep } from '../result/types.ts';

/** A problem has to reach this percent of its group in one report to be followed. */
const MATTERS_PERCENT = 5;
const MAX_SERIES = 8;
/** Player counts differ too much for a trend when the most is this many times the fewest, and at least this many more. */
const PLAYERS_TIMES = 2;
const PLAYERS_APART = 10;

/** One saved result, as the trend needs it. */
export interface TrendInput {
    id: string;
    result: ReportResult;
}

const roundOrNull = (value: number | null): number | null => (value === null ? null : Math.round(value));

function pointOf({ id, result }: TrendInput): TrendPoint {
    const verdict = result.findings?.verdict;
    return {
        id,
        time: result.report.startedAt,
        kind: result.report.kind,
        players: roundOrNull(result.report.players ?? result.runtime?.playerCount ?? null),
        medianMs: verdict?.numbers.medianMs ?? null,
        p95Ms: verdict?.numbers.p95Ms ?? null,
        tps: verdict?.numbers.tps1m ?? null,
        level: verdict?.level ?? null,
    };
}

function mergeRuntime(known: Runtime | null, latest: Runtime | null): Runtime | null {
    if (!known || !latest) {
        return latest ?? known;
    }
    return {
        ...latest,
        java: latest.java ?? known.java,
        cpu: latest.cpu ?? known.cpu,
        heap: latest.heap?.maxBytes ? latest.heap : known.heap,
        collector: latest.collector ?? known.collector,
        memoryFlags: latest.memoryFlags.length ? latest.memoryFlags : known.memoryFlags,
    };
}

/**
 * The newest that is known of each part. A heap summary holds no machine or
 * settings, and without this a change on either side of one would be lost.
 */
function carry(known: ReportResult, latest: ReportResult): ReportResult {
    const settings = new Map([...(known.knownSettings ?? []), ...(latest.knownSettings ?? [])].map((setting) => [JSON.stringify([setting.id, setting.world]), setting]));
    const list = latest.report.plugins.length ? latest.report : known.report;
    return {
        ...latest,
        report: { ...latest.report, platform: latest.report.platform ?? known.report.platform, plugins: list.plugins, pluginCount: list.pluginCount },
        runtime: mergeRuntime(known.runtime, latest.runtime),
        knownSettings: settings.size ? [...settings.values()] : null,
    };
}

function stepsOf(inputs: TrendInput[], mostChanges: number): TrendStep[] {
    const steps: TrendStep[] = [];
    let known = inputs[0]?.result;
    for (let i = 1; i < inputs.length; i++) {
        const [before, after] = [inputs[i - 1]!, inputs[i]!];
        const changes = changesBetween(known!, after.result);
        steps.push({
            from: before.id,
            to: after.id,
            changes: changes.slice(0, mostChanges),
            moreChanges: Math.max(0, changes.length - mostChanges),
            analysisChanged: before.result.analysis === null || before.result.analysis !== after.result.analysis,
        });
        known = carry(known!, after.result);
    }
    return steps;
}

/** One thing to follow, in one report. */
interface Followed {
    id: ProblemSeries['id'];
    title: ProblemSeries['title'];
    percent: number;
    /** In ms or MB. Null where the report cannot say. */
    perTick: number | null;
}

/**
 * What a group of threads spends its time on. A plugin is followed as a whole: one report tells its
 * waits as problems of their own and another does not, which alone would move its line.
 */
function followedIn({ id: groupId, problems, plugins }: ProblemGroup): Followed[] {
    const perTickOf = ({ cost }: Problem): number | null => cost.msPerTick ?? cost.megabytesPerTick;
    // the report gives plugins as shares only, and every cost of a group has the same factor
    const known = problems.find((problem) => problem.cost.percent > 0 && perTickOf(problem) !== null);
    const perPercent = known ? perTickOf(known)! / known.cost.percent : null;
    const whole = new Set<string>(plugins.map(({ id }) => id));
    return [
        ...plugins.map(({ id, percent }) => ({
            id, title: id.slice(id.indexOf(':') + 1) as Followed['title'], percent, perTick: perPercent === null ? null : perPercent * percent,
        })),
        // the rest of an area is a sum of leftovers, not one thing to follow
        ...problems.filter(({ id, kind, owner }) => kind !== 'rest' && !whole.has(id) && (kind === 'lock' || !whole.has(`${groupId}/plugin:${owner.name}`)))
            .map((problem) => ({ id: problem.id, title: problem.title, percent: problem.cost.percent, perTick: perTickOf(problem) })),
    ];
}

const followedOf = ({ findings }: ReportResult): Followed[] => [findings?.main, ...(findings?.others ?? [])].flatMap((group) => (group ? followedIn(group) : []));

/** Costs that can stand in one line: the same kind of recording of the same ticks. */
const recordingOf = ({ report }: ReportResult): string => JSON.stringify([report.kind, report.slowTicksOverMs]);

function seriesOf(inputs: TrendInput[]): ProblemSeries[] {
    const found = new Map<string, { most: number; latest: Followed; report: ReportInfo; costs: Array<Followed | undefined> }>();
    inputs.forEach(({ result }, i) => {
        for (const cost of followedOf(result)) {
            const key = JSON.stringify([recordingOf(result), cost.id]);
            const series = found.get(key) ?? { most: 0, latest: cost, report: result.report, costs: new Array<Followed | undefined>(inputs.length) };
            series.most = Math.max(series.most, cost.percent);
            series.latest = cost;
            series.costs[i] = cost;
            found.set(key, series);
        }
    });
    return [...found.values()]
        .filter(({ most }) => most >= MATTERS_PERCENT)
        .sort((a, b) => b.most - a.most)
        .slice(0, MAX_SERIES)
        .map(({ latest, report, costs }) => {
            // one unit for the whole line, so a figure that one report lacks turns all of it into shares
            const perTick = costs.every((cost) => cost === undefined || cost.perTick !== null);
            return {
                id: latest.id,
                title: latest.title,
                kind: report.kind,
                slowTicksOverMs: report.slowTicksOverMs,
                unit: !perTick ? 'percent' : report.kind === 'allocation' ? 'MB per tick' : 'ms per tick',
                values: Array.from(costs, (cost) => (cost ? (perTick ? cost.perTick : cost.percent) : null)),
            };
        });
}

function notesOf(points: TrendPoint[], inputs: TrendInput[]): string[] {
    const players = points.flatMap((point) => (point.players === null ? [] : [point.players]));
    const [fewest, most] = [Math.min(...players), Math.max(...players)];
    const notes: string[] = [];
    if (players.length > 1 && most >= fewest * PLAYERS_TIMES && most - fewest >= PLAYERS_APART) {
        notes.push(`Players ranged from ${fewest} to ${most}, so tick times and costs cannot be read as a trend.`);
    }
    if (new Set(inputs.map(({ result }) => recordingOf(result)).filter((key) => !key.startsWith('["health"') && !key.startsWith('["heap"'))).size > 1) {
        notes.push('The reports were recorded in different ways. Costs are only lined up between recordings of the same kind.');
    }
    return notes;
}

/**
 * The trend of one server.
 *
 * @param inputs its saved results, the oldest first
 * @param last how many of the newest to show. Older ones still count for what is known about the server.
 * @param mostChanges how many changes to list between two reports
 */
export function trendOf(inputs: TrendInput[], last = Infinity, mostChanges = Infinity): Trend {
    const olderCount = Math.max(0, inputs.length - last);
    const shown = inputs.slice(olderCount);
    const points = shown.map(pointOf);
    return {
        points,
        steps: stepsOf(inputs, mostChanges).slice(olderCount),
        series: seriesOf(shown),
        notes: notesOf(points, shown),
        olderCount,
    };
}
