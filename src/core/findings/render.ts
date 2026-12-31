/**
 * The findings as text: about one screen, for a person who has a slow server and
 * has never opened a profiler.
 *
 * @author Braydon (Rainnny)
 */
import { ONE_MOMENT, placeText } from './places/index.ts';
import { show } from './settings/advice.ts';
import type { Advice, Cost, FindingsResult, Measure, Part, Problem, ProblemGroup } from './types.ts';

const WIDTH = 96;
/** The first problems are worth the space. The rest get two lines. */
const DETAILED = 3;
const INDENT = ' '.repeat(12);

/** Report text is untrusted, so nothing in it may steer the terminal. */
const clean = (text: string): string => text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ');

function wrap(text: string, indent: string, label = ''): string[] {
    const lines: string[] = [];
    let line = '';
    const room = WIDTH - indent.length - label.length;
    for (const word of clean(text).split(/\s+/)) {
        if (line && line.length + word.length + 1 > room) {
            lines.push(line);
            line = word;
        } else {
            line = line ? `${line} ${word}` : word;
        }
    }
    lines.push(line);
    return lines.map((part, i) => `${indent}${i === 0 ? label : ' '.repeat(label.length)}${part}`);
}

/** Rules are written for developers and can hold several steps. A summary shows the first. */
function firstStep(text: string): string {
    const step = text.split('\n')[0]!.replace(/^1\.\s*/, '');
    if (step.length <= 220) {
        return step;
    }
    const sentences = step.match(/.+?[.!?](?=\s+[A-Z]|$)/g) ?? [step];
    let out = sentences[0]!;
    for (const sentence of sentences.slice(1)) {
        if (out.length + sentence.length > 220) {
            break;
        }
        out += sentence;
    }
    return out;
}

const amount = (value: number): string => (value >= 100 ? value.toFixed(0) : value >= 1 ? value.toFixed(1) : value.toFixed(2));

function costText({ cost }: Problem, { slowTicksOverMs }: ProblemGroup, measure: Measure): string {
    const tick = slowTicksOverMs !== null ? 'recorded slow tick' : 'tick';
    if (measure === 'allocation') {
        const rate = cost.megabytesPerSecond !== null ? `${amount(cost.megabytesPerSecond)} MB/s` : `${amount(cost.megabytes ?? 0)} MB`;
        return cost.megabytesPerTick !== null ? `${rate}, ${amount(cost.megabytesPerTick)} MB per ${tick}` : rate;
    }
    if (measure === 'lock-wait') {
        return `${amount((cost.totalMs ?? 0) / 1000)} s of waiting`;
    }
    return cost.msPerTick !== null ? `${amount(cost.msPerTick)} ms per ${tick}` : '';
}

/** Advice in one line, saying whose it is when spark-reader did not write it. */
const adviceText = ({ text, from }: Advice): string => `${firstStep(text)}${from ? ` (from your ${from})` : ''}`;

/** What the settings say that is no advice: those that are low already, and those nobody could check. */
function settingsText({ settings, forkSettings }: Problem): string | null {
    const parts: string[] = [];
    const low = settings.filter(({ status }) => status === 'low');
    if (low.length) {
        parts.push(`already low: ${low.slice(0, 2).map(({ key, now, world }) => `${key} ${show(now!)}${world === null ? '' : ` for ${world}`}`).join(', ')}.`);
    }
    const unknown = settings.filter(({ status }) => status === 'could-not-check');
    if (unknown.length) {
        parts.push(`could not check ${unknown.slice(0, 2).map(({ name }) => name.toLowerCase()).join(' and ')}, because ${unknown[0]!.reason}.`);
    }
    const [fits] = forkSettings;
    if (fits) {
        parts.push(`${fits.key} in ${fits.file}${fits.now === null ? '' : ` (now ${show(fits.now)})`} may be the setting for it. Only the name says so.`);
    }
    return parts.length ? parts.join(' ') : null;
}

/** As many parts as fit in `lines`, never cut in the middle of one. */
function renderParts(parts: Part[], label: string, lines: number): string[] {
    let out: string[] = [];
    for (let shown = 1; shown <= parts.length; shown++) {
        const text = parts.slice(0, shown).map((part) => `${part.name} ${part.percentOfProblem.toFixed(0)}%`).join(', ');
        const next = wrap(text, INDENT, label);
        if (shown > 1 && next.length > lines) {
            break;
        }
        out = next;
    }
    return out;
}

