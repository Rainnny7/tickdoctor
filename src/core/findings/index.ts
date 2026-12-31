/**
 * From one report to a verdict and a short list of what to fix.
 *
 * Two questions are kept apart on purpose. The server's own tick figures say
 * whether there is a problem, and the call tree says where the time went. Neither
 * can answer the other's.
 *
 * @author Braydon (Rainnny)
 */
import type { Classifier } from '../classify/attribute.ts';
import type { Environment } from '../runtime/environment.ts';
import type { Rule } from '../rules/index.ts';
import { NO_SOURCE, type SourceLookup } from '../format/source.ts';
import { isGameClient, parseThreadLabel, RENDER_THREAD, threadRole, type ThreadRole } from '../classify/threads.ts';
import type { Model, Thread } from '../format/types.ts';
import { aggregationMode, profileDurationMs } from '../tree/windows.ts';
import { modeFlags, profilerCommand } from './capture.ts';
import { describeProblems } from './describe.ts';
import { buildForest, type Forest } from './forest.ts';
import { createFrameTable } from './frames.ts';
import { findMachineCauses } from './machine.ts';
import { pickProblems } from './pick.ts';
import type { Answerable, FindingsResult, Measure, ProblemGroup, Verdict } from './types.ts';
import { judge } from './verdict.ts';

export type * from './types.ts';
export { renderProblems } from './render.ts';

/** Fewer busy samples than this and the order of the list would be luck. */
export const MIN_SAMPLES = 500;
/** Less lock waiting than this in a whole report is not worth ranking. */
const MIN_LOCK_WAIT_MS = 1000;
const MAIN_ROWS = 8;
const OTHER_ROWS = 3;
/** Other threads are listed when they keep this many processor threads busy on average. */
const HEAVY_THREADS = 0.5;
/** For bytes and lock waits: this part of everything recorded. */
const HEAVY_SHARE = 0.15;
/** Busy time per tick this many times the measured tick time is more than rounding or a quieter minute. */
const MISMATCH = 1.5;
/** Part of the busy time between ticks that explains such a mismatch. */
const MUCH_BETWEEN = 0.25;

export interface FindingsInput {
    model: Model;
    /** Threads to look at, by name. Leaves none out by default. */
    threads?: ((name: string) => boolean) | undefined;
    environment: Environment | null;
    classifier: Classifier;
    rules: Rule[];
    /** Adds file and line where your own code is involved. */
    source?: SourceLookup | undefined;
}

/** Threads that share a job, and so a denominator. */
interface ThreadGroup {
    role: ThreadRole;
    label: string;
    threads: Thread[];
    threadCount: number;
    /** The thread that draws the game, which has no use for figures per tick. */
    render: boolean;
}

/** What a group is called when it has one thread, and when it has several. */
const ROLE_LABELS: Record<ThreadRole, [one: string, several: string]> = {
    tick: ['the tick thread', 'the tick threads'],
    network: ['the network thread', 'the network threads'],
    chunk: ['the chunk loading thread', 'the chunk loading threads'],
    plugin: ['the background thread of a plugin', 'the background threads of plugins'],
    jvm: ["Java's own thread", "Java's own threads"],
    other: ['the one other thread', 'the other threads'],
};

function groupThreads(model: Model, include: (name: string) => boolean): ThreadGroup[] {
    const groups = new Map<string, ThreadGroup>();
    for (const thread of model.threads) {
        if (!include(thread.name)) {
            continue;
        }
        const role = threadRole(thread);
        const render = role === 'tick' && RENDER_THREAD.test(thread.name);
        const key = render ? 'render' : role;
        let group = groups.get(key);
        if (!group) {
            groups.set(key, group = { role, label: '', threads: [], threadCount: 0, render });
        }
        group.threads.push(thread);
        group.threadCount += parseThreadLabel(thread.name).count;
    }
    for (const group of groups.values()) {
        group.label = group.render ? "the game's render thread" : ROLE_LABELS[group.role][group.threadCount === 1 ? 0 : 1];
    }
    const tick = groups.get('tick');
    if (tick && groups.has('render')) {
        tick.label = "the game's built-in server";
    } else if (tick && tick.threadCount > 1) {
        tick.label = `the ${tick.threadCount} tick threads`;
    }
    // the drawing thread is what a player of the game notices first
    return ['render', 'tick'].map((key) => groups.get(key)).filter((group) => group !== undefined)
        .concat([...groups].filter(([key]) => key !== 'render' && key !== 'tick').map(([, group]) => group));
}

