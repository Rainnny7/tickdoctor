/**
 * The findings as text, for a person who has a slow server and has never opened a
 * profiler: short by default on the command line, and with every row in full.
 *
 * @author Braydon (Rainnny)
 */
import { ONE_MOMENT, placeText } from './places/index.ts';
import { show } from './settings/advice.ts';
import type { Advice, FindingsResult, Measure, Part, Problem, ProblemGroup, WorkStarts } from './types.ts';
import { clockText, costText, listed, ownCostText, SUMS_HEADING, SUMS_RANK_LOWER, sumsRankLower, unitText } from './wording.ts';

const WIDTH = 96;
/** The first problems are worth the space. The rest get two lines. */
const DETAILED = 3;
/** Rows of each other group of threads in the short form. */
const OTHER_ROWS = 3;
/** Minutes with a long tick that the short form tells about. */
const MINUTES_TOLD = 3;
const ENTRIES_TOLD = 5;
/** Lines of notes and side findings in the short form. */
const NOTES_TOLD = 3;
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

/** Advice in one line, saying whose it is when TickDoctor did not write it. */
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

const KIND_NAMES: Record<WorkStarts['kinds'][number]['kind'], string> = {
    'task': 'tasks', 'event': 'events', 'command': 'commands', 'mob-goal': 'mob goals', 'packet': 'packets', 'other': 'not shown by the stack',
};

/**
 * How the server comes to run a plugin: one line of kinds, then the methods it starts
 * with. `name` quotes a name from the report.
 */
export function startsText(starts: Pick<WorkStarts, 'more'> & {
    kinds: Array<{ kind: WorkStarts['kinds'][number]['kind']; percentOfProblem: number }>;
    entries: Array<{ name: string; percentOfProblem: number }>;
}, name: (text: string) => string = (text) => text): string[] {
    const kinds = starts.kinds.filter(({ percentOfProblem }) => percentOfProblem >= 0.5).map(({ kind, percentOfProblem }) => `${KIND_NAMES[kind]} ${percentOfProblem.toFixed(0)}%`).join(', ');
    const top = starts.entries.slice(0, ENTRIES_TOLD);
    const more = starts.more + starts.entries.length - top.length;
    return [
        ...(kinds ? [kinds] : []),
        ...(top.length ? [`${top.map((entry) => `${name(entry.name)} ${entry.percentOfProblem.toFixed(0)}%`).join(', ')}${more > 0 ? `, and ${more} more` : ''}`] : []),
    ];
}

function startsLines(problem: Problem): string[] {
    const [first, ...rest] = problem.starts ? startsText(problem.starts) : [];
    return first === undefined ? [] : [...wrap(first, INDENT, 'starts:    '), ...rest.flatMap((line) => wrap(line, INDENT, 'top:       '))];
}

function suspectLines({ suspects }: Problem): string[] {
    return suspects ? [
        ...wrap(suspects.text, INDENT, 'suspects:  '),
        ...suspects.found.flatMap(({ name, plugin, percent }) => wrap(`${name} (${plugin}) ${percent.toFixed(1)}%`, `${INDENT}           `, '- ')),
    ] : [];
}

function titleLine(problem: Problem, group: ProblemGroup, rank: number, measure: Measure): string {
    const cost = costText(problem.cost, group.slowTicksOverMs, measure);
    const yours = problem.owner.type === 'yours' ? ' [your code]' : '';
    return clean(` ${String(rank).padStart(2)}. ${problem.cost.percent.toFixed(1).padStart(4)}%  ${problem.title}${yours}${cost ? `  (${cost})` : ''}`);
}

/** What the short form says under one of the first problems: where, how it starts and what to do. */
function shortRows(problem: Problem, group: ProblemGroup): string[] {
    const { evidence, confidence } = problem;
    const own = ownCostText(problem.cost, problem.ownCost, group.host, group.slowTicksOverMs);
    const where = evidence.sites.length ? evidence.sites : evidence.inside;
    const [first] = problem.advice;
    const [source] = problem.source;
    return [
        ...(own ? wrap(own, INDENT, 'cost:      ') : []),
        // the entry points of a plugin say where its work starts, so a second list of methods would only repeat them
        ...(where.length && !problem.starts?.entries.length ? renderParts(where, evidence.sites.length ? 'where:     ' : 'mostly:    ', 1) : []),
        ...startsLines(problem),
        ...suspectLines(problem),
        ...(problem.places?.status === 'found' ? problem.places.places.slice(0, 1).flatMap((place) => wrap(placeText(place), INDENT, 'look at:   ')) : []),
        ...(source ? [clean(`${INDENT}source:    ${source.method} at ${source.file}:${source.line}`)] : []),
        // an optional row is not an order: nothing is wrong on a server that keeps up
        ...(first ? wrap(adviceText(first), INDENT, problem.check.optional ? 'could:     ' : 'do:        ') : []),
        ...(confidence.level === 'low' ? wrap(`low: ${confidence.reason}`, INDENT, 'certainty: ') : []),
    ];
}

