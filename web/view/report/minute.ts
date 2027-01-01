/**
 * What the server did in one minute of the recording, beside what it usually does.
 *
 * @author Braydon (Rainnny)
 */
import type { MinuteCosts } from '../../../src/core/result/types.ts';
import { h, prose, table, type Child } from '../dom.ts';
import { ms, percent } from '../format.ts';
import { rowLink, type Context } from './context.ts';

/** One minute. `minute` is null when the report does not tell what ran in it. */
export function minuteView(minute: MinuteCosts | null, context: Context): Child {
    if (!minute) {
        return h('p', { class: 'quiet' }, 'The report does not tell what ran in this minute.');
    }
    const { costs, unusual, text } = minute;
    return [
        text !== null && h('p', {}, prose(text)),
        unusual.length > 0 && [
            h('h4', {}, 'Ran almost only in this minute'),
            h('ul', { class: 'unusual' }, unusual.map(({ name, plugin, ms: time, usualMs, suspect }) => h('li', {},
                h('code', {}, name), plugin !== null && [' of ', h('strong', {}, plugin)],
                h('p', { class: 'quiet' }, `${ms(time)}, usually ${ms(usualMs)}`, suspect && [' ', h('span', { class: 'tag' }, 'suspect, not proof')])))),
        ],
        costs.length > 0 && [
            h('h4', {}, 'Where its time went'),
            table('Largest costs of this minute', ['Cost', 'This minute', 'Usually'], costs.map(({ problem, percent: share, usualPercent }) => [rowLink(problem, context), percent(share), percent(usualPercent)])),
        ],
        text === null && !unusual.length && h('p', { class: 'quiet' }, 'Nothing in it stands out.'),
    ];
}
