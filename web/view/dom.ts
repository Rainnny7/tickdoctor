/**
 * Making elements. Text always becomes a text node, so nothing in a report can turn
 * into markup.
 *
 * @author Braydon (Rainnny)
 */
export type Child = Node | string | null | undefined | false | Child[];
type Attributes = Record<string, string | number | boolean | null | ((event: Event) => void)>;

const SVG = 'http://www.w3.org/2000/svg';

function fill(element: Element, attributes: Attributes, children: Child[]): void {
    for (const [name, value] of Object.entries(attributes)) {
        if (typeof value === 'function') {
            element.addEventListener(name, value);
        } else if (value !== null && value !== false) {
            element.setAttribute(name, value === true ? '' : String(value));
        }
    }
    for (const child of children.flat(Infinity as 1) as Child[]) {
        if (child !== null && child !== undefined && child !== false) {
            element.append(child as Node | string);
        }
    }
}

/** Makes an element. An attribute that is a function listens to the event of that name. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attributes: Attributes = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
    const element = document.createElement(tag);
    fill(element, attributes, children);
    return element;
}

/** Makes a part of a drawing. */
export function s<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Attributes = {}, ...children: Child[]): SVGElementTagNameMap[K] {
    const element = document.createElementNS(SVG, tag);
    fill(element, attributes, children);
    return element;
}

/** Text of TickDoctor, in which backticks mark what came from the report. */
export const prose = (text: string): Child[] => text.split('`').map((part, i) => (i % 2 ? h('code', {}, part) : part));

/** A list with one entry for each text. Null without any. */
export const list = (texts: readonly string[], className = ''): HTMLElement | null =>
    (texts.length ? h('ul', { class: className || null }, texts.map((text) => h('li', {}, prose(text)))) : null);

/** A titled part of the page. Null when it would be empty. */
export function section(title: string, ...children: Child[]): HTMLElement | null {
    return children.flat(Infinity as 1).some(Boolean) ? h('section', {}, h('h2', {}, title), children) : null;
}

/** A titled part of a section. Null when it would be empty. */
export const topic = (title: string, ...children: Child[]): HTMLElement | null =>
    (children.flat(Infinity as 1).some(Boolean) ? h('div', { class: 'topic' }, h('h3', {}, title), children) : null);

/** A titled part of something that has a title itself. Null when it would be empty. */
export const part = (title: string, ...children: Child[]): HTMLElement | null =>
    (children.flat(Infinity as 1).some(Boolean) ? h('div', { class: 'part' }, h('h5', {}, title), children) : null);

/** A part that is closed at first. Its content is made when it is opened. */
export function fold(title: Child, make: () => Child, className = 'fold'): HTMLDetailsElement {
    const details = h('details', { class: className }, h('summary', {}, title));
    details.addEventListener('toggle', () => details.append(h('div', { class: 'inside' }, make())), { once: true });
    return details;
}

/** A table that scrolls by itself where the screen is narrow. The columns from the second on hold numbers, unless `text` names them. */
export function table(caption: string, head: string[], rows: Child[][], text: number[] = []): HTMLElement {
    const kind = (i: number): string | null => (i > 0 && !text.includes(i) ? 'number' : null);
    return h('div', { class: 'scroll', tabindex: 0, role: 'group', 'aria-label': caption },
        h('table', {}, h('caption', { class: 'hidden' }, caption),
            h('thead', {}, h('tr', {}, head.map((name, i) => h('th', { scope: 'col', class: kind(i) }, name)))),
            h('tbody', {}, rows.map((row) => h('tr', {}, row.map((cell, i) => h('td', { class: kind(i) }, cell)))))));
}
