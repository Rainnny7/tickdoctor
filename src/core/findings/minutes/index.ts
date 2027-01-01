/**
 * What single minutes of a recording cost, and what ran almost only in one of them.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../../format/types.ts';
import type { Forest } from '../forest.ts';
import type { FrameTable } from '../frames.ts';
import type { Pick } from '../pick.ts';
import type { MinuteCosts } from '../types.ts';

/** What the minutes of the tick thread are read from. */
export interface MinuteInput {
    model: Model;
    forest: Forest;
    table: FrameTable;
    picks: Pick[];
    samplesPerCost: number;
    idealMs: number;
}

/** The costs of every recorded minute, in their order. */
export function costsByMinute(_input: MinuteInput): MinuteCosts[] {
    return [];
}
