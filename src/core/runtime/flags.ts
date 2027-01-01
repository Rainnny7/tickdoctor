/**
 * JVM flag recommendations derived from one report.
 *
 * The rule this module lives or dies by: every recommendation names the number
 * that justifies it, and the OpenJDK or Oracle source for what the flag does sits
 * beside the check. A check without evidence says nothing, and so does every
 * check that depends on a Java version or collector the report does not name.
 *
 * Where a recommendation is a judgement rather than a measurement, it says so in
 * its own `cost` line, and is not put into the line to paste.
 *
 * @author Braydon (Rainnny)
 */
import type { Collector, Environment } from './environment.ts';
import { latestPauseMs, parseSize, pauseCollector } from './environment.ts';

const GIB = 1024 ** 3;

export interface FlagChange {
    id: string;
    /** 'change' has evidence behind it; 'consider' is a judgement call. */
    level: 'change' | 'consider';
    title: string;
    /** The literal edit, e.g. "-XX:MaxGCPauseMillis=200  ->  -XX:MaxGCPauseMillis=50". */
    edit: string;
    /** The observed numbers that justify it. */
    why: string;
    /** What it costs, and what to watch afterwards. */
    cost: string;
    /**
     * Whether this change is baked into `recommended`. A change the reader has
     * to weigh against load they can see and this profile cannot is listed but
     * left out of the paste-able line, so pasting it never silently resizes a
     * heap on one sample.
     */
    applied: boolean;
}

/** An edit to apply to the running command line. */
type Edit =
    | { kind: 'set'; name: string; value: string }
    | { kind: 'drop'; name: string };

export interface FlagAdvice {
    jdkMajor: number | null;
    heapBytes: number | null;
    changes: FlagChange[];
    /** The running command line with every change applied, ready to paste. */
    recommended: string[];
    /** GC-relevant flags deliberately left alone, so the reader sees they were considered. */
    kept: Array<{ flag: string; why: string }>;
    /** True when there was no vm_args to work from. */
    blind: boolean;
}

/** Major version from "25.0.4" or "1.8.0_452". */
export function javaMajor(version: string): number | null {
    const m = /^(\d+)/.exec(version.trim());
    if (!m) return null;
    const n = Number(m[1]);
    if (n === 1) {
        const legacy = /^1\.(\d+)/.exec(version.trim());
        return legacy ? Number(legacy[1]) : null;
    }
    return Number.isFinite(n) ? n : null;
}

/**
 * Rewrite a command line in place: `set` replaces a flag's value where it
 * already sits (so the reader can diff against what they run), `drop` removes
 * it. A flag to set that is not there is appended. Anything not named is preserved verbatim, including the
 * --add-opens and -D arguments that have nothing to do with GC.
 */
export function applyEdits(vmArgs: string, edits: Edit[]): string[] {
    const tokens = vmArgs.split(/\s+/).filter(Boolean);
    const dropped = new Set(edits.filter((e) => e.kind === 'drop').map((e) => e.name));
    const sets = new Map(edits.filter((e) => e.kind === 'set').map((e) => [e.name, e.value]));
    const applied = new Set<string>();

    const out: string[] = [];
    for (const token of tokens) {
        const xx = /^-XX:([+-]?)([A-Za-z0-9_]+)(?:=(.*))?$/.exec(token);
        const x = /^-(Xmx|Xms|Xmn|Xss)(.+)$/.exec(token);
        const name = xx ? xx[2]! : x ? x[1]! : null;

        if (name && dropped.has(name)) continue;
        if (name && sets.has(name)) {
            const value = sets.get(name)!;
            out.push(x ? `-${name}${value}` : `-XX:${name}=${value}`);
            applied.add(name);
            continue;
        }
        out.push(token);
    }

    for (const [name, value] of sets) {
        if (applied.has(name)) continue;
        out.push(/^X(mx|ms|mn|ss)$/.test(name) ? `-${name}${value}` : `-XX:${name}=${value}`);
    }
    return out;
}