function renderProblem(problem: Problem, group: ProblemGroup, rank: number, measure: Measure, detailed: boolean): string[] {
    const { evidence, confidence } = problem;
    const own = ownCostText(problem.cost, problem.ownCost, group.host, group.slowTicksOverMs);
    const out = [titleLine(problem, group, rank, measure)];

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
    out.push(...startsLines(problem));
    out.push(...suspectLines(problem));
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
    for (const { method, file, line, note } of problem.source) {
        out.push(clean(`${INDENT}source:    ${method} at ${file}:${line}`));
        out.push(...(note ? wrap(note, `${INDENT}           `) : []));
    }
    const [first, second] = problem.advice;
    if (first) {
        out.push(...wrap(adviceText(first), INDENT, problem.check.optional ? 'could:     ' : 'do:        '));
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

/** One group of threads. `detailed` rows are told in full, or in the short form with a few lines each. */
function renderGroup(group: ProblemGroup, measure: Measure, detailed: number, brief: boolean): string[] {
    const busy = group.averageBusyThreads !== null && group.role !== 'tick' ? `, ${group.averageBusyThreads < 0.05 ? 'less than 0.1' : group.averageBusyThreads.toFixed(1)} busy on average` : '';
    const out = wrap(`${group.title}, in % ${unitText(group.role, group.threadCount, measure, group.host === 'proxy')}${busy}`, '');
    const ordered = listed(group.problems);
    const shown = brief && detailed === 0 ? ordered.slice(0, OTHER_ROWS) : ordered;
    const sums = shown.findIndex(({ spread }) => spread);
    shown.forEach((problem, i) => {
        if (i === sums) {
            out.push(`  ${SUMS_HEADING}`);
        }
        if (!brief) {
            out.push(...renderProblem(problem, group, i + 1, measure, i < detailed));
        } else {
            out.push(titleLine(problem, group, i + 1, measure), ...(i < detailed ? shortRows(problem, group) : []));
        }
    });
    if (shown.length < ordered.length) {
        out.push(`     and ${ordered.length - shown.length} more`);
    }
    const largest = brief ? [] : group.unexplained.largest.filter(({ percent }) => percent >= 0.5).map(({ name, percent }) => `${name} ${percent.toFixed(1)}%`);
    out.push(...wrap(`not listed: many small costs${largest.length ? `, the largest ${largest.join(', ')}` : ''}`, ' '.repeat(12), '')
        .map((line, i) => (i === 0 ? `     ${group.unexplained.percent.toFixed(1).padStart(4)}%  ${line.trimStart()}` : line)));
    if (brief) {
        return out;
    }
    if (sumsRankLower(group.problems)) {
        out.push(...wrap(SUMS_RANK_LOWER, '  '));
    }
    if (ordered.slice(0, detailed).some(({ places }) => places?.status === 'found')) {
        out.push(...wrap(ONE_MOMENT, '  '));
    }
    for (const note of group.notes) {
        out.push(...wrap(note, '  '));
    }
    return out;
}

/** The slow minutes: what was higher in them, and what can be said of the longest ticks. */
function slowMinutes({ slowdown, minutes }: FindingsResult, brief: boolean): string[] {
    const out: string[] = [];
    if (slowdown && (!brief || slowdown.status === 'found')) {
        const { status, text, costs, figures } = slowdown;
        const differences = [...costs, ...figures];
        out.push(...(status === 'found' ? ['What was different in the slow minutes'] : []), ...wrap(text, status === 'found' ? '  ' : ''));
        out.push(...differences.slice(0, brief ? NOTES_TOLD : differences.length).flatMap((difference) => wrap(difference.text, '  ', '- ')));
    }
    const told = minutes.filter(({ text }) => text !== null);
    // a minute with work that may be its long tick says the most
    told.sort((a, b) => Number(b.unusual.some(({ suspect }) => suspect)) - Number(a.unusual.some(({ suspect }) => suspect)));
    if (told.length) {
        const first = told.slice(0, MINUTES_TOLD).sort((a, b) => a.startedAt - b.startedAt);
        out.push('Minutes with a long tick (UTC)', ...first.flatMap(({ startedAt, text }) => wrap(text!, '  ', `${clockText(startedAt)}  `)));
        out.push(`  ${told.length > first.length ? `and ${told.length - first.length} more. ` : ''}For one of them add --at and its time, such as --at ${clockText(first[0]!.startedAt)}`);
    }
    return out;
}

const LEVEL_MARKS = { healthy: 'OK', problem: 'PROBLEM', spikes: 'SPIKES', overloaded: 'OVERLOADED', unknown: 'UNKNOWN' } as const;

/** The result as plain text for the top of a report. `brief` is the short form of the command line. */
export function renderProblems(result: FindingsResult, { brief = false } = {}): string {
    const { verdict, suspect, answerable, main, others, machine, measure, nextStep, rhythm } = result;
    const once = verdict.level === 'spikes' && verdict.pattern?.kind === 'once';
    const out: string[] = [...wrap(verdict.headline, '', `[${once ? 'ONE FREEZE' : LEVEL_MARKS[verdict.level]}] `)];
    for (const reason of verdict.reasons) {
        out.push(...wrap(reason, '  ', '- '));
    }
    if (suspect) {
        out.push(...wrap(suspect.text, '  '));
    }
    if (rhythm) {
        out.push(...wrap(rhythm.text, '  '));
    }
    // a next step takes the place of a recording to make when it says the same, and always in the short form
    const captureShown = (command: string): boolean => !nextStep || (!brief && nextStep.command !== command);
    if (verdict.capture && captureShown(verdict.capture.command)) {
        out.push(...wrap(verdict.capture.why, '  '), `    ${verdict.capture.command}`);
    }
    if (nextStep) {
        out.push(...wrap(nextStep.text, '', 'Next: '), ...(nextStep.command ? [clean(`    ${nextStep.command}`)] : []));
    }

    const likely = machine.filter((cause) => cause.likelyCause);
    const machineText = (causes: typeof machine): string[] => causes.flatMap((cause) => [
        ...wrap(cause.title, '  ', '- '),
        ...wrap(brief ? cause.advice : `${cause.detail} ${cause.advice}`, '    '),
    ]);
    if (likely.length) {
        out.push('', 'More likely the cause than anything in the list below', ...machineText(likely));
    }

    if (!answerable.ok) {
        out.push('', ...wrap(answerable.message ?? '', ''));
        if (answerable.capture && captureShown(answerable.capture.command)) {
            out.push(...wrap(answerable.capture.why, '  '), `    ${answerable.capture.command}`);
        }
    } else if (main) {
        if (verdict.level === 'healthy') {
            out.push('', 'No problem was found, so nothing below has to be done. This is where its time goes.');
        }
        out.push('', ...renderGroup(main, measure, DETAILED, brief));
        for (const group of others) {
            out.push('', ...renderGroup(group, measure, 0, brief));
        }
        if (!brief) {
            out.push('', ...wrap('For everything about one of these, with its settings, a part for the developer and how to check the fix, add --explain and its number.', ''));
        }
    }

    const minutes = slowMinutes(result, brief);
    if (minutes.length) {
        out.push('', ...minutes);
    }

    const { capacity } = result;
    if (capacity && (!brief || capacity.status === 'estimate')) {
        const { status, text } = capacity;
        out.push('', ...(status === 'estimate' ? ['How many players it can hold, roughly'] : []), ...wrap(text, status === 'estimate' ? '  ' : ''));
    }

    const possible = machine.filter((cause) => !cause.likelyCause);
    if (possible.length) {
        out.push('', 'Also worth knowing (not part of the percentages)', ...(brief ? possible.slice(0, NOTES_TOLD).flatMap((cause) => wrap(cause.title, '  ', '- ')) : machineText(possible)));
    }
    const limits = brief ? result.limits.slice(0, NOTES_TOLD) : result.limits;
    if (limits.length) {
        out.push('', ...limits.flatMap((limit) => wrap(limit, '', 'Note: ')));
    }
    return out.join('\n');
}
