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
     * separately and counts from the start of the recording. Taken only when it
     * differs enough from the lifetime mean to be worth showing. Null otherwise.
     */
    recentAvgTimeMs: number | null;
    /** Collections while the profile was recorded, or null when spark did not count them (it does so only with its async engine). */
    recentTotal: number | null;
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
    /** Memory moved to disk. Windows counts its memory itself in here. */
    swapUsed: number | null;
    heap: { used: number; committed: number; max: number | null } | null;
    tps: { last1m: number; last5m: number | null; last15m: number | null; target: number | null } | null;
    /** Tick times over the last 5 minutes, or the last 1 when spark sent no more. */
    mspt: (TickTimes & { ideal: number | null }) | null;
    /** Tick times over the last minute, to tell a current problem from a past one. */
    msptLast1m: TickTimes | null;
    /** Null when neither the GC statistics nor the flags say. */
    collector: Collector | null;
    ping: { median: number; p95: number } | null;
    /** What the network cards of the machine carried, for everything that runs on it. */
    network: { receivedBytesPerSecond: number; sentBytesPerSecond: number; receivedPacketsPerSecond: number; sentPacketsPerSecond: number } | null;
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
const LONG_FULL_MS = 200;
/** One full collection is common while a server starts. It has to be this long to matter alone. */
const LONE_FULL_MS = 1000;
/** A shorter one matters when it uses up a whole tick, and keeps coming at least this often. */
const REPEATED_FULL_MS = 50;
const REPEATED_EVERY_MS = 10 * 60_000;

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

/** The mean of the recording where it differs from that of the whole run, else that of the whole run. */
export const latestPauseMs = (stats: GcStats): number => stats.recentAvgTimeMs ?? stats.avgTimeMs;

/**
 * Whether full collections are long or frequent enough to be felt. Collectors
 * that run beside the server never count: "ConcurrentMarkSweep" mixes its rare
 * full stops into the time of its ordinary cycles, so they cannot be told apart
 * (https://github.com/openjdk/jdk8u/blob/master/hotspot/src/share/vm/gc_implementation/concurrentMarkSweep/concurrentMarkSweepGeneration.cpp).
 */
export function isCostlyFullCollection(stats: GcStats): boolean {
    if (stats.kind !== 'pause' || stats.generation !== 'old') {
        return false;
    }
    const latest = latestPauseMs(stats);
    const repeated = stats.total > 2 && stats.everyMs !== null && stats.everyMs <= REPEATED_EVERY_MS;
    return latest >= LONE_FULL_MS || (latest >= LONG_FULL_MS && stats.total > 1) || (latest >= REPEATED_FULL_MS && repeated);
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
            recentTotal: recent[name] ? (number(recent[name].total) ?? 0) : null,
        });
    }
    return out.sort((a, b) => b.total - a.total);
}

/**
 * Names of interfaces that carry traffic of the machine itself. Bridges, tunnels, bonds,
 * VLANs and the links of containers pass on what one of these carries too, so counting
 * them would count it twice. A name that is not known is left out.
 */
const REAL_INTERFACE = /^(eth|en|wl|ww|ib|net|venet)\w*$/;

/** The traffic over all real interfaces, or null when the report names none. It includes that of other programs. */
function networkTraffic(interfaces: NonNullable<SamplerMetadata['system_statistics']>['net']): Environment['network'] {
    const real = Object.entries(interfaces ?? {}).filter(([name]) => REAL_INTERFACE.test(name)).map(([, traffic]) => traffic);
    const sum = (read: (traffic: (typeof real)[number]) => RollingAverage | undefined): number =>
        real.reduce((total, traffic) => total + (number(read(traffic)?.mean) ?? 0), 0);
    return real.length ? {
        receivedBytesPerSecond: sum((traffic) => traffic.rx_bytes_per_second),
        sentBytesPerSecond: sum((traffic) => traffic.tx_bytes_per_second),
        receivedPacketsPerSecond: sum((traffic) => traffic.rx_packets_per_second),
        sentPacketsPerSecond: sum((traffic) => traffic.tx_packets_per_second),
    } : null;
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
        swapUsed: number(ss?.memory?.swap?.used),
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
        network: networkTraffic(ss?.net),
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
    const { mspt } = env;
    const young = pauseCollector(env.gc);
    const pause = young && young.recentTotal !== 0 ? latestPauseMs(young) : 0;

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
            title: 'Tick spikes fit garbage collection pauses, not tick work',
            detail:
                `${young!.name} averages ${pause.toFixed(0)}ms while p95 tick time is ` +
                `${mspt.p95.toFixed(1)}ms against a worst tick of ${mspt.max.toFixed(0)}ms. ` +
                `Most ticks are far shorter than that, and one pause can fill most of the ` +
                `worst one. If so, cutting tick work will not move it; allocating less and ` +
                `shorter pauses will. The report does not say when each pause happened.`,
        });
    }

    // A full collection is rare enough to vanish from tick percentiles and long
    // enough to be felt by everyone, so it gets its own finding.
    const slowestOld = env.gc.filter(isCostlyFullCollection).sort((a, b) => latestPauseMs(b) - latestPauseMs(a))[0];
    if (slowestOld) {
        const latest = latestPauseMs(slowestOld);
        const every = slowestOld.everyMs !== null && slowestOld.total > 1 ? `, about one every ${(slowestOld.everyMs / 60_000).toFixed(1)} minutes` : '';
        out.push({
            id: 'old-gc-long-pauses',
            level: latest >= 500 ? 'high' : 'note',
            title: `Full collections freeze the server for ${latest >= 1000 ? `${(latest / 1000).toFixed(1)}s` : `${latest.toFixed(0)}ms`}`,
            detail:
                `${slowestOld.name} ran ${slowestOld.total} time(s)${every}, averaging ` +
                `${latest.toFixed(0)}ms. Everything stands still while it runs. Common reasons are a heap too small for what is ` +
                `loaded, a leak, or something calling System.gc(). The report does not say which.`,
        });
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
