/**
 * The one thing to do after reading a verdict.
 *
 * @author Braydon (Rainnny)
 */
import { isGameClient } from '../classify/threads.ts';
import type { Model } from '../format/types.ts';
import { profilerCommand } from './capture.ts';
import type { MachineCause } from './machine/types.ts';
import { clockText, listed } from './wording.ts';
import type { Answerable, MinuteCosts, NextStep, Problem, ProblemGroup, Suspect, Verdict } from './types.ts';
import { TOO_FEW_TICKS } from './verdict.ts';

/** Long enough to rank costs and to hold several minutes. */
const RECORD_SECONDS = 600;
/** Work that runs between ticks for this much of its time cannot make a tick long, but can hold the server up. */
const MOSTLY_BETWEEN = 50;
/** ... when it is also this much of everything. */
const LARGE = 10;

/** What the step rests on. */
export interface NextStepInput {
    model: Model;
    verdict: Verdict;
    answerable: Answerable;
    main: ProblemGroup | null;
    machine: MachineCause[];
    suspect: Suspect | null;
    minutes: MinuteCosts[];
}

const firstSentence = (text: string): string => /^.+?[.!?](?=\s+[A-Z]|$)/.exec(text)?.[0] ?? text;

/** Names a row by the number it has in the printed list. */
function startWith(rows: Problem[], problem: Problem): string {
    const named = `number ${rows.indexOf(problem) + 1} in the list, "${problem.title}" (${problem.cost.percent.toFixed(1)}%)`;
    return problem.spread ? `No single cause stands out. The largest sum of small costs is ${named}.` : `Start with ${named}.`;
}

/** The rare work that may be the longest tick any suspect was found for. */
function minuteSuspect(minutes: MinuteCosts[]): string | null {
    const [worst] = minutes.flatMap(({ startedAt, unusual }) => unusual.filter(({ suspect }) => suspect).map((work) => ({ startedAt, ...work })))
        .sort((a, b) => b.ms - a.ms);
    return worst ? `Look at ${worst.name}${worst.plugin ? ` (${worst.plugin})` : ''} first: it took ${Math.round(worst.ms)} ms in the minute from ${clockText(worst.startedAt)} UTC and hardly ran in the others, so it may have been a long tick.` : null;
}

function afterSpikes({ verdict, suspect, minutes }: NextStepInput, rows: Problem[]): NextStep | null {
    const { capture, pattern } = verdict;
    const waiting = suspect && rows.find(({ id }) => id === suspect.problem);
    const found = waiting ? `${startWith(rows, waiting)} One long wait there can hold up a whole tick.` : minuteSuspect(minutes);
    if (found) {
        return { text: capture ? `${found} To be sure, record only the slow ticks:` : found, command: capture?.command ?? null };
    }
    if (capture) {
        return {
            text: pattern?.kind === 'once' ? 'Record only slow ticks, and leave it running until the freeze comes back:' : 'Record only the slow ticks, to see what causes them:',
            command: capture.command,
        };
    }
    return rows[0] ? { text: startWith(rows, rows[0]), command: null } : null;
}

/** Null when nothing better can be said than the verdict. */
export function nextStep(input: NextStepInput): NextStep | null {
    const { model, verdict, answerable, main, machine } = input;
    const { metadata } = model;
    const client = isGameClient(model);
    const proxy = verdict.proxy !== null;
    const command = profilerCommand(metadata, RECORD_SECONDS);
    const rows = listed(main?.problems ?? []);

    if (verdict.level === 'healthy') {
        return {
            text: client
                ? 'Nothing needs fixing on the built-in server. If the game runs badly, record while it does:'
                : `Nothing needs fixing. If players feel lag, record ${proxy ? 'the proxy ' : ''}while it happens:`,
            command,
        };
    }
    if (verdict.level === 'unknown') {
        const again = verdict.capture ?? answerable.capture;
        if (again || !rows.length || verdict.numbers.medianMs !== null || verdict.numbers.tps1m !== null) {
            return { text: `Record for at least 10 minutes while ${client ? 'the game runs badly' : 'players are on'}:`, command: again?.command ?? command };
        }
        return { text: `If ${client ? 'the game runs badly' : 'players feel lag'}, this is where to look: ${startWith(rows, rows[0]!)}`, command: null };
    }

    const likely = machine.filter(({ likelyCause }) => likelyCause);
    // a shortage of memory is what can be acted on, and the stops come from it
    const cause = likely.find(({ id }) => id === 'memory-short') ?? likely[0];
    if (cause) {
        return { text: `Start with this, before anything in the list: ${cause.title}. ${firstSentence(cause.advice)}`, command: null };
    }
    if (model.mode !== 'EXECUTION') {
        return { text: 'This report does not measure what takes time. Record that while it lags:', command };
    }
    if (verdict.level === 'spikes') {
        return afterSpikes(input, rows);
    }
    if (verdict.headline.startsWith(TOO_FEW_TICKS)) {
        const between = rows.find(({ cost, evidence }) => cost.percent >= LARGE && (evidence.betweenTicksPercent ?? 0) >= MOSTLY_BETWEEN);
        if (between) {
            return { text: `${startWith(rows, between)} It runs mostly between ticks, where it can hold the server up.`, command: null };
        }
        return verdict.capture
            ? { text: 'Record everything, not only the slow ticks:', command: verdict.capture.command }
            : { text: 'Check whether the processor of the machine is busy or its virtual machine gets too little of it (ask the host). Slow ticks are not the reason, so the list may not hold the cause.', command: null };
    }
    if (rows[0]) {
        return { text: startWith(rows, rows[0]), command: null };
    }
    const again = answerable.capture ?? verdict.capture;
    return again ? { text: again.why, command: again.command } : null;
}
