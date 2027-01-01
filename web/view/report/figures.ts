/**
 * The few numbers a verdict rests on, each group under the period it is of.
 *
 * @author Braydon (Rainnny)
 */
import type { Minute, ProxyFigures, ReportResult, Verdict } from '../../../src/core/result/types.ts';
import { h, type Child } from '../dom.ts';
import { clock, ms, percent } from '../format.ts';

interface Figure {
    name: string;
    value: string;
    note: string;
    /** It is past what the server should reach. */
    over?: boolean;
}

/** Ticks per second may fall this far below the target before it counts. */
const LOW_TPS = 0.95;

/** The minute with the longest tick, the first of several. */
export function slowestMinute(minutes: Minute[]): number {
    return minutes.reduce((best, { maxTickMs }, i) => ((maxTickMs ?? -1) > (minutes[best]?.maxTickMs ?? -1) ? i : best), 0);
}

const tiles = (title: string, figures: Figure[]): Child => figures.length > 0 && h('div', { class: 'figures' }, h('h2', {}, title),
    h('dl', {}, figures.map(({ name, value, note, over }) => h('div', {}, h('dt', {}, name), h('dd', {}, h('strong', { class: over ? 'over' : null }, value), note !== '' && h('small', {}, note))))));

/** The period that the averages of the server cover. */
function periodOf({ runtime, findings }: ReportResult): string {
    if (runtime?.tps?.last5m != null) {
        return 'Last 5 minutes';
    }
    return findings!.verdict.numbers.tps5m === null ? 'Last minute' : 'A normal minute';
}

function proxyFigures({ networkThreads, awakePercent, blockedPercent }: ProxyFigures): Figure[] {
    return [
        awakePercent !== null && { name: 'Network threads at work', value: awakePercent < 10 ? 'under 10%' : percent(awakePercent), note: `of their time, ${networkThreads} ${networkThreads === 1 ? 'thread' : 'threads'}` },
        blockedPercent !== null && { name: 'Kept waiting by plugins', value: percent(blockedPercent), note: 'of their time' },
    ].filter((figure) => figure !== false);
}

/** The figures of a report. Null when it has none. */
export function figuresView(result: ReportResult, { level, numbers, proxy }: Verdict): Child {
    if (proxy) {
        return tiles('Whole recording', proxyFigures(proxy));
    }
    const { tps1m, tps5m, targetTps, medianMs, p95Ms, maxMs, worstWindowMs, idealMs } = numbers;
    const tps = tps5m ?? tps1m;
    const over = (value: number): boolean => level !== 'healthy' && idealMs !== null && value > idealMs;
    const figures = [
        tps !== null && { name: 'Ticks per second', value: tps.toFixed(1), note: targetTps !== null ? `${targetTps} is the target` : '', over: targetTps !== null && tps < targetTps * LOW_TPS },
        medianMs !== null && { name: 'A normal tick', value: ms(medianMs), note: idealMs !== null ? `may take ${idealMs} ms` : '', over: over(medianMs) },
        p95Ms !== null && { name: 'Slow ticks', value: ms(p95Ms), note: '1 in 20 is over', over: over(p95Ms) },
        maxMs !== null && { name: 'Slowest tick', value: ms(maxMs), note: '', over: over(maxMs) },
    ].filter((figure) => figure !== false);
    const minutes = result.details?.minutes ?? [];
    const slowest = minutes[slowestMinute(minutes)];
    const at = slowest?.maxTickMs != null && slowest.startedAt !== null ? `in the minute from ${clock(slowest.startedAt)}` : '';
    return [
        tiles(periodOf(result), figures),
        worstWindowMs !== null && h('p', { class: 'whole' }, 'Slowest tick of the whole recording: ', h('strong', {}, ms(worstWindowMs)), at !== '' && `, ${at}`, '.'),
    ];
}
