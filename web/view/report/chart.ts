/**
 * What the server measured in each minute of the recording, as small charts over
 * one another with one time line. One minute is chosen, and the rest of the page can
 * follow it.
 *
 * @author Braydon (Rainnny)
 */
import type { Minute } from '../../../src/core/result/types.ts';
import { fold, h, s, table } from '../dom.ts';
import { clock, count, ms } from '../format.ts';
import { linePath } from '../line.ts';
import { slowestMinute } from './figures.ts';

interface Row {
    name: string;
    read: (minute: Minute) => number | null;
    show: (value: number) => string;
    /** A line to compare with, such as the time one tick may take. */
    limit?: { value: number; name: string } | null;
}

/** What the charts are drawn from. */
export interface ChartOptions {
    minutes: Minute[];
    idealMs: number | null;
    targetTps: number | null;
    /** Called with the place of the minute that was chosen, also for the first one. */
    onChoose: (i: number) => void;
}

const WIDTH = 800;
const HEIGHT = 56;
const TOP = 6;
const BOTTOM = 4;
/** A minute is slow when one tick of it took as long as this many may. */
const LONG_TICKS = 3;

/** The minutes to mark: the slow ones, or only the slowest where most are slow. */
function markedMinutes(minutes: Minute[], idealMs: number | null): { marked: Set<number>; what: string } {
    const places = (test: (minute: Minute) => boolean): number[] => minutes.flatMap((minute, i) => (test(minute) ? [i] : []));
    const slow = idealMs === null ? [] : places(({ medianTickMs, maxTickMs }) => (medianTickMs ?? 0) > idealMs || (maxTickMs ?? 0) >= idealMs * LONG_TICKS);
    return slow.length > 0 && slow.length <= minutes.length / 2
        ? { marked: new Set(slow), what: 'slow minute' }
        : { marked: new Set(places(({ worst }) => worst)), what: 'one of the slowest minutes' };
}

/** The name of a minute: when it began, or its number. */
export const minuteName = (minutes: Minute[], i: number): string => (minutes[i]!.startedAt !== null ? clock(minutes[i]!.startedAt!) : `minute ${i + 1}`);

