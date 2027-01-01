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
import { targetOf, type Rule, type Setting } from '../rules/index.ts';
import { NO_SOURCE, type SourceLookup } from '../format/source.ts';
import { isGameClient, parseThreadLabel, RENDER_THREAD, threadRole, type ThreadRole } from '../classify/threads.ts';
import { SMALLEST_CHANGE } from '../compare/chance.ts';
import type { Model, Thread } from '../format/types.ts';
import { aggregationMode, averagePlayers, profileDurationMs } from '../tree/windows.ts';
import { modeFlags, profilerCommand } from './capture.ts';
import { describeProblems } from './describe.ts';
import { createInspector } from './inspect.ts';
import { pluginCosts } from './methods.ts';
import { buildForest, type Forest } from './forest.ts';
import { createFrameTable, type FrameTable } from './frames.ts';
import { openSettings } from './settings/files.ts';
import { findMachineCauses } from './machine/index.ts';
import { findCrowds } from './places/index.ts';
import { isHoldUp, pickProblems, type Pick } from './pick.ts';
import { proxyPlace } from './proxy/areas.ts';
import { holdsUp, measureProxy, type ProxyLoad } from './proxy/load.ts';
import { BLOCKED_SHARE, SLOW_HANDLER_SHARE } from './proxy/verdict.ts';
import { estimateCapacity } from './slowdown/capacity.ts';
import { findSlowdown } from './slowdown/index.ts';
import { findSuspect } from './spikes.ts';
import { costsByMinute } from './minutes/index.ts';
import { nextStep } from './nextStep.ts';
import { packetsNote } from './packets.ts';
import { listed } from './wording.ts';
import { findRhythm } from './rhythm.ts';
import type { Answerable, FindingsResult, Measure, MinuteCosts, PlayerCapacity, Problem, ProblemGroup, Slowdown, Suspect, Verdict } from './types.ts';
import { judge, MUCH_BETWEEN } from './verdict.ts';

export type * from './types.ts';
export { renderProblems } from './render.ts';
export { costText, ownCostText, SUMS_RANK_LOWER, sumsRankLower, unitText } from './wording.ts';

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
/** Spare time from this percent on is worth a word. */
const SPARE_TOLD = 1;
/** Busy time per tick this many times the measured tick time is more than rounding or a quieter minute. */
const MISMATCH = 1.5;

export interface FindingsInput {
    model: Model;
    /** Threads to look at, by name. Leaves none out by default. */
    threads?: ((name: string) => boolean) | undefined;
    environment: Environment | null;
    classifier: Classifier;
    rules: Rule[];
    /** Adds file and line where your own code is involved. */
    source?: SourceLookup | undefined;
    /**
     * The catalogue of settings, and the settings files the report carries, as spark
     * wrote them. Both are named by the caller, because a cleaned report has lost its
     * files and "the report has none" would be wrong then. Without this, advice names
     * no settings. Only values of catalogued settings a problem names reach the result.
     */
    settings?: { catalogue: Map<string, Setting>; files: Record<string, string> | undefined } | undefined;
    /** Sees the samples behind each group while they are at hand. They are too large to keep. */
    onGroup?: (group: ProblemGroup, samples: GroupSamples) => void;
}

