import type { GcInfo, Model, RollingAverage, SamplerEngine, SamplerMetadata } from '../format/types.ts';

/**
 * Reads the runtime facts spark already ships in the profile and that the frame
 * list cannot show: the JDK build, the host, heap occupancy, tick percentiles,
 * and GC pause behaviour.
 *
 * This exists because the frame list can be entirely healthy while the server
 * still stutters. A stop-the-world pause is not sampled as anyone's stack, so a
 * profile whose tick thread is 70% parked and whose p95 tick time is well inside
 * budget can still show a 194ms worst tick. The answer is in these fields, not
 * in the flame graph.
 *
 * Provenance matters here and the two sources disagree, so read the note on
 * GcStats before trusting a number out of this module.
 */

/** The garbage collector a JVM is running. Tuning advice only applies to the one in use. */
export type Collector = 'g1' | 'zgc' | 'shenandoah' | 'parallel' | 'serial' | 'cms';

export interface GcStats {
    name: string;
    /**
     * 'pause' stops every thread, so its time is a stall. 'concurrent' is the
     * length of a cycle that runs beside the server and must not be read as one.
     */
    kind: 'pause' | 'concurrent';
    /** What it collects. 'old' includes full collections. */
    generation: 'young' | 'old' | 'other';
    /** Collections counted by GarbageCollectorMXBean over the JVM's lifetime. */
    total: number;
    /** Mean duration in ms over the JVM's lifetime: a pause or a cycle, per `kind`. */
    avgTimeMs: number;
    /**
     * Mean interval between collections in ms, or null when the reported
     * frequency does not reconcile against uptime.
     */
    everyMs: number | null;
    /**
     * Mean pause in ms from PlatformStatistics, which spark maintains
     * separately. Its collection COUNT disagrees with the MXBean count by
     * orders of magnitude on real profiles, so only the mean is taken from it,
     * and only when it differs enough from the lifetime mean to be worth
     * showing. Null otherwise.
     */
    recentAvgTimeMs: number | null;
}

export interface EnvFinding {
    id: string;
    level: 'high' | 'note';
    title: string;
    detail: string;
}

/** Milliseconds per tick over one period. */
export interface TickTimes {
    mean: number;
    median: number;
    p95: number;
    max: number;
}

export interface Environment {
    jdk: { vendor: string; version: string; build: string } | null;
    os: { name: string; arch: string } | null;
    cpu: { threads: number; model: string; process: number | null; system: number | null } | null;
    physical: { used: number; total: number } | null;
    heap: { used: number; committed: number; max: number | null } | null;
    tps: { last1m: number; last5m: number | null; last15m: number | null; target: number | null } | null;
    /** Tick times over the last 5 minutes, or the last 1 when spark sent no more. */
    mspt: (TickTimes & { ideal: number | null }) | null;
    /** Tick times over the last minute, to tell a current problem from a past one. */
    msptLast1m: TickTimes | null;
    /** Null when neither the GC statistics nor the flags say. */
    collector: Collector | null;
    ping: { median: number; p95: number } | null;
    players: number | null;
    uptimeMs: number | null;
    vmArgs: string | null;
    /** Parsed -Xmx / -Xms / -XX: arguments. Boolean flags map to "true"/"false". */
    flags: Record<string, string>;
    gc: GcStats[];
    findings: EnvFinding[];
}

const GIB = 1024 ** 3;

/** "30G" / "512m" / "8388608" to bytes. Null when it isn't a size. */
export function parseSize(raw: string): number | null {
    const m = /^(\d+)([kmgt])?$/i.exec(raw.trim());
    if (!m) return null;
    const n = Number(m[1]);
    const unit = (m[2] ?? '').toLowerCase();
    const scale = unit === 'k' ? 1024 : unit === 'm' ? 1024 ** 2 : unit === 'g' ? GIB : unit === 't' ? 1024 ** 4 : 1;
    return n * scale;
}

/**
 * Pull -Xmx/-Xms and every -XX: argument out of the command line. `-XX:+Foo`
 * and `-XX:-Foo` become "true"/"false" so callers read them uniformly.
 */
export function parseVmArgs(vmArgs: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const token of vmArgs.split(/\s+/)) {
        const xx = /^-XX:([+-]?)([A-Za-z0-9_]+)(?:=(.*))?$/.exec(token);
        if (xx) {
            const [, sign, name, value] = xx;
            out[name!] = sign === '+' ? 'true' : sign === '-' ? 'false' : (value ?? '');
            continue;
        }
        const x = /^-(Xmx|Xms|Xmn|Xss)(.+)$/.exec(token);
        if (x) out[x[1]!] = x[2]!;
    }
    return out;
}

