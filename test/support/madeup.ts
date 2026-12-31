/**
 * Builds small profiles from call stacks, so a test can state what a thread did
 * and work out the answer by hand.
 *
 * @author Braydon (Rainnny)
 */
import { buildClassifier } from '../../src/core/classify/attribute.ts';
import { describeEnvironment } from '../../src/core/runtime/environment.ts';
import { findProblems, type FindingsResult } from '../../src/core/findings/index.ts';
import { PACKS, readSettings, resolveRules } from '../../src/rules/index.ts';
import type { HealthData, Model, PluginOrMod, WorldStatistics } from '../../src/core/format/types.ts';
import type { Rule } from '../../src/core/rules/index.ts';
import { modelOf, type RawReport, type RawThread } from './raw.ts';

/** Frames from the outside in as `class#method`, and the time spent in the last one: one number, or one per minute. */
export type Stack = [frames: string[], cost: number | number[]];

const RUN = ['java.lang.Thread#run', 'net.minecraft.server.MinecraftServer#runServer'];
export const TICK = [...RUN, 'net.minecraft.server.MinecraftServer#tickServer', 'net.minecraft.server.level.ServerLevel#tick'];
export const PARK = ['java.util.concurrent.locks.LockSupport#park', 'jdk.internal.misc.Unsafe#park', 'libjvm.so#Unsafe_Park'];
export const IDLE = [...RUN, 'net.minecraft.server.MinecraftServer#waitUntilNextTick', ...PARK];
export const ENTITIES = [...TICK, 'net.minecraft.world.level.entity.EntityTickList#forEach'];
export const ZOMBIE = [...ENTITIES, 'net.minecraft.world.entity.monster.Zombie#tick'];
/** Shop is a plugin, see `classSources` below. */
export const SHOP = [...TICK, 'org.bukkit.craftbukkit.scheduler.CraftScheduler#mainThreadHeartbeat', 'com.shop.PriceTask#run'];

export interface MadeUp {
    /** Defaults to one tick thread. */
    threads?: Record<string, Stack[]>;
    stacks?: Stack[];
    type?: 'SERVER' | 'PROXY' | 'CLIENT';
    platform?: string;
    /** Minecraft version, or null for a report that does not say. */
    minecraft?: string | null;
    /** Settings files by name, as objects. Text stands for itself, to make a damaged one. */
    files?: Record<string, unknown>;
    threadDumper?: { type: 'ALL' | 'SPECIFIC' | 'REGEX'; patterns?: string[] };
    players?: number;
    /** Part of the processor in use by this process and by everything, 0 to 1. */
    cpu?: { process: number; system: number };
    engine?: 'ASYNC' | 'JAVA';
    mode?: 'EXECUTION' | 'ALLOCATION' | 'LOCK';
    interval?: number;
    minutes?: number;
    tps?: number;
    /** Ticks per minute. 0 is what regionised servers report. */
    ticks?: number;
    medianMs?: number;
    p95Ms?: number;
    maxMs?: number;
    /** Keep only ticks over this, and how many there were. */
    ticksOver?: { ms: number; included: number };
    /** Entities per chunk, and game rules. */
    world?: WorldStatistics;
    /** Installed plugins or mods beside Shop. */
    sources?: Record<string, PluginOrMod>;
    /** Collectors as spark reports them for the whole run of the process. */
    gc?: Record<string, { total: number; avg_time: number; avg_frequency: number }>;
    /** The same collectors while the profile was recorded. */
    recentGc?: Record<string, { total: number; avg_time: number; avg_frequency: number }>;
}

function rawThread(name: string, stacks: Stack[], minutes: number): RawThread {
    const pool: Array<{ class_name: string; method_name: string; children_refs: number[]; times: number[] }> = [];
    const roots: number[] = [];
    const total = new Array<number>(minutes).fill(0);
    for (const [frames, cost] of stacks) {
        const costs = Array.isArray(cost) ? cost : total.map(() => cost / minutes);
        costs.forEach((value, minute) => total[minute]! += value);
        let siblings = roots;
        for (const frame of frames) {
            const [class_name, method_name] = frame.split('#') as [string, string];
            let at = siblings.find((ref) => pool[ref]!.class_name === class_name && pool[ref]!.method_name === method_name);
            if (at === undefined) {
                at = pool.push({ class_name, method_name, children_refs: [], times: total.map(() => 0) }) - 1;
                siblings.push(at);
            }
            costs.forEach((value, minute) => pool[at]!.times[minute]! += value);
            siblings = pool[at]!.children_refs;
        }
    }
    return { name, times: total, children_refs: roots, children: pool };
}