/**
 * Ticks the main group's cost is spread over. Null with several tick threads,
 * where time summed over regions divided by one counter is no tick's duration.
 */
function tickCount(model: Model, group: ThreadGroup): number | null {
    if (group.role !== 'tick' || group.threadCount !== 1 || group.render) {
        return null;
    }
    const mode = aggregationMode(model.metadata);
    if (mode.kind === 'ticks-over' && mode.includedTicks > 0) {
        return mode.includedTicks;
    }
    const ticks = Object.values(model.windowStats).reduce((all, window) => all + (window.ticks ?? 0), 0);
    return ticks || null;
}

/**
 * Whether busy time divided by ticks is far above the tick time the server
 * measured itself. Then the quotient is no tick's cost and must not be shown.
 */
function exceedsTicks(forest: Forest, ticks: number | null, environment: Environment | null, verdict: Verdict): boolean {
    const measured = Math.max(environment?.mspt?.mean ?? 0, environment?.msptLast1m?.mean ?? 0) || verdict.numbers.medianMs;
    return ticks !== null && measured !== null && forest.total / ticks > measured * MISMATCH;
}

/** Whether there is enough to rank, or what to record instead. */
function canAnswer(model: Model, measure: Measure, forest: Forest | null, samples: number | null, group: ThreadGroup | null): Answerable {
    const again = (why: string) => ({ why, command: profilerCommand(model.metadata, 600, modeFlags(model.metadata)) });
    if (model.mode === 'UNKNOWN') {
        return { ok: false, samples, message: 'This report measures something this version does not know, so nothing is ranked.', capture: null };
    }
    if (!forest || !group) {
        return { ok: false, samples: 0, message: 'The report holds no threads to look at.', capture: again('Record all threads for longer:') };
    }
    if (measure === 'lock-wait') {
        return forest.total >= MIN_LOCK_WAIT_MS ? { ok: true, samples, message: null, capture: null } : {
            ok: false, samples,
            message: `Threads waited ${Math.round(forest.total)} ms for locks in the whole recording. That is too little to matter, so locks are not the problem.`,
            capture: { why: 'To see what costs time instead:', command: profilerCommand(model.metadata, 600) },
        };
    }
    if (samples === null || samples >= MIN_SAMPLES) {
        return { ok: true, samples, message: null, capture: null };
    }
    const what = measure === 'allocation' ? 'memory samples' : 'samples of work';
    const mode = aggregationMode(model.metadata);
    return {
        ok: false, samples,
        message: `Too little data: about ${Math.round(samples)} ${what} on ${group.label}, and at least ${MIN_SAMPLES} are needed to say what costs most.`,
        capture: mode.kind === 'ticks-over'
            ? { why: `Few ticks took over ${mode.thresholdMs} ms. Record for longer:`, command: profilerCommand(model.metadata, 1800, [`--only-ticks-over ${Math.round(mode.thresholdMs)}`]) }
            : again(isGameClient(model)
                ? 'Record for at least 10 minutes while the game runs badly:'
                : 'Record for at least 10 minutes while players are on and it lags:'),
    };
}