const number = (v: number | undefined): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Collectors that do the young/minor collection, whose pause lands on the tick. */
const YOUNG = /young|scavenge|copy|parnew|minor/i;
const OLD = /old|major|marksweep|global|tenured/i;
/**
 * Beans that time a whole cycle. ZGC and Shenandoah have separate "Pauses"
 * beans for their stalls. "G1 Concurrent GC" is NOT here: despite the name it
 * times only the stop-the-world Remark and Cleanup steps (JDK-8297247).
 */
const CONCURRENT = /^(ZGC|Shenandoah)(?!.*Pauses)|ConcurrentMarkSweep|GPGC/;

/** Mean pause at which a full collection is worth reporting: several ticks lost at once. */
const LONG_OLD_PAUSE_MS = 200;

const COLLECTORS: Array<[Collector, RegExp, string]> = [
    ['g1', /^G1 /, 'UseG1GC'],
    ['zgc', /^ZGC/, 'UseZGC'],
    ['shenandoah', /^Shenandoah/, 'UseShenandoahGC'],
    ['parallel', /^PS /, 'UseParallelGC'],
    ['cms', /^(ParNew|ConcurrentMarkSweep)$/, 'UseConcMarkSweepGC'],
    ['serial', /^(Copy|MarkSweepCompact)$/, 'UseSerialGC'],
];

/** The running JVM's own bean names come first; the command line is the fallback. */
function detectCollector(names: string[], flags: Record<string, string>): Collector | null {
    const byName = COLLECTORS.find(([, pattern]) => names.some((name) => pattern.test(name)));
    const byFlag = COLLECTORS.find(([, , flag]) => flags[flag] === 'true');
    return (byName ?? byFlag)?.[0] ?? null;
}

/** The collector whose pauses stall the tick. Never a concurrent one. */
export function pauseCollector(gc: GcStats[]): GcStats | null {
    const pauses = gc.filter((stats) => stats.kind === 'pause');
    return pauses.find((stats) => stats.generation === 'young') ?? pauses[0] ?? null;
}

function gcStats(lifetime: Record<string, GcInfo>, recent: Record<string, GcInfo>, uptimeMs: number | null): GcStats[] {
    const out: GcStats[] = [];
    for (const [name, info] of Object.entries(lifetime)) {
        const total = number(info.total) ?? 0;
        if (total <= 0) continue;
        const avgTimeMs = number(info.avg_time) ?? 0;
        const freq = number(info.avg_frequency);

        // spark derives avg_frequency as (uptime - time spent collecting) / total,
        // so adding the two back up is the sanity check. If it doesn't land near
        // uptime, the field means something other than what we think and we
        // report no interval at all.
        let everyMs: number | null = null;
        if (freq !== null && freq > 0 && uptimeMs !== null && uptimeMs > 0) {
            if (Math.abs(total * (freq + avgTimeMs) - uptimeMs) / uptimeMs < 0.2) {
                everyMs = freq;
            }
        }

        // A zero recent mean means no collections in spark's window, not a
        // zero-length pause, so it is absent rather than reported as 0ms.
        const recentAvg = number(recent[name]?.avg_time);
        const worthShowing =
            recentAvg !== null && recentAvg > 0 && avgTimeMs > 0 && Math.abs(recentAvg - avgTimeMs) / avgTimeMs > 0.2;

        out.push({
            name,
            kind: CONCURRENT.test(name) ? 'concurrent' : 'pause',
            generation: YOUNG.test(name) ? 'young' : OLD.test(name) ? 'old' : 'other',
            total,
            avgTimeMs,
            everyMs,
            recentAvgTimeMs: worthShowing ? recentAvg : null,
        });
    }
    return out.sort((a, b) => b.total - a.total);
}

export interface EnvironmentInput {
    /** Whether any libjvm.so frame in the profile carried a resolved symbol. */
    hasNativeSymbols: boolean;
    engine: SamplerEngine;
}

function tickTimes(average: RollingAverage | null | undefined): TickTimes | null {
    if (!average || number(average.max) === null) {
        return null;
    }
    return {
        mean: number(average.mean) ?? 0,
        median: number(average.median) ?? 0,
        p95: number(average.percentile95) ?? 0,
        max: number(average.max) ?? 0,
    };
}

/**
 * The runtime facts of a decoded report.
 *
 * Whether the native rules CAN fire is a property of the JDK build. A named
 * libjvm frame anywhere in the profile proves symbols resolved; without one, an
 * empty native:gc share says nothing about the workload.
 */
export function modelEnvironment(model: Model): Environment | null {
    const hasNativeSymbols = [...model.frames.values()].some(
        (frame) => /libjvm/.test(frame.className) && frame.methodName !== '' && !frame.methodName.startsWith('0x'),
    );
    return describeEnvironment(model.metadata, { hasNativeSymbols, engine: model.metadata.sampler_engine ?? 'JAVA' });
}

