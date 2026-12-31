/**
 * Builds the result of one report. Every field is written out by hand, so nothing
 * new in a report or in an analysis can get into it unnoticed.
 *
 * @author Braydon (Rainnny)
 */
import type { AllocReport } from '../details/alloc.ts';
import type { Analysis, Hotspot } from '../details/analyze.ts';
import type { HeapReport, HeapRow } from '../details/heap.ts';
import type * as Found from '../findings/types.ts';
import type { HeapData, Model, SamplerMetadata } from '../format/types.ts';
import { outcomesOf, type Selection } from '../rules/index.ts';
import { modelEnvironment, type Environment, type TickTimes as MeasuredTicks } from '../runtime/environment.ts';
import { recommendFlags } from '../runtime/flags.ts';
import { aggregationMode, profileDurationMs } from '../tree/windows.ts';
import { memoryFlags } from './clean.ts';
import { proseFor, reportText, reportTextOrNull } from './text.ts';
import type * as Result from './types.ts';

const MAX_PLUGINS = 500;
const MAX_THREADS = 50;
const MAX_HEAP_TYPES = 200;
const MAX_THREAD_NAMES = 5;

type Mark = (text: string) => Result.Prose;

/** Three decimals are more than any sample supports. A broken number in a report becomes 0. */
const round = (value: number): number => (Number.isFinite(value) ? Math.round(value * 1000) / 1000 || 0 : 0);
const roundOrNull = (value: number | null | undefined): number | null => (value === null || value === undefined ? null : round(value));
/** Protobuf cannot tell a missing number from 0, and for these fields 0 means missing. */
const positiveOrNull = (value: number | null | undefined): number | null => (value ? round(value) : null);
const percent = (share: number): number => round(share * 100);

