/**
 * How the server comes to run the code of a plugin: its timers, events and commands.
 *
 * @author Braydon (Rainnny)
 */
import type { Forest } from './forest.ts';
import type { FrameTable } from './frames.ts';
import type { WorkStarts } from './types.ts';

/** The starts of the samples given, which belong to one plugin. Null when there are none. `ticks` is null where no figure per tick can be given. */
export function workStarts(_forest: Forest, _table: FrameTable, _plugin: number, _samples: number[], _ticks: number | null): WorkStarts | null {
    return null;
}
