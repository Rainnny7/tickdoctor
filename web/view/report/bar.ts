/**
 * The slim bar over an open report: what it is of, and the buttons to share it, hand
 * it to an agent or open another.
 *
 * @author Braydon (Rainnny)
 */
import { isAverage, playersText } from '../../../src/core/result/players.ts';
import type { ReportInfo, ReportResult } from '../../../src/core/result/types.ts';
import { copyButton } from '../copy.ts';
import { h, type Child } from '../dom.ts';
import { clock, count, day, duration } from '../format.ts';

const KINDS: Record<ReportInfo['kind'], string | null> = {
    'time': null, 'lock-wait': 'waiting for locks only', 'allocation': 'allocated memory only', 'heap': 'heap summary', 'health': 'health report', 'unknown': 'unknown kind of recording',
};

/** How far the end may be from start and length before it is not said. Ticks that were left out make a recording seem shorter. */
const END_TOLERANCE_MS = 90_000;

/** When it was recorded and for how long. */
function periodText({ startedAt, endedAt, durationMs }: ReportInfo): string | null {
    const length = durationMs !== null && durationMs > 0 ? duration(durationMs) : null;
    if (startedAt === null) {
        return length;
    }
    const start = `${day(startedAt)}, ${clock(startedAt)}`;
    const fits = length !== null && endedAt !== null && Math.abs(Date.parse(endedAt) - Date.parse(startedAt) - durationMs!) <= END_TOLERANCE_MS;
    return `${start}${fits && clock(endedAt) !== clock(startedAt) ? ` to ${clock(endedAt)}` : ''}${length !== null ? ` (${length})` : ''}`;
}

/** What opens under the bar. */
export interface BarOptions {
    /** The link that opens the report here. Null for a file. */
    link: string | null;
    /** Everything the report says, for an agent. */
    task: string;
    /** The form for another report. */
    another: HTMLElement;
}

/** A button that shows and hides a panel under the bar. Only one of them is open. */
function panels(entries: Array<{ label: string; panel: HTMLElement }>): { buttons: HTMLElement[]; views: HTMLElement[] } {
    const buttons = entries.map(({ label, panel }) => h('button', { type: 'button', class: 'opens', 'aria-expanded': 'false', 'aria-controls': panel.id }, label));
    const open = (chosen: number): void => entries.forEach(({ panel }, i) => {
        panel.hidden = i !== chosen;
        buttons[i]!.setAttribute('aria-expanded', String(i === chosen));
    });
    entries.forEach(({ panel }, i) => {
        panel.hidden = true;
        buttons[i]!.addEventListener('click', () => {
            open(panel.hidden ? i : -1);
            if (!panel.hidden) {
                panel.querySelector<HTMLElement>('input[type="text"]')?.focus();
            }
        });
        panel.addEventListener('keydown', ({ key }) => {
            if (key === 'Escape') {
                open(-1);
                buttons[i]!.focus();
            }
        });
    });
    return { buttons, views: entries.map(({ panel }) => panel) };
}

/** The bar of a report. */
export function barView({ report, heap }: ReportResult, { link, task, another }: BarOptions): HTMLElement {
    const { platform, players, slowTicksOverMs, slowTicks, kind } = report;
    const name = platform?.brand ?? platform?.name ?? 'Unknown server';
    const facts = [
        KINDS[kind],
        periodText(report),
        players !== null && playersText(players, isAverage(report)),
        slowTicksOverMs !== null && `only ticks over ${slowTicksOverMs} ms${slowTicks !== null ? `, ${count(slowTicks)} of them` : ''}`,
    ].filter((fact) => typeof fact === 'string');
    const share: Child[] = link !== null
        ? [h('p', {}, `Whoever opens the link sees this page${heap ? '' : ', with world names and the coordinates of crowded places'}.`), copyButton('Copy link', () => link, 'main')]
        : [h('p', {}, 'This is a file, so it has no link to share. It never left your computer. To share it, send the file, or upload the report with spark and open its link here.')];
    const { buttons, views } = panels([
        { label: 'Share', panel: h('div', { id: 'share-panel', class: 'panel' }, share) },
        { label: 'Open another', panel: h('div', { id: 'another-panel', class: 'panel' }, another) },
    ]);
    return h('div', { class: 'report-bar' },
        h('div', { class: 'about' },
            h('p', { class: 'server' }, h('strong', {}, name), platform?.minecraftVersion != null && platform.type !== 'proxy' && ` ${platform.minecraftVersion}`),
            h('p', { class: 'quiet' }, facts.map((fact, i) => [i > 0 && ' ', h('span', {}, fact, i < facts.length - 1 && h('span', { 'aria-hidden': 'true' }, ' ·'))]))),
        h('div', { class: 'actions' }, buttons[0], copyButton('Copy for an AI agent', () => task), buttons[1]),
        views);
}
