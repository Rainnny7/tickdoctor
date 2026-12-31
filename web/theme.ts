/**
 * Dark or light. It runs before the page is drawn, so nothing flashes.
 *
 * The choice is the only thing the page stores.
 *
 * @author Braydon (Rainnny)
 */
const KEY = 'tickdoctor-theme';

// a browser can refuse to store anything, which must not break the page
const stored = (): string | null => {
    try {
        return localStorage.getItem(KEY);
    } catch {
        return null;
    }
};

const root = document.documentElement;
root.dataset['theme'] = stored() === 'light' ? 'light' : 'dark';

document.addEventListener('DOMContentLoaded', () => {
    const button = document.querySelector<HTMLButtonElement>('#theme')!;
    const label = (): void => {
        button.replaceChildren(root.dataset['theme'] === 'light' ? 'Dark' : 'Light', Object.assign(document.createElement('span'), { textContent: ' theme' }));
    };
    label();
    button.addEventListener('click', () => {
        const next = root.dataset['theme'] === 'light' ? 'dark' : 'light';
        root.dataset['theme'] = next;
        label();
        try {
            localStorage.setItem(KEY, next);
        } catch {
            // it holds until the page is closed
        }
    });
});

export {};
