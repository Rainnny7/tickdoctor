/**
 * Call paths as two trees: who called something, and what it did. Also as text, to
 * paste them elsewhere.
 *
 * @author Braydon (Rainnny)
 */
import type { CallPaths, PathNode } from '../../../src/core/result/types.ts';
import { copyButton } from '../copy.ts';
import { h, type Child } from '../dom.ts';
import { percent } from '../format.ts';

/** What stands beside a step: the time in the method itself, and what was left out before it. */
const noteOf = ({ ownPercent, skipped }: PathNode): string =>
    [ownPercent >= 1 && `itself ${percent(ownPercent)}`, skipped > 0 && `${skipped} between left out`].filter(Boolean).join(', ');

/** A step and those that follow it with only one way on. */
function chainOf(node: PathNode): PathNode[] {
    const steps = [node];
    while (steps.at(-1)!.calls.length === 1) {
        steps.push(steps.at(-1)!.calls[0]!);
    }
    return steps;
}

/** A tree of calls. A step with one way on stays at the same depth, so that long paths fit a narrow screen. */
function tree(nodes: PathNode[]): HTMLElement {
    return h('ul', { class: 'tree' }, nodes.map((node) => {
        const steps = chainOf(node);
        const last = steps.at(-1)!;
        return h('li', {}, steps.map((step) => {
            const note = noteOf(step);
            return h('div', { class: 'step' }, h('span', { class: 'number' }, percent(step.percent)), h('div', {}, h('code', {}, step.method), note !== '' && h('small', {}, ` ${note}`)));
        }), last.calls.length > 0 && tree(last.calls));
    }));
}

/** The lines of a tree, one step deeper wherever the way parts. */
function treeLines(nodes: PathNode[], depth = 0): string[] {
    return nodes.flatMap((node) => {
        const steps = chainOf(node);
        return [
            ...steps.map((step) => `${'  '.repeat(depth)}${percent(step.percent).padStart(6)}  ${step.method}${noteOf(step) ? `  (${noteOf(step)})` : ''}`),
            ...treeLines(steps.at(-1)!.calls, depth + 1),
        ];
    });
}

const CALLERS = 'Each line was called by the one below it.';
const CALLS = 'Each line called the ones below it.';

/** Call paths as plain text. */
export const pathsText = (name: string, { above, below }: CallPaths): string => [
    `Call paths of ${name}, in % of its cost`,
    '', `Who calls it. ${CALLERS}`, ...treeLines(above),
    '', `What it does. ${CALLS}`, ...treeLines(below),
].join('\n');

/** Both trees with a button to copy them. `name` says what they are about. */
export function pathsView(name: string, paths: CallPaths, onlyWaiting: boolean): Child {
    const { above, below, cut, insideLock } = paths;
    return [
        copyButton('Copy the call paths', () => pathsText(name, paths)),
        h('p', { class: 'sub' }, 'Who calls it'),
        h('p', { class: 'quiet' }, CALLERS),
        above.length ? tree(above) : h('p', {}, 'Nobody that was recorded: it starts the thread.'),
        h('p', { class: 'sub' }, 'What it does'),
        h('p', { class: 'quiet' }, CALLS),
        below.length ? tree(below) : h('p', {}, 'No calls of its own were recorded.'),
        h('p', { class: 'quiet' }, `In % of this cost. Branches under ${cut.underPercent}% and library methods are left out: ${percent(cut.abovePercent)} of the paths go on into callers, and ${percent(cut.belowPercent)} into calls, that are not shown.`),
        insideLock && [
            h('p', { class: 'sub' }, 'Who may hold the lock'),
            h('p', { class: 'quiet' }, 'What threads did inside ', h('code', {}, insideLock.lockedClass), ' other than queue for it. spark does not record the holder, so these are candidates.'),
            insideLock.methods.length
                ? h('ul', { class: 'shares' }, insideLock.methods.map(({ method, percent: share, callers, threads }) => h('li', {}, h('span', { class: 'number' }, percent(share)),
                    h('div', {}, h('code', {}, method), callers.length > 0 && h('small', {}, ` called by ${callers.join(' < ')}`), h('small', {}, ` on ${threads.join(', ')}`)))))
                : h('p', {}, 'Nothing was recorded there. If the report left threads out, record with --thread * to see all of them.'),
        ],
        !insideLock && onlyWaiting && h('p', {}, 'This report recorded only waiting, so it cannot show who holds the lock. Record a normal profile with --thread * for that.'),
    ];
}
