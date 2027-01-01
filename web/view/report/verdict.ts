/**
 * The verdict: one word, one sentence, and what to do now.
 *
 * @author Braydon (Rainnny)
 */
import type { Capture, Findings, Verdict } from '../../../src/core/result/types.ts';
import { command } from '../copy.ts';
import { h, list, prose, type Child } from '../dom.ts';
import { headline } from '../headline.ts';
import type { Severity } from '../icons.ts';
import { rowLink, sentence, type Context } from './context.ts';

/** The verdict in a few words, and the rest of its headline. Where the headline starts with a name for it, such as "Overloaded earlier", that is the word. */
function levelOf({ level, pattern, headline: text }: Verdict): { severity: Severity; word: string; rest: string } {
    const [start, name] = /^([^:.`]{1,40}): /.exec(text) ?? ['', null];
    const rest = `${text.charAt(start.length).toUpperCase()}${text.slice(start.length + 1)}`;
    switch (level) {
        case 'healthy': return { severity: 'good', word: 'Healthy', rest: text };
        case 'spikes': return name !== null ? { severity: 'warning', word: name, rest } : { severity: 'warning', word: pattern?.kind === 'once' ? 'One freeze' : 'A long tick', rest: text };
        case 'problem': return { severity: 'warning', word: 'Problem', rest: text };
        case 'overloaded': return { severity: 'bad', word: name ?? 'Overloaded', rest };
        case 'unknown': return { severity: 'unknown', word: 'Cannot tell yet', rest: text };
    }
}

/** Reasons that only say what the figures beside them show. */
const SHOWN_AS_FIGURES = [/ ticks per second/, /^a normal tick takes /];

/** A recording to make, with its command. */
export const captureView = (next: Capture | null): Child => next && h('div', { class: 'next' }, h('p', {}, prose(next.why)), command(next.command));

/** What the box "What now" says: the next step, or else the recording that the verdict asks for. */
export function whatNow({ nextStep, verdict }: Findings): { text: string; command: string | null } | null {
    return nextStep ?? (verdict.capture && { text: verdict.capture.why, command: verdict.capture.command });
}

/** The text of the next step, in which the name of a cause leads to its row. */
function nextText(text: string, context: Context): Child {
    for (const [id, { title }] of context.rows) {
        const [before, after] = text.split(`"${title}"`);
        if (after !== undefined) {
            return [prose(before!), '"', rowLink(id, context), '"', prose(after)];
        }
    }
    return prose(text);
}

/** The verdict of a report. */
export function verdictView(findings: Findings, context: Context): HTMLElement {
    const { verdict, suspect } = findings;
    const { severity, word, rest } = levelOf(verdict);
    const next = whatNow(findings);
    const reasons = verdict.reasons.filter((reason) => !SHOWN_AS_FIGURES.some((known) => known.test(reason)));
    return h('div', { class: 'verdict' },
        headline(severity, word, rest),
        next && h('div', { class: 'now' }, h('h2', {}, 'What now'), h('p', {}, nextText(next.text, context)), next.command !== null && command(next.command)),
        reasons.length === 1 ? h('p', { class: 'reasons' }, prose(sentence(reasons[0]!))) : list(reasons.map(sentence), 'reasons'),
        suspect && h('p', {}, prose(suspect.text), context.rows.has(suspect.problem) && [' ', rowLink(suspect.problem, context, 'Show it')]));
}
