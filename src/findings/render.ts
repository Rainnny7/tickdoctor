/**
 * The findings as text: about one screen, for a person who has a slow server and
 * has never opened a profiler.
 *
 * @author Braydon (Rainnny)
 */
import type { FindingsResult, Measure, Part, Problem, ProblemGroup } from './types.ts';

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

function costText({ cost }: Problem, measure: Measure): string {
    if (measure === 'allocation') {
        const rate = cost.megabytesPerSecond !== null ? `${amount(cost.megabytesPerSecond)} MB/s` : `${amount(cost.megabytes ?? 0)} MB`;
        return cost.megabytesPerTick !== null ? `${rate}, ${amount(cost.megabytesPerTick)} MB per tick` : rate;
    }
    if (measure === 'lock-wait') {
        return `${amount((cost.totalMs ?? 0) / 1000)} s of waiting`;
    }
    return cost.msPerTick !== null ? `${amount(cost.msPerTick)} ms per tick` : '';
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

function renderProblem(problem: Problem, rank: number, measure: Measure, detailed: boolean): string[] {
    const { evidence, confidence } = problem;
    const cost = costText(problem, measure);
    const yours = problem.owner.type === 'yours' ? ' [your code]' : '';
    const out = [clean(` ${String(rank).padStart(2)}. ${problem.cost.percent.toFixed(1).padStart(4)}%  ${problem.title}${yours}${cost ? `  (${cost})` : ''}`)];

    if (detailed && rank === 1) {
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
    if (evidence.betweenTicksPercent !== null && evidence.betweenTicksPercent >= 50) {
        out.push(...wrap(`${evidence.betweenTicksPercent.toFixed(0)}% of it ran between ticks, in tasks the server does while it waits for the next one`, INDENT, 'when:      '));
    }
    for (const { method, file, line } of problem.source) {
        out.push(clean(`${INDENT}source:    ${method} at ${file}:${line}`));
    }
    const first = problem.advice[0];
    if (first) {
        out.push(...wrap(firstStep(first.text), INDENT, 'do:        '));
    }
    const felt = problem.advice.find((advice) => advice.gameplay);
    if (felt?.gameplay && felt !== first) {
        out.push(...wrap(`${firstStep(felt.text)} Players notice: ${felt.gameplay.effect}. To undo, ${felt.gameplay.undo}.`, INDENT, 'or:        '));
    }
    if (confidence.level !== 'high') {
        out.push(...wrap(`${confidence.level}: ${confidence.reason}`, INDENT, 'certainty: '));
    }
    return out;
}

function renderGroup(group: ProblemGroup, measure: Measure, detailed: number): string[] {
    const single = group.threadCount === 1;
    const unit = measure === 'allocation' ? `of the memory ${single ? 'it allocates' : 'they allocate'}`
        : measure === 'lock-wait' ? `of ${single ? 'its' : 'their'} lock waiting`
            : `of the time ${single ? 'it was' : 'they were'} busy`;
    const busy = group.averageBusyThreads !== null && group.role !== 'tick' ? `, ${group.averageBusyThreads.toFixed(1)} busy on average` : '';
    const out = [clean(`${group.title}, in % ${unit}${busy}`)];
    group.problems.forEach((problem, i) => out.push(...renderProblem(problem, i + 1, measure, i < detailed)));
    const largest = group.unexplained.largest.filter(({ percent }) => percent >= 0.5).map(({ name, percent }) => `${name} ${percent.toFixed(1)}%`);
    out.push(...wrap(`not listed: many small costs${largest.length ? `, the largest ${largest.join(', ')}` : ''}`, ' '.repeat(12), '')
        .map((line, i) => (i === 0 ? `     ${group.unexplained.percent.toFixed(1).padStart(4)}%  ${line.trimStart()}` : line)));
    if (group.problems.some((problem, i) => problem.cost.percent > (group.problems[i - 1]?.cost.percent ?? Infinity) + 1)) {
        out.push(...wrap('Rows that add up many small costs rank lower than their size, because no single change removes them.', '  '));
    }
    for (const note of group.notes) {
        out.push(...wrap(note, '  '));
    }
    return out;
}

const LEVEL_MARKS = { healthy: 'OK', spikes: 'SPIKES', overloaded: 'OVERLOADED', unknown: 'UNKNOWN' } as const;

/** The result as plain text for the top of a report. */
export function renderProblems(result: FindingsResult): string {
    const { verdict, answerable, main, others, machine, measure } = result;
    const out: string[] = [...wrap(verdict.headline, '', `[${LEVEL_MARKS[verdict.level]}] `)];
    for (const reason of verdict.reasons) {
        out.push(...wrap(reason, '  ', '- '));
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
        out.push('', ...renderGroup(main, measure, DETAILED));
        for (const group of others) {
            out.push('', ...renderGroup(group, measure, 0));
        }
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
