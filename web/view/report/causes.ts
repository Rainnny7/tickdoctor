/**
 * The costs of a group of threads, those with one cause apart from those that only
 * add up, in the order and with the numbers of the command line.
 *
 * @author Braydon (Rainnny)
 */
import { listed } from '../../../src/core/findings/wording.ts';
import { SUMS_RANK_LOWER, sumsRankLower, unitText } from '../../../src/core/findings/wording.ts';
import type { MachineCause, Problem, ProblemGroup } from '../../../src/core/result/types.ts';
import { h, prose, type Child } from '../dom.ts';
import { percent } from '../format.ts';
import type { Context } from './context.ts';
import { problemView } from './problem.ts';

/** Causes outside the code, such as Java's memory or the processor. */
export const machineView = (machine: MachineCause[]): Child => machine.length > 0
    && h('ul', { class: 'causes' }, machine.map(({ title, detail, advice }) => h('li', {}, h('strong', {}, prose(title)), h('p', {}, prose(detail), ' ', prose(advice)))));

/** The costs of one group of threads. `numbered` is for the main group, whose numbers other texts use. */
export function groupView(group: ProblemGroup, context: Context, numbered = false): Child {
    const { id, threadCount, problems, unexplained, notes, averageBusyThreads } = group;
    const largest = unexplained.largest.filter(({ percent: share }) => share >= 0.5);
    const ordered = listed(problems);
    const rows = (title: string, some: Problem[], note: string | null): Child => some.length > 0 && h('div', { class: 'problems' },
        h('h3', {}, title), note !== null && h('p', { class: 'quiet' }, note), some.map((problem) => problemView(problem, group, context, numbered ? ordered.indexOf(problem) + 1 : null)));
    return [
        h('p', { class: 'quiet' }, `In % ${unitText(id, threadCount, context.measure, context.host === 'proxy')}`,
            averageBusyThreads !== null && id !== 'tick' && `, ${averageBusyThreads < 0.05 ? 'less than 0.1' : averageBusyThreads.toFixed(1)} busy on average`, '.'),
        rows('Single causes', ordered.filter(({ spread }) => !spread), null),
        rows('Many small costs added up', ordered.filter(({ spread }) => spread), sumsRankLower(problems) ? SUMS_RANK_LOWER : 'No single change removes one of these.'),
        unexplained.percent >= 0.1 && h('p', { class: 'quiet' }, `${percent(unexplained.percent)} is not listed: many small costs`, largest.length > 0 && [', the largest ', largest.map(({ name, percent: share }, i) => [i > 0 && ', ', h('code', {}, name), ` ${percent(share)}`])], '.'),
        notes.map((note) => h('p', { class: 'quiet' }, prose(note))),
    ];
}