interface KeptFlag {
    why: string;
    /** Collectors it does something for. All when absent. */
    collectors?: Collector[];
    /** Java versions it does something in, both included. */
    from?: number;
    to?: number;
}

/** Flags worth confirming as correct rather than silently ignoring. Only for those that are switched on. */
const KEEP_REASONS: Record<string, KeptFlag> = {
    // https://docs.oracle.com/en/java/javase/25/docs/specs/man/java.html
    AlwaysPreTouch: { why: 'takes the whole heap from the system at startup, so that is not done during a tick' },
    // ZGC and Shenandoah answer System.gc() beside the server: https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/gc/z/zDriver.cpp
    DisableExplicitGC: { why: 'ignores plugins that call System.gc(), which would stop everything for a full collection', collectors: ['g1', 'parallel', 'serial', 'cms'] },
    // G1 sets it when it has several threads: https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1Arguments.cpp
    ParallelRefProcEnabled: { why: 'harmless, but G1 already switches this on by itself when it has several threads', collectors: ['g1'], from: 11, to: 26 },
    // https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/runtime/globals.hpp
    PerfDisableSharedMem: { why: 'keeps the performance counters of Java out of a file on disk. Tools such as jps then do not see the server' },
    HeapDumpOnOutOfMemoryError: { why: 'does nothing until Java runs out of memory. It then writes a file as large as the heap in use' },
};

interface DeadFlag {
    /** First version that accepts the flag, warns, and ignores it. */
    obsoleteIn: number;
    /** First version that no longer knows it and refuses to start. */
    expiredIn: number;
    note: string;
}

/**
 * Flags HotSpot no longer honours. Every version below is from the
 * `special_jvm_flags` table of that release, for example
 * https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/runtime/arguments.cpp
 * (change the tag for another release).
 *
 * Deliberately absent: experimental and diagnostic flags without their unlock
 * flag. Java does not start with those, so no report can show one.
 */
const DEAD_FLAGS: Record<string, DeadFlag> = {
    // https://openjdk.org/jeps/490
    ZGenerational: {
        obsoleteIn: 24, expiredIn: 26,
        note: 'Since Java 24, ZGC always works with generations. Switching this off does not bring the old kind back.',
    },
    // https://openjdk.org/jeps/374
    UseBiasedLocking: { obsoleteIn: 18, expiredIn: 19, note: 'Java 15 switched biased locking off by default, and Java 18 removed it.' },
    // https://bugs.openjdk.org/browse/JDK-8297639
    G1UsePreventiveGC: { obsoleteIn: 21, expiredIn: 22, note: 'G1 no longer has the collections it switched on or off.' },
    // https://openjdk.org/jeps/363
    UseConcMarkSweepGC: { obsoleteIn: 14, expiredIn: 15, note: 'Java 14 removed this collector, and uses its default one instead.' },
    // https://openjdk.org/jeps/366
    UseParallelOldGC: { obsoleteIn: 15, expiredIn: 16, note: '-XX:+UseParallelGC alone does the same.' },
    // https://github.com/openjdk/jdk/blob/jdk-26-ga/src/hotspot/share/runtime/arguments.cpp
    ParallelRefProcEnabled: { obsoleteIn: 27, expiredIn: 28, note: 'G1 already switches this on by itself.' },
};

const MIB = 1024 ** 2;
/** Regions G1 aims for: https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1HeapRegionBounds.hpp */
const TARGET_REGIONS = 2048;
/** What G1 aims for without the flag: https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-garbage-collector-tuning.html */
const DEFAULT_PAUSE_TARGET_MS = 200;
/** A lower target than one tick of a server costs many more collections. */
const LOWEST_PAUSE_TARGET_MS = 50;
/** Share of its smallest young generation that G1 uses without the flag, same source as the regions, in g1_globals.hpp. */
const DEFAULT_YOUNG_PERCENT = 5;
/** With more time than this spent in stops, shorter but more frequent ones make it worse. */
const PAUSED_SHARE = 0.05;
/** A heap smaller than this is touched in no time. */
const PRETOUCH_FROM = 4 * GIB;

