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

/** Sets the theme, also for the bar that some browsers draw around the page. */
function apply(theme: 'light' | 'dark'): void {
    root.dataset['theme'] = theme;
    document.querySelector('meta[name="theme-color"]')!.setAttribute('content', theme === 'light' ? '#ffffff' : '#121417');
}

apply(stored() === 'light' ? 'light' : 'dark');

document.addEventListener('DOMContentLoaded', () => {
    const button = document.querySelector<HTMLButtonElement>('#theme')!;
    const label = (): void => {
        button.replaceChildren(root.dataset['theme'] === 'light' ? 'Dark' : 'Light', Object.assign(document.createElement('span'), { textContent: ' theme' }));
    };
    label();
    button.addEventListener('click', () => {
        const next = root.dataset['theme'] === 'light' ? 'dark' : 'light';
        apply(next);
        label();
        try {
            localStorage.setItem(KEY, next);
        } catch {
            // it holds until the page is closed
        }
    });
});

export {};
