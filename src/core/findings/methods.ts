/**
 * What every plugin costs in a group of threads, method by method. A list of
 * problems names a plugin once and leaves out what is small, so on its own it
 * cannot show that one method of several was fixed.
 *
 * @author Braydon (Rainnny)
 */
import { stableName } from '../tree/names.ts';
import type { Forest } from './forest.ts';
import { isSpark, type FrameTable } from './frames.ts';
import type { Inspector } from './inspect.ts';
import type { Ownership } from './pick.ts';
import type { MethodCost, PluginCost, WaitingFor } from './types.ts';

/** Down to this share of the group. */
const SMALLEST_SHARE = 0.001;
const MAX_PLUGINS = 100;
const MAX_METHODS = 30;

interface Entry {
    cost: number;
    samples: number[];
}

const add = (entry: Entry, sample: number, cost: number): void => {
    entry.cost += cost;
    entry.samples.push(sample);
};

/**
 * Hands each sample to the plugin responsible for it, and to the plugin's own
 * method nearest to it: the one its developer can change. Queueing for a lock is
 * left out, since whoever holds it is to blame.
 */
export function pluginCosts(forest: Forest, table: FrameTable, { pluginOf, waitOf }: Ownership, inspector: Inspector, samplesPerCost: number): PluginCost[] {
    const plugins = new Map<number, Entry & { methods: Map<string, Entry & { method: string; waitsFor: WaitingFor | null }> }>();
    for (let i = 0; i < forest.count; i++) {
        const cost = forest.cost[i]!;
        const wait = waitOf(i);
        const plugin = wait ? wait.plugin : pluginOf[i]!;
        if (cost <= 0 || plugin < 0 || wait?.kind === 'lock' || isSpark(table.plugins[plugin]!.name)) {
            continue;
        }
        let up = i;
        while (up >= 0 && table.frames[forest.frame[up]!]!.plugin !== plugin) {
            up = forest.parent[up]!;
        }
        if (up < 0) {
            continue;
        }
        let entry = plugins.get(plugin);
        if (!entry) {
            plugins.set(plugin, entry = { cost: 0, samples: [], methods: new Map() });
        }
        add(entry, i, cost);
        const method = stableName(table.frames[forest.frame[up]!]!.key);
        const waitsFor = wait ? wait.kind : null;
        const key = `${waitsFor ?? ''} ${method}`;
        let part = entry.methods.get(key);
        if (!part) {
            entry.methods.set(key, part = { cost: 0, samples: [], method, waitsFor });
        }
        add(part, i, cost);
    }

    const smallest = forest.total * SMALLEST_SHARE;
    const largest = <Item extends Entry>(entries: Iterable<Item>, limit: number): Item[] =>
        [...entries].filter(({ cost }) => cost >= smallest).sort((a, b) => b.cost - a.cost).slice(0, limit);
    const measured = (entry: Entry): Omit<MethodCost, 'method' | 'waitsFor'> => ({
        percent: (entry.cost / forest.total) * 100,
        samples: samplesPerCost > 0 ? Math.round(entry.cost * samplesPerCost) : null,
        deviation: inspector.deviation(entry),
    });
    return largest([...plugins].map(([plugin, entry]) => ({ plugin, ...entry })), MAX_PLUGINS).map((entry) => ({
        plugin: table.plugins[entry.plugin]!.name,
        ...measured(entry),
        methods: largest(entry.methods.values(), MAX_METHODS).map((part) => ({ method: part.method, waitsFor: part.waitsFor, ...measured(part) })),
    }));
}
