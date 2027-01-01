/**
 * Looking up any plugin or method of a report, also those too small for the list.
 *
 * @author Braydon (Rainnny)
 */
import type { Lookup, LookupName } from '../../../src/core/result/types.ts';
import { announce } from '../copy.ts';
import { fold, h, prose, section, type Child } from '../dom.ts';
import { ms, percent, plural } from '../format.ts';
import { rowLink, type Context } from './context.ts';
import { pathsView } from './paths.ts';
import { startsView } from './problem.ts';

const SUGGESTIONS = 8;

/** The names that hold the text, plugins before methods, each from the most expensive down. */
function matching(names: LookupName[], text: string): LookupName[] {
    const wanted = text.trim().toLowerCase();
    const found = wanted ? names.filter(({ name }) => name.toLowerCase().includes(wanted)) : names.filter(({ kind }) => kind === 'plugin');
    return found.sort((a, b) => Number(b.kind === 'plugin') - Number(a.kind === 'plugin') || b.percent - a.percent);
}

/** What the report says about one plugin or method. */
function lookupView({ name, kind, version, groups, note }: Lookup, context: Context): Child {
    return [
        h('h3', { tabindex: -1 }, kind === 'plugin' ? name : h('code', {}, name), h('small', {}, ` ${kind}${version !== null ? ` ${version}` : ''}`)),
        groups.map(({ title, percent: share, msPerTick, samples, problem, starts, paths }) => h('div', { class: 'part' },
            h('p', {}, h('strong', {}, percent(share)), msPerTick !== null && `, ${ms(msPerTick)} per tick`, samples !== null && `, ${plural(Math.round(samples), 'sample')}`, h('small', {}, ` ${title}, with all that it calls`)),
            problem !== null && context.rows.has(problem) && h('p', {}, 'In the list above: ', rowLink(problem, context)),
            starts && starts.entries.length > 0 && [h('p', { class: 'sub' }, 'How the server comes to run it'), startsView(starts)],
            paths && fold('Call paths', () => h('div', { class: 'paths' }, pathsView(name, paths, context.measure === 'lock-wait'))))),
        groups.length === 0 && h('p', {}, 'It was not seen at work in this report.'),
        note !== null && h('p', { class: 'quiet' }, prose(note)),
    ];
}

/** The search field with its results. */
export function exploreView(context: Context): HTMLElement | null {
    const { questions } = context;
    const field = h('input', { id: 'explore', type: 'text', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', 'aria-describedby': 'explore-count' });
    const many = h('p', { class: 'quiet', id: 'explore-count' }, 'Small plugins are in it too.');
    const suggestions = h('ul', { class: 'suggestions' });
    const result = h('div', { class: 'lookup' });
    let names: Promise<LookupName[]> | null = null;
    let asked = 0;

    const look = async (name: string): Promise<void> => {
        const number = ++asked;
        suggestions.replaceChildren();
        field.value = name;
        result.replaceChildren(h('p', { class: 'quiet' }, 'Looking it up…'));
        const found = await questions.find(name).catch(() => undefined);
        if (number !== asked) {
            return;
        }
        result.replaceChildren(h('div', {}, found ? lookupView(found, context)
            : h('p', {}, found === null ? 'This report has nothing under that name.' : 'It could not be looked up, maybe because the browser ran out of memory. Open the report again to try once more.')));
        result.querySelector<HTMLElement>('h3')?.focus({ preventScroll: true });
        announce(found ? `Found ${name}` : 'Nothing found');
    };
    const suggest = async (): Promise<LookupName[]> => {
        if (!names) {
            names = questions.names();
            many.textContent = 'Reading the names…';
        }
        const known = await names.catch(() => null);
        if (!known) {
            names = null;
            many.textContent = 'The names could not be read. Open the report again to try once more.';
            return [];
        }
        const found = matching(known, field.value);
        many.textContent = !known.length ? 'This report has no names to look up.'
            : !found.length ? 'None of the larger plugins and methods has this in its name. Press Enter to search all of them.'
                : found.length > SUGGESTIONS ? `The largest ${SUGGESTIONS} of ${plural(found.length, 'name')}. Type more to narrow it down.` : `${plural(found.length, 'name')} found.`;
        suggestions.replaceChildren(...found.slice(0, SUGGESTIONS).map(({ name, kind, percent: share }) => h('li', {},
            h('button', { type: 'button', click: () => void look(name) }, h('span', { class: 'number' }, percent(share)), h('code', {}, name), h('small', {}, kind)))));
        return found;
    };
    field.addEventListener('focus', () => void (suggestions.childElementCount || result.childElementCount ? null : suggest()));
    field.addEventListener('input', () => void suggest());
    const form = h('form', { novalidate: true }, h('label', { for: 'explore' }, 'Name of a plugin or method'), field, many);
    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const [first] = await suggest();
        // the list ends at some size, and the lookup itself does not
        const name = first?.name ?? field.value.trim();
        if (name) {
            void look(name);
        }
    });
    return section('Look up any plugin or method', form, suggestions, result);
}