function moment(ms: number | null | undefined): string | null {
    const date = new Date(ms || NaN);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

// ---- what was recorded ----

const KINDS: Record<Model['mode'], Result.ReportInfo['kind']> = { EXECUTION: 'time', ALLOCATION: 'allocation', LOCK: 'lock-wait', UNKNOWN: 'unknown' };

function describePlatform({ platform_metadata: platform }: SamplerMetadata): Result.Platform | null {
    return platform ? {
        type: (platform.type?.toLowerCase() ?? 'unknown') as Result.Platform['type'],
        name: reportTextOrNull(platform.name),
        brand: reportTextOrNull(platform.brand),
        version: reportTextOrNull(platform.version),
        minecraftVersion: reportTextOrNull(platform.minecraft_version),
    } : null;
}

function describePlugins(metadata: SamplerMetadata): Pick<Result.ReportInfo, 'plugins' | 'pluginCount'> {
    const plugins = Object.entries(metadata.sources ?? {})
        .filter(([, source]) => !source.builtin)
        .map(([key, { name, version }]): Result.Plugin => ({ name: reportText(name || key), version: reportTextOrNull(version) }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return { plugins: plugins.slice(0, MAX_PLUGINS), pluginCount: plugins.length };
}

function describeReport(model: Model): Result.ReportInfo {
    const { metadata } = model;
    const mode = aggregationMode(metadata);
    const kind = KINDS[model.mode];
    return {
        kind,
        startedAt: moment(metadata.start_time),
        endedAt: moment(metadata.end_time),
        durationMs: roundOrNull(profileDurationMs(model)),
        intervalMs: kind === 'time' && metadata.interval ? round(metadata.interval / 1000) : null,
        engine: metadata.sampler_engine ? metadata.sampler_engine.toLowerCase() as 'java' | 'async' | 'unknown' : null,
        ticks: positiveOrNull(metadata.number_of_ticks),
        slowTicksOverMs: mode.kind === 'ticks-over' ? round(mode.thresholdMs) : null,
        platform: describePlatform(metadata),
        ...describePlugins(metadata),
    };
}

// ---- findings ----

const describeParts = (parts: Found.Part[]): Result.Part[] =>
    parts.map(({ name, percentOfProblem }) => ({ name: reportText(name), percentOfProblem: round(percentOfProblem) }));

const describeCapture = (capture: Found.Capture | null, mark: Mark): Result.Capture | null =>
    capture && { why: mark(capture.why), command: capture.command };

/**
 * Ids for the problems of a group: its own id in front, since the same plugin can
 * be in two groups. The number at the end is for two methods whose names differ
 * only in what `stableName` leaves out.
 */
export function problemIds(group: Found.ProblemGroup): Result.ReportText[] {
    const seen = new Map<string, number>();
    return group.problems.map(({ id }) => {
        const count = (seen.get(id) ?? 0) + 1;
        seen.set(id, count);
        return reportText(`${group.id}/${id}${count > 1 ? `~${count}` : ''}`);
    });
}

const shown = (value: Found.SettingValue | null): Result.ReportText | number | boolean | null =>
    typeof value === 'string' ? reportText(value) : typeof value === 'number' ? round(value) : value;

const describeSetting = (setting: Found.SettingAdvice, mark: Mark): Result.SettingAdvice => ({
    id: setting.id,
    name: setting.name,
    does: setting.does,
    status: setting.status,
    world: reportTextOrNull(setting.world),
    file: setting.file,
    key: reportTextOrNull(setting.key),
    now: shown(setting.now),
    default: setting.default,
    suggested: setting.suggested,
    reason: mark(setting.reason),
    effect: setting.effect,
    undo: setting.undo,
    source: setting.source,
});

const describeTask = ({ start, why, change, keep, from }: Found.DeveloperTask, mark: Mark): Result.DeveloperTask => ({
    start: start && { method: reportText(start.method), percentOfProblem: round(start.percentOfProblem), file: start.file, line: start.line },
    why: why === null ? null : mark(why),
    change: change.map(mark),
    keep: keep.map(mark),
    addedFrom: from,
});

const describeCheck = ({ command, conditions, now, clearlyBelowPercent, expected, slowTicks, optional }: Found.Check, mark: Mark): Result.Check => ({
    command: mark(command),
    conditions: conditions.map(mark),
    now: { percent: round(now.percent), msPerTick: roundOrNull(now.msPerTick) },
    clearlyBelowPercent: roundOrNull(clearlyBelowPercent),
    expected: expected && { percent: round(expected.percent), msPerTick: roundOrNull(expected.msPerTick), when: mark(expected.when) },
    slowTicks: slowTicks && { overMs: round(slowTicks.overMs), per10Minutes: round(slowTicks.per10Minutes), clearlyBelow: roundOrNull(slowTicks.clearlyBelow) },
    optional,
});

function describeProblem(problem: Found.Problem, id: Result.ReportText, mark: Mark): Result.Problem {
    const { cost, evidence } = problem;
    return {
        id,
        kind: problem.kind,
        title: mark(problem.title),
        cost: {
            percent: round(cost.percent),
            totalMs: roundOrNull(cost.totalMs),
            msPerTick: roundOrNull(cost.msPerTick),
            megabytes: roundOrNull(cost.megabytes),
            megabytesPerSecond: roundOrNull(cost.megabytesPerSecond),
            megabytesPerTick: roundOrNull(cost.megabytesPerTick),
        },
        owner: { type: problem.owner.type, name: reportText(problem.owner.name) },
        evidence: {
            samples: roundOrNull(evidence.samples),
            sites: describeParts(evidence.sites),
            callers: describeParts(evidence.callers),
            inside: describeParts(evidence.inside),
            betweenTicksPercent: roundOrNull(evidence.betweenTicksPercent),
            minutes: evidence.windows && {
                present: evidence.windows.present,
                of: evidence.windows.of,
                lowestPercent: round(evidence.windows.lowestPercent),
                highestPercent: round(evidence.windows.highestPercent),
            },
        },
        source: problem.source.map(({ method, file, line }) => ({ method: reportText(method), file, line })),
        explanation: mark(problem.explanation),
        advice: problem.advice.map(({ text, gameplay, from }) => ({ text: mark(text), gameplay: gameplay && { effect: gameplay.effect, undo: gameplay.undo }, addedFrom: from })),
        settings: problem.settings.map((setting) => describeSetting(setting, mark)),
        forkSettings: problem.forkSettings.map(({ file, key, now }) => ({ file: reportText(file), key: reportText(key), now: now === null || typeof now === 'boolean' ? now : round(now) })),
        developer: problem.developer && describeTask(problem.developer, mark),
        check: describeCheck(problem.check, mark),
        rule: problem.rule,
        confidence: { level: problem.confidence.level, reason: mark(problem.confidence.reason) },
        confirm: mark(problem.confirm),
        limit: problem.limit === null ? null : mark(problem.limit),
        brief: mark(problem.brief),
    };
}

function describeGroup(group: Found.ProblemGroup, mark: Mark): Result.ProblemGroup {
    const ids = problemIds(group);
    return {
        id: group.id,
        title: mark(group.title),
        threadCount: group.threadCount,
        total: round(group.total),
        slowTicksOverMs: roundOrNull(group.slowTicksOverMs),
        samples: roundOrNull(group.samples),
        averageBusyThreads: roundOrNull(group.averageBusyThreads),
        problems: group.problems.map((problem, i) => describeProblem(problem, ids[i]!, mark)),
        unexplained: {
            percent: round(group.unexplained.percent),
            largest: group.unexplained.largest.map((part) => ({ name: reportText(part.name), percent: round(part.percent) })),
        },
        notes: group.notes.map(mark),
    };
}

function describeFindings({ verdict, suspect, answerable, main, others, machine, limits }: Found.FindingsResult, mark: Mark): Result.Findings {
    const { numbers, pattern } = verdict;
    const suspected = main && suspect ? main.problems.findIndex((problem) => problem.id === suspect.problem) : -1;
    return {
        verdict: {
            level: verdict.level,
            headline: mark(verdict.headline),
            reasons: verdict.reasons.map(mark),
            numbers: {
                tps1m: roundOrNull(numbers.tps1m),
                tps5m: roundOrNull(numbers.tps5m),
                targetTps: round(numbers.targetTps),
                medianMs: roundOrNull(numbers.medianMs),
                p95Ms: roundOrNull(numbers.p95Ms),
                maxMs: roundOrNull(numbers.maxMs),
                idealMs: round(numbers.idealMs),
                worstWindowMs: roundOrNull(numbers.worstWindowMs),
            },
            pattern: pattern && {
                kind: pattern.kind,
                minutes: pattern.minutes,
                slowMinutes: pattern.slowMinutes,
                overMs: round(pattern.overMs),
                usualMs: round(pattern.usualMs),
                worstMs: round(pattern.worstMs),
            },
            capture: describeCapture(verdict.capture, mark),
        },
        suspect: main && suspect && suspected >= 0 ? { problem: problemIds(main)[suspected]!, text: mark(suspect.text) } : null,
        answerable: {
            ok: answerable.ok,
            samples: roundOrNull(answerable.samples),
            message: answerable.message === null ? null : mark(answerable.message),
            capture: describeCapture(answerable.capture, mark),
        },
        main: main && describeGroup(main, mark),
        others: others.map((group) => describeGroup(group, mark)),
        machine: machine.map(({ id, title, detail, advice, likelyCause }) => ({ id, title: mark(title), detail: mark(detail), advice: mark(advice), likelyCause })),
        limits: limits.map(mark),
    };
}

function describeRules(selection: Selection, findings: Found.FindingsResult): Result.RuleOutcomes {
    const used = [findings.main, ...findings.others].flatMap((group) => group?.problems ?? []).flatMap(({ rule }) => rule ?? []);
    const origins = new Map(selection.rules.map(({ id, origin }) => [id, origin.builtIn ? null : origin.name]));
    const result: Result.RuleOutcomes = { found: [], notFoundCount: 0, couldNotCheck: [] };
    for (const outcome of outcomesOf(selection, used)) {
        if (outcome.result === 'could not check') {
            const same = result.couldNotCheck.find(({ reason }) => reason === outcome.reason);
            if (same) {
                same.ids.push(outcome.id);
            } else {
                result.couldNotCheck.push({ reason: outcome.reason, ids: [outcome.id] });
            }
        } else if (outcome.result === 'found') {
            result.found.push({ id: outcome.id, addedFrom: origins.get(outcome.id) ?? null });
        } else {
            result.notFoundCount++;
        }
    }
    return result;
}

// ---- runtime and flags ----

const describeTicks = (times: MeasuredTicks | null): Result.TickTimes | null =>
    times && { meanMs: round(times.mean), medianMs: round(times.median), p95Ms: round(times.p95), maxMs: round(times.max) };

function describeRuntime(environment: Environment, mark: Mark): Result.Runtime {
    const { jdk, os, cpu, physical, heap, tps, ping } = environment;
    return {
        java: jdk && { vendor: reportText(jdk.vendor), version: reportText(jdk.version), build: reportText(jdk.build) },
        os: os && { name: reportText(os.name), arch: reportText(os.arch) },
        cpu: cpu && {
            model: reportText(cpu.model),
            threads: cpu.threads,
            processPercent: cpu.process === null ? null : percent(cpu.process),
            systemPercent: cpu.system === null ? null : percent(cpu.system),
        },
        memory: physical && { usedBytes: round(physical.used), totalBytes: round(physical.total) },
        heap: heap && { usedBytes: round(heap.used), committedBytes: round(heap.committed), maxBytes: positiveOrNull(heap.max) },
        tps: tps && tps.last1m > 0 ? { last1m: round(tps.last1m), last5m: roundOrNull(tps.last5m), last15m: roundOrNull(tps.last15m), target: roundOrNull(tps.target) } : null,
        tickTimes: describeTicks(environment.mspt),
        tickTimesLastMinute: describeTicks(environment.msptLast1m),
        playerCount: roundOrNull(environment.players),
        ping: ping && { medianMs: round(ping.median), p95Ms: round(ping.p95) },
        uptimeMs: roundOrNull(environment.uptimeMs),
        collector: environment.collector,
        collections: environment.gc.map((stats) => ({
            name: reportText(stats.name),
            kind: stats.kind,
            generation: stats.generation,
            count: round(stats.total),
            averageMs: round(stats.avgTimeMs),
            everyMs: roundOrNull(stats.everyMs),
            recentAverageMs: roundOrNull(stats.recentAvgTimeMs),
        })),
        // filtered again, because all arguments are there when private data was asked for
        memoryFlags: memoryFlags(environment.vmArgs ?? ''),
        notes: environment.findings.map(({ id, level, title, detail }) => ({ id, level, title: mark(title), detail: mark(detail) })),
    };
}

function describeFlags(environment: Environment): Result.FlagAdvice | null {
    // the advice quotes values, so it only gets to see the checked ones
    const checked = memoryFlags(environment.vmArgs ?? '');
    if (!checked.length) {
        return null;
    }
    const flags = Object.fromEntries(Object.entries(environment.flags).filter(([name]) => checked.some((flag) => flag.includes(name))));
    const advice = recommendFlags({ env: { ...environment, vmArgs: checked.join(' '), flags }, gcShareOfActive: null });
    return {
        javaMajor: advice.jdkMajor,
        heapBytes: roundOrNull(advice.heapBytes),
        changes: advice.changes.map(({ id, level, title, edit, why, cost }) => ({ id, level, title, edit, why, cost })),
        kept: advice.kept.map(({ flag, why }) => ({ flag, why })),
    };
}

// ---- details ----

const describePlace = (method: string, file: string | null, line: number | undefined): Result.SourcePlace | null =>
    file === null ? null : { method: reportText(method), file, line: line ?? 0 };

const describeMethod = (spot: Hotspot): Result.Method => ({
    name: reportText(spot.title),
    owner: reportTextOrNull(spot.blame?.owner),
    state: spot.state,
    waitsFor: spot.wait,
    percent: percent(spot.share),
    ms: round(spot.selfTotal),
    msPerTick: roundOrNull(spot.msPerTick),
    source: describePlace(spot.title, spot.repoPath, spot.location?.line),
    threads: spot.threads.slice(0, MAX_THREAD_NAMES).map(reportText),
    spentIn: spot.contributors.map(({ frame, share }) => ({ name: reportText(frame), percent: percent(share) })),
    stack: spot.stack.map(reportText),
});

function describeDetails({ threadCount, time, windows, split, threadTimes, ownerShares, hot, ours }: Analysis): Result.Details {
    const worst = new Set(split.bad.map(({ index }) => index));
    return {
        threadCount,
        time: {
            totalMs: round(time.total),
            idleMs: round(time.idle),
            activeMs: round(time.active),
            runningMs: round(time.running),
            blockedMs: round(time.blocked),
            unclearMs: round(time.unclear),
            collectorMs: round(time.gc),
            compilerMs: round(time.jit),
        },
        minutes: windows.map(({ index, start, stats, active }) => ({
            startedAt: moment(start.getTime()),
            worst: worst.has(index),
            activeMs: round(active),
            ticks: positiveOrNull(stats?.ticks),
            tps: positiveOrNull(stats?.tps),
            medianTickMs: positiveOrNull(stats?.mspt_median),
            maxTickMs: positiveOrNull(stats?.mspt_max),
            players: roundOrNull(stats?.players),
            entities: roundOrNull(stats?.entities),
            blockEntities: roundOrNull(stats?.tile_entities),
            chunks: roundOrNull(stats?.chunks),
            processCpuPercent: stats?.cpu_process === undefined ? null : percent(stats.cpu_process),
            systemCpuPercent: stats?.cpu_system === undefined ? null : percent(stats.cpu_system),
        })),
        threads: threadTimes.slice(0, MAX_THREADS).map((thread) => ({
            name: reportText(thread.name),
            role: thread.role,
            threadCount: thread.threadCount,
            activeMs: round(thread.active),
            runningMs: round(thread.running),
            blockedMs: round(thread.blocked),
            unclearMs: round(thread.unclear),
        })),
        owners: ownerShares.map(({ owner, share }) => ({ name: reportText(owner), percent: percent(share) })),
        methods: hot.map(describeMethod),
        yourMethods: ours.map(describeMethod),
    };
}

function describeAllocation(report: AllocReport): Result.Allocation {
    return {
        attribution: report.attribution === 'owned' ? 'yours' : 'nearest',
        totalBytes: round(report.totalBytes),
        bytesPerTick: roundOrNull(report.bytesPerTick),
        bytesPerSecond: roundOrNull(report.bytesPerSecond),
        threadCount: report.threadCount,
        owners: report.ownerBytes.map(({ owner, share }) => ({ name: reportText(owner), percent: percent(share) })),
        sites: report.sites.map((site) => ({
            method: reportText(site.title),
            owner: reportText(site.blame.owner),
            bytes: round(site.bytes),
            percent: percent(site.bytes / report.totalBytes),
            bytesPerTick: roundOrNull(site.bytesPerTick),
            source: describePlace(site.title, site.repoPath, site.location?.line),
            through: site.via.map(({ frame, bytes }) => ({ name: reportText(frame), percent: percent(bytes / site.bytes) })),
            stack: site.stack.map(reportText),
        })),
    };
}

// ---- the whole ----

/** What was found out about a profile. A section nobody worked out stays null. */
export interface ProfileInput {
    /** Built from what `safeReport` returned. */
    model: Model;
    findings: Found.FindingsResult;
    rules: Selection;
    analysis?: Analysis;
    allocation?: AllocReport;
    /** Given only when private data was asked for. */
    private?: { code: string };
}

/** The result of a profile. */
export function profileResult({ model, findings, rules, analysis, allocation, private: owner }: ProfileInput): Result.ReportResult {
    const { metadata, classSources } = model;
    const worlds = [findings.main, ...findings.others].flatMap((group) => group?.problems ?? []).flatMap(({ settings }) => settings.flatMap(({ world }) => world ?? []));
    const mark = proseFor(metadata, classSources, worlds);
    const environment = modelEnvironment(model);
    return {
        format: 'spark-reader',
        version: 1,
        report: describeReport(model),
        findings: describeFindings(findings, mark),
        rules: describeRules(rules, findings),
        runtime: environment && describeRuntime(environment, mark),
        flags: environment && describeFlags(environment),
        details: analysis ? describeDetails(analysis) : null,
        allocation: allocation ? describeAllocation(allocation) : null,
        heap: null,
        private: owner ? {
            code: reportText(owner.code),
            comment: reportTextOrNull(metadata.comment),
            startupArguments: environment?.vmArgs ? environment.vmArgs as Result.ReportText : null,
        } : null,
    };
}

/** The result of a heap summary. */
export function heapResult(data: HeapData, report: HeapReport, owner?: { code: string }): Result.ReportResult {
    const metadata: SamplerMetadata = data.metadata ?? {};
    const row = ({ type, owner: whose, instances, size, share }: HeapRow): Result.HeapType =>
        ({ type: reportText(type), owner: reportText(whose), instances: round(instances), bytes: round(size), percent: percent(share) });
    return {
        format: 'spark-reader',
        version: 1,
        report: {
            kind: 'heap',
            startedAt: moment(data.metadata?.generated_time),
            endedAt: null,
            durationMs: null,
            intervalMs: null,
            engine: null,
            ticks: null,
            slowTicksOverMs: null,
            platform: describePlatform(metadata),
            ...describePlugins(metadata),
        },
        findings: null,
        rules: null,
        runtime: null,
        flags: null,
        details: null,
        allocation: null,
        heap: {
            totalBytes: round(report.totalSize),
            totalInstances: round(report.totalInstances),
            typeCount: report.rows.length,
            types: report.rows.slice(0, MAX_HEAP_TYPES).map(row),
            yourTypes: report.ours.slice(0, MAX_HEAP_TYPES).map(row),
            suspects: report.suspects.map(({ row: { type }, reason }) => ({ type: reportText(type), reason })),
        },
        private: owner ? {
            code: reportText(owner.code),
            comment: null,
            startupArguments: reportTextOrNull(metadata.system_statistics?.java?.vm_args),
        } : null,
    };
}
