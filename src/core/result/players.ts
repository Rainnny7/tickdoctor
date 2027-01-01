/**
 * How many players were on, in words. Every output says it with these, so that one
 * report never shows two different numbers.
 *
 * @author Braydon (Rainnny)
 */
import type { Platform, ReportInfo } from './types.ts';

/** Whether a count is an average over the minutes: a proxy does not count players each minute, and other kinds of reports record none. */
export const isAverage = ({ kind, platform }: { kind: ReportInfo['kind']; platform: Platform | null }): boolean =>
    kind !== 'health' && kind !== 'heap' && platform?.type !== 'proxy';

/** Such as "14 players on average". */
export function playersText(players: number, average: boolean): string {
    const count = Math.round(players);
    return `${count} player${count === 1 ? '' : 's'}${average ? ' on average' : ''}`;
}
