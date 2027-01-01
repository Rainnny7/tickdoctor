/**
 * The minutes of a recording, which of them were slow, and what the server measured
 * in each beside its ticks.
 *
 * Slow means that a normal tick took longer. Single long ticks leave the median
 * alone and are judged in spikes.ts.
 *
 * @author Braydon (Rainnny)
 */
import type { MetricSeries, Model, WindowStatistics } from '../../format/types.ts';

/** A shorter minute, such as the last one, says little. */
const MIN_DURATION_MS = 30_000;
/** A slow minute has normal ticks this much longer than a calm one ... */
const SLOWER = 0.25;
/** ... and by at least this part of the time a tick may take. Below it nobody could notice. */
const SLOWER_OF_IDEAL = 0.1;

export interface Minute {
    /** Index into model.windows, or -1 when no samples were kept from it. */
    window: number;
    stats: WindowStatistics;
    ticks: number;
    medianMs: number;
}

/** The middle one of some numbers, or the mean of the middle two. */
export function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return (sorted[(sorted.length - 1) >> 1]! + sorted[sorted.length >> 1]!) / 2;
}

/** With this part of the usual ticks, and time to spare, a server was paused for most of the minute. */
const PAUSED = 0.5;

/** The minutes with tick times, in order. Those in which an empty server paused are left out: its ticks did nothing then. */
export function minutesOf(model: Model): Minute[] {
    const all = measuredMinutes(model);
    const usual = all.length ? median(all.map(({ ticks }) => ticks)) : 0;
    return all.filter(({ ticks, medianMs, stats }) => ticks >= usual * PAUSED || ticks * medianMs >= (stats.duration ?? 0) * PAUSED);
}

function measuredMinutes(model: Model): Minute[] {
    return Object.keys(model.windowStats).map(Number).sort((a, b) => a - b).flatMap((id) => {
        const stats = model.windowStats[String(id)]!;
        const { mspt_median: medianMs = 0, ticks = 0, duration } = stats;
        const whole = !duration || duration >= MIN_DURATION_MS;
        return medianMs > 0 && ticks > 0 && whole ? [{ window: model.windows.indexOf(id), stats, ticks, medianMs }] : [];
    });
}

/** Which minutes were slow, measured from the calmest quarter of the recording. */
export function slowMinutes(minutes: Minute[], idealMs: number): boolean[] {
    const sorted = minutes.map(({ medianMs }) => medianMs).sort((a, b) => a - b);
    const calm = median(sorted.slice(0, Math.max(1, sorted.length >> 2)));
    const from = calm + Math.max(calm * SLOWER, idealMs * SLOWER_OF_IDEAL);
    return minutes.map(({ medianMs }) => medianMs >= from);
}

/** Something the server measured every minute. */
export interface MinuteFigure {
    id: 'players' | 'entities' | 'tile-entities' | 'chunks' | 'cpu-process' | 'cpu-other' | 'heap' | 'allocation';
    name: string;
    unit: 'count' | 'percent' | 'megabytes' | 'megabytes-per-second';
    /** Less of a rise than this is no difference to speak of. */
    least: number;
    values: number[];
}

const MEGABYTE = 1024 ** 2;

/** The mean of a time series in each minute, or null when it does not cover all of them. */
function byMinute<Value>(series: MetricSeries<Value> | undefined, minutes: Minute[], valueOf: (value: Value) => number | undefined): number[] | null {
    const { start_timestamp_ms: start, timestamp_deltas_ms: deltas = [], values = [] } = series ?? {};
    if (!start || !values.length || deltas.length !== values.length) {
        return null;
    }
    const sums = minutes.map(() => ({ sum: 0, count: 0 }));
    let time = start;
    let at = 0;
    for (let i = 0; i < values.length; i++) {
        time += deltas[i]!;
        while (at < minutes.length && time >= (minutes[at]!.stats.end_time ?? 0)) {
            at++;
        }
        const value = valueOf(values[i]!);
        if (at < minutes.length && time >= (minutes[at]!.stats.start_time ?? Infinity) && value !== undefined) {
            sums[at]!.sum += value;
            sums[at]!.count++;
        }
    }
    return sums.every(({ count }) => count > 0) ? sums.map(({ sum, count }) => sum / count) : null;
}

/** Everything the report has per minute beside ticks and samples. */
export function figuresOf(model: Model, minutes: Minute[]): MinuteFigure[] {
    const read = (valueOf: (stats: WindowStatistics) => number | undefined): number[] => minutes.map(({ stats }) => valueOf(stats) ?? 0);
    const { memory_usage_heap: heap, memory_allocation: allocation } = model.metadata.metrics ?? {};
    const figures: Array<Omit<MinuteFigure, 'values'> & { values: number[] | null }> = [
        { id: 'players', name: 'players', unit: 'count', least: 1, values: read(({ players }) => players) },
        { id: 'entities', name: 'entities', unit: 'count', least: 20, values: read(({ entities }) => entities) },
        { id: 'tile-entities', name: 'block entities', unit: 'count', least: 20, values: read(({ tile_entities: count }) => count) },
        { id: 'chunks', name: 'loaded chunks', unit: 'count', least: 20, values: read(({ chunks }) => chunks) },
        { id: 'cpu-process', name: 'processor use of the server', unit: 'percent', least: 5, values: read(({ cpu_process: used }) => (used ?? 0) * 100) },
        // the figure of the whole machine holds that of the server too
        { id: 'cpu-other', name: 'processor use of other programs on the machine', unit: 'percent', least: 5,
            values: read(({ cpu_process: used, cpu_system: all }) => Math.max(0, (all ?? 0) - (used ?? 0)) * 100) },
        { id: 'heap', name: 'memory in use', unit: 'megabytes', least: 100, values: byMinute(heap, minutes, ({ used }) => (used ?? 0) / MEGABYTE) },
        { id: 'allocation', name: 'new memory asked for', unit: 'megabytes-per-second', least: 10, values: byMinute(allocation, minutes, (value) => value / MEGABYTE) },
    ];
    // a figure that is 0 all the time was not measured
    return figures.flatMap((figure) => (figure.values?.some((value) => value > 0) ? [{ ...figure, values: figure.values }] : []));
}
