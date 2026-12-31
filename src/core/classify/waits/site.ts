/**
 * Puts a wait into words: what kind it is, where it happened and who called it.
 *
 * @author Braydon (Rainnny)
 */
import type { Node } from '../../format/types.ts';
import { classifyWait, type WaitKind } from './classify.ts';
import { frameTraits } from './frames.ts';

/** A wait as a person would describe it. */
export interface WaitSite {
    kind: WaitKind;
    /** The method that waited, such as the one holding the `synchronized` block. */
    site: Node;
    /** The nearest method of another class above the site, or null at the top of the thread. */
    caller: Node | null;
}

const topLevelClass = (node: Node): string => node.className.split('$', 1)[0]!;

/** Describes the wait of a blocked or unclear node, or returns null for any other. */
export function describeWait(nodes: Node[], index: number): WaitSite | null {
    const node = nodes[index];
    if (!node || node.waitFrame < 0) {
        return null;
    }
    const site = nodes[node.waitFrame]!;

    let caller: Node | null = null;
    for (let up = site.parent; up >= 0 && caller === null; up = nodes[up]!.parent) {
        const candidate = nodes[up]!;
        const traits = frameTraits(candidate.className, candidate.methodName);
        if (!traits.library && topLevelClass(candidate) !== topLevelClass(site)) {
            caller = candidate;
        }
    }

    // only a lock-mode report marks frames blocked that show no wait of their own
    return { kind: classifyWait(nodes, index).kind ?? 'lock', site, caller };
}
