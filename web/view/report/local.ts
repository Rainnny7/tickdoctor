/**
 * Times of day as the visitor's clock shows them. TickDoctor writes them in UTC, and
 * the charts beside its text show local time.
 *
 * @author Braydon (Rainnny)
 */
import { clock } from '../format.ts';

/** Kept as they are: both are copied to be used elsewhere. */
const COPIED = new Set(['brief', 'command']);
const DAY_MS = 86_400_000;

/** The same data, with every "21:04 UTC" in its texts as local time. `startedAt` tells the day, and with it summer time. */
export function inLocalTime<T>(data: T, startedAt: string | null): T {
    if (startedAt === null) {
        return data;
    }
    const start = Date.parse(startedAt);
    const local = (_: string, time: string): string => {
        const sameDay = Date.parse(`${startedAt.slice(0, 10)}T${time}:00Z`);
        // up to a minute earlier is the first minute itself, and much earlier is after midnight
        return clock(new Date(sameDay < start - 60_000 ? sameDay + DAY_MS : sameDay).toISOString());
    };
    return JSON.parse(JSON.stringify(data), (key, value: unknown) => (typeof value === 'string' && !COPIED.has(key) ? value.replace(/\b(\d\d:\d\d) UTC\b/g, local) : value)) as T;
}