export function describeEnvironment(md: SamplerMetadata, input: EnvironmentInput): Environment | null {
    const ss = md.system_statistics;
    const ps = md.platform_statistics;
    if (!ss && !ps) return null;

    const uptimeMs = number(ss?.uptime) ?? number(ps?.uptime);
    const vmArgs = ss?.java?.vm_args ?? null;
    const flags = vmArgs ? parseVmArgs(vmArgs) : {};
    const gc = gcStats(ss?.gc ?? {}, ps?.gc ?? {}, uptimeMs);

    const times = tickTimes(ps?.mspt?.last5m ?? ps?.mspt?.last1m);
    // proto3 defaults a missing number to 0, so an unset budget arrives as 0
    // rather than absent. Treat it as unknown.
    const mspt = times ? { ...times, ideal: number(ps?.mspt?.game_max_ideal_mspt) || null } : null;

    const heapUsage = ps?.memory?.heap;
    const ping = ps?.ping?.last15m;
    const cpu = ss?.cpu;

    const env: Environment = {
        jdk: ss?.java?.version
            ? {
                  vendor: ss.java.vendor ?? 'unknown',
                  version: ss.java.version,
                  build: ss.java.vendor_version ?? '',
              }
            : null,
        os: ss?.os?.name ? { name: ss.os.name, arch: ss.os.arch ?? '' } : null,
        cpu: cpu?.threads
            ? {
                  threads: cpu.threads,
                  model: cpu.model_name ?? '',
                  process: number(cpu.process_usage?.last1m),
                  system: number(cpu.system_usage?.last1m),
              }
            : null,
        physical: ss?.memory?.physical?.total
            ? { used: ss.memory.physical.used ?? 0, total: ss.memory.physical.total }
            : null,
        heap: heapUsage?.committed
            ? { used: heapUsage.used ?? 0, committed: heapUsage.committed, max: number(heapUsage.max) }
            : null,
        tps: number(ps?.tps?.last1m) !== null
            ? {
                  last1m: ps!.tps!.last1m!,
                  last5m: number(ps?.tps?.last5m),
                  last15m: number(ps?.tps?.last15m),
                  target: number(ps?.tps?.game_target_tps) || null,
              }
            : null,
        mspt,
        msptLast1m: tickTimes(ps?.mspt?.last1m),
        collector: detectCollector([...Object.keys(ss?.gc ?? {}), ...Object.keys(ps?.gc ?? {})], flags),
        ping: ping && number(ping.median) !== null
            ? { median: number(ping.median) ?? 0, p95: number(ping.percentile95) ?? 0 }
            : null,
        players: number(ps?.player_count),
        uptimeMs,
        vmArgs,
        flags,
        gc,
        findings: [],
    };

    env.findings = derive(env, input);
    return env;
}

