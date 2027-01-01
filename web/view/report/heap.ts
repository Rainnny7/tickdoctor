/**
 * A heap summary: what was in memory, which proves no leak by itself.
 *
 * @author Braydon (Rainnny)
 */
import type { Heap } from '../../../src/core/result/types.ts';
import { fold, h, section, table, type Child } from '../dom.ts';
import { bytes, count, percent } from '../format.ts';
import { headline } from '../headline.ts';

/** Rows that are open at once. The rest is only of use when one looks for a certain type. */
const OPEN_ROWS = 25;

/** The page of a heap summary. */
export function heapView({ totalBytes, totalInstances, typeCount, types, suspects }: Heap): Child {
    const rows = types.map(({ type, owner, bytes: size, percent: share, instances }) => [h('code', {}, type), owner, bytes(size), percent(share), count(instances)]);
    const typeTable = (some: Child[][]): HTMLElement => table('Largest types', ['Type', 'Owner', 'Size', 'Share', 'Objects'], some, [1]);
    return [
        h('div', { class: 'verdict' },
            headline('unknown', `${bytes(totalBytes)} in memory`, `${count(totalInstances)} objects of ${count(typeCount)} types. This lists what there was at one moment. It does not show what keeps it there, so nothing here proves a leak.`)),
        section('Worth a look', suspects.length > 0 && h('ul', { class: 'causes' }, suspects.map(({ type, reason }) => h('li', {}, h('code', {}, type), h('p', {}, reason))))),
        section('Largest types', h('p', { class: 'quiet' }, 'Sizes are of the objects alone, not of what they keep in memory. To find a leak, compare two summaries made hours apart: what only ever grows is the suspect.'),
            typeTable(rows.slice(0, OPEN_ROWS)),
            rows.length > OPEN_ROWS && fold(`The next ${rows.length - OPEN_ROWS} types`, () => typeTable(rows.slice(OPEN_ROWS)))),
    ];
}
