/**
 * One cost of the list. Closed, it says what it is, what it costs, the best evidence
 * and one thing to do. Opened, it holds everything else about it.
 *
 * @author Braydon (Rainnny)
 */
import { ONE_MOMENT, placeText } from '../../../src/core/findings/places/index.ts';
import { costText, ownCostText } from '../../../src/core/findings/wording.ts';
import type { Advice, Part, Problem, ProblemGroup, SettingAdvice, StartEntry, WorkStarts } from '../../../src/core/result/types.ts';
import { command, copyButton } from '../copy.ts';
import { fold, h, list, part, prose, type Child } from '../dom.ts';
import { ms, percent } from '../format.ts';
import { sentence, START_KINDS, type Context } from './context.ts';
import { pathsView } from './paths.ts';

/** How many starts, methods or suspects a closed row shows. */
const SHOWN = 3;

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

/** One place where the server starts the code of a plugin. */
const startItem = ({ name, kind, percentOfProblem }: StartEntry): HTMLElement =>
    h('li', {}, h('span', { class: 'number' }, percent(percentOfProblem)), h('div', {}, h('code', {}, name), h('small', { class: 'kind' }, ` ${START_KINDS[kind]}`)));

/** All starts of a plugin, with the kinds they are of. */
export function startsView({ kinds, entries, more }: WorkStarts): Child {
    return [
        h('p', { class: 'quiet' }, 'In % of this cost. Each line includes all that it calls.'),
        kinds.length > 1 && h('p', {}, `By kind: ${kinds.map(({ kind, percentOfProblem }) => `${START_KINDS[kind]} ${percent(percentOfProblem)}`).join(', ')}.`),
        h('ul', { class: 'shares' }, entries.map(startItem)),
        more > 0 && h('p', { class: 'quiet' }, `${more} more ${more === 1 ? 'is' : 'are'} smaller.`),
    ];
}

/** What says most about where a cost comes from, for a row that is closed. */
function bestEvidence({ kind, starts, suspects, places, evidence }: Problem): Child {
    const named = (title: string, content: Child): Child => [h('p', { class: 'sub' }, title), content];
    if (starts?.entries.length) {
        return named('Starts here, in % of this cost with all that it calls', h('ul', { class: 'shares' }, starts.entries.slice(0, SHOWN).map(startItem)));
    }
    if (suspects?.found.length) {
        return named('Suspects, not proof', h('ul', { class: 'plain' }, suspects.found.slice(0, SHOWN).map(({ name, plugin }) => h('li', {}, h('strong', {}, plugin), ' in ', h('code', {}, name)))));
    }
    const [crowded] = places?.status === 'found' ? places.places : [];
    if (crowded) {
        return named('Most crowded place', h('p', {}, prose(placeText(crowded, crowded.typeCount)), '.'));
    }
    const [title, parts] = evidence.sites.length ? ['Where it happens', evidence.sites] as const
        : evidence.inside.length ? ['What it spends the cost on', evidence.inside] as const
            : [kind === 'plugin' ? 'What led to it' : 'Who calls it', evidence.callers] as const;
    return parts.length > 0 && named(title, shares(parts.slice(0, SHOWN)));
}

function developerPart({ developer, source }: Problem): Child {
    return (developer || source.length > 0) && fold('For developers', () => [
        developer && [
            developer.start && h('p', {}, 'Start reading at ', h('code', {}, developer.start.method), `, which has ${percent(developer.start.percentOfProblem)} of this cost`, developer.start.file !== null && [', in ', h('code', {}, `${developer.start.file}${developer.start.line !== null ? `:${developer.start.line}` : ''}`), developer.start.note !== null && ` (${developer.start.note})`], '.'),
            developer.why !== null && h('p', {}, prose(developer.why)),
            part('What to change', developer.change.length > 0 && h('ol', { class: 'steps' }, developer.change.map((text) => h('li', {}, prose(text))))),
            part('What must keep working', list(developer.keep)),
            developer.addedFrom !== null && h('p', { class: 'quiet' }, `From your ${developer.addedFrom}, not checked by TickDoctor.`),
        ],
        source.length > 0 && part('In your source', h('ul', {}, source.map(({ method, file, line, note }) => h('li', {}, h('code', {}, method), ' at ', h('code', {}, `${file}:${line}`), note !== null && ` (${note})`)))),
    ]);
}

