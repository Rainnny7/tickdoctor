/**
 * The first thing people read of any result.
 *
 * @author Braydon (Rainnny)
 */
import { h, prose, type Child } from './dom.ts';
import { severityIcon, type Severity } from './icons.ts';

/** The mark and the large word of a result, with the sentences that explain it. The word gets the focus when it appears. */
export const headline = (severity: Severity, word: string, text: string, ...more: Child[]): HTMLElement =>
    h('div', { class: 'headline' }, severityIcon(severity), h('div', {}, h('h1', { tabindex: -1 }, word), more, h('p', {}, prose(text))));
