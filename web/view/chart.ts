/**
 * What the server measured in each minute of the recording, as small charts over
 * one another with one time line.
 *
 * @author Braydon (Rainnny)
 */
import type { Minute } from '../../src/core/result/types.ts';
import { fold, h, s, table } from './dom.ts';
import { clock, count, ms } from './format.ts';
import { linePath } from './line.ts';

interface Row {
    name: string;
    read: (minute: Minute) => number | null;
    show: (value: number) => string;
    /** A line to compare with, such as the time one tick may take. */
    limit?: { value: number; name: string } | null;
}

const WIDTH = 800;
const HEIGHT = 72;
const TOP = 6;
const BOTTOM = 4;

/** The charts, or null for a recording of a single minute. */
export function minutesChart(minutes: Minute[], idealMs: number | null, targetTps: number | null): HTMLElement | null {
    const rows = ([
        { name: 'Normal tick', read: ({ medianTickMs }) => medianTickMs, show: ms, limit: idealMs !== null ? { value: idealMs, name: `${idealMs} ms is the most` } : null },
        { name: 'Slowest tick', read: ({ maxTickMs }) => maxTickMs, show: ms },
        { name: 'Ticks per second', read: ({ tps }) => tps, show: (value) => value.toFixed(1), limit: targetTps !== null ? { value: targetTps, name: `${targetTps} is the target` } : null },
        { name: 'Players', read: ({ players }) => players, show: count },
    ] satisfies Row[] as Row[]).filter(({ read }) => minutes.some((minute) => read(minute) !== null));
    if (minutes.length < 2 || !rows.length) {
        return null;
    }

    const x = (i: number): number => (i / (minutes.length - 1)) * WIDTH;
    const nameOf = (i: number): string => (minutes[i]!.startedAt ? clock(minutes[i]!.startedAt!) : `minute ${i + 1}`);
    const cursors: SVGLineElement[] = [];
    const values: HTMLElement[] = [];
    const time = h('span', { class: 'time' });

    const drawings = rows.map(({ name, read, show, limit }) => {
        const points = minutes.map(read);
        const known = points.filter((value) => value !== null);
        const highest = Math.max(...known);
        // the limit belongs into the picture unless the values are far below it
        const top = (limit && limit.value <= highest * 4 ? Math.max(highest, limit.value) : highest) * 1.05 || 1;
        const y = (value: number): number => TOP + (1 - value / top) * (HEIGHT - TOP - BOTTOM);
        const { line, dots } = linePath(points, x, y);
        const cursor = s('line', { class: 'cursor', y1: 0, y2: HEIGHT });
        const value = h('span', { class: 'value' });
        cursors.push(cursor);
        values.push(value);
        return h('div', { class: 'chart-row' },
            h('div', { class: 'chart-name' }, h('span', {}, name), value,
                h('small', {}, `${show(Math.min(...known))} to ${show(highest)}${limit ? `, ${limit.name}` : ''}`)),
            s('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
                s('line', { class: 'base', x1: 0, x2: WIDTH, y1: HEIGHT - 0.5, y2: HEIGHT - 0.5 }),
                limit && limit.value <= top && s('line', { class: 'limit', x1: 0, x2: WIDTH, y1: y(limit.value), y2: y(limit.value) }),
                s('path', { d: line }),
                dots !== '' && s('path', { class: 'dots', d: dots }),
                cursor));
    });

    let at = minutes.length - 1;
    const describe = (i: number): string => `${nameOf(i)}: ${rows.map(({ name, read, show }) => {
        const value = read(minutes[i]!);
        return `${name.toLowerCase()} ${value === null ? 'unknown' : show(value)}`;
    }).join(', ')}`;
    const chart = h('div', {
        class: 'chart', tabindex: 0, role: 'slider', 'aria-label': 'Minute of the recording',
        'aria-valuemin': 1, 'aria-valuemax': minutes.length, 'aria-orientation': 'horizontal',
    }, h('div', { class: 'chart-head' }, time, h('small', {}, 'Point at or tap the chart, or focus it and use the arrow keys')), drawings);
    const show = (i: number): void => {
        at = Math.max(0, Math.min(minutes.length - 1, i));
        time.textContent = `${nameOf(at)}${minutes[at]!.worst ? ', one of the slowest minutes' : ''}`;
        rows.forEach(({ read, show: format }, row) => {
            const value = read(minutes[at]!);
            values[row]!.textContent = value === null ? 'unknown' : format(value);
            cursors[row]!.setAttribute('x1', String(x(at)));
            cursors[row]!.setAttribute('x2', String(x(at)));
        });
        chart.setAttribute('aria-valuenow', String(at + 1));
        chart.setAttribute('aria-valuetext', describe(at));
    };
    const steps: Record<string, () => number> = {
        ArrowLeft: () => at - 1, ArrowDown: () => at - 1, ArrowRight: () => at + 1, ArrowUp: () => at + 1,
        Home: () => 0, End: () => minutes.length - 1, PageUp: () => at + 10, PageDown: () => at - 10,
    };
    chart.addEventListener('keydown', (event) => {
        const step = steps[event.key];
        if (step) {
            event.preventDefault();
            show(step());
        }
    });
    const follow = (event: PointerEvent): void => {
        const { left, width } = chart.querySelector('svg')!.getBoundingClientRect();
        show(Math.round(((event.clientX - left) / width) * (minutes.length - 1)));
    };
    chart.addEventListener('pointermove', follow);
    // a tap moves nothing
    chart.addEventListener('pointerdown', follow);
    const worst = minutes.findIndex((minute) => minute.worst);
    show(worst < 0 ? at : worst);

    return h('div', {}, chart, fold('The same as a table', () => table('Figures of each minute', ['Minute', ...rows.map(({ name }) => name)],
        minutes.map((minute, i) => [nameOf(i), ...rows.map(({ read, show: format }) => {
            const value = read(minute);
            return value === null ? '-' : format(value);
        })]))));
}
