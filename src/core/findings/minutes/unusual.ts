/**
 * Work that ran almost only in one minute.
 *
 * What costs the most of an hour is rarely what made one tick of it long. That is
 * more often something that ran once, and it shows as a method with time in one
 * minute and next to none in the others. Such methods are found at every depth, and
 * the outermost one is told: that is where a plugin, or the server, starts it.
 *
 * @author Braydon (Rainnny)
 */
import { addSelf } from '../../tree/calltree.ts';
import type { Forest } from '../forest.ts';
import { shortMethod, type FrameTable } from '../frames.ts';

/** Less time than this in a minute is not worth a word ... */
const LEAST_MS = 50;
/** ... and fewer samples could be chance alone. */
const LEAST_SAMPLES = 5;
/** A plugin is named in place of the server method around it when it holds this much of it. */
const MOSTLY = 0.7;

/** Work of one minute, with what the others say about it. */
export interface RareWork {
    window: number;
    name: string;
    plugin: string | null;
    ms: number;
    /** In a normal minute, and in the highest of the others. */
    usualMs: number;
    nextMs: number;
}

interface Candidate {
    frame: number;
    byWindow: Float64Array;
    /** Where it starts: its outermost nodes. */
    nodes: number[];
}

/** The highest value, leaving out a minute and those beside it that have less. */
function nextHighest(byWindow: Float64Array, window: number): number {
    let next = 0;
    for (let other = 0; other < byWindow.length; other++) {
        const beside = Math.abs(other - window) <= 1 && byWindow[other]! <= byWindow[window]!;
        if (!beside) {
            next = Math.max(next, byWindow[other]!);
        }
    }
    return next;
}

/** Whether a method ran mostly in this minute: `elsewhere` is the part of it that any other may have at most. */
const isRare = (byWindow: Float64Array, window: number, leastMs: number, elsewhere: number[]): boolean =>
    byWindow[window]! >= leastMs && nextHighest(byWindow, window) <= byWindow[window]! * elsewhere[window]!;

/** Methods that may be rare, from the nodes that hold enough to matter. Small nodes count in the one above them. */
function rareFrames(forest: Forest, table: FrameTable, leastMs: number, elsewhere: number[]): number[] {
    const windowCount = elsewhere.length;
    const inclusive = Float64Array.from(forest.cost);
    for (let i = forest.count - 1; i >= 0; i--) {
        if (forest.parent[i]! >= 0) {
            inclusive[forest.parent[i]!]! += inclusive[i]!;
        }
    }
    const rows = new Map<number, Float64Array>();
    const holder = new Int32Array(forest.count);
    const large: number[] = [];
    for (let i = 0; i < forest.count; i++) {
        const parent = forest.parent[i]!;
        holder[i] = inclusive[i]! >= leastMs ? i : parent >= 0 ? holder[parent]! : -1;
        if (holder[i] === i) {
            rows.set(i, new Float64Array(windowCount));
            large.push(i);
        }
        if (holder[i]! >= 0 && forest.cost[i]! > 0) {
            addSelf(rows.get(holder[i]!)!, forest.owners[i]!, forest.index[i]!);
        }
    }
    const byFrame = new Map<number, Float64Array>();
    const addTo = (target: Float64Array, source: Float64Array): void => source.forEach((value, window) => {
        target[window]! += value;
    });
    for (let at = large.length - 1; at >= 0; at--) {
        const node = large[at]!;
        // everything above a large node is large as well
        if (forest.parent[node]! >= 0) {
            addTo(rows.get(forest.parent[node]!)!, rows.get(node)!);
        }
    }
    const openUntil = new Map<number, number>();
    for (const node of large) {
        const facts = table.frames[forest.frame[node]!]!;
        if (facts.library || node < (openUntil.get(facts.keyId) ?? 0)) {
            continue;
        }
        openUntil.set(facts.keyId, forest.end[node]!);
        let sum = byFrame.get(facts.keyId);
        if (!sum) {
            byFrame.set(facts.keyId, sum = new Float64Array(windowCount));
        }
        addTo(sum, rows.get(node)!);
    }
    return [...byFrame].filter(([, byWindow]) => byWindow.some((_value, window) => isRare(byWindow, window, leastMs, elsewhere))).map(([frame]) => frame);
}

