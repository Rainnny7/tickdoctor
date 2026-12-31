/**
 * How much of their time the threads of a proxy worked, and how long plugins made
 * them wait.
 *
 * A few network threads serve all players, each player on one of them for as long
 * as they are connected. What a plugin does there holds up everybody on that
 * thread. On a plugin's own threads it holds up only the login, the ping or the
 * event it belongs to.
 *
 * @author Braydon (Rainnny)
 */
import { parseThreadLabel } from '../../classify/threads.ts';
import type { Thread } from '../../format/types.ts';
import { BLOCKED, RUNNING } from '../../tree/calltree.ts';
import { highest } from '../extremes.ts';
import type { Forest } from '../forest.ts';
import { shortMethod, type FrameTable } from '../frames.ts';
import { EVENT_CALL } from './areas.ts';

/** Accepting connections is a job of its own, and no player stays on that thread. Plugins name theirs otherwise. */
const LOOP_NAME = /^Netty\b(?!.*\bBoss\b)/i;

/** Whether a thread is one of those that carry the traffic of players. */
export const isNetworkLoop = (label: string): boolean => LOOP_NAME.test(parseThreadLabel(label).name);

/** Time a plugin worked, or made somebody wait. */
export interface PluginTime {
    plugin: string;
    ms: number;
    /** The method of the plugin with the most of it, as `Class#method`. */
    method: string;
}

export interface ProxyLoad {
    /** Network threads in the recording. */
    loops: number;
    /** Whether spark shows several of them as one, which leaves only their average. */
    combined: boolean;
    /** What one network thread was recorded for. */
    loopMs: number;
    /** Time all of them worked, together. */
    awakeMs: number;
    /** The largest known part of its time one of them worked: that of a single thread, or the average of combined ones. */
    fullest: number;
    /** The plugin with the most work on them, and how much. */
    busiestPlugin: PluginTime | null;
    /** Plugins that waited on them, longest first. */
    blocked: PluginTime[];
    /** Plugins that waited while they handled an event on their own threads, longest first. */
    slowHandlers: PluginTime[];
    /** What one of their threads was recorded for. */
    handlerMs: number;
    /** Whether the recording holds any thread of the network, also those that only accept connections. */
    networkRecorded: boolean;
}

/** The node of the plugin that a node belongs to, or -1. The nearest one, up to where the proxy takes over again. */
function pluginNode(forest: Forest, table: FrameTable, at: number): number {
    for (let up = at; up >= 0; up = forest.parent[up]!) {
        const facts = table.frames[forest.frame[up]!]!;
        if (facts.plugin >= 0) {
            return up;
        }
        if (facts.endsPlugin) {
            return -1;
        }
    }
    return -1;
}

/**
 * Which waits hold somebody up: all on a network thread, and those of a plugin
 * that is handling an event elsewhere. A pool thread without work, or a timer of a
 * plugin that sleeps between two rounds, holds up nobody.
 */
export function holdsUp(table: FrameTable): (thread: Thread, node: number) => boolean {
    return (thread, node) => {
        if (isNetworkLoop(thread.name)) {
            return true;
        }
        let plugin = false;
        for (let up = node; up >= 0; up = thread.parent[up]!) {
            const className = thread.names.classNames[thread.frame[up]!]!;
            const methodName = thread.names.methodNames[thread.frame[up]!]!;
            if (EVENT_CALL.test(`${className}#${methodName}`)) {
                return plugin;
            }
            plugin ||= table.frames[table.idOf(className, methodName)]!.plugin >= 0;
        }
        return false;
    };
}

/** What a thread was sampled for, idle or not. */
const recordedMs = (thread: Thread): number => thread.selfTotal.reduce((all, ms) => all + ms, 0);

function pluginTime(forest: Forest, table: FrameTable, waiting: boolean): PluginTime[] {
    const found = new Map<number, { ms: number; methods: Map<string, number> }>();
    for (let i = 0; i < forest.count; i++) {
        if (forest.cost[i]! <= 0 || forest.owners[i]!.state[forest.index[i]!] !== (waiting ? BLOCKED : RUNNING)) {
            continue;
        }
        const at = pluginNode(forest, table, i);
        if (at < 0) {
            continue;
        }
        const facts = table.frames[forest.frame[at]!]!;
        const entry = found.get(facts.plugin) ?? { ms: 0, methods: new Map<string, number>() };
        entry.ms += forest.cost[i]!;
        entry.methods.set(shortMethod(facts), (entry.methods.get(shortMethod(facts)) ?? 0) + forest.cost[i]!);
        found.set(facts.plugin, entry);
    }
    return [...found].map(([plugin, { ms, methods }]) => ({
        plugin: table.plugins[plugin]!.name, ms, method: [...methods].sort((a, b) => b[1] - a[1])[0]![0],
    })).sort((a, b) => b.ms - a.ms);
}

/** Measures a proxy from the call trees of its network threads and of the threads of its plugins. */
export function measureProxy(network: Forest | null, plugins: Forest | null, table: FrameTable): ProxyLoad {
    let loops = 0;
    let loopMs = 0;
    const awake: Array<{ count: number; ms: number }> = [];
    for (const thread of network?.positions.keys() ?? []) {
        if (!isNetworkLoop(thread.name)) {
            continue;
        }
        const { count } = parseThreadLabel(thread.name);
        let ms = 0;
        for (let node = 0; node < thread.count; node++) {
            ms += thread.state[node] === RUNNING ? thread.selfTotal[node]! : 0;
        }
        loops += count;
        // a thread that started late was recorded for less, and would look full too easily
        loopMs = Math.max(loopMs, recordedMs(thread) / count);
        awake.push({ count, ms });
    }
    return {
        loops,
        combined: awake.some(({ count }) => count > 1),
        loopMs,
        awakeMs: awake.reduce((all, { ms }) => all + ms, 0),
        fullest: loopMs > 0 ? highest(awake.map(({ count, ms }) => ms / count / loopMs), 0) : 0,
        busiestPlugin: network ? pluginTime(network, table, false)[0] ?? null : null,
        blocked: network ? pluginTime(network, table, true) : [],
        slowHandlers: plugins ? pluginTime(plugins, table, true) : [],
        handlerMs: highest([...plugins?.positions.keys() ?? []].map((thread) => recordedMs(thread) / parseThreadLabel(thread.name).count), 0),
        networkRecorded: network !== null,
    };
}
