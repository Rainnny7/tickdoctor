/**
 * What the parts of a report's page share, and how one of them leads to another.
 *
 * @author Braydon (Rainnny)
 */
import type { StartEntry } from '../../../src/core/result/types.ts';
import type { Questions } from '../../worker/job.ts';
import { h, type Child } from '../dom.ts';

/** What a part needs to know about the report around it. */
export interface Context {
    measure: 'time' | 'lock-wait' | 'allocation';
    /** What the report is from, as a word before "work". */
    host: 'proxy' | 'game' | 'server';
    /** What an agent has to know before trusting a task. Null for a report that was judged here. */
    notice: string | null;
    /** The server keeps up, so nothing has to be done. */
    healthy: boolean;
    questions: Questions;
    /** Opens the row of a problem and goes there, by its id. Filled while the rows are made. */
    rows: Map<string, { title: string; reveal: () => void }>;
}

/** A name that leads to the row of its problem, or only the name where the page has no such row. */
export function rowLink(id: string, { rows }: Context, label?: string): Child {
    const row = rows.get(id);
    return row ? h('button', { type: 'button', class: 'link', click: row.reveal }, label ?? row.title) : label ?? id.replace(/^[^/]*\//, '');
}

/** How the server comes to run something, in a word or two. */
export const START_KINDS: Record<StartEntry['kind'], string> = {
    'task': 'timer or task', 'event': 'event', 'command': 'command', 'mob-goal': 'mob behaviour', 'packet': 'packet', 'other': 'other',
};

/** A sentence starts with a capital letter and ends with a full stop. */
export const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`;
