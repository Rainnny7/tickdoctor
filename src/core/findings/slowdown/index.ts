/**
 * What was different in the minutes when normal ticks took longer.
 *
 * It says what was higher at the same time and never what caused it. Without a real
 * slowdown it stays silent, and with too little to go on it says so in one line.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../../format/types.ts';
import type { Forest } from '../forest.ts';
import { costByWindow } from '../inspect.ts';
import type { Pick as PickedCost } from '../pick.ts';
import type { Problem, Slowdown, SlowdownFigure, SlowdownCost } from '../types.ts';
import { CHANCE_LEVEL, chanceOf, type Candidate } from './chance.ts';
import { figuresOf, median, minutesOf, slowMinutes, type MinuteFigure } from './minutes.ts';

/** With fewer minutes there are no slow and calm ones, only a short report. */
const MIN_TO_SPEAK = 5;
/** With fewer, no arrangement of the minutes is rare enough to rule out chance. */
const MIN_MINUTES = 10;
/** Slow minutes, and calm ones, needed to call anything consistent. */
const MIN_OF_EACH = 3;
/** A minute needs this many samples before a share of it means anything. */
const MIN_MINUTE_SAMPLES = 100;
/** A cost has to grow by this part of the slowdown, and a figure by this part of its relative size, to matter to it. */
const FAIR_PART = 0.25;
/** A figure that rose by less than this is about the same. */
const MIN_RISE = 0.1;

/** The report as the comparison needs it. */
export interface SlowdownInput {
    model: Model;
    idealMs: number;
    /** Whether the verdict speaks of single long ticks, which are another matter. */
    longTicks: boolean;
    /** Null when the samples cannot be told per tick, so only the server's own figures are compared. */
    costs: { forest: Forest; picks: PickedCost[]; problems: Problem[]; samplesPerCost: number } | null;
}

/** A thing to compare, with its middle value in the slow and in the calm minutes. */
interface Compared {
    candidate: Candidate;
    slow: number;
    calm: number;
    /** Whether it grew enough to matter. */
    large: boolean;
    problem: Problem | null;
    figure: MinuteFigure | null;
}

/** What a comparison found. */
type Differences = Pick<Slowdown, 'costs' | 'figures'>;

const milliseconds = (value: number): string => `${value.toFixed(value < 10 ? 1 : 0)} ms`;

function figureText(value: number, unit: MinuteFigure['unit']): string {
    const amount = value.toLocaleString('en-US', { maximumFractionDigits: unit === 'count' && value >= 10 ? 0 : value < 10 ? 1 : 0 });
    return unit === 'percent' ? `${amount}%` : unit === 'megabytes' ? `${amount} MB` : unit === 'megabytes-per-second' ? `${amount} MB/s` : amount;
}

/** The positions of all samples that count as work. */
function workOf({ count, cost }: Forest): number[] {
    const nodes: number[] = [];
    for (let i = 0; i < count; i++) {
        if (cost[i]! > 0) {
            nodes.push(i);
        }
    }
    return nodes;
}