/** The charts, or null for a recording of a single minute. */
export function minutesChart({ minutes, idealMs, targetTps, onChoose }: ChartOptions): HTMLElement | null {
    const rows = ([
        { name: 'Slowest tick', read: ({ maxTickMs }) => maxTickMs, show: ms },
        { name: 'Normal tick', read: ({ medianTickMs }) => medianTickMs, show: ms, limit: idealMs !== null ? { value: idealMs, name: `may take ${idealMs} ms` } : null },
        { name: 'Ticks per second', read: ({ tps }) => tps, show: (value) => value.toFixed(1), limit: targetTps !== null ? { value: targetTps, name: `${targetTps} is the target` } : null },
        { name: 'Players', read: ({ players }) => players, show: count },
    ] satisfies Row[] as Row[]).filter(({ read }) => minutes.some((minute) => read(minute) !== null));
    if (minutes.length < 2 || !rows.length) {
        return null;
    }

    const x = (i: number): number => (i / (minutes.length - 1)) * WIDTH;
    const step = WIDTH / (minutes.length - 1);
    const { marked, what } = markedMinutes(minutes, idealMs);
    const cursors: Array<{ chosen: SVGLineElement; seen: SVGLineElement }> = [];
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
        const cursor = { chosen: s('line', { class: 'cursor', y1: 0, y2: HEIGHT }), seen: s('line', { class: 'cursor seen', y1: 0, y2: HEIGHT }) };
        const value = h('span', { class: 'value' });
        cursors.push(cursor);
        values.push(value);
        return h('div', { class: 'chart-row' },
            h('div', { class: 'chart-name' }, h('span', {}, name), value,
                h('small', {}, `${show(Math.min(...known))} to ${show(highest)}${limit ? `, ${limit.name}` : ''}`)),
            s('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
                [...marked].map((i) => s('rect', { class: 'marked', x: Math.max(0, x(i) - step / 2), width: Math.min(WIDTH, x(i) + step / 2) - Math.max(0, x(i) - step / 2), y: 0, height: HEIGHT })),
                s('line', { class: 'base', x1: 0, x2: WIDTH, y1: HEIGHT - 0.5, y2: HEIGHT - 0.5 }),
                limit && limit.value <= top && s('line', { class: 'limit', x1: 0, x2: WIDTH, y1: y(limit.value), y2: y(limit.value) }),
                s('path', { d: line }),
                dots !== '' && s('path', { class: 'dots', d: dots }),
                cursor.seen, cursor.chosen));
    });

    const slowest = slowestMinute(minutes);
    const nameOf = (i: number): string => `${minuteName(minutes, i)}${i === slowest && minutes[i]!.maxTickMs !== null ? ', the slowest minute' : marked.has(i) ? `, ${what}` : ''}`;
    const describe = (i: number): string => `${nameOf(i)}: ${rows.map(({ name, read, show }) => {
        const value = read(minutes[i]!);
        return `${name.toLowerCase()} ${value === null ? 'unknown' : show(value)}`;
    }).join(', ')}`;
    const chart = h('div', {
        class: 'chart', tabindex: 0, role: 'slider', 'aria-label': 'Minute of the recording',
        'aria-valuemin': 1, 'aria-valuemax': minutes.length, 'aria-orientation': 'horizontal',
    }, drawings);
    let at = -1;
    /** Shows the figures of a minute without choosing it. */
    const look = (i: number): void => {
        time.textContent = nameOf(i);
        rows.forEach(({ read, show: format }, row) => {
            const value = read(minutes[i]!);
            values[row]!.textContent = value === null ? 'unknown' : format(value);
            for (const end of ['x1', 'x2']) {
                cursors[row]!.seen.setAttribute(end, String(x(i)));
            }
        });
    };
    const earlier = h('button', { type: 'button', click: () => choose(at - 1) }, 'Earlier');
    const later = h('button', { type: 'button', click: () => choose(at + 1) }, 'Later');
    const choose = (wanted: number): void => {
        const i = Math.max(0, Math.min(minutes.length - 1, wanted));
        look(i);
        if (i === at) {
            return;
        }
        at = i;
        for (const { chosen } of cursors) {
            chosen.setAttribute('x1', String(x(at)));
            chosen.setAttribute('x2', String(x(at)));
        }
        // a button that is switched off would lose the focus
        earlier.setAttribute('aria-disabled', String(at === 0));
        later.setAttribute('aria-disabled', String(at === minutes.length - 1));
        chart.setAttribute('aria-valuenow', String(at + 1));
        chart.setAttribute('aria-valuetext', describe(at));
        onChoose(at);
    };
    const steps: Record<string, () => number> = {
        ArrowLeft: () => at - 1, ArrowDown: () => at - 1, ArrowRight: () => at + 1, ArrowUp: () => at + 1,
        Home: () => 0, End: () => minutes.length - 1, PageUp: () => at + 10, PageDown: () => at - 10,
    };
    chart.addEventListener('keydown', (event) => {
        const next = steps[event.key];
        if (next) {
            event.preventDefault();
            choose(next());
        }
    });
    const under = ({ clientX }: MouseEvent): number => {
        const { left, width } = chart.querySelector('svg')!.getBoundingClientRect();
        return Math.max(0, Math.min(minutes.length - 1, Math.round(((clientX - left) / width) * (minutes.length - 1))));
    };
    chart.addEventListener('pointermove', (event) => look(under(event)));
    chart.addEventListener('pointerleave', () => look(at));
    // a click also comes from a tap, and not from a finger that scrolls
    chart.addEventListener('click', (event) => choose(under(event)));
    const start = minutes[slowest]!.maxTickMs !== null ? slowest : minutes.findIndex(({ worst }) => worst);
    choose(start < 0 ? minutes.length - 1 : start);

    return h('div', { class: 'charts' },
        h('div', { class: 'chart-head' }, time, h('div', { class: 'steps-through' }, earlier, later)),
        chart,
        marked.size > 0 && h('p', { class: 'quiet legend' }, h('span', { class: 'swatch', 'aria-hidden': 'true' }), `${what.charAt(0).toUpperCase()}${what.slice(1)}. Click, tap or use the arrow keys to choose a minute.`));
}

/** The figures of every minute, for people who would rather read them. */
export function minutesTable(minutes: Minute[]): HTMLElement {
    const figure = (value: number | null, show: (value: number) => string): string => (value === null ? '-' : show(value));
    return fold('All minutes as a table', () => table('Figures of each minute', ['Minute', 'Slowest tick', 'Normal tick', 'TPS', 'Players'],
        minutes.map(({ maxTickMs, medianTickMs, tps, players }, i) => [minuteName(minutes, i), figure(maxTickMs, ms), figure(medianTickMs, ms), figure(tps, (value) => value.toFixed(1)), figure(players, count)])));
}
