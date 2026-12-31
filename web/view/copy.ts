/**
 * Buttons that copy a text, say so, and still help where the browser refuses.
 *
 * @author Braydon (Rainnny)
 */
import { h } from './dom.ts';

const SHOWN_MS = 2500;

/** Says something to people who cannot see the page change. */
export function announce(text: string): void {
    document.querySelector('#status')!.textContent = text;
}

/** Shows a text to copy by hand. */
function showText(text: string): void {
    const area = h('textarea', { readonly: true, rows: 12, 'aria-label': 'Text to copy' });
    area.value = text;
    const dialog = h('dialog', { 'aria-labelledby': 'copy-title' },
        h('h2', { id: 'copy-title' }, 'Copy this text yourself'),
        h('p', {}, 'The browser did not allow the page to copy it. It is selected already: press Ctrl+C, or Cmd+C on a Mac.'),
        area,
        h('button', { type: 'button', click: () => dialog.close() }, 'Close'));
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    area.select();
}

/** A button that copies what `text` gives. */
export function copyButton(label: string, text: () => string, className = ''): HTMLButtonElement {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const button = h('button', { type: 'button', class: `copy ${className}` }, label);
    button.addEventListener('click', async (event) => {
        // some of them stand in a summary, which would close
        event.preventDefault();
        const copied = text();
        try {
            await navigator.clipboard.writeText(copied);
        } catch {
            showText(copied);
            return;
        }
        button.textContent = 'Copied';
        button.classList.add('done');
        announce('Copied');
        clearTimeout(timer);
        timer = setTimeout(() => {
            button.textContent = label;
            button.classList.remove('done');
        }, SHOWN_MS);
    });
    return button;
}

/** A command with a button to copy it. */
export const command = (text: string): HTMLElement => h('div', { class: 'command' }, h('code', {}, text), copyButton('Copy', () => text));
