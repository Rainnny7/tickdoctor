/**
 * Shapes for spark's wire format, with field names as the .proto files spell
 * them. These describe the decode boundary. The protobuf runtime hands back plain
 * objects, so these are assertions about what spark sends, not guarantees the
 * compiler can check. Threads are the exception: they are decoded by hand into
 * the compact `CallTree`.
 */

/** What a profile measured. 'UNKNOWN' is a value newer than the vendored protos. */
export type SamplerMode = 'EXECUTION' | 'ALLOCATION' | 'LOCK' | 'UNKNOWN';

/** Which sampler took the profile. Only the async one sees native frames. */
export type SamplerEngine = 'JAVA' | 'ASYNC' | 'UNKNOWN';

export interface WindowStatistics {
    ticks?: number;
    cpu_process?: number;
    cpu_system?: number;
    tps?: number;
    mspt_median?: number;
    mspt_max?: number;
    players?: number;
    entities?: number;
    tile_entities?: number;
    chunks?: number;
    start_time?: number;
    end_time?: number;
    duration?: number;
}

export interface PlatformMetadata {
    type?: 'SERVER' | 'CLIENT' | 'PROXY' | 'APPLICATION' | 'UNKNOWN';
    name?: string;
    version?: string;
    minecraft_version?: string;
    brand?: string;
    /** spark's data format number, which older reports called spark_version. */
    spark_data_version?: number;
    spark_version?: string;
}

/** spark.proto RollingAverageValues. */
export interface RollingAverage {
    mean?: number;
    max?: number;
    min?: number;
    median?: number;
    percentile95?: number;
}

/**
 * One collector's stats, keyed by collector name ("G1 Young Generation", ...).
 *
 * `avg_frequency` is MILLISECONDS. Both sources compute it as uptime/total, so
 * `total * avg_frequency` reconciles with `SystemStatistics.uptime` in each.
 * Verified against two real profiles rather than assumed, because reading the
 * unit wrong turns a 22-second pause interval into an 80-minute one.
 */
export interface GcInfo {
    total?: number;
    /** Mean pause duration in milliseconds. */
    avg_time?: number;
    /** Mean interval between collections in milliseconds. */
    avg_frequency?: number;
}

export interface MemoryUsage {
    used?: number;
    committed?: number;
    init?: number;
    max?: number;
}

/** spark.proto SystemStatistics. Host and JVM facts, not server facts. */
export interface SystemStatistics {
    cpu?: {
        threads?: number;
        process_usage?: { last1m?: number; last15m?: number };
        system_usage?: { last1m?: number; last15m?: number };
        model_name?: string;
    };
    memory?: {
        physical?: { used?: number; total?: number };
        swap?: { used?: number; total?: number };
    };
    /** Cumulative counts from GarbageCollectorMXBean. */
    gc?: Record<string, GcInfo>;
    disk?: { used?: number; total?: number };
    os?: { arch?: string; name?: string; version?: string };
    java?: { vendor?: string; version?: string; vendor_version?: string; vm_args?: string };
    uptime?: number;
    net?: Record<
        string,
        {
            rx_bytes_per_second?: RollingAverage;
            tx_bytes_per_second?: RollingAverage;
            rx_packets_per_second?: RollingAverage;
            tx_packets_per_second?: RollingAverage;
        }
    >;
    jvm?: { name?: string; vendor?: string; version?: string };
}

/** One JVM memory pool, such as G1 Old Gen. `collection_usage` is what survived its last collection. */
export interface MemoryPool {
    name?: string;
    usage?: MemoryUsage;
    collection_usage?: MemoryUsage;
}

/** What the loaded worlds hold: entity counts down to the chunk, game rules and data packs. */
export interface WorldStatistics {
    total_entities?: number;
    entity_counts?: Record<string, number>;
    worlds?: Array<{
        name?: string;
        total_entities?: number;
        regions?: Array<{
            total_entities?: number;
            chunks?: Array<{ x?: number; z?: number; total_entities?: number; entity_counts?: Record<string, number> }>;
        }>;
    }>;
    game_rules?: Array<{ name?: string; default_value?: string; world_values?: Record<string, string> }>;
    data_packs?: Array<{ name?: string; description?: string; source?: string; builtin?: boolean }>;
}