function derive(env: Environment, input: EnvironmentInput): EnvFinding[] {
    const out: EnvFinding[] = [];
    const { mspt, flags } = env;
    const young = pauseCollector(env.gc);
    const pause = young ? (young.recentAvgTimeMs ?? young.avgTimeMs) : 0;
    const heapBytes = flags['Xmx'] ? parseSize(flags['Xmx']) : (env.heap?.max ?? null);

    // The headline. A stop-the-world pause is nobody's stack, so a profile can
    // look clean and still stutter. Three gates, all needed: the worst tick has
    // to actually hurt (a 71ms worst on a 50ms budget is not worth shouting
    // about), the tick has to be healthy at p95 so the spikes really are
    // outliers, and the mean pause has to account for most of the worst tick.
    const hurts = mspt !== null && mspt.max > (mspt.ideal ?? 50) * 2;
    if (mspt && hurts && pause > 0 && pause >= mspt.max * 0.4 && mspt.p95 <= mspt.max * 0.5) {
        out.push({
            id: 'gc-pause-dominates-mspt',
            level: 'high',
            title: 'Tick spikes are GC pauses, not tick work',
            detail:
                `${young!.name} averages ${pause.toFixed(0)}ms while p95 tick time is ` +
                `${mspt.p95.toFixed(1)}ms against a worst tick of ${mspt.max.toFixed(0)}ms. ` +
                `The tick is inside budget almost all the time, so the outliers are ` +
                `stop-the-world pauses. Cutting tick work will not move them; cutting ` +
                `allocation rate and pause length will. See REMEDIATION.md#gc.`,
        });
    }

    // A full collection is rare enough to vanish from tick percentiles and long
    // enough to be felt by everyone, so it gets its own finding.
    const meanPause = (stats: GcStats) => Math.max(stats.avgTimeMs, stats.recentAvgTimeMs ?? 0);
    const slowestOld = env.gc
        .filter((stats) => stats.kind === 'pause' && stats.generation === 'old')
        .sort((a, b) => meanPause(b) - meanPause(a))[0];
    if (slowestOld && meanPause(slowestOld) >= LONG_OLD_PAUSE_MS) {
        const every = slowestOld.everyMs !== null ? `, about one every ${(slowestOld.everyMs / 60_000).toFixed(1)} minutes` : '';
        out.push({
            id: 'old-gc-long-pauses',
            level: meanPause(slowestOld) >= 500 ? 'high' : 'note',
            title: `Full collections freeze the server for ${(meanPause(slowestOld) / 1000).toFixed(1)}s`,
            detail:
                `${slowestOld.name} ran ${slowestOld.total} time(s)${every}, averaging ` +
                `${meanPause(slowestOld).toFixed(0)}ms. Nothing ticks while it runs. It usually means the ` +
                `old generation is filling up: too small a heap, a leak, or something calling System.gc().`,
        });
    }

    // Aikar's 30/40 young split assumes a 6-12GB heap. At 30GB it pins a 12GB
    // young gen, and young-pause length scales with what has to be evacuated.
    const youngPct = Number(flags['G1MaxNewSizePercent'] ?? flags['G1NewSizePercent'] ?? '');
    const g1 = env.collector === 'g1';
    if (g1 && heapBytes && Number.isFinite(youngPct) && youngPct > 0) {
        const youngBytes = (heapBytes * youngPct) / 100;
        if (youngBytes >= 6 * GIB) {
            const target = flags['MaxGCPauseMillis'];
            out.push({
                id: 'young-gen-oversized',
                level: 'note',
                title: `Young generation is pinned at ${(youngBytes / GIB).toFixed(1)}GB`,
                detail:
                    `G1MaxNewSizePercent=${youngPct} of a ${(heapBytes / GIB).toFixed(0)}GB heap. Young-pause ` +
                    `length scales with the size of the young generation, and the 30/40 split in ` +
                    `Aikar's flags targets 6-12GB heaps.` +
                    (pause > 0 && target ? ` Observed pause is ${pause.toFixed(0)}ms against MaxGCPauseMillis=${target}.` : '') +
                    ` Lower G1MaxNewSizePercent, or drop both pins and let MaxGCPauseMillis size it.`,
            });
        }
    }

    // G1 is tuned around roughly 2048 regions. More than that adds per-region
    // bookkeeping to every evacuation pause.
    const regionSize = flags['G1HeapRegionSize'] ? parseSize(flags['G1HeapRegionSize']) : null;
    if (g1 && heapBytes && regionSize && regionSize > 0) {
        const regions = Math.round(heapBytes / regionSize);
        if (regions > 2048) {
            let suggested = regionSize;
            while (heapBytes / suggested > 2048 && suggested < 32 * 1024 * 1024) suggested *= 2;
            out.push({
                id: 'g1-region-count',
                level: 'note',
                title: `${regions.toLocaleString()} G1 regions`,
                detail:
                    `A ${(heapBytes / GIB).toFixed(0)}GB heap at G1HeapRegionSize=${(regionSize / 1024 ** 2).toFixed(0)}M. ` +
                    `G1 is tuned around 2048 regions and each extra one adds bookkeeping to every ` +
                    `evacuation pause. -XX:G1HeapRegionSize=${(suggested / 1024 ** 2).toFixed(0)}M gives ` +
                    `${Math.round(heapBytes / suggested).toLocaleString()}.`,
            });
        }
    }

    // Whether the native rules could fire at all is a property of the build, not
    // the workload. Say so rather than letting a silent gap read as "clean".
    const unixLike = env.os ? !/windows/i.test(env.os.name) : true;
    if (input.engine === 'JAVA' || !unixLike) {
        out.push({
            id: 'async-engine-unavailable',
            level: 'note',
            title: 'No native frames in this profile',
            detail:
                (input.engine === 'JAVA'
                    ? "This is the Java sampler, which cannot see native frames."
                    : `spark's async engine is Linux and macOS only, and this profile came from ${env.os?.name}.`) +
                ' Every GC, JIT and lock rule is inert here regardless of workload.',
        });
    } else if (!input.hasNativeSymbols) {
        out.push({
            id: 'native-symbols-unresolved',
            level: 'note',
            title: 'libjvm.so symbols did not resolve',
            detail:
                `${env.jdk?.build || env.jdk?.vendor || 'This JDK'} did not ship resolvable symbols, so native ` +
                'frames collapse to raw addresses and the GC, JIT and lock rules cannot fire. ' +
                'An absent native:gc share here proves nothing about the workload.',
        });
    }

    return out;
}
