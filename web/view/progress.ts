/**
 * What the worker is doing. It shows steps and sizes, and no percentage, since
 * nobody knows beforehand how long a report takes.
 *
 * @author Braydon (Rainnny)
 */
import type { Position, Stage } from '../worker/messages.ts';
import { h } from './dom.ts';
import { bytes as size } from './format.ts';

const STAGES: Stage[] = ['load', 'unpack', 'read', 'judge'];

export interface Progress {
    view: HTMLElement;
    /** `packed` says that the browser unpacks while it downloads, so that only the unpacked size is known. */
    update(stage: Stage, bytes: number, position: Position | null, packed: boolean): void;
}

/** The view while a report is worked on. `stop` drops it. */
export function progressView(fromFile: boolean, stop: () => void): Progress {
    const names: Record<Stage, string> = { load: fromFile ? 'Opening the file' : 'Downloading the report', unpack: 'Unpacking it', read: 'Reading it', judge: 'Finding out what costs time' };
    const title = h('h1', { tabindex: -1 }, 'Working on it');
    const steps = new Map(STAGES.map((stage) => [stage, { item: h('li'), note: h('small') }]));
    for (const [stage, { item, note }] of steps) {
        item.append(names[stage], ' ', note);
    }
    return {
        view: h('article', { class: 'progress' }, title, h('ol', {}, [...steps.values()].map(({ item }) => item)),
            h('p', { class: 'quiet' }, 'Large reports take a few seconds.'),
            h('button', { type: 'button', click: stop }, 'Cancel')),
        update: (stage, bytes, position, packed) => {
            title.textContent = position ? `Working on report ${position.number} of ${position.of} from ${position.side}` : 'Working on it';
            for (const [name, { item, note }] of steps) {
                const at = STAGES.indexOf(name) - STAGES.indexOf(stage);
                item.className = at < 0 ? 'done' : at === 0 ? 'now' : '';
                if (at === 0) {
                    item.setAttribute('aria-current', 'step');
                    note.textContent = bytes ? `${size(bytes)}${packed && stage === 'load' ? ' after unpacking' : ''}` : '';
                } else {
                    item.removeAttribute('aria-current');
                    if (at > 0) {
                        note.textContent = '';
                    }
                }
            }
        },
    };
}