/** Where the problems of a group sit in its call trees. A pick's `key` is the `id` of its problem. */
export interface GroupSamples {
    forest: Forest;
    table: FrameTable;
    picks: Pick[];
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
    helper: ['the thread of the console or the log', 'the threads of the console and the log'],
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
 * A recording of slow ticks by the Java sampler is held against the slowest one: it gives a
 * tick more time than it took.
 */
function exceedsTicks(forest: Forest, ticks: number | null, environment: Environment | null, verdict: Verdict, onlySlowTicks: boolean): boolean {
    if (onlySlowTicks) {
        const slowest = Math.max(verdict.numbers.maxMs ?? 0, verdict.numbers.worstWindowMs ?? 0);
        return ticks !== null && slowest > 0 && forest.total / ticks > slowest;
    }
    const measured = Math.max(environment?.mspt?.mean ?? 0, environment?.msptLast1m?.mean ?? 0) || verdict.numbers.medianMs;
    return ticks !== null && measured !== null && forest.total / ticks > measured * MISMATCH;
}

/** The percent of their time in which tick threads had nothing to do. */
function spareShare({ threads }: ThreadGroup, forest: Forest): number {
    const recorded = threads.reduce((sum, { totalByWindow }) => totalByWindow.reduce((all, cost) => all + cost, sum), 0);
    return recorded > 0 ? (Math.max(0, recorded - forest.total - forest.spark) / recorded) * 100 : 0;
}

/** Whether there is enough to rank, or what to record instead. */
function canAnswer(model: Model, measure: Measure, forest: Forest | null, samples: number | null, group: ThreadGroup | null, verdict: Verdict): Answerable {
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
    // a wait that holds players up counts from far fewer samples than an order of costs
    if (samples === null || samples >= MIN_SAMPLES || blamedThreads(verdict)) {
        return { ok: true, samples, message: null, capture: null };
    }
    if (verdict.proxy && verdict.level === 'healthy') {
        return {
            ok: false, samples,
            message: `This proxy had next to nothing to do: about ${Math.round(samples)} samples of work on ${group.label}. That is too little to rank, and nothing here needs a fix.`,
            capture: again('To see what costs most, record for at least 10 minutes while many players are on:'),
        };
    }
    const what = measure === 'allocation' ? 'memory samples' : 'samples of work';
    const mode = aggregationMode(model.metadata);
    return {
        ok: false, samples,
        message: `Too little data: about ${Math.round(samples)} ${what} on ${group.label}, and at least ${MIN_SAMPLES} are needed to say what costs most.`,
        capture: mode.kind === 'ticks-over'
            ? { why: `Few ticks took over ${mode.thresholdMs} ms. Record for longer:`, command: profilerCommand(model.metadata, 1800, [`--only-ticks-over ${Math.round(mode.thresholdMs)}`]) }
            : again(verdict.proxy ? 'Record for at least 10 minutes while many players are on:' : isGameClient(model)
                ? 'Record for at least 10 minutes while the game runs badly:'
                : 'Record for at least 10 minutes while players are on and it lags:'),
    };
}

/** Servers without features of their own beyond the common ones. */
const COMMON_SERVERS = /^(paper|spigot|craftbukkit|bukkit|folia)$/i;

/** The name of the fork a Bukkit server runs, or null for the common servers and everything else. */
function forkName(model: Model, bukkit: boolean): string | null {
    const platform = model.metadata.platform_metadata;
    const name = platform?.brand || platform?.name;
    return bukkit && name && !COMMON_SERVERS.test(name) ? name : null;
}

/** The threads a verdict on a proxy blames, or null. */
function blamedThreads({ proxy }: Verdict): ThreadRole | null {
    switch (proxy?.cause) {
        case 'blocked-network-thread':
        case 'full-network-thread':
        case 'plugin-on-network':
            return 'network';
        case 'slow-handler':
            return 'plugin';
        default:
            return null;
    }
}

/** From how many ms the waits of plugins on these threads of a proxy matter, or null where they hold up nobody. */
function holdUpOf(role: ThreadRole, load: ProxyLoad): number | null {
    return role === 'network' ? load.loopMs * BLOCKED_SHARE : role === 'plugin' ? load.handlerMs * SLOW_HANDLER_SHARE : null;
}

function groupTitle(measure: Measure, group: ThreadGroup, verdict: Verdict, included: boolean): string {
    if (measure === 'allocation') {
        return `What allocates the most memory on ${group.label}`;
    }
    if (measure === 'lock-wait') {
        return `Longest waits for locks on ${group.label}`;
    }
    if (!included || group.render) {
        return `Where the time goes on ${group.label}`;
    }
    if (verdict.level === 'spikes' && verdict.pattern?.kind === 'once') {
        return `Largest costs on ${group.label} over the whole recording, not during the freeze`;
    }
    if (verdict.level === 'unknown') {
        return `Largest costs on ${group.label}`;
    }
    return verdict.level === 'healthy' ? `Largest costs on ${group.label} (no problem found)` : `What to fix first on ${group.label}`;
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
    const proxy = metadata.platform_metadata?.type === 'PROXY';
    const bukkit = !client && metadata.platform_metadata?.type === 'SERVER' && !mods;
    const fork = forkName(model, bukkit);
    const groups = groupThreads(model, input.threads ?? (() => true));
    const table = createFrameTable(classifier, new Set(Object.keys(metadata.sources ?? {}).map((name) => name.toLowerCase())),
        { fork: fork !== null, ...(proxy ? { placeOf: proxyPlace } : {}) });
    const durationMs = profileDurationMs(model);
    // execution reports count the interval in microseconds, allocation reports in bytes
    const interval = (metadata.interval ?? 0) / (measure === 'time' ? 1000 : 1);
    const samplesPerCost = measure === 'lock-wait' || interval <= 0 ? 0 : 1 / interval;
    const versions = new Map(Object.values(metadata.sources ?? {}).flatMap((source) =>
        source.name && source.version ? [[source.name, source.version] as const] : []));

    const tick = groups.find((group) => group.role === 'tick') ?? null;
    const severalTickThreads = (groups.find((group) => group.role === 'tick' && !group.render)?.threadCount ?? 0) > 1;
    // a waiting tick thread holds up the game, but a waiting helper costs nothing: its group
    // is judged by the processor time it uses, which is what `averageBusyThreads` states.
    // On a proxy some waits hold up players
    const waits = proxy ? holdsUp(table) : 'none';
    const forestOf = (group: ThreadGroup): Forest => buildForest(group.threads, table, {
        waits: measure !== 'time' || group.role === 'tick' ? 'all' : group.role === 'network' || group.role === 'plugin' ? waits : 'none',
        skipPacing: client,
        skipSpark: measure === 'time' && group.role !== 'tick',
    });
    const built = groups.filter((group) => group.role !== 'jvm').map((group) => ({ group, forest: forestOf(group) }));
    const forestFor = (role: ThreadRole): Forest | null => built.find(({ group }) => group.role === role)?.forest ?? null;
    const load = proxy && measure === 'time' ? measureProxy(forestFor('network'), forestFor('plugin'), table) : null;
    const ticking = measure === 'time' && durationMs ? forestFor('tick') : null;
    const between = ticking && ticking.total > 0 ? { ofWork: ticking.betweenTotal / ticking.total, ofTime: ticking.betweenTotal / durationMs! } : null;
    const verdict = judge(model, environment, severalTickThreads, load, between);
    // in a lock report the tick may not wait at all, and a proxy has no tick
    const busiest = [...built].sort((a, b) => b.forest.total - a.forest.total)[0] ?? null;
    const blamed = built.find(({ group }) => group.role === blamedThreads(verdict));
    const main = blamed ?? built.find(({ group, forest }) => group === tick && (measure === 'time' || forest.total > 0)) ?? busiest;
    const everything = built.reduce((all, { forest }) => all + forest.total, 0);
    const samples = main && samplesPerCost > 0 ? main.forest.total * samplesPerCost : null;
    const answerable = canAnswer(model, measure, main?.forest ?? null, samples, main?.group ?? null, verdict);

    const rules = new Set(input.rules);
    // one freeze says nothing about the settings, and apart from it the server keeps up
    const { tps1m, tps5m, medianMs } = verdict.numbers;
    // too short to call it healthy, but nothing it holds was slow
    const tooShort = verdict.level === 'unknown' && !proxy && (tps1m ?? tps5m ?? medianMs) !== null;
    const keepsUp = verdict.level === 'healthy' || tooShort || (verdict.level === 'spikes' && verdict.pattern?.kind === 'once');
    const settings = input.settings && !client ? {
        catalogue: input.settings.catalogue, files: openSettings(input.settings.files), target: targetOf(model), healthy: keepsUp,
        gameRules: metadata.platform_statistics?.world?.game_rules ?? [],
    } : null;
    const crowds = findCrowds(metadata.platform_statistics?.world);
    const players = Math.round(averagePlayers(model) ?? 0) || null;
    const seconds = durationMs ? durationMs / 1000 : null;
    const platform = metadata.platform_metadata;
    // the ticks of a game client say nothing about how smoothly it draws
    const check = { metadata, seconds, onlyTickThreads: model.threads.every((thread) => threadRole(thread) === 'tick'), client, players: averagePlayers(model), healthy: keepsUp && !client };
    let suspect: Suspect | null = null;
    let slowdown: Slowdown | null = null;
    let capacity: PlayerCapacity | null = null;
    let minutes: MinuteCosts[] = [];
    const busyThreads = (group: ThreadGroup, forest: Forest): number | null =>
        (measure === 'time' && durationMs ? (group.role === 'tick' ? forest.total : forest.working) / durationMs : null);
    const describe = async ({ group, forest }: (typeof built)[number], limit: number): Promise<ProblemGroup> => {
        const { picks, unexplained, leftovers, sparkCost, unlisted, ownership } = pickProblems(forest, table, limit, load && holdUpOf(group.role, load));
        const share = (cost: number): number => (forest.total > 0 ? (cost / forest.total) * 100 : 0);
        const notes: string[] = [];
        if (share(sparkCost) >= 1 && !picks.some((pick) => pick.key.toLowerCase() === 'plugin:spark')) {
            notes.push(`spark's own recording is ${share(sparkCost).toFixed(1)}% and is not a problem.`);
        }
        if (share(forest.spark) >= 1) {
            notes.push(`spark's own recording took ${(forest.spark / 1000).toFixed(1)} s more on these threads. It is left out, because it ends with the recording.`);
        }
        if (picks.some(isHoldUp) && load && holdUpOf(group.role, load) !== null) {
            notes.push('Plugins that make players wait come first, whatever their share.');
        }
        if (forest.pacing > 0) {
            notes.push('Time spent waiting for the next frame is left out: that is spare time.');
        }
        const isTick = group.role === 'tick';
        // only the slow ticks were kept in such a recording, so its mean is not that of all ticks
        const comparable = measure === 'time' && aggregationMode(metadata).kind !== 'ticks-over';
        const ticks = tickCount(model, group);
        const mode = aggregationMode(metadata);
        const mismatch = (comparable || (measure === 'time' && metadata.sampler_engine === 'JAVA')) && exceedsTicks(forest, ticks, environment, verdict, !comparable);
        if (mismatch) {
            notes.push(!comparable
                ? 'There is no "per tick" figure, because the recorded work comes to more for each slow tick than the slowest one took.'
                : forest.betweenTotal >= forest.total * MUCH_BETWEEN
                ? `There is no "per tick" figure, because ${share(forest.betweenTotal).toFixed(0)}% of this work ran between ticks and is not part of any tick's length.`
                : 'There is no "per tick" figure, because the recorded work does not fit the tick times the server measured.');
        }
        if (isTick && measure === 'time' && group.threadCount > 1) {
            notes.push('There is no "per tick" figure, because several threads tick at once.');
        }
        const packets = isTick && !group.render && measure === 'time' ? packetsNote(forest, table) : null;
        if (packets !== null) {
            notes.push(packets);
        }
        if (!isTick && main?.group.role === 'tick') {
            const single = group.threadCount === 1;
            notes.push(`${single ? 'This thread runs' : 'These threads run'} beside the tick and ${single ? 'does' : 'do'} not slow it directly, unless the machine runs out of processor time.`);
        }
        const perTick = measure !== 'allocation' && ticks !== null && !mismatch;
        // how many ticks of a minute were kept is not known when only slow ones were
        const lengths = mode.kind === 'ticks-over' ? [] : model.windows.map((id) => model.windowStats[String(id)]?.[perTick ? 'ticks' : 'duration'] ?? 0);
        const inspector = createInspector(forest, table, model.windowCount, samplesPerCost, lengths);
        const plugins = pluginCosts(forest, table, ownership, inspector, samplesPerCost);
        const smallest = measure === 'allocation' ? forest.total * 0.01 : perTick ? SMALLEST_CHANGE.msPerTick * ticks : SMALLEST_CHANGE.msPerSecond * (seconds ?? 0);
        const costs = [...picks.filter(({ kind, plugin }) => plugin < 0 || kind === 'lock').map(({ cost }) => cost),
            ...plugins.flatMap(({ percent, methods }) => [percent, ...methods.map((method) => method.percent)]).map((percent) => (percent / 100) * forest.total)];
        const problems = await describeProblems(picks, {
            plugins,
            groupCheck: {
                tested: Math.max(1, costs.filter((cost) => cost >= smallest).length) * (1 + heavy.length),
                smallestPercent: share(smallest),
                misplaced: measure === 'time' && metadata.sampler_engine === 'JAVA',
            },
            forest, table, measure, samplesPerCost, rules, inspector,
            ticks: mismatch ? null : ticks,
            seconds,
            javaEngine: metadata.sampler_engine === 'JAVA',
            onTick: isTick,
            addon: mods ? 'mod' : 'plugin',
            client, bukkit, fork, versions,
            proxy: !proxy ? null : { threads: group.role === 'network' || group.role === 'plugin' ? group.role : 'other', velocity: /velocity/i.test(`${platform?.name} ${platform?.brand}`) },
            source: input.source ?? NO_SOURCE,
            settings, check, crowds,
            regions: severalTickThreads,
            brief: {
                threads: group.label, measure, players, seconds, client, proxy,
                platform: [platform?.brand || platform?.name, platform?.minecraft_version].filter(Boolean).join(' ') || null,
                slowTicksOverMs: mode.kind === 'ticks-over' ? mode.thresholdMs : null,
            },
        });
        if (isTick && comparable && !group.render && verdict.level === 'spikes') {
            suspect ??= findSuspect(model, forest, picks, problems, verdict.pattern);
        }
        // minutes mix all regions when several threads tick, and a game client has no use for them
        const { idealMs } = verdict.numbers;
        if (isTick && group.threadCount === 1 && !client && idealMs !== null) {
            capacity = estimateCapacity(model, idealMs);
            minutes = comparable && samplesPerCost > 0 ? costsByMinute({ model, forest, table, picks, samplesPerCost, idealMs }) : [];
            slowdown = findSlowdown({
                model, idealMs, longTicks: verdict.level === 'spikes',
                costs: comparable && !mismatch && samplesPerCost > 0 ? { forest, picks, problems, samplesPerCost } : null,
            });
        }
        const found: ProblemGroup = {
            id: group.render ? 'render' : group.role,
            role: group.role,
            label: group.label,
            host: client ? 'game' : proxy ? 'proxy' : 'server',
            title: groupTitle(measure, group, verdict, (isTick || proxy) && group === main?.group),
            threadCount: group.threadCount,
            total: forest.total,
            slowTicksOverMs: mode.kind === 'ticks-over' ? mode.thresholdMs : null,
            samples: samplesPerCost > 0 ? Math.round(forest.total * samplesPerCost) : null,
            averageBusyThreads: busyThreads(group, forest),
            problems,
            unexplained: { percent: share(unexplained), largest: leftovers.map(({ name, cost }) => ({ name, percent: share(cost) })) },
            unlisted: unlisted.map(({ key, cost, within }) => ({ id: key, percent: share(cost), within: within.map((part) => ({ problem: part.pick, percent: share(part.cost) })) })),
            plugins,
            msPerTick: perTick ? forest.total / ticks : null,
            notes,
        };
        input.onGroup?.(found, { forest, table, picks });
        return found;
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
        others.push(await describe(entry, OTHER_ROWS));
    }

    const limits: string[] = [];
    const mode = aggregationMode(metadata);
    if (mode.kind === 'ticks-over') {
        limits.push(`Only ticks over ${mode.thresholdMs} ms were recorded (${mode.includedTicks} of them), so the shares describe those slow ticks and not normal running.`);
    }
    if (proxy) {
        limits.push('Advice for proxies is less certain than for game servers. It was checked on proxies under test load, not on a busy one with real players.');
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
    const spare = measure === 'time' && mode.kind === 'all' && main?.group.role === 'tick' && !main.group.render ? spareShare(main.group, main.forest) : 0;
    if (spare >= SPARE_TOLD) {
        limits.push(`For ${spare.toFixed(0)}% of the recorded time, ${main!.group.label} only waited for the next tick. That is spare time and is left out of all percentages.`);
    }
    const machine = findMachineCauses(model, environment, verdict);
    return {
        measure, verdict, suspect, slowdown, capacity, minutes, crowds, answerable,
        nextStep: nextStep({ model, verdict, answerable, main: mainGroup, machine, suspect, minutes }),
        rhythm: !client && !proxy && verdict.numbers.idealMs !== null ? findRhythm(metadata.metrics, verdict.numbers.idealMs) : null,
        recorded: main && { total: main.forest.total, averageBusyThreads: busyThreads(main.group, main.forest) },
        main: mainGroup, others, machine, limits,
    };
}

/** The problem a person or an agent asks for: by its number in the main list, its id, or `group/id`. */
export function findProblem({ main, others }: FindingsResult, wanted: string): Problem | null {
    if (/^\d+$/.test(wanted)) {
        return listed(main?.problems ?? [])[Number(wanted) - 1] ?? null;
    }
    const known = [main, ...others].flatMap((group) => (group ? group.problems.map((problem) => ({ group: group.id, problem })) : []));
    return known.find(({ group, problem }) => problem.id === wanted || `${group}/${problem.id}` === wanted)?.problem ?? null;
}
