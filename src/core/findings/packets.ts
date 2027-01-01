/**
 * What the packets of players cost together: walking, digging, using items.
 *
 * That work is spread over the rows of the list, because a plugin that answers a
 * packet, or the block that breaks, is what can be changed. The sum tells how much
 * of the tick players cause by what they do.
 *
 * @author Braydon (Rainnny)
 */
import type { Forest } from './forest.ts';
import type { FrameTable } from './frames.ts';

const HANDLE = /\.Serverbound(\w+?)Packet(?:\$\w+)?#handle$/;
/** What players do, in the order of the patterns. */
const ACTIONS: Array<[name: string, pattern: RegExp]> = [
    ['moving', /^Move(Player|Vehicle)$/],
    ['digging and dropping', /^PlayerAction$/],
    ['using items and hitting', /^(UseItem|UseItemOn|Swing|Interact|Attack)$/],
    ['inventories', /^Container/],
];
const OTHER = 'other';
/** Less than this much of the tick is not worth a line. */
const MIN_PERCENT = 2;
const MIN_PART = 0.1;

/** One line on what the packets of players cost, or null when that is little or the names are not readable. */
export function packetsNote(forest: Forest, table: FrameTable): string | null {
    const actionOf = new Map<number, string | null>();
    /** The outermost packet above each node, or null. */
    const inside: Array<string | null> = new Array<string | null>(forest.count).fill(null);
    const costs = new Map<string, number>();
    let total = 0;
    for (let i = 0; i < forest.count; i++) {
        const id = forest.frame[i]!;
        let action = actionOf.get(id);
        if (action === undefined) {
            const packet = HANDLE.exec(table.frames[id]!.key)?.[1];
            action = packet === undefined ? null : ACTIONS.find(([, pattern]) => pattern.test(packet))?.[0] ?? OTHER;
            actionOf.set(id, action);
        }
        const parent = forest.parent[i]!;
        const found = (parent >= 0 ? inside[parent]! : null) ?? action;
        inside[i] = found;
        if (found !== null && forest.cost[i]! > 0) {
            costs.set(found, (costs.get(found) ?? 0) + forest.cost[i]!);
            total += forest.cost[i]!;
        }
    }
    const share = (cost: number): string => `${((cost / forest.total) * 100).toFixed(1)}%`;
    if (forest.total <= 0 || (total / forest.total) * 100 < MIN_PERCENT) {
        return null;
    }
    const parts = [...costs].filter(([name, cost]) => name !== OTHER && cost / forest.total >= MIN_PART / 100)
        .sort((a, b) => b[1] - a[1]).map(([name, cost]) => `${name} ${share(cost)}`);
    return `Handling what players send takes ${share(total)}${parts.length ? ` (${parts.join(', ')})` : ''}. This is already counted in the rows, so do not add it.`;
}