/**
 * The region size G1 picks by itself, or null when that cannot be known.
 *
 * Up to Java 14 it is based on the middle of the first and the largest heap and
 * rounded down, from 15 on the largest heap rounded up:
 * https://github.com/openjdk/jdk/blob/jdk-11-ga/src/hotspot/share/gc/g1/heapRegion.cpp
 * https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1HeapRegion.cpp
 */
export function ergonomicRegionSize(heapBytes: number, firstHeapBytes: number | null, jdkMajor: number | null): number | null {
    if (jdkMajor === null || (jdkMajor < 15 && firstHeapBytes === null)) {
        return null;
    }
    const wanted = (jdkMajor < 15 ? (heapBytes + firstHeapBytes!) / 2 : heapBytes) / TARGET_REGIONS;
    const power = jdkMajor < 15 ? Math.floor(Math.log2(wanted)) : Math.ceil(Math.log2(wanted));
    return Math.min(Math.max(2 ** power, MIB), 32 * MIB);
}

export interface FlagInput {
    env: Environment;
}

/** OpenJ9 and Zing take other flags, or give the same ones another meaning. */
function isHotSpot(env: Environment): boolean {
    return !/openj9|\bibm\b/i.test(`${env.jdk?.vendor ?? ''} ${env.jdk?.build ?? ''}`)
        && !env.gc.some(({ name }) => /^(GPGC|scavenge|global|partial gc|balanced)/i.test(name));
}