/** spark.proto PlatformStatistics. What the server itself measures. */
export interface PlatformStatistics {
    memory?: {
        heap?: MemoryUsage;
        non_heap?: MemoryUsage;
        pools?: MemoryPool[];
        /** Allocation rate in bytes per second. */
        alloc_bps_last1m?: RollingAverage;
        alloc_bps_last5m?: RollingAverage;
        alloc_bps_last15m?: RollingAverage;
    };
    /**
     * spark's own collector view. Its `total` disagrees with the
     * SystemStatistics count by orders of magnitude on real profiles, so only
     * `avg_time` is used from here. See describeEnvironment.
     */
    gc?: Record<string, GcInfo>;
    uptime?: number;
    tps?: { last1m?: number; last5m?: number; last15m?: number; game_target_tps?: number };
    mspt?: { last1m?: RollingAverage; last5m?: RollingAverage; game_max_ideal_mspt?: number };
    ping?: { last15m?: RollingAverage };
    player_count?: number;
    world?: WorldStatistics;
    online_mode?: 'UNKNOWN' | 'OFFLINE' | 'ONLINE';
}

/** Samples of one value over time. Each delta is milliseconds since the sample before it. */
export interface MetricSeries<Value> {
    start_timestamp_ms?: number;
    timestamp_deltas_ms?: number[];
    values?: Value[];
}

/** The time series spark keeps alongside a report. */
export interface Metrics {
    tps?: MetricSeries<number>;
    tick_duration?: MetricSeries<RollingAverage>;
    cpu_usage_process?: MetricSeries<number>;
    cpu_usage_system?: MetricSeries<number>;
    memory_usage_heap?: MetricSeries<MemoryUsage>;
    memory_usage_non_heap?: MetricSeries<MemoryUsage>;
    memory_allocation?: MetricSeries<number>;
    world_info?: MetricSeries<{ players?: number; entities?: number; tile_entities?: number; chunks?: number }>;
    player_ping?: MetricSeries<RollingAverage>;
}

/** An installed plugin or mod. */
export interface PluginOrMod {
    name?: string;
    version?: string;
    author?: string;
    description?: string;
    builtin?: boolean;
}

/** The metadata every report type carries. */
export interface ReportMetadata {
    creator?: { type?: 'OTHER' | 'PLAYER' | 'UNKNOWN'; name?: string; unique_id?: string };
    platform_metadata?: PlatformMetadata;
    platform_statistics?: PlatformStatistics;
    system_statistics?: SystemStatistics;
    /** Server config files by name, each as a JSON string. */
    server_configurations?: Record<string, string>;
    sources?: Record<string, PluginOrMod>;
    extra_platform_metadata?: Record<string, string>;
    metrics?: Metrics;
}

export interface SamplerMetadata extends ReportMetadata {
    start_time?: number;
    end_time?: number;
    interval?: number;
    comment?: string;
    number_of_ticks?: number;
    sampler_mode?: SamplerMode;
    sampler_engine?: SamplerEngine;
    sampler_engine_version?: string;
    thread_dumper?: { type?: 'ALL' | 'SPECIFIC' | 'REGEX' | 'UNKNOWN'; ids?: number[]; patterns?: string[] };
    data_aggregator?: {
        type?: 'SIMPLE' | 'TICKED' | 'UNKNOWN';
        thread_grouper?: 'BY_NAME' | 'BY_POOL' | 'AS_ONE' | 'UNKNOWN';
        /** For only-ticks-over profiles, in MICROseconds. */
        tick_length_threshold?: number;
        /** For only-ticks-over profiles, how many ticks the samples come from. */
        number_of_included_ticks?: number;
    };
}

/**
 * The distinct methods of a report. A frame number indexes both lists, and means
 * the same method in every thread.
 */
export interface FrameNames {
    /** Without the parts the JVM makes up per run. See names.ts. */
    classNames: string[];
    methodNames: string[];
}

/**
 * The call tree of one thread, as arrays indexed by node number.
 *
 * A node is its position in spark's flat pool. `frame`, `line` and `parent` say
 * what it is, `self` what it cost. See calltree.ts for reading it.
 */
