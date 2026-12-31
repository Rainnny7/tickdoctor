/**
 * Puts a wait into words: what kind it is and where it happened.
 *
 * @author Braydon (Rainnny)
 */
import type { Thread } from '../../format/types.ts';
import { frameAt, type FrameRef } from '../../tree/calltree.ts';
import { WAIT_KINDS, type WaitKind } from './classify.ts';

/** A wait as a person would describe it. */
export interface WaitSite {
    kind: WaitKind;
    /** The method that waited, such as the one holding the `synchronized` block. */
    site: FrameRef;
}

/** Describes the wait of a blocked or unclear node, or returns null for any other. */
export function describeWait(thread: Thread, node: number): WaitSite | null {
    const waitFrame = thread.waitFrame[node]!;
    return waitFrame < 0 ? null : { kind: WAIT_KINDS[thread.waitKind[node]!]!, site: frameAt(thread, waitFrame) };
}