function groupTitle(measure: Measure, group: ThreadGroup, healthy: boolean, included: boolean): string {
    if (measure === 'allocation') {
        return `What allocates the most memory on ${group.label}`;
    }
    if (measure === 'lock-wait') {
        return `Longest waits for locks on ${group.label}`;
    }
    if (!included || group.render) {
        return `Where the time goes on ${group.label}`;
    }
    return healthy ? `Largest costs on ${group.label} (no problem found)` : `What to fix first on ${group.label}`;
}

/**
 * Looks for problems in one report.
 *
 * The result is plain data that survives JSON. Pass the model unfiltered: other
 * threads can only be judged when they are in it.
 */
export async function findProblems(input: FindingsInput): Promise<FindingsResult> {
    const { model, environment, classifier } = input;
    const { metadata } = model;
    const measure: Measure = model.mode === 'ALLOCATION' ? 'allocation' : model.mode === 'LOCK' ? 'lock-wait' : 'time';
    const client = isGameClient(model);
    const mods = /fabric|forge|quilt/i.test(`${metadata.platform_metadata?.name} ${metadata.platform_metadata?.brand}`);
    const groups = groupThreads(model, input.threads ?? (() => true));
    const table = createFrameTable(classifier, new Set(Object.keys(metadata.sources ?? {}).map((name) => name.toLowerCase())));
    const durationMs = profileDurationMs(model);
    // execution reports count the interval in microseconds, allocation reports in bytes
    const interval = (metadata.interval ?? 0) / (measure === 'time' ? 1000 : 1);
    const samplesPerCost = measure === 'lock-wait' || interval <= 0 ? 0 : 1 / interval;
    const versions = new Map(Object.values(metadata.sources ?? {}).flatMap((source) =>
        source.name && source.version ? [[source.name, source.version] as const] : []));

    const tick = groups.find((group) => group.role === 'tick') ?? null;
    const severalTickThreads = (groups.find((group) => group.role === 'tick' && !group.render)?.threadCount ?? 0) > 1;
    const verdict = judge(model, environment, severalTickThreads);

    // a waiting tick thread holds up the game, but a waiting helper costs nothing: its group
    // is judged by the processor time it uses, which is what `averageBusyThreads` states
    const forestOf = (group: ThreadGroup): Forest => buildForest(group.threads, table, {
        runningOnly: measure === 'time' && group.role !== 'tick',
        skipPacing: client,
    });
    const built = groups.filter((group) => group.role !== 'jvm').map((group) => ({ group, forest: forestOf(group) }));
    // in a lock report the tick may not wait at all, and a proxy has no tick
    const busiest = [...built].sort((a, b) => b.forest.total - a.forest.total)[0] ?? null;
    const main = built.find(({ group, forest }) => group === tick && (measure === 'time' || forest.total > 0)) ?? busiest;
    const everything = built.reduce((all, { forest }) => all + forest.total, 0);
    const samples = main && samplesPerCost > 0 ? main.forest.total * samplesPerCost : null;
    const answerable = canAnswer(model, measure, main?.forest ?? null, samples, main?.group ?? null);

    const rules = new Set(input.rules);
    const describe = async ({ group, forest }: (typeof built)[number], limit: number): Promise<ProblemGroup> => {
        const { picks, unexplained, leftovers, sparkCost } = pickProblems(forest, table, limit);
        const share = (cost: number): number => (forest.total > 0 ? (cost / forest.total) * 100 : 0);
        const notes: string[] = [];
        if (share(sparkCost) >= 1 && !picks.some((pick) => pick.key.toLowerCase() === 'plugin:spark')) {
            notes.push(`spark's own recording is ${share(sparkCost).toFixed(1)}% and is not a problem.`);
        }
        if (forest.pacing > 0) {
            notes.push('Time spent waiting for the next frame is left out: that is spare time.');
        }
        const isTick = group.role === 'tick';
        // only the slow ticks were kept in such a recording, so its mean is not that of all ticks
        const comparable = measure === 'time' && aggregationMode(metadata).kind !== 'ticks-over';
        const ticks = tickCount(model, group);
        const mismatch = comparable && exceedsTicks(forest, ticks, environment, verdict);
        if (mismatch) {
            notes.push(forest.betweenTotal >= forest.total * MUCH_BETWEEN
                ? `There is no "per tick" figure, because ${share(forest.betweenTotal).toFixed(0)}% of this work ran between ticks and is not part of any tick's length.`
                : 'There is no "per tick" figure, because the recorded work does not fit the tick times the server measured.');
        }
        if (isTick && measure === 'time' && group.threadCount > 1) {
            notes.push('There is no "per tick" figure, because several threads tick at once.');
        }
        if (!isTick && main?.group.role === 'tick') {
            const single = group.threadCount === 1;
            notes.push(`${single ? 'This thread runs' : 'These threads run'} beside the tick and ${single ? 'does' : 'do'} not slow it directly, unless the machine runs out of processor time.`);
        }
        return {
            role: group.role,
            label: group.label,
            title: groupTitle(measure, group, verdict.level === 'healthy', isTick && group === main?.group),
            threadCount: group.threadCount,
            total: forest.total,
            samples: samplesPerCost > 0 ? Math.round(forest.total * samplesPerCost) : null,
            averageBusyThreads: measure === 'time' && durationMs ? forest.total / durationMs : null,
            problems: await describeProblems(picks, {
                forest, table, measure, samplesPerCost, rules,
                ticks: mismatch ? null : ticks,
                seconds: durationMs ? durationMs / 1000 : null,
                windowCount: model.windowCount,
                javaEngine: metadata.sampler_engine === 'JAVA',
                onTick: isTick,
                addon: mods ? 'mod' : 'plugin',
                client,
                bukkit: !client && metadata.platform_metadata?.type === 'SERVER' && !mods,
                versions,
                source: input.source ?? NO_SOURCE,
            }),
            unexplained: { percent: share(unexplained), largest: leftovers.map(({ name, cost }) => ({ name, percent: share(cost) })) },
            notes,
        };
    };

    const heavy = built.filter(({ group, forest }) => {
        if (group === main?.group || (samplesPerCost > 0 && forest.total * samplesPerCost < MIN_SAMPLES)) {
            return false;
        }
        return measure === 'time' ? durationMs !== null && forest.total / durationMs >= HEAVY_THREADS : forest.total >= everything * HEAVY_SHARE;
    }).sort((a, b) => b.forest.total - a.forest.total);

    const mainGroup = answerable.ok && main ? await describe(main, MAIN_ROWS) : null;
    const others: ProblemGroup[] = [];
    for (const entry of answerable.ok ? heavy : []) {
        const described = await describe(entry, OTHER_ROWS);
        // spark keeps its own thread busy while it records, which ends with the recording
        const spark = described.problems.find((problem) => problem.id.toLowerCase() === 'plugin:spark');
        if (!spark || spark.cost.percent < 50) {
            others.push(described);
        }
    }

    const limits: string[] = [];
    const mode = aggregationMode(metadata);
    if (mode.kind === 'ticks-over') {
        limits.push(`Only ticks over ${mode.thresholdMs} ms were recorded (${mode.includedTicks} of them), so the shares describe those slow ticks and not normal running.`);
    }
    if (measure === 'allocation') {
        limits.push('This report counts memory, not time. A large share here says nothing about how long the code takes.');
    } else if (measure === 'lock-wait') {
        limits.push('This report counts waiting for locks only. It does not show what uses the processor.');
    } else if (metadata.sampler_engine === 'JAVA') {
        limits.push("Recorded with spark's Java sampler, which shows a thread queueing for a lock as if it were working.");
    }
    if (groups.length > 0 && groups.every((group) => group.role === 'tick') && measure === 'time') {
        limits.push('Only the tick was recorded or selected, so other threads are not judged. Add --thread * to the command to include them.');
    }
    return { measure, verdict, answerable, main: mainGroup, others, machine: findMachineCauses(model, environment, verdict), limits };
}