export interface CallTree {
    name: string;
    names: FrameNames;
    /** Number of nodes. */
    count: number;
    windowCount: number;
    /** Everything sampled on this thread, per window. */
    totalByWindow: Float64Array;
    /** The nodes with every parent before its children, siblings as spark lists them. */
    order: Int32Array;
    frame: Int32Array;
    /** 0 when spark did not record one. */
    line: Int32Array;
    /** The JVM's descriptor of the method, as a place in `descriptors`. Only the async engine records them. */
    descriptor: Int32Array;
    /** Starts with the empty one. All threads share the list. */
    descriptors: readonly string[];
    /** -1 at the top of the thread. */
    parent: Int32Array;
    /** Time in the method itself, not in what it called: `windowCount` numbers for each node. */
    self: Float64Array;
    /** The sum of `self` over all windows, one number for each node. */
    selfTotal: Float64Array;
}

export interface SamplerData {
    metadata?: SamplerMetadata;
    threads?: CallTree[];
    class_sources?: Record<string, string>;
    method_sources?: Record<string, string>;
    line_sources?: Record<string, string>;
    time_windows?: number[];
    time_window_statistics?: Record<string, WindowStatistics>;
}

export interface HeapEntry {
    order?: number;
    instances?: number;
    size?: number;
    type?: string;
}

export interface HeapData {
    metadata?: ReportMetadata & { generated_time?: number };
    entries?: HeapEntry[];
}

/** A `/spark health upload` report: statistics without a profile. */
export interface HealthData {
    metadata?: ReportMetadata & { generated_time?: number };
    time_window_statistics?: Record<string, WindowStatistics>;
}

export type SparkType = 'sampler' | 'heap' | 'health';

/**
 * What a thread was doing when it was sampled.
 *
 *   idle     nothing to do, such as a worker waiting for its next task
 *   blocked  had work, but was stuck behind a lock, a chunk, a future or I/O
 *   unclear  waiting, but the frames do not show which of the two it was
 *   running  using the CPU
 *
 * Idle and blocked often end in the same native call, so telling them apart needs
 * the calling frames. See idle.ts.
 */
export type ThreadState = 'idle' | 'blocked' | 'unclear' | 'running';

/** A call tree with what the thread was doing at each node. */
export interface Thread extends CallTree {
    /** One of the state numbers in calltree.ts. */
    state: Uint8Array;
    /** The node whose method waited, or -1 when running or idle. */
    waitFrame: Int32Array;
    /** Index into WAIT_KINDS. Only means something where `waitFrame` is set. */
    waitKind: Uint8Array;
}

export interface Frame {
    key: string;
    className: string;
    methodName: string;
    lines: Set<number>;
    selfByWindow: Float64Array;
    selfTotal: number;
    threads: Set<string>;
}

export interface Model {
    /** Sorted window ids. A window id is a 60_000ms slot, so roughly unix minutes. */
    windows: number[];
    windowCount: number;
    threads: Thread[];
    frames: Map<string, Frame>;
    totalByWindow: Float64Array;
    total: number;
    mode: SamplerMode;
    metadata: SamplerMetadata;
    windowStats: Record<string, WindowStatistics>;
    classSources: Record<string, string>;
}

/**
 * A codebase we own and can map frames back into. Nothing about this is
 * specific to one server. Point it at any repo with any package prefixes.
 */
export interface Codebase {
    name: string;
    path: string;
    /** Directories under `path` to scan, each acting as a package root. */
    sourceRoots: string[];
    /** Runtime package prefixes that belong to this codebase, e.g. "scripts.". */
    packages: string[];
    /**
     * Prefixes to NOT claim, even when they match `packages`. For monorepos that
     * shade or vendor third-party code under their own namespace. For example,
     * relocated libraries under `com.example.core.libs.` sit inside the owned
     * `com.example.` root but are not code you'd optimise. A more specific
     * exclude wins over a broader include.
     */
    exclude?: string[];
    extensions: string[];
}

export interface Config {
    codebases: Codebase[];
    /**
     * Which rule packs to apply. "auto" enables a pack when the profile shows
     * evidence for it (groovy frames present, minecraft frames present, ...).
     */
    rulePacks?: 'auto' | string[];
    /** Rule files to add to the built-in ones, looked up from the folder of this config. */
    rulesFiles?: string[];
}