function pathsPart({ id, title }: Problem, { measure, questions }: Context): Child {
    return fold('Call paths', () => {
        const place = h('div', { class: 'paths' }, h('p', { class: 'quiet' }, 'Looking up the call paths…'));
        const say = (...content: Child[]): void => place.replaceChildren(h('div', {}, ...content));
        questions.pathsOf(id).then(
            (found) => say(found ? pathsView(title, found, measure === 'lock-wait') : h('p', { class: 'quiet' }, 'There are no call paths to show. A saved result does not hold any: open the spark report itself for them.')),
            () => say(h('p', { class: 'quiet' }, 'The call paths could not be looked up, maybe because the browser ran out of memory. Open the report again to try once more.')),
        );
        return place;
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

const CERTAINTY = { high: 'Sure', medium: 'Fairly sure', low: 'Not sure' };

function evidencePart({ evidence, kind, confidence, limit }: Problem): Child {
    const { sites, callers, inside, betweenTicksPercent, minutes, samples } = evidence;
    const facts = [
        betweenTicksPercent !== null && betweenTicksPercent >= 50 && `${percent(betweenTicksPercent)} of it ran between ticks, in tasks the server does while it waits for the next one.`,
        minutes && minutes.of > 1 && `Present in ${minutes.present} of ${minutes.of} minutes, at ${percent(minutes.lowestPercent)} to ${percent(minutes.highestPercent)}.`,
        samples !== null && `Seen in ${Math.round(samples).toLocaleString('en-US')} samples.`,
    ].filter((fact) => typeof fact === 'string');
    return fold('More evidence, and how sure this is', () => [
        sites.length > 0 && [h('p', { class: 'sub' }, 'Where it happens'), shares(sites)],
        callers.length > 0 && [h('p', { class: 'sub' }, kind === 'plugin' ? 'What led to it' : 'Who calls it'), shares(callers)],
        inside.length > 0 && [h('p', { class: 'sub' }, 'What it spends the cost on'), shares(inside)],
        list(facts),
        h('p', {}, h('strong', {}, `${CERTAINTY[confidence.level]}: `), prose(confidence.reason), /[.!?]$/.test(confidence.reason) ? '' : '.'),
        limit !== null && h('p', {}, prose(limit)),
    ]);
}

/** Everything about a cost that its closed row does not say. */
function insideOf(problem: Problem, own: string | null, context: Context): Child {
    const { explanation, starts, suspects, places, brief } = problem;
    return [
        h('p', {}, prose(explanation)),
        own !== null && h('p', {}, sentence(own)),
        starts && starts.entries.length > 0 && part('How the server comes to run it', startsView(starts)),
        suspects && part('What may cause it', h('p', {}, prose(suspects.text)), suspects.found.length > 0 && h('ul', { class: 'shares' }, suspects.found.map(({ name, plugin, percent: share }) =>
            h('li', {}, h('span', { class: 'number' }, percent(share)), h('div', {}, h('strong', {}, plugin), ' in ', h('code', {}, name)))))),
        changes(problem),
        places && part('Where to look', h('p', {}, prose(places.text)), list(places.places.map((place) => placeText(place, place.typeCount))), places.status === 'found' && h('p', { class: 'quiet' }, ONE_MOMENT)),
        h('div', { class: 'part' }, evidencePart(problem), developerPart(problem), pathsPart(problem, context)),
        checkPart(problem),
        copyButton('Copy this cost for an AI agent', () => (context.notice !== null ? `${context.notice}\n\n${brief}` : brief), 'part'),
    ];
}

let rowCount = 0;

/** One cost of the list, with its number there if the list has numbers. */
export function problemView(problem: Problem, group: ProblemGroup, context: Context, number: number | null): HTMLElement {
    const { id, cost, ownCost, owner, title, advice } = problem;
    const own = ownCostText(cost, ownCost, context.host, group.slowTicksOverMs);
    const bar = h('div', { class: 'bar', 'aria-hidden': 'true' }, h('span', { class: 'fill' }), own !== null && h('span', { class: 'own' }));
    // set as properties, since the policy of the page allows no style attributes
    bar.style.setProperty('--share', `${Math.min(100, cost.percent)}%`);
    if (own !== null) {
        bar.style.setProperty('--own', `${Math.min(100, ownCost!.percent)}%`);
    }
    rowCount++;
    const inside = h('div', { class: 'inside', id: `row-${rowCount}`, hidden: true });
    const toggle = h('button', { type: 'button', class: 'toggle', 'aria-expanded': 'false', 'aria-controls': inside.id }, number !== null && `${number}. `, title);
    const open = (wanted: boolean): void => {
        if (wanted && !inside.childElementCount) {
            inside.append(h('div', {}, insideOf(problem, own, context)));
        }
        inside.hidden = !wanted;
        toggle.setAttribute('aria-expanded', String(wanted));
    };
    toggle.addEventListener('click', () => open(inside.hidden));
    const first = advice[0]?.text.split('\n')[0]!.replace(/^1\.\s*/, '');
    const row = h('article', { class: 'problem' },
        h('div', { class: 'head' },
            h('h4', {}, toggle, owner.type === 'yours' && h('small', {}, 'your code')),
            h('p', { class: 'share' }, h('strong', {}, percent(cost.percent)), ' ', h('span', { class: 'cost' }, costText(cost, group.slowTicksOverMs, context.measure))),
            bar),
        h('div', { class: 'evidence' }, bestEvidence(problem)),
        first !== undefined && h('p', { class: 'action' }, h('strong', {}, context.healthy ? 'If you want to lower it: ' : 'What to do: '), prose(first)),
        inside);
    context.rows.set(id, {
        title,
        reveal: () => {
            open(true);
            toggle.focus({ preventScroll: true });
            row.scrollIntoView();
        },
    });
    return row;
}