/** The exact time of some methods in each minute, with everything they call. */
function measure(forest: Forest, table: FrameTable, windowCount: number, frames: number[]): Map<number, Candidate> {
    const found = new Map<number, Candidate>(frames.map((frame) => [frame, { frame, byWindow: new Float64Array(windowCount), nodes: [] }]));
    const openUntil = new Map<number, number>();
    for (let i = 0; i < forest.count; i++) {
        const candidate = found.get(table.frames[forest.frame[i]!]!.keyId);
        if (!candidate || i < (openUntil.get(candidate.frame) ?? 0)) {
            continue;
        }
        openUntil.set(candidate.frame, forest.end[i]!);
        candidate.nodes.push(i);
        for (let under = i; under < forest.end[i]!; under++) {
            if (forest.cost[under]! > 0) {
                addSelf(candidate.byWindow, forest.owners[under]!, forest.index[under]!);
            }
        }
    }
    return found;
}

/** The plugin whose code a node is, or the nearest above it that asked for it. */
function pluginAt(forest: Forest, table: FrameTable, node: number): string | null {
    for (let up = node; up >= 0; up = forest.parent[up]!) {
        const { plugin, endsPlugin } = table.frames[forest.frame[up]!]!;
        if (plugin >= 0 || endsPlugin) {
            return plugin >= 0 ? table.plugins[plugin]!.name : null;
        }
    }
    return null;
}

/**
 * All work that ran almost only in one minute, by minute and the largest first. No
 * other minute may have more than its part in `elsewhere`, except that the ones beside
 * it may hold the rest of the same work.
 */
export function findRareWork(forest: Forest, table: FrameTable, samplesPerCost: number, elsewhere: number[]): RareWork[] {
    const windowCount = elsewhere.length;
    const leastMs = Math.max(LEAST_MS, LEAST_SAMPLES / samplesPerCost);
    const candidates = measure(forest, table, windowCount, rareFrames(forest, table, leastMs, elsewhere));
    const found: RareWork[] = [];
    for (let window = 0; window < windowCount; window++) {
        const rare = new Map([...candidates].filter(([, { byWindow }]) => isRare(byWindow, window, leastMs, elsewhere)));
        /** The outermost rare method around this one. */
        const around = ({ nodes }: Candidate): Candidate | null => {
            let outermost: Candidate | null = null;
            const largest = nodes.reduce((best, node) => (timeOf(forest, node, window) > timeOf(forest, best, window) ? node : best));
            for (let up = forest.parent[largest]!; up >= 0; up = forest.parent[up]!) {
                outermost = rare.get(table.frames[forest.frame[up]!]!.keyId) ?? outermost;
            }
            return outermost;
        };
        const inside = new Map<Candidate, Candidate[]>();
        for (const candidate of rare.values()) {
            const outer = around(candidate) ?? candidate;
            inside.set(outer, [...inside.get(outer) ?? [], candidate]);
        }
        for (const [outer, nested] of inside) {
            const own = table.frames[outer.frame]!.plugin;
            // code that a plugin calls in another one, such as a shared scheduler, is not what was rare
            const ofPlugins = nested.filter(({ frame, byWindow }) => table.frames[frame]!.plugin >= 0 && table.frames[frame]!.plugin !== own && byWindow[window]! >= outer.byWindow[window]! * MOSTLY);
            // the outermost of them comes first in the layout
            const told = !ofPlugins.length ? outer : ofPlugins.reduce((first, each) => (each.nodes[0]! < first.nodes[0]! ? each : first));
            const others = [...told.byWindow].filter((_value, other) => other !== window).sort((a, b) => a - b);
            found.push({
                window, name: shortMethod(table.frames[told.frame]!), plugin: pluginAt(forest, table, told.nodes[0]!),
                ms: told.byWindow[window]!, usualMs: others[others.length >> 1] ?? 0, nextMs: nextHighest(told.byWindow, window),
            });
        }
    }
    return found.sort((a, b) => a.window - b.window || b.ms - a.ms);
}

/** The time under a node in one minute. */
function timeOf(forest: Forest, node: number, window: number): number {
    let sum = 0;
    for (let under = node; under < forest.end[node]!; under++) {
        if (forest.cost[under]! > 0) {
            const owner = forest.owners[under]!;
            sum += owner.self[forest.index[under]! * owner.windowCount + window]!;
        }
    }
    return sum;
}