/** The profile as spark would send it. */
export function madeUpReport(options: MadeUp): RawReport {
    const { type = 'SERVER', platform = 'Paper', minecraft = '1.21.8', engine = 'ASYNC', mode = 'EXECUTION', interval = 4000, minutes = 1 } = options;
    const { tps = 20, ticks = 1200, medianMs = 20, p95Ms = 30, maxMs = 60, ticksOver } = options;
    const proxy = type === 'PROXY';
    const windows = Array.from({ length: minutes }, (_, i) => i + 1);
    const spread = { mean: medianMs, median: medianMs, percentile95: p95Ms, max: maxMs, min: 1 };
    return {
        metadata: {
            platform_metadata: { type, name: platform, brand: platform, ...(minecraft === null ? {} : { minecraft_version: minecraft }) },
            start_time: 1_000_000,
            end_time: 1_000_000 + minutes * 60_000,
            interval,
            sampler_mode: mode,
            sampler_engine: engine,
            thread_dumper: options.threadDumper ?? { type: 'ALL' },
            ...(options.files ? {
                server_configurations: Object.fromEntries(Object.entries(options.files).map(([name, content]) => [name, typeof content === 'string' ? content : JSON.stringify(content)])),
            } : {}),
            data_aggregator: ticksOver
                ? { type: 'TICKED', tick_length_threshold: ticksOver.ms * 1000, number_of_included_ticks: ticksOver.included }
                : { type: 'SIMPLE' },
            platform_statistics: {
                gc: options.recentGc ?? {},
                player_count: options.players ?? 0,
                ...(options.world ? { world: options.world } : {}),
                ...(proxy ? {} : { tps: { last1m: tps, last5m: tps, game_target_tps: 20 }, mspt: { last1m: spread, last5m: spread, game_max_ideal_mspt: 50 } }),
            },
            system_statistics: {
                uptime: 3_600_000,
                gc: options.gc ?? {},
                ...(options.cpu ? { cpu: { threads: 8, process_usage: { last1m: options.cpu.process }, system_usage: { last1m: options.cpu.system } } } : {}),
            },
            sources: { shop: { name: 'Shop', version: '2.0' }, ...options.sources },
        },
        class_sources: { 'com.shop.PriceTask': 'Shop', 'com.shop.MoveListener': 'Shop', 'com.tiny.One': 'TinyOne', 'com.tiny.Two': 'TinyTwo' },
        time_windows: windows,
        time_window_statistics: Object.fromEntries(windows.map((id) => [id, proxy
            ? { duration: 60_000 }
            : { ticks, tps, mspt_median: medianMs, mspt_max: maxMs, duration: 60_000 }])),
        threads: Object.entries(options.threads ?? { 'Server thread': options.stacks ?? [] }).map(([name, stacks]) => rawThread(name, stacks, minutes)),
    } as RawReport;
}

/** The same server as a health report, as spark would send it. */
export function madeUpHealth(options: MadeUp): HealthData {
    const { metadata, time_window_statistics } = madeUpReport(options);
    const { platform_metadata, platform_statistics, system_statistics, server_configurations, sources } = metadata!;
    return {
        metadata: { platform_metadata, platform_statistics, system_statistics, server_configurations, sources, generated_time: 1_700_000_000_000 },
        time_window_statistics,
    } as HealthData;
}

/** A world of chunks, each as `[x, z, counts by type]` in chunk coordinates. */
export function madeUpWorld(chunks: Record<string, Array<[x: number, z: number, counts: Record<string, number>]>>, game_rules: NonNullable<WorldStatistics['game_rules']> = []): WorldStatistics {
    const entity_counts: Record<string, number> = {};
    const worlds = Object.entries(chunks).map(([name, list]) => {
        const described = list.map(([x, z, counts]) => {
            for (const [type, count] of Object.entries(counts)) {
                entity_counts[type] = (entity_counts[type] ?? 0) + count;
            }
            return { x, z, total_entities: Object.values(counts).reduce((sum, count) => sum + count, 0), entity_counts: counts };
        });
        const total_entities = described.reduce((sum, chunk) => sum + chunk.total_entities, 0);
        return { name, total_entities, regions: [{ total_entities, chunks: described }] };
    });
    return { total_entities: worlds.reduce((sum, world) => sum + world.total_entities, 0), entity_counts, worlds, game_rules };
}

/** The profile as the rest of the program sees it. */
export const madeUp = (options: MadeUp): Model => modelOf(madeUpReport(options));

/** Runs the findings on a made-up profile with every rule pack on, and rules a user added. */
export function problemsOf(options: MadeUp, added: Rule[] = []): Promise<FindingsResult> {
    const model = madeUp(options);
    return findProblems({
        model,
        environment: describeEnvironment(model.metadata, { hasNativeSymbols: true, engine: options.engine ?? 'ASYNC' }),
        classifier: buildClassifier({ codebases: [] }, model.classSources),
        rules: [...resolveRules(Object.keys(PACKS)), ...added],
        settings: { catalogue: readSettings(), files: model.metadata.server_configurations },
    });
}
