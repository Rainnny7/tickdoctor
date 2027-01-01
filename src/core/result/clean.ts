/**
 * Makes a decoded report safe to show and to share, before anything reads it.
 *
 * Everyone can write a report, and an honest one still holds private data. So
 * this is the one step between the decoder and the rest: it keeps the fields that
 * are chosen here and drops all others, removes what could steer a terminal or
 * hide text, and masks thread names. The text output, the JSON result and the MCP
 * server all start from what comes out of it.
 *
 * @author Braydon (Rainnny)
 */
import { parseThreadLabel } from '../classify/threads.ts';
import { plainValue, worldName } from '../findings/settings/files.ts';
import type { Decoded } from '../format/decode.ts';
import type { PlatformMetadata, PlatformStatistics, ReportMetadata, SamplerMetadata, SystemStatistics, WindowStatistics, WorldStatistics } from '../format/types.ts';

const MAX_CLASS = 300;
const MAX_METHOD = 300;
const MAX_NAME = 100;
const MAX_ENTITY_TYPE = 80;

const TERMINAL_SEQUENCE = /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?|(?:\u001b[\]PX^_]|[\u009d\u0090\u0098\u009e\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|\u001b[ -/]*[0-~]?/g;
/** Characters without a shape of their own: controls, direction marks, zero-width and filler characters, private use. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Variation_Selector}\u034f\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0]/gu;
/** Printable ASCII but for the backtick, which quotes names in the text for agents. */
const PLAIN = /^[ -_a-~]*$/;

/** Text from a report without terminal sequences, invisible characters and line breaks, cut to a length. */
export function cleanText(text: string, longest = MAX_NAME): string {
    if (text.length <= longest && PLAIN.test(text)) {
        return text;
    }
    const cleaned = text.slice(0, longest * 20).replace(TERMINAL_SEQUENCE, '').replace(/\s+/g, ' ').replace(INVISIBLE, '').replace(/`/g, "'");
    return cleaned.length <= longest ? cleaned : `${cleaned.slice(0, longest - 1).replace(/[\ud800-\udbff]$/, '')}…`;
}

/** Native libraries, whose symbols are C++ signatures with spaces in them. */
const NATIVE = /^(?:native|\[\w+\]|\S*\.(?:so(?:\.\d+)*|dll|dylib)(?: \(deleted\))?)$/;

/** A class or method name. No name in Java has spaces, so a sentence in its place cannot stay one. */
const cleanIdentifier = (text: string, longest: number, native: boolean): string => {
    const cleaned = cleanText(text, longest);
    return native ? cleaned : cleaned.replace(/ /g, '_');
};

/**
 * A native library is given as its file, in place of the class or of a method that
 * has no symbol. The folder is private, and a random id in the name differs after
 * each restart.
 */
const LIBRARY_FOLDER = /^(?:[\\/]|[a-z]:[\\/]).*[\\/]/i;
const RANDOM_ID = /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi;

const isNative = (className: string): boolean => NATIVE.test(className.replace(LIBRARY_FOLDER, ''));
const cleanLibrary = (name: string): string => name.replace(LIBRARY_FOLDER, '').replace(RANDOM_ID, '(id)');

function cleanClass(name: string): string {
    const native = isNative(name);
    return cleanIdentifier(native ? cleanLibrary(name) : name.replace(LIBRARY_FOLDER, ''), MAX_CLASS, native);
}

function cleanMethod(name: string, className: string): string {
    const native = isNative(className);
    return cleanIdentifier(native ? cleanLibrary(name) : name, MAX_METHOD, native);
}

/** Endings that make `a.b` a host name rather than a Java package. */
const HOST = /(?<![\w.$-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:com|net|org|io|gg|me|dev|app|co|eu|uk|us|de|fr|nl|be|at|ch|pl|ru|br|au|ca|cz|se|no|fi|dk|es|it|info|biz|xyz|online|site|host|cloud|network|games?|club|pro|tv|cc|fun|space|store|tech|live|world|zone|local|localdomain|internal|lan|home|corp|intra|arpa)(?![\w.$-]*\w)(?::\d+)?/gi;

/** What gives a person, machine or place away in a thread name, and what is shown instead. In this order. */
const MASKS: Array<[RegExp, string]> = [
    [/\b(?:[a-z][\w+.-]*:)+\/\/\S+/gi, '(address)'],
    [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '(address)'],
    [/\/?(?<![\w.])\d{1,3}(?:\.\d{1,3}){3}(?!\.?\d)(?::\d+)?/g, '(address)'],
    [/\/?\[?(?<![\w:.])(?=[\da-f:]*:[\da-f]*:)(?:[\da-f]{0,4}:){2,7}(?:[\da-f]{1,4}|(?<=::))(?:%\w+)?(?![\w:])\]?(?::\d+)?/gi, '(address)'],
    [HOST, '(address)'],
    [/\b(?:localhost|(?:DESKTOP|LAPTOP|WIN)-[A-Z0-9]{5,})\b/g, '(address)'],
    [/(?<![\w.$/-])[\w-]+(?:\.[\w-]+)*:\d{2,5}(?!\d)/g, '(address)'],
    // from where a path starts, everything after it belongs to it
    [/(?<=^|[\s='"([,:])(?:[a-z]:|~|\.{1,2})?[\\/]+[^\s\\/].*$/gi, '(path)'],
    [/(?<![\w])[\w.-]+(?:[\\/][\w.-]+){2,}/g, '(path)'],
    [/\b[\da-f]{8}-?(?:[\da-f]{4}-?){3}[\da-f]{12}\b|\b(?=[a-f]*\d)[\da-f]{16,}\b/gi, '(id)'],
];

/** Words after which software writes the name of a player. */
const PLAYER = /\b(player|user(?:name)?|session|login|profile|client|inventory|for)(?!\s*[-:=]?\s*\((?:address|path|id|player)\))(\s*[-:=#/([]+\s*|\s+|_)(?:\w+=)?(['"]?)([A-Za-z0-9_]{3,16})(?![\w.])/gi;
/** What follows such a word when it names a part of the software. */
const SOFTWARE = /^(?:\d+|a?sync(?:hronizer)?|accept(?:or)?|auth\w*|boss|build(?:er)?|cache[rs]?|check(?:er)?|chunks?|clean(?:er|up)?|clients?|command[s]?|connect(?:ion|or)?s?|consumer|count(?:er)?|data(?:base)?|dispatch(?:er)?|download(?:er)?|entit(?:y|ies)|events?|executors?|expir\w*|factory|fetch(?:er)?|flush(?:er)?|gateway|group|handlers?|health|heartbeat|housekeeper|info|io|join|keep\w*|level|list(?:ener)?|load(?:er|ing)?|lock|login|lookup|loop|main|manager|messag\w*|metrics|monitor(?:ing)?|network|nio|packets?|parallel|poll(?:er)?|pools?|process|processor|processing|producer|profiles?|queue|quit|reader|receiver|refresh(?:er)?|region[s]?|render(?:er)?|request[s]?|save[r]?|saving|schedul\w*|selector|send(?:er)?|server|services?|sessions?|skins?|storage|store|supplier|sweeper|sync|tasks?|threads?|tick(?:er|ing)?|timeout|timer|track(?:er|ing)?|update[rs]?|updating|upload(?:er)?|users?|watch(?:er|dog)|workers?|world|writer)$/i;

const escaped = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

/**
 * Hides what looks like an address, path, id or player in a thread's name. The
 * size of a pool at the end stays, because other code reads it.
 */
export function maskThreadName(label: string, person: string | null = null): string {
    const { name, count } = parseThreadLabel(label);
    let masked = name;
    if (person && person.length >= 3) {
        masked = masked.replace(new RegExp(`(?<![A-Za-z0-9])${escaped(person)}(?![A-Za-z0-9])`, 'gi'), '(player)');
    }
    for (const [pattern, shown] of MASKS) {
        masked = masked.replace(pattern, shown);
    }
    masked = masked.replace(PLAYER, (all, word: string, between: string, quote: string, value: string) =>
        SOFTWARE.test(value) ? all : `${word}${between}${quote}(player)`);
    return name === label ? masked : `${masked} (x${count})`;
}

/** The memory and collector flags the advice reads. */
const FLAGS = new Set([
    'Xmx', 'Xms', 'Xmn', 'Xss',
    'UseG1GC', 'UseZGC', 'UseShenandoahGC', 'UseParallelGC', 'UseConcMarkSweepGC', 'UseSerialGC', 'UseParallelOldGC', 'ZGenerational',
    'G1NewSizePercent', 'G1MaxNewSizePercent', 'G1HeapRegionSize', 'G1UsePreventiveGC', 'MaxGCPauseMillis',
    'MaxRAMPercentage', 'AlwaysPreTouch', 'DisableExplicitGC', 'ExplicitGCInvokesConcurrent', 'ParallelRefProcEnabled', 'PerfDisableSharedMem', 'HeapDumpOnOutOfMemoryError',
    'UnlockExperimentalVMOptions', 'IgnoreUnrecognizedVMOptions', 'UseBiasedLocking',
]);

/** The startup arguments that are known flags with a plain size, number, decimal or switch. */
export function memoryFlags(startupArguments: string): string[] {
    return startupArguments.split(/\s+/).filter((argument) => {
        const match = /^-(?:XX:(?:[+-](\w+)|(\w+)=(?:\d{1,15}[kmgt]?|\d{1,3}\.\d{1,6}))|(X(?:mx|ms|mn|ss))\d{1,15}[kmgt]?)$/i.exec(argument);
        return match !== null && FLAGS.has((match[1] ?? match[2] ?? match[3])!);
    });
}

/** Turns the text of the named fields clean, and leaves out the rest of the text. */
function texts<Key extends string>(from: Partial<Record<Key, string>>, keys: Key[]): Partial<Record<Key, string>> {
    const out: Partial<Record<Key, string>> = {};
    for (const key of keys) {
        const value = from[key];
        if (value) {
            out[key] = cleanText(value);
        }
    }
    return out;
}

/** An object under cleaned keys. Without a prototype, so that no key can reach one. */
function byName<Value, Kept>(from: Record<string, Value> | undefined, keep: (value: Value) => Kept): Record<string, Kept> {
    const out = Object.create(null) as Record<string, Kept>;
    for (const [name, value] of Object.entries(from ?? {})) {
        out[cleanText(name)] = keep(value);
    }
    return out;
}

const cleanPlatform = (from: PlatformMetadata): PlatformMetadata => ({
    ...(from.type ? { type: from.type } : {}),
    ...texts(from, ['name', 'version', 'minecraft_version', 'brand']),
});

function cleanSystem(from: SystemStatistics, everything: boolean): SystemStatistics {
    const { cpu, memory, gc, disk, os, java, uptime, net } = from;
    const startupArguments = java?.vm_args;
    return {
        ...(cpu ? { cpu: { ...cpu, model_name: cleanText(cpu.model_name ?? '') } } : {}),
        ...(memory ? { memory } : {}),
        ...(disk ? { disk: { used: disk.used ?? 0, total: disk.total ?? 0 } } : {}),
        gc: byName(gc, ({ total = 0, avg_time = 0, avg_frequency = 0 }) => ({ total, avg_time, avg_frequency })),
        ...(os ? { os: texts(os, ['arch', 'name', 'version']) } : {}),
        ...(java ? {
            java: {
                ...texts(java, ['vendor', 'version', 'vendor_version']),
                ...(startupArguments ? { vm_args: everything ? cleanText(startupArguments, 20_000) : memoryFlags(startupArguments).join(' ') } : {}),
            },
        } : {}),
        ...(uptime !== undefined ? { uptime } : {}),
        ...(net ? { net: byName(net, (traffic) => traffic) } : {}),
    };
}

/**
 * Entities per place, and the game rules. Of data packs only the names of those
 * somebody added are kept, and rules whose value is text are left out. A server lists thousands of chunks with the same few
 * types, so each name is cleaned once and a list without a changed name is kept.
 */
function cleanWorlds({ total_entities, entity_counts, worlds = [], game_rules = [], data_packs = [] }: WorldStatistics): WorldStatistics {
    const names = new Map<string, string>();
    const typeName = (name: string): string => {
        let cleaned = names.get(name);
        if (cleaned === undefined) {
            cleaned = cleanIdentifier(name.replace(RANDOM_ID, '(id)'), MAX_ENTITY_TYPE, false);
            names.set(name, cleaned);
        }
        return cleaned;
    };
    const cleanCounts = (counts: Record<string, number> = {}): Record<string, number> => {
        if (Object.keys(counts).every((name) => typeName(name) === name)) {
            return counts;
        }
        const out = Object.create(null) as Record<string, number>;
        for (const [name, count] of Object.entries(counts)) {
            out[typeName(name)] = (out[typeName(name)] ?? 0) + count;
        }
        return out;
    };
    return {
        ...(total_entities !== undefined ? { total_entities } : {}),
        entity_counts: cleanCounts(entity_counts),
        worlds: worlds.map((world) => ({
            name: worldName(cleanText(world.name ?? '')),
            total_entities: world.total_entities ?? 0,
            regions: (world.regions ?? []).map((region) => ({
                total_entities: region.total_entities ?? 0,
                chunks: (region.chunks ?? []).map(({ x = 0, z = 0, total_entities: total = 0, entity_counts: counts }) => ({ x, z, total_entities: total, entity_counts: cleanCounts(counts) })),
            })),
        })),
        game_rules: game_rules.map(({ name = '', default_value = '', world_values = {} }) => {
            const values = Object.create(null) as Record<string, string>;
            for (const [world, value] of Object.entries(world_values)) {
                values[worldName(cleanText(world))] = plainRule(value);
            }
            return { name: cleanIdentifier(name, MAX_ENTITY_TYPE, false), default_value: plainRule(default_value), world_values: values };
        }),
        data_packs: data_packs.filter(isAddedPack).map(({ name = '' }) => ({ name: cleanText(name.replace(/^file\//, ''), MAX_PACK_NAME) })),
    };
}

const MAX_PACK_NAME = 60;
/** Packs of the game, its experiments and the empty one Bukkit makes say nothing. Each mod also counts as a pack. */
const isAddedPack = ({ name, source, builtin }: NonNullable<WorldStatistics['data_packs']>[number]): boolean =>
    Boolean(name) && !builtin && !/^(?:builtin|feature)$/.test(source ?? '') && !/^(?:(?:file\/)?bukkit|vanilla|mod_data|mod[/:].*|fabric.*)$/.test(name!);

/** A game client writes -1 for players, since it does not know them. */
const isCount = (players: number | undefined): players is number => players !== undefined && players >= 0;

/** The value of a game rule when it is a number or a switch, and otherwise nothing. */
const plainRule = (value: string): string => (/^(?:true|false)$/.test(value) || typeof plainValue(value, 0) === 'number' ? value : '');

function cleanStatistics(from: PlatformStatistics): PlatformStatistics {
    const { memory, gc, uptime, tps, mspt, ping, player_count, world } = from;
    return {
        ...(memory ? {
            memory: {
                ...(memory.heap ? { heap: memory.heap } : {}),
                ...(memory.alloc_bps_last15m ? { alloc_bps_last15m: memory.alloc_bps_last15m } : {}),
                pools: (memory.pools ?? []).map((pool) => ({ ...pool, name: cleanText(pool.name ?? '') })),
            },
        } : {}),
        gc: byName(gc, ({ total = 0, avg_time = 0, avg_frequency = 0 }) => ({ total, avg_time, avg_frequency })),
        ...(uptime !== undefined ? { uptime } : {}),
        ...(tps ? { tps } : {}),
        ...(mspt ? { mspt } : {}),
        ...(ping ? { ping } : {}),
        ...(isCount(player_count) ? { player_count } : {}),
        ...(world ? { world: cleanWorlds(world) } : {}),
    };
}

/**
 * The figures of each minute. A proxy has no ticks and no worlds, and spark writes 0
 * for them and for its players, so there those are left out as not measured.
 */
function cleanWindows(windows: Record<string, WindowStatistics>, platform: PlatformMetadata | undefined): Record<string, WindowStatistics> {
    if (platform?.type !== 'PROXY') {
        return Object.fromEntries(Object.entries(windows).map(([id, { players, ...measured }]) => [id, { ...measured, ...(isCount(players) ? { players } : {}) }]));
    }
    return Object.fromEntries(Object.entries(windows).map(([id, { ticks, tps, mspt_median, mspt_max, players, entities, tile_entities, chunks, ...measured }]) => [id, measured]));
}

/** The fields every kind of report shares. */
function cleanMetadata(from: ReportMetadata, everything: boolean): ReportMetadata {
    const { platform_metadata: platform, platform_statistics: statistics, system_statistics: system, metrics } = from;
    return {
        ...(platform ? { platform_metadata: cleanPlatform(platform) } : {}),
        ...(statistics ? { platform_statistics: cleanStatistics(statistics) } : {}),
        ...(system ? { system_statistics: cleanSystem(system, everything) } : {}),
        sources: byName(from.sources, (source) => ({ ...texts(source, ['name', 'version']), builtin: source.builtin ?? false })),
        ...(metrics ? {
            metrics: {
                ...(metrics.memory_usage_heap ? { memory_usage_heap: metrics.memory_usage_heap } : {}),
                ...(metrics.memory_allocation ? { memory_allocation: metrics.memory_allocation } : {}),
            },
        } : {}),
    };
}

/** A thread pattern nobody could mistake for more of the command it stands in, or for a sentence. */
const PLAIN_PATTERN = /^(?!.*(?:--|\s-))[\w#*.-]+(?: [\w#*.-]+){0,4}$/;
const MAX_PATTERN = 48;

/**
 * Which threads were recorded, for the command that records them again. Without
 * all of its patterns that command would record something else, so one that cannot
 * be shown takes the others with it.
 */
function cleanThreadDumper({ type, patterns = [] }: NonNullable<SamplerMetadata['thread_dumper']>, person: string | null, everything: boolean): NonNullable<SamplerMetadata['thread_dumper']> {
    const usable = patterns.every((pattern) => pattern.length <= MAX_PATTERN && PLAIN_PATTERN.test(pattern) && (everything || maskThreadName(pattern, person) === pattern));
    return { ...(type ? { type } : {}), patterns: usable ? patterns : [] };
}

function cleanSamplerMetadata(from: SamplerMetadata, everything: boolean): SamplerMetadata {
    const { thread_dumper, creator, start_time, end_time, interval, comment, number_of_ticks, sampler_mode, sampler_engine, sampler_engine_version, data_aggregator } = from;
    return {
        ...cleanMetadata(from, everything),
        ...(start_time !== undefined ? { start_time } : {}),
        ...(end_time !== undefined ? { end_time } : {}),
        ...(interval !== undefined ? { interval } : {}),
        ...(everything && comment ? { comment: cleanText(comment, 1000) } : {}),
        ...(number_of_ticks !== undefined ? { number_of_ticks } : {}),
        ...(sampler_mode ? { sampler_mode } : {}),
        ...(sampler_engine ? { sampler_engine } : {}),
        ...(sampler_engine_version ? { sampler_engine_version: cleanText(sampler_engine_version) } : {}),
        ...(data_aggregator ? { data_aggregator } : {}),
        ...(thread_dumper ? { thread_dumper: cleanThreadDumper(thread_dumper, creator?.name ?? null, everything) } : {}),
    };
}

/** What `safeReport` may keep. */
export interface SafeOptions {
    /** Keeps the comment, all startup arguments and unmasked thread names, for the owner of the server. */
    includePrivate?: boolean;
}

/**
 * The report with only what may be shown. Call it right after `decode`, and use
 * the result instead: the lists of names are changed in place, as they are large.
 */
export function safeReport(decoded: Decoded, { includePrivate = false }: SafeOptions = {}): Decoded {
    if (decoded.type === 'heap') {
        const { metadata, entries } = decoded.data;
        const { generated_time } = metadata ?? {};
        return {
            type: 'heap',
            data: {
                metadata: { ...cleanMetadata(metadata ?? {}, includePrivate), ...(generated_time !== undefined ? { generated_time } : {}) },
                entries: (entries ?? []).map((entry) => ({ ...entry, type: cleanClass(entry.type ?? '') })),
            },
        };
    }

    if (decoded.type === 'health') {
        const { metadata, time_window_statistics } = decoded.data;
        const { generated_time } = metadata ?? {};
        return {
            type: 'health',
            data: {
                metadata: { ...cleanMetadata(metadata ?? {}, includePrivate), ...(generated_time !== undefined ? { generated_time } : {}) },
                ...(time_window_statistics ? { time_window_statistics: cleanWindows(time_window_statistics, metadata?.platform_metadata) } : {}),
            },
        };
    }

    const { metadata, threads, class_sources, time_windows, time_window_statistics } = decoded.data;
    for (const names of new Set((threads ?? []).map((thread) => thread.names))) {
        for (let i = 0; i < names.classNames.length; i++) {
            names.methodNames[i] = cleanMethod(names.methodNames[i]!, names.classNames[i]!);
            names.classNames[i] = cleanClass(names.classNames[i]!);
        }
    }
    const person = metadata?.creator?.name ?? null;
    const classSources = Object.create(null) as Record<string, string>;
    for (const [className, source] of Object.entries(class_sources ?? {})) {
        classSources[cleanClass(className)] = cleanText(source);
    }
    return {
        type: 'sampler',
        data: {
            metadata: cleanSamplerMetadata(metadata ?? {}, includePrivate),
            threads: (threads ?? []).map((thread) => {
                const { name, count } = parseThreadLabel(cleanText(thread.name, 1000));
                const label = thread.name.endsWith(` (x${count})`) ? `${cleanText(name)} (x${count})` : cleanText(name);
                // masked before it is cut, or half an address would no longer look like one
                return { ...thread, name: includePrivate ? label : cleanText(maskThreadName(cleanText(thread.name, 1000), person), MAX_NAME + 10) };
            }),
            class_sources: classSources,
            ...(time_windows ? { time_windows } : {}),
            ...(time_window_statistics ? { time_window_statistics: cleanWindows(time_window_statistics, metadata?.platform_metadata) } : {}),
        },
    };
}
