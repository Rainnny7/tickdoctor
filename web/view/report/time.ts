/**
 * The recording minute by minute: the charts, what ran in the chosen minute, and
 * what set slow minutes apart from the others.
 *
 * @author Braydon (Rainnny)
 */
import type { MinuteCosts, ReportResult } from '../../../src/core/result/types.ts';
import { h, list, prose, section } from '../dom.ts';
import { minuteName, minutesChart, minutesTable } from './chart.ts';
import type { Context } from './context.ts';
import { minuteView } from './minute.ts';

/** The part "Over time". Null for a report without minutes. */
export function timeView({ findings, details }: ReportResult, context: Context): HTMLElement | null {
    const { verdict, minutes: costs, slowdown, rhythm } = findings!;
    const minutes = details?.minutes ?? [];
    const costsOf = (i: number): MinuteCosts | null =>
        costs.find(({ startedAt }) => startedAt !== null && startedAt === minutes[i]!.startedAt) ?? (costs.length === minutes.length ? costs[i]! : null);
    const chosen = h('div', { class: 'minute' });
    const chart = minutesChart({
        minutes, idealMs: verdict.numbers.idealMs, targetTps: verdict.numbers.targetTps,
        onChoose: (i) => chosen.replaceChildren(h('h3', {}, `What ran at ${minuteName(minutes, i)}`), h('div', {}, minuteView(costsOf(i), context))),
    });
    return section('Over time',
        chart && [chart, costs.length > 0 && chosen],
        slowdown && [h('p', {}, prose(slowdown.text)), list([...slowdown.costs, ...slowdown.figures].map(({ text }) => text))],
        rhythm && h('p', {}, prose(rhythm.text)),
        chart && minutesTable(minutes));
}
