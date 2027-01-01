/**
 * One problem of the ranked list: a line with its cost, and everything about it
 * when it is opened.
 *
 * @author Braydon (Rainnny)
 */
import { ONE_MOMENT, placeText } from '../../src/core/findings/places/index.ts';
import { costText, ownCostText } from '../../src/core/findings/wording.ts';
import type { Advice, CallPaths, Part, PathNode, Problem, ProblemGroup, SettingAdvice } from '../../src/core/result/types.ts';
import { command, copyButton } from './copy.ts';
import { fold, h, list, prose, type Child } from './dom.ts';
import { ms, percent } from './format.ts';

/** What a view needs to know about the report around it. */
export interface Context {
    measure: 'time' | 'lock-wait' | 'allocation';
    /** What the report is from, as a word before "work". */
    host: 'proxy' | 'game' | 'server';
    /** What an agent has to know before trusting a task. Null for a report that was judged here. */
    notice: string | null;
    pathsOf(problem: string): Promise<CallPaths | null>;
}

const part = (title: string, ...children: Child[]): HTMLElement | null =>
    (children.flat(Infinity as 1).some(Boolean) ? h('div', { class: 'part' }, h('h4', {}, title), children) : null);

const shares = (parts: Part[]): HTMLElement | null => (parts.length
    ? h('ul', { class: 'shares' }, parts.map(({ name, percentOfProblem }) => h('li', {}, h('span', { class: 'number' }, percent(percentOfProblem)), h('code', {}, name)))) : null);

/** The value of a setting, as it stands in its file. */
const value = (given: SettingAdvice['now']): string => (given === null ? 'not set' : String(given));

/** One setting to change: where it is, from what to what, and what players notice. */
export function settingChange(setting: SettingAdvice): HTMLElement {
    const { name, file, key, world, now, suggested, reason, effect, undo, status } = setting;
    return h('div', { class: 'setting' },
        h('p', { class: 'setting-name' }, name, world !== null && [' for ', h('code', {}, world)]),
        h('dl', {},
            h('dt', {}, 'File'), h('dd', {}, h('code', {}, file ?? 'unknown')),
            h('dt', {}, 'Setting'), h('dd', {}, h('code', {}, key ?? 'unknown')),
            suggested !== null
                ? [h('dt', {}, 'Change'), h('dd', {}, h('code', {}, value(now)), h('span', { 'aria-hidden': 'true' }, ' → '), h('span', { class: 'hidden' }, ' to '), h('code', { class: 'to' }, String(suggested)), status === 'try' && ' as one step to measure')]
                : [h('dt', {}, 'Now'), h('dd', {}, h('code', {}, value(now)))],
            h('dt', {}, 'Why'), h('dd', {}, prose(reason)),
            h('dt', {}, 'Players notice'), h('dd', {}, effect),
            h('dt', {}, 'To undo'), h('dd', {}, undo)));
}

const adviceItem = ({ text, addedFrom }: Advice): Child => [prose(text), addedFrom !== null && h('small', {}, ` From your ${addedFrom}, not checked by TickDoctor.`)];