/** What to change about the startup flags, and which were checked and are fine. */
export function recommendFlags({ env }: FlagInput): FlagAdvice {
    const { flags, collector, physical } = env;
    const jdkMajor = env.jdk ? javaMajor(env.jdk.version) : null;
    const maxHeap = parseSize(flags['Xmx'] ?? '');
    const heapBytes = maxHeap ?? (env.heap?.max || null);

    const changes: FlagChange[] = [];
    const edits: Edit[] = [];
    const gb = (bytes: number) => `${(bytes / GIB).toFixed(bytes >= 10 * GIB ? 0 : 1)}GB`;
    const mb = (bytes: number) => `${Math.round(bytes / MIB)}M`;
    const hotSpot = isHotSpot(env);

    for (const [name, dead] of Object.entries(DEAD_FLAGS)) {
        const value = flags[name];
        if (!hotSpot || value === undefined || jdkMajor === null || jdkMajor < dead.obsoleteIn) {
            continue;
        }
        edits.push({ kind: 'drop', name });
        changes.push({
            id: `dead-flag-${name}`,
            applied: true,
            level: 'change',
            title: `-XX:${name} does nothing on Java ${jdkMajor}`,
            // only the sign, because a value could be anything
            edit: `drop -XX:${value === 'true' ? '+' : value === 'false' ? '-' : ''}${name}`,
            why: jdkMajor >= dead.expiredIn
                ? `Java ${dead.expiredIn} and later do not know this flag. The server only starts because it is told to ignore unknown flags. ${dead.note}`
                : `Since Java ${dead.obsoleteIn} it is accepted with a warning and then ignored. ${dead.note}`,
            cost: 'None. It already has no effect.',
        });
    }

    // more heap than memory always ends on the disk, whatever the collector
    if (maxHeap && physical && maxHeap >= physical.total) {
        changes.push({
            id: 'heap-larger-than-machine',
            applied: false,
            level: 'change',
            title: 'The heap may grow larger than the memory of the machine',
            edit: `lower -Xmx, now ${gb(maxHeap)}`,
            why: `Java may use ${gb(maxHeap)} for its heap, and needs more memory besides it. The machine has ${gb(physical.total)}. `
                + 'What does not fit is moved to disk, or the system stops the server.',
            cost: 'The report cannot prove which size is enough. Use one that leaves room for the system and the rest of Java, and look at memory use after a collection at a busy hour.',
        });
    }

    // G1: judged by the stops that really happened, never by the flags alone
    const young = pauseCollector(env.gc);
    const pause = young && young.generation === 'young' && young.total > 1 && young.recentTotal !== 0 ? latestPauseMs(young) : 0;
    const pausedShare = young?.everyMs ? young.avgTimeMs / (young.everyMs + young.avgTimeMs) : 0;
    const budget = env.mspt?.ideal ?? null;
    if (hotSpot && collector === 'g1' && budget !== null && pause > Math.max(budget, LOWEST_PAUSE_TARGET_MS)) {
        const observed = `A stop to clean new objects takes ${pause.toFixed(0)}ms on average, and a tick may take ${budget}ms.`;

        // https://docs.oracle.com/en/java/javase/25/gctuning/garbage-first-garbage-collector-tuning.html
        const target = flags['MaxGCPauseMillis'] === undefined ? DEFAULT_PAUSE_TARGET_MS : Number(flags['MaxGCPauseMillis']);
        const lower = Math.max(budget, LOWEST_PAUSE_TARGET_MS);
        if (target > lower && pausedShare < PAUSED_SHARE) {
            edits.push({ kind: 'set', name: 'MaxGCPauseMillis', value: String(lower) });
            changes.push({
                id: 'pause-target-above-tick-budget',
                applied: true,
                level: 'change',
                title: 'Ask for shorter stops',
                edit: `-XX:MaxGCPauseMillis=${target}${flags['MaxGCPauseMillis'] === undefined ? ' (the default)' : ''}  ->  -XX:MaxGCPauseMillis=${lower}`,
                why: `${observed} G1 sizes the memory for new objects to stay near this target, and ${target}ms allows stops longer than a tick.`,
                cost: 'Stops become shorter but more frequent, and collecting takes more processor time in total. It is a goal and not a promise. Record again afterwards, and undo it if full collections appear.',
            });
        }

        // "decrease -XX:G1NewSizePercent" for long young collections, and no -Xmn: same guide.
        // The upper limit is left alone, because the default (60) is higher than what is usually set
        const youngPercent = Number(flags['G1NewSizePercent'] ?? '');
        const pins = [
            ...(youngPercent > DEFAULT_YOUNG_PERCENT ? [{ name: 'G1NewSizePercent', edit: `drop -XX:G1NewSizePercent=${youngPercent}`, atLeast: heapBytes && (heapBytes * youngPercent) / 100 }] : []),
            ...(flags['Xmn'] !== undefined ? [{ name: 'Xmn', edit: 'drop -Xmn', atLeast: parseSize(flags['Xmn']) }] : []),
        ];
        if (pins.length) {
            edits.push(...pins.map(({ name }) => ({ kind: 'drop' as const, name })));
            const atLeast = pins.at(-1)!.atLeast;
            changes.push({
                id: 'young-gen-pinned',
                applied: true,
                level: 'change',
                title: 'Let G1 shrink the memory for new objects',
                edit: pins.map(({ edit }) => edit).join(', '),
                why: `${observed} This flag keeps the memory for new objects${atLeast ? ` at ${gb(atLeast)} or more` : ' from shrinking'}, so G1 cannot make it smaller to shorten a stop.`,
                cost: 'The report does not show whether G1 wants to go lower, so this may change little. If it does, stops become shorter and more frequent.',
            });
        }

        const regionSize = parseSize(flags['G1HeapRegionSize'] ?? '');
        const ownSize = heapBytes ? ergonomicRegionSize(heapBytes, parseSize(flags['Xms'] ?? ''), jdkMajor) : null;
        if (heapBytes && regionSize && ownSize && ownSize > regionSize && heapBytes / regionSize > TARGET_REGIONS) {
            changes.push({
                id: 'region-size-below-default',
                applied: false,
                level: 'consider',
                title: 'The region size is smaller than what G1 would pick',
                edit: `drop -XX:G1HeapRegionSize=${mb(regionSize)}`,
                why: `${observed} A ${gb(heapBytes)} heap has ${Math.round(heapBytes / regionSize).toLocaleString('en-US')} regions of ${mb(regionSize)}. `
                    + `G1 aims for about ${TARGET_REGIONS.toLocaleString('en-US')} and would use ${mb(ownSize)} here.`,
                cost: 'A judgement: the report does not show how much of a stop the number of regions costs. Try it alone and compare.',
            });
        }

        // the same guide advises it when stops spend their time in the system, which only the collector's log shows
        const free = physical ? physical.total - physical.used : 0;
        const untouched = heapBytes ? heapBytes - (env.heap?.used ?? 0) : 0;
        if (maxHeap && maxHeap >= PRETOUCH_FROM && parseSize(flags['Xms'] ?? '') === maxHeap && flags['AlwaysPreTouch'] === undefined
            && env.swapUsed === 0 && free >= untouched) {
            changes.push({
                id: 'no-pretouch',
                applied: false,
                level: 'consider',
                title: 'Take the whole heap at startup',
                edit: 'add -XX:+AlwaysPreTouch',
                why: `${observed} Without this flag, the first use of each part of the ${gb(maxHeap)} heap has to wait for the system, and that can happen in a stop. The machine has ${gb(free)} free.`,
                cost: 'Startup takes longer. The report cannot show whether this is the reason: in the log of the garbage collector (-Xlog:gc*) the system time ("Sys") of a stop would be high.',
            });
        }
    }

    // "should be a better solution for most use cases": https://openjdk.org/jeps/439. The default from Java 23 on: https://openjdk.org/jeps/474
    if (hotSpot && collector === 'zgc' && (jdkMajor === 21 || jdkMajor === 22) && flags['ZGenerational'] === undefined && env.vmArgs
        && env.gc.some(({ name }) => name === 'ZGC Cycles')) {
        changes.push({
            id: 'zgc-without-generations',
            applied: false,
            level: 'consider',
            title: 'Try the newer kind of ZGC',
            edit: 'add -XX:+ZGenerational',
            why: `Java ${jdkMajor} still uses the older ZGC, which goes through the whole heap every time. The newer one cleans new objects on their own, is meant to need less processor time and memory, and is the only one since Java 24.`,
            cost: 'Nothing in this report proves the older one is a problem here. Record before and after. Remove the flag again when you move to Java 24 or later.',
        });
    }

    const dropped = new Set(edits.filter(({ kind }) => kind === 'drop').map(({ name }) => name));
    const kept = !hotSpot ? [] : Object.entries(KEEP_REASONS)
        .filter(([name, { collectors, from, to }]) => flags[name] === 'true'
            && (!collectors || (collector !== null && collectors.includes(collector)))
            && ((!from && !to) || (jdkMajor !== null && jdkMajor >= (from ?? 0) && jdkMajor <= (to ?? Infinity))))
        .map(([name, { why }]) => ({ flag: `-XX:+${name}`, why }));
    const experimental = ['G1NewSizePercent', 'G1MaxNewSizePercent'].filter((name) => flags[name] !== undefined && !dropped.has(name));
    // both are experimental in every release: https://github.com/openjdk/jdk/blob/jdk-25-ga/src/hotspot/share/gc/g1/g1_globals.hpp
    if (hotSpot && flags['UnlockExperimentalVMOptions'] === 'true' && experimental.length) {
        kept.push({ flag: '-XX:+UnlockExperimentalVMOptions', why: `Java does not start with ${experimental.join(' and ')} without it` });
    }

    return {
        jdkMajor,
        heapBytes,
        changes,
        recommended: env.vmArgs ? applyEdits(env.vmArgs, edits) : [],
        kept,
        blind: !env.vmArgs,
    };
}
