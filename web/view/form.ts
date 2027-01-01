/**
 * The field for a link and the button for a file. It stands on the first page, and
 * behind "Open another" on a report.
 *
 * @author Braydon (Rainnny)
 */
import { codeIn } from '../address.ts';
import { h, type Child } from './dom.ts';

/** What the form leads to. */
export interface FormEvents {
    onCode(code: string): void;
    onFile(file: File): void;
}

/** The form for one report. `code` is filled in at first, and `more` stands beside the buttons. */
export function reportForm(code: string, { onCode, onFile }: FormEvents, more: Child = null): HTMLElement {
    const field = h('input', { id: 'report', type: 'text', inputmode: 'url', spellcheck: 'false', autocomplete: 'off', autocapitalize: 'off', placeholder: 'https://spark.lucko.me/…' });
    field.value = code;
    const problem = h('p', { class: 'form-error', role: 'alert', id: 'report-error' });
    const picker = h('input', { type: 'file', class: 'hidden', tabindex: -1, 'aria-hidden': 'true' });
    picker.addEventListener('change', () => {
        const file = picker.files?.[0];
        picker.value = '';
        if (file) {
            onFile(file);
        }
    });
    const form = h('form', { class: 'open', novalidate: true },
        h('label', { for: 'report' }, 'Paste a spark link or code'),
        h('div', { class: 'row' }, field, h('button', { class: 'main' }, 'Check it')),
        picker, problem,
        h('div', { class: 'row others' }, h('button', { type: 'button', click: () => picker.click() }, 'Open a file'), more),
        h('p', { class: 'quiet' }, 'You can also drop a .sparkprofile, .sparkhealth or .sparkheap file, or a saved JSON result, anywhere on this page.'));
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        problem.textContent = '';
        field.removeAttribute('aria-invalid');
        try {
            onCode(codeIn(field.value));
        } catch {
            problem.textContent = field.value.trim() ? 'This is not a spark link or code. They look like https://spark.lucko.me/YOUR_CODE.' : 'Paste a link first. It looks like https://spark.lucko.me/YOUR_CODE.';
            field.setAttribute('aria-invalid', 'true');
            field.setAttribute('aria-describedby', 'report-error');
            field.focus();
        }
    });
    return form;
}
