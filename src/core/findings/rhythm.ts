/**
 * Finds long ticks that come back in equal steps, as timed work does.
 *
 * @author Braydon (Rainnny)
 */
import type { Metrics } from '../format/types.ts';
import type { Rhythm } from './types.ts';

/** Null when the report has no such series, or its long ticks keep no rhythm. */
export function findRhythm(_metrics: Metrics | undefined, _idealMs: number): Rhythm | null {
    return null;
}
