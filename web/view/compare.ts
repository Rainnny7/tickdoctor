/**
 * Before against after: the form for it, and what a comparison says.
 *
 * @author Braydon (Rainnny)
 */
import { MAX_REPORTS } from '../../src/core/compare/comparable.ts';
import { answerParts, changeText } from '../../src/core/compare/text.ts';
import type { ComparedReport, Comparison, ServerChange } from '../../src/core/result/types.ts';
import { codeIn } from '../address.ts';
import type { Source } from '../worker/messages.ts';
import { command, copyButton } from './copy.ts';
import { fold, h, list, prose, section, table, type Child } from './dom.ts';
import { count, duration, moment, ms, plural } from './format.ts';
import { headline } from './headline.ts';
import type { Severity } from './icons.ts';

export interface Sides {
    before: Source[];
    after: Source[];
}

const mark = (text: string): string => `\`${text}\``;
const CHANGES_SHOWN = 20;

/** The answer in a few words. Methods count too: a plugin can be open as a whole while one of its methods is fixed. */
function outcome({ server, problems }: Comparison): { severity: Severity; word: string } {
    const statuses = [server!.status, ...problems.flatMap(({ status, methods }) => [status, ...methods.map((method) => method.status)])] as Array<ServerChange['status'] | 'fixed' | 'new'>;
    const better = statuses.some((status) => status === 'better' || status === 'fixed');
    const worse = statuses.some((status) => status === 'worse' || status === 'new');
    return better && worse ? { severity: 'warning', word: 'Better and worse' }
        : better ? { severity: 'good', word: 'It got better' }
            : worse ? { severity: 'bad', word: 'It got worse' }
                : { severity: 'unknown', word: 'No change is proven' };
}

function reportsTable({ before, after }: Comparison): Child {
    const row = (side: string) => (report: ComparedReport, i: number): Child[] => [
        `${side} ${i + 1}`, report.startedAt !== null ? moment(report.startedAt) : '-', report.durationMs !== null ? duration(report.durationMs) : '-', report.players !== null ? count(report.players) : '-',
        report.tps !== null ? report.tps.toFixed(1) : '-', report.medianMs !== null ? ms(report.medianMs) : '-', report.p95Ms !== null ? ms(report.p95Ms) : '-',
    ];
    return table('The reports', ['Report', 'Recorded', 'Length', 'Players', 'TPS', 'Normal tick', '95% under'], [...before.map(row('Before')), ...after.map(row('After'))], [1, 2]);
}

/** The page of a comparison. `link` is null when a file is part of it. */
export function comparisonView(comparison: Comparison, link: string | null): HTMLElement {
    const { refused, server, changes, limits, next, before, after } = comparison;
    const share = [
        h('div', { class: 'actions' }, link !== null && copyButton('Copy link to share', () => link)),
        h('p', { class: 'quiet' }, link !== null
            ? 'Whoever opens the link sees this comparison, and can open each report with its world names and coordinates.'
            : 'There is a file in this comparison, so it has no link to share. The files never left your computer.'),
    ];
    if (refused.length || !server) {
        return h('article', {}, h('div', { class: 'verdict' }, headline('unknown', 'These reports cannot be compared', 'Comparing them would only mislead:'), list(refused)));
    }
    const { severity, word } = outcome(comparison);
    const told = changes.slice(0, CHANGES_SHOWN).map((change) => changeText(change, mark));
    return h('article', {},
        h('div', { class: 'about' }, h('p', {}, `${plural(before.length, 'report')} from before against ${after.length} from after`), share),
        h('div', { class: 'verdict' }, headline(severity, word, server.text)),
        answerParts(comparison, mark).map(({ heading, lines }) => section(heading === 'Result' ? 'In short' : heading,
            h('ul', { class: 'answers' }, lines.map(({ text, under }) => h('li', {}, prose(text), list(under)))))),
        section('Record next', next && [h('p', {}, prose(next.why)), next.command !== null && command(next.command)]),
        section('What was set up differently', told.length
            ? [h('p', { class: 'quiet' }, 'This stands beside what changed and proves no cause.'), list(told), changes.length > told.length && fold(`${changes.length - told.length} more`, () => list(changes.slice(CHANGES_SHOWN).map((change) => changeText(change, mark))))]
            : h('p', {}, 'Nothing that the reports show.')),
        section('The reports', reportsTable(comparison)),
        section('What this comparison cannot prove', list(limits)));
}

/** One side of the form: links in a field, and files beside it. */
function sideOf(title: string, codes: string[], files: File[]): { view: HTMLElement; read: () => Source[] } {
    const id = `side-${title.toLowerCase()}`;
    const field = h('textarea', { id, rows: 4, spellcheck: 'false', autocomplete: 'off', placeholder: 'https://spark.lucko.me/…' });
    field.value = codes.join('\n');
    const names = h('ul', { class: 'files' });
    const show = (): void => names.replaceChildren(...files.map((file) => h('li', {}, file.name, h('button', {
        type: 'button', class: 'plain', 'aria-label': `Remove ${file.name}`,
        click: () => {
            files.splice(files.indexOf(file), 1);
            show();
        },
    }, 'Remove'))));
    const picker = h('input', { type: 'file', multiple: true, class: 'hidden', tabindex: -1, 'aria-hidden': 'true' });
    picker.addEventListener('change', () => {
        files.push(...picker.files ?? []);
        picker.value = '';
        show();
    });
    show();
    return {
        view: h('div', { class: 'side' }, h('label', { for: id }, title), h('p', { class: 'quiet' }, 'One spark link or code on each line'), field, names, picker,
            h('button', { type: 'button', click: () => picker.click() }, 'Add files')),
        read: () => [...field.value.split(/[\s,]+/).filter(Boolean).map((text) => ({ code: codeIn(text) })), ...files.map((file) => ({ file }))],
    };
}

/** The form. `start` gets both sides once they are complete. */
export function compareForm({ before, after }: Sides, start: (sides: Sides) => void): HTMLElement {
    const codes = (sources: Source[]): string[] => sources.flatMap((source) => ('code' in source ? [source.code] : []));
    const files = (sources: Source[]): File[] => sources.flatMap((source) => ('file' in source ? [source.file] : []));
    const sides = [sideOf('Before', codes(before), files(before)), sideOf('After', codes(after), files(after))] as const;
    const problem = h('p', { class: 'form-error', role: 'alert' });
    const form = h('form', { class: 'compare', novalidate: true },
        h('div', { class: 'sides' }, sides.map(({ view }) => view)), problem,
        h('button', { class: 'main' }, 'Compare'));
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        problem.textContent = '';
        try {
            const [from, to] = [sides[0].read(), sides[1].read()];
            if (!from.length || !to.length) {
                problem.textContent = `Add at least one report ${from.length ? 'from after' : 'from before'} the change.`;
            } else if (from.length > MAX_REPORTS || to.length > MAX_REPORTS) {
                problem.textContent = `At most ${MAX_REPORTS} reports fit on each side.`;
            } else {
                start({ before: from, after: to });
            }
        } catch {
            problem.textContent = 'One of the lines is not a spark link or code. They look like https://spark.lucko.me/YOUR_CODE.';
        }
    });
    return form;
}