/** Compares the slow minutes with the calm ones. Null when the server was steady or cannot be judged by the minute. */
export function findSlowdown({ model, idealMs, longTicks, costs }: SlowdownInput): Slowdown | null {
    let minutes = minutesOf(model);
    if (minutes.length < MIN_TO_SPEAK || !slowMinutes(minutes, idealMs).includes(true)) {
        return null;
    }
    const totalByWindow = costs && costByWindow(costs.forest, workOf(costs.forest), model.windowCount);
    if (costs && totalByWindow) {
        minutes = minutes.filter(({ window }) => window >= 0 && totalByWindow[window]! * costs.samplesPerCost >= MIN_MINUTE_SAMPLES);
    }

    const slow = slowMinutes(minutes, idealMs);
    const split = (values: number[]): [slow: number, calm: number] => [median(values.filter((_, i) => slow[i])), median(values.filter((_, i) => !slow[i]))];
    const slowCount = slow.filter(Boolean).length;
    if (minutes.length < MIN_TO_SPEAK || slowCount === 0) {
        return null;
    }
    const [slowMs, calmMs] = split(minutes.map(({ medianMs }) => medianMs));
    const seen = `In ${slowCount} of ${minutes.length} minutes a normal tick took longer: about ${milliseconds(slowMs)}, against ${milliseconds(calmMs)} in the others.`
        + (longTicks ? ' This is apart from the single long ticks above.' : '');
    const result = (status: Slowdown['status'], text: string, found: Differences = { costs: [], figures: [] }): Slowdown =>
        ({ status, minutes: minutes.length, slowMinutes: slowCount, slowMs, calmMs, text: `${seen} ${text}`, ...found });

    if (minutes.length < MIN_MINUTES) {
        return result('cannot-tell', `${minutes.length} minutes are too few to tell what was different in them. Record at least 20.`);
    }
    if (Math.min(slowCount, minutes.length - slowCount) < MIN_OF_EACH) {
        return result('cannot-tell', `That is too few ${slowCount < MIN_OF_EACH ? 'slow' : 'calm'} minutes to tell what was different in them.`);
    }

    const ticks = minutes.map((minute) => minute.ticks);
    const slowdown = slowMs - calmMs;
    const compared: Compared[] = [];
    for (const problem of costs?.problems ?? []) {
        const pick = costs!.picks.find(({ key }) => key === problem.id);
        // what runs between ticks is not part of any tick's length
        if (!pick || (problem.evidence.betweenTicksPercent ?? 0) >= 50) {
            continue;
        }
        const byWindow = costByWindow(costs!.forest, pick.samples, model.windowCount);
        const values = minutes.map(({ window }) => byWindow[window]!);
        const [inSlow, inCalm] = split(values.map((value, i) => value / ticks[i]!));
        compared.push({
            candidate: { kind: 'cost', values, totals: minutes.map(({ window }) => totalByWindow![window]!) },
            slow: inSlow, calm: inCalm, large: inSlow - inCalm >= slowdown * FAIR_PART, problem, figure: null,
        });
    }
    const figures = figuresOf(model, minutes);
    for (const figure of figures) {
        const rise = Math.max(MIN_RISE, (slowdown / calmMs) * FAIR_PART);
        // spark reads them at the end of a minute, so the one before can fit better
        for (const values of [figure.values, figure.values.map((value, i) => figure.values[i - 1] ?? value)]) {
            const [inSlow, inCalm] = split(values);
            compared.push({ candidate: { kind: 'figure', values }, slow: inSlow, calm: inCalm, large: inSlow - inCalm >= Math.max(figure.least, inCalm * rise), problem: null, figure });
        }
    }

    const chances = compared.some(({ large }) => large) ? chanceOf(compared.map(({ candidate }) => candidate), slow, ticks) : [];
    const real = compared.map((thing, i) => ({ ...thing, chance: chances[i] ?? 1 })).filter(({ large, chance }) => large && chance <= CHANCE_LEVEL);
    const found: Differences = {
        costs: real.flatMap(({ problem, slow: inSlow, calm }): SlowdownCost[] => (problem ? [{
            problem: problem.id, slowMsPerTick: inSlow, calmMsPerTick: calm,
            text: `${problem.title}: ${milliseconds(inSlow)} per tick, against ${milliseconds(calm)}`,
        }] : [])).sort((a, b) => (b.slowMsPerTick - b.calmMsPerTick) - (a.slowMsPerTick - a.calmMsPerTick)),
        figures: figures.flatMap((figure): SlowdownFigure[] => {
            const [best] = real.filter((thing) => thing.figure === figure).sort((a, b) => a.chance - b.chance);
            return best ? [{
                id: figure.id, name: figure.name, unit: figure.unit, slow: best.slow, calm: best.calm,
                text: `${figure.name}: ${figureText(best.slow, figure.unit)}, against ${figureText(best.calm, figure.unit)}`,
            }] : [];
        }),
    };
    if (found.costs.length || found.figures.length) {
        const single = costs && !found.costs.length ? ' No single cost of the list stands out in them.' : '';
        const busier = found.figures.some(({ id }) => id === 'cpu-process') ? ' Processor use also rises by itself when ticks take longer.' : '';
        return result('found', `Higher in the slow minutes was what follows. That it happened together does not prove that it made the ticks slow.${single}${busier}`, found);
    }
    const switches = slow.filter((value, i) => i > 0 && value !== slow[i - 1]).length;
    if (switches === 1) {
        return result('cannot-tell', `They are all at the ${slow[0] ? 'start' : 'end'} of the recording, so anything that changed over time would seem to belong to them.`);
    }
    const what = [costs ? 'no cost of the list' : null, figures.length ? `none of the other figures (${figures.map(({ name }) => name).join(', ')})` : null].filter((part) => part !== null);
    return result('nothing', what.length ? `${what.join(' and ').replace(/^n/, 'N')} was clearly higher in them.` : 'The report holds nothing to compare them by.');
}