/** From this many points between them, the own code of a plugin and all it causes are two different figures. */
const CLEAR_DIFFERENCE = 1;

/** What a plugin costs itself, beside what it costs with the server work it triggers. Null when that is about the same. */
export function ownCostText({ percent, msPerTick }: Pick<Cost, 'percent' | 'msPerTick'>, own: Problem['ownCost'], host = 'server'): string | null {
    if (!own || percent - own.percent < Math.max(CLEAR_DIFFERENCE, percent / 10)) {
        return null;
    }
    const figure = (share: number, ms: number | null): string => `${share.toFixed(1)}%${ms !== null ? ` (${amount(ms)} ms per tick)` : ''}`;
    return `own code ${figure(own.percent, own.msPerTick)}, with the ${host} work it triggers ${figure(percent, msPerTick)}`;
}

function renderProblem(problem: Problem, group: ProblemGroup, rank: number, measure: Measure, detailed: boolean, host: string): string[] {
    const { evidence, confidence } = problem;
    const cost = costText(problem, group, measure);
    const own = ownCostText(problem.cost, problem.ownCost, host);
    const yours = problem.owner.type === 'yours' ? ' [your code]' : '';
    const out = [clean(` ${String(rank).padStart(2)}. ${problem.cost.percent.toFixed(1).padStart(4)}%  ${problem.title}${yours}${cost ? `  (${cost})` : ''}`)];

    if (own) {
        out.push(...wrap(own, INDENT, 'cost:      '));
    }
    if (detailed && (rank === 1 || problem.kind === 'server' || problem.kind === 'shared-method')) {
        out.push(...wrap(firstStep(problem.explanation), INDENT, 'why:       '));
    }
    const where = evidence.sites.length ? evidence.sites : evidence.inside;
    if (where.length) {
        out.push(...renderParts(where, evidence.sites.length ? 'where:     ' : 'mostly:    ', detailed ? 2 : 1));
    }
    if (!detailed) {
        return out;
    }
    if (evidence.callers.length && problem.kind === 'plugin') {
        const share = Math.min(...evidence.callers.map((step) => step.percentOfProblem));
        out.push(...wrap(`${evidence.callers.map((step) => step.name).join(' > ')} (${share.toFixed(0)}% of it came this way)`, INDENT, 'led to by: '));
    } else if (evidence.callers.length) {
        out.push(...renderParts(evidence.callers, 'called by: ', 2));
    }
    if (problem.places?.status === 'found') {
        out.push(...wrap(problem.places.text, INDENT, 'look at:   '));
        out.push(...problem.places.places.flatMap((place) => wrap(placeText(place), `${INDENT}           `, '- ')));
    }
    if (evidence.betweenTicksPercent !== null && evidence.betweenTicksPercent >= 50) {
        out.push(...wrap(`${evidence.betweenTicksPercent.toFixed(0)}% of it ran between ticks, in tasks the server does while it waits for the next one`, INDENT, 'when:      '));
    }
    for (const { method, file, line } of problem.source) {
        out.push(clean(`${INDENT}source:    ${method} at ${file}:${line}`));
    }
    const [first, second] = problem.advice;
    if (first) {
        out.push(...wrap(adviceText(first), INDENT, 'do:        '));
    }
    if (second && !second.gameplay) {
        out.push(...wrap(adviceText(second), INDENT, 'then:      '));
    }
    const settings = settingsText(problem);
    if (settings) {
        out.push(...wrap(settings, INDENT, 'settings:  '));
    }
    const felt = problem.advice.find((advice) => advice.gameplay);
    if (felt?.gameplay && felt !== first) {
        out.push(...wrap(`${adviceText(felt)} Players notice: ${felt.gameplay.effect}. To undo, ${felt.gameplay.undo}.`, INDENT, 'or:        '));
    }
    if (confidence.level !== 'high') {
        out.push(...wrap(`${confidence.level}: ${confidence.reason}`, INDENT, 'certainty: '));
    }
    return out;
}