/** A sentence starts with a capital letter and ends with a full stop. */
export const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`;

/** Settings that were looked at and need no change now, or could not be looked at. */
function otherSettings({ settings, forkSettings }: Problem): Child {
    const texts = settings.filter(({ status }) => status !== 'change' && status !== 'try').map(({ name, key, file, world, now, reason, status }) => (status === 'could-not-check'
        ? [`${name}: could not be checked. `, prose(sentence(reason))]
        : [`${name}: `, h('code', {}, key ?? 'unknown'), ' is ', h('code', {}, value(now)), ` in ${file}`, world !== null && [' for ', h('code', {}, world)], '. ', prose(sentence(reason))]));
    const fits = forkSettings.map(({ file, key, now }) =>
        [h('code', {}, key), ' in ', h('code', {}, file), now !== null && [' (now ', h('code', {}, String(now)), ')'], ' may belong to it. Only the name says so.']);
    return texts.length + fits.length ? fold('Settings that were looked at', () => h('ul', {}, [...texts, ...fits].map((text) => h('li', {}, text)))) : null;
}

function changes(problem: Problem): Child {
    const toChange = problem.settings.filter(({ status }) => status === 'change' || status === 'try');
    const safe = problem.advice.filter(({ gameplay }) => gameplay === null);
    // the advice on a setting only repeats what its own box shows
    const felt = problem.advice.filter(({ gameplay, text }) => gameplay !== null && !toChange.some(({ key }) => key !== null && text.includes(key)));
    return [
        part('What to do', safe.length > 0 && h('ol', { class: 'steps' }, safe.map((advice) => h('li', {}, adviceItem(advice))))),
        part('Changes your players would notice', (felt.length > 0 || toChange.length > 0) && [
            h('p', { class: 'quiet' }, safe.length ? 'Only if the steps above are not enough. Change one at a time.' : 'Change one at a time.'),
            toChange.map(settingChange),
            felt.map((advice) => h('div', { class: 'setting' }, h('p', {}, adviceItem(advice)),
                h('dl', {}, h('dt', {}, 'Players notice'), h('dd', {}, sentence(advice.gameplay!.effect)), h('dt', {}, 'To undo'), h('dd', {}, sentence(advice.gameplay!.undo))))),
        ]),
        otherSettings(problem),
    ];
}

/** A tree of calls. A step with one way on stays at the same depth, so that long paths fit a narrow screen. */
function tree(nodes: PathNode[]): HTMLElement {
    return h('ul', { class: 'tree' }, nodes.map((node) => {
        const steps: PathNode[] = [node];
        while (steps.at(-1)!.calls.length === 1) {
            steps.push(steps.at(-1)!.calls[0]!);
        }
        const last = steps.at(-1)!;
        return h('li', {}, steps.map(({ method, percent: share, ownPercent, skipped }) => h('div', { class: 'step' },
            h('span', { class: 'number' }, percent(share)), h('code', {}, method),
            (ownPercent >= 1 || skipped > 0) && h('small', {}, [ownPercent >= 1 && `itself ${percent(ownPercent)}`, skipped > 0 && `${skipped} between left out`].filter(Boolean).join(', ')))),
        last.calls.length > 0 && tree(last.calls));
    }));
}

function paths({ above, below, cut, insideLock }: CallPaths, onlyWaiting: boolean): Child {
    return [
        h('h5', {}, 'Who calls it'),
        h('p', { class: 'quiet' }, 'Each line was called by the one below it.'),
        above.length ? tree(above) : h('p', {}, 'Nobody that was recorded: it starts the thread.'),
        h('h5', {}, 'What it does'),
        h('p', { class: 'quiet' }, 'Each line called the ones below it.'),
        tree(below),
        h('p', { class: 'quiet' }, `In % of this problem. Branches under ${cut.underPercent}% and library methods are left out: ${percent(cut.abovePercent)} of the paths go on into callers, and ${percent(cut.belowPercent)} into calls, that are not shown.`),
        insideLock && [
            h('h5', {}, 'Who may hold the lock'),
            h('p', { class: 'quiet' }, 'What threads did inside ', h('code', {}, insideLock.lockedClass), ' other than queue for it. spark does not record the holder, so these are candidates.'),
            insideLock.methods.length
                ? h('ul', { class: 'shares' }, insideLock.methods.map(({ method, percent: share, callers, threads }) => h('li', {}, h('span', { class: 'number' }, percent(share)),
                    h('div', {}, h('code', {}, method), callers.length > 0 && h('small', {}, ` called by ${callers.join(' < ')}`), h('small', {}, ` on ${threads.join(', ')}`)))))
                : h('p', {}, 'Nothing was recorded there. If the report left threads out, record with --thread * to see all of them.'),
        ],
        !insideLock && onlyWaiting && h('p', {}, 'This report recorded only waiting, so it cannot show who holds the lock. Record a normal profile with --thread * for that.'),
    ];
}

function developerPart({ id, developer, source }: Problem, { measure, pathsOf }: Context): Child {
    return fold('For developers: code and call paths', () => {
        const place = h('div', { class: 'paths' }, h('p', { class: 'quiet' }, 'Looking up the call paths…'));
        const say = (...content: Child[]): void => place.replaceChildren(h('div', {}, ...content));
        pathsOf(id).then(
            (found) => say(found ? paths(found, measure === 'lock-wait') : h('p', { class: 'quiet' }, 'There are no call paths to show. A saved result does not hold any: open the spark report itself for them.')),
            () => say(h('p', { class: 'quiet' }, 'The call paths could not be looked up, maybe because the browser ran out of memory. Open the report again to try once more.')),
        );
        return [
            developer && [
                developer.start && h('p', {}, 'Start reading at ', h('code', {}, developer.start.method), `, which has ${percent(developer.start.percentOfProblem)} of this cost`, developer.start.file !== null && [', in ', h('code', {}, `${developer.start.file}${developer.start.line !== null ? `:${developer.start.line}` : ''}`), developer.start.note !== null && ` (${developer.start.note})`], '.'),
                developer.why !== null && h('p', {}, prose(developer.why)),
                part('What to change', developer.change.length > 0 && h('ol', { class: 'steps' }, developer.change.map((text) => h('li', {}, prose(text))))),
                part('What must keep working', list(developer.keep)),
                developer.addedFrom !== null && h('p', { class: 'quiet' }, `From your ${developer.addedFrom}, not checked by TickDoctor.`),
            ],
            source.length > 0 && part('In your source', h('ul', {}, source.map(({ method, file, line, note }) => h('li', {}, h('code', {}, method), ' at ', h('code', {}, `${file}:${line}`), note !== null && ` (${note})`)))),
            place,
        ];
    });
}

function checkPart({ check, confirm }: Problem): Child {
    const { conditions, expected, notJudged, slowTicks } = check;
    return part('How to check that it worked',
        command(check.command),
        list(conditions),
        h('p', {}, prose(confirm)),
        slowTicks && h('p', {}, `Ticks over ${slowTicks.overMs} ms came ${slowTicks.per10Minutes.toFixed(1)} times per 10 minutes${slowTicks.clearlyBelow !== null ? `. Fewer than ${slowTicks.clearlyBelow.toFixed(1)} is more than chance` : ''}.`),
        notJudged !== null && h('p', {}, prose(notJudged)),
        expected && h('p', {}, 'If ', prose(expected.when), expected.percent < 0.1 ? ', this row all but disappears.' : `, about ${percent(expected.percent)}${expected.msPerTick !== null ? ` or ${ms(expected.msPerTick)} per tick` : ''} is left.`, ' This is an estimate, not a promise.'));
}

function evidencePart(problem: Problem): Child {
    const { sites, callers, inside, betweenTicksPercent, minutes, samples } = problem.evidence;
    const facts = [
        betweenTicksPercent !== null && betweenTicksPercent >= 50 && `${percent(betweenTicksPercent)} of it ran between ticks, in tasks the server does while it waits for the next one.`,
        minutes && minutes.of > 1 && `Present in ${minutes.present} of ${minutes.of} minutes, at ${percent(minutes.lowestPercent)} to ${percent(minutes.highestPercent)}.`,
        samples !== null && `Seen in ${Math.round(samples).toLocaleString('en-US')} samples.`,
    ].filter((fact) => typeof fact === 'string');
    return part('Evidence',
        sites.length > 0 && [h('h5', {}, 'Where it happens'), shares(sites)],
        callers.length > 0 && [h('h5', {}, problem.kind === 'plugin' ? 'What led to it' : 'Who calls it'), shares(callers)],
        inside.length > 0 && [h('h5', {}, 'What it spends the cost on'), shares(inside)],
        list(facts));
}

const CERTAINTY = { high: 'Sure', medium: 'Fairly sure', low: 'Not sure' };

/** A problem of the list. `rank` starts at 1. */
export function problemView(problem: Problem, rank: number, group: ProblemGroup, context: Context, open: boolean): HTMLElement {
    const { cost, ownCost, owner, title, advice, explanation, places, confidence, limit, brief } = problem;
    const own = ownCostText(cost, ownCost, context.host, group.slowTicksOverMs);
    const figures = costText(cost, group.slowTicksOverMs, context.measure);
    const bar = h('span', { class: 'bar', 'aria-hidden': 'true' }, h('span', { class: 'fill' }), own !== null && h('span', { class: 'own' }));
    // set as properties, since the policy of the page allows no style attributes
    bar.style.setProperty('--share', `${Math.min(100, cost.percent)}%`);
    if (own !== null) {
        bar.style.setProperty('--own', `${Math.min(100, ownCost!.percent)}%`);
    }
    return h('details', { class: 'problem', open },
        h('summary', {},
            h('span', { class: 'rank' }, String(rank)),
            h('span', { class: 'title' }, h('h3', {}, title), owner.type === 'yours' && h('small', {}, 'your code')),
            h('span', { class: 'share' }, percent(cost.percent)),
            h('span', { class: 'cost' }, figures),
            bar,
            advice[0] && h('span', { class: 'first' }, prose(advice[0].text.split('\n')[0]!.replace(/^1\.\s*/, '')))),
        h('div', { class: 'inside' },
            h('div', { class: 'lead' },
                h('p', {}, prose(explanation)),
                own !== null && h('p', {}, sentence(own)),
                copyButton('Copy for an AI agent', () => (context.notice !== null ? `${context.notice}\n\n${brief}` : brief))),
            changes(problem),
            places && part('Where to look', h('p', {}, prose(places.text)), list(places.places.map((place) => placeText(place, place.typeCount))), places.status === 'found' && h('p', { class: 'quiet' }, ONE_MOMENT)),
            evidencePart(problem),
            part('How sure is this', h('p', {}, h('strong', {}, `${CERTAINTY[confidence.level]}: `), prose(confidence.reason), /[.!?]$/.test(confidence.reason) ? '' : '.'), limit !== null && h('p', {}, prose(limit))),
            checkPart(problem),
            developerPart(problem, context)));
}