function renderGroup(group: ProblemGroup, measure: Measure, detailed: number, proxy: boolean): string[] {
    const single = group.threadCount === 1;
    const unit = measure === 'allocation' ? `of the memory ${single ? 'it allocates' : 'they allocate'}`
        : measure === 'lock-wait' ? `of ${single ? 'its' : 'their'} lock waiting`
            : `of the time ${single ? 'it was' : 'they were'} busy${proxy && (group.role === 'network' || group.role === 'plugin') ? ' or kept players waiting' : ''}`;
    const busy = group.averageBusyThreads !== null && group.role !== 'tick' ? `, ${group.averageBusyThreads < 0.05 ? 'less than 0.1' : group.averageBusyThreads.toFixed(1)} busy on average` : '';
    const out = wrap(`${group.title}, in % ${unit}${busy}`, '');
    group.problems.forEach((problem, i) => out.push(...renderProblem(problem, group, i + 1, measure, i < detailed, proxy ? 'proxy' : 'server')));
    const largest = group.unexplained.largest.filter(({ percent }) => percent >= 0.5).map(({ name, percent }) => `${name} ${percent.toFixed(1)}%`);
    out.push(...wrap(`not listed: many small costs${largest.length ? `, the largest ${largest.join(', ')}` : ''}`, ' '.repeat(12), '')
        .map((line, i) => (i === 0 ? `     ${group.unexplained.percent.toFixed(1).padStart(4)}%  ${line.trimStart()}` : line)));
    if (group.problems.some((problem, i) => (problem.kind === 'rest' || problem.kind === 'small-plugins') && problem.cost.percent > (group.problems[i - 1]?.cost.percent ?? Infinity) + 1)) {
        out.push(...wrap('Rows that add up many small costs rank lower than their size, because no single change removes them.', '  '));
    }
    if (group.problems.slice(0, detailed).some(({ places }) => places?.status === 'found')) {
        out.push(...wrap(ONE_MOMENT, '  '));
    }
    for (const note of group.notes) {
        out.push(...wrap(note, '  '));
    }
    return out;
}

const LEVEL_MARKS = { healthy: 'OK', problem: 'PROBLEM', spikes: 'SPIKES', overloaded: 'OVERLOADED', unknown: 'UNKNOWN' } as const;

/** The result as plain text for the top of a report. */
export function renderProblems(result: FindingsResult): string {
    const { verdict, suspect, answerable, main, others, machine, measure } = result;
    const once = verdict.level === 'spikes' && verdict.pattern?.kind === 'once';
    const out: string[] = [...wrap(verdict.headline, '', `[${once ? 'ONE FREEZE' : LEVEL_MARKS[verdict.level]}] `)];
    for (const reason of verdict.reasons) {
        out.push(...wrap(reason, '  ', '- '));
    }
    if (suspect) {
        out.push(...wrap(suspect.text, '  '));
    }
    if (verdict.capture) {
        out.push(...wrap(verdict.capture.why, '  '), `    ${verdict.capture.command}`);
    }

    const likely = machine.filter((cause) => cause.likelyCause);
    const machineText = (causes: typeof machine): string[] => causes.flatMap((cause) => [
        ...wrap(cause.title, '  ', '- '),
        ...wrap(`${cause.detail} ${cause.advice}`, '    '),
    ]);
    if (likely.length) {
        out.push('', 'More likely the cause than anything in the list below', ...machineText(likely));
    }

    if (!answerable.ok) {
        out.push('', ...wrap(answerable.message ?? '', ''));
        if (answerable.capture) {
            out.push(...wrap(answerable.capture.why, '  '), `    ${answerable.capture.command}`);
        }
    } else if (main) {
        out.push('', ...renderGroup(main, measure, DETAILED, verdict.proxy !== null));
        for (const group of others) {
            out.push('', ...renderGroup(group, measure, 0, verdict.proxy !== null));
        }
        out.push('', ...wrap('For everything about one of these, with its settings, a part for the developer and how to check the fix, add --explain and its number.', ''));
    }

    if (result.slowdown) {
        const { status, text, costs, figures } = result.slowdown;
        out.push('', ...(status === 'found' ? ['What was different in the slow minutes'] : []), ...wrap(text, status === 'found' ? '  ' : ''));
        out.push(...[...costs, ...figures].flatMap((difference) => wrap(difference.text, '  ', '- ')));
    }

    if (result.capacity) {
        const { status, text } = result.capacity;
        out.push('', ...(status === 'estimate' ? ['How many players it can hold, roughly'] : []), ...wrap(text, status === 'estimate' ? '  ' : ''));
    }

    const possible = machine.filter((cause) => !cause.likelyCause);
    if (possible.length) {
        out.push('', 'Also worth knowing (not part of the percentages)', ...machineText(possible));
    }
    if (result.limits.length) {
        out.push('', ...result.limits.flatMap((limit) => wrap(limit, '', 'Note: ')));
    }
    return out.join('\n');
}
