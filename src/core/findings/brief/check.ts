/**
 * How to prove that a fix worked: what to record again, and which number has to
 * fall by how much before it is more than chance.
 *
 * @author Braydon (Rainnny)
 */
import type { SamplerMetadata } from '../../format/types.ts';
import { aggregationMode } from '../../tree/windows.ts';
import { repeatCommand } from '../capture.ts';
import type { Check, Cost, DeveloperTask, ProblemKind, SettingAdvice } from '../types.ts';

/** Two recordings of an unchanged server differ by less than this many standard errors, 19 times in 20. */
const CHANCE = 2 * Math.SQRT2;
/** Players never do the same twice, so a smaller part of the row than this proves nothing, however many samples there are. */
const SMALLEST_CHANGE = 0.1;
/** Below this percent a row is lost among the others. */
const SMALLEST_PERCENT = 0.5;

/** What all problems of one report are checked with. */
export interface CheckContext {
    metadata: SamplerMetadata;
    seconds: number | null;
    onlyTickThreads: boolean;
    client: boolean;
    players: number | null;
    /** Whether the server keeps up, by its own measurements. */
    healthy: boolean;
}

/** What is known about one problem. */
export interface CheckSubject {
    kind: ProblemKind;
    cost: Cost;
    samples: number | null;
    /** See Inspector.unevenness. */
    unevenness: number | null;
    settings: SettingAdvice[];
    developer: DeveloperTask | null;
}

const WAITS: ReadonlySet<ProblemKind> = new Set<ProblemKind>(['chunk', 'database', 'network', 'file', 'future']);
/** Settings that say how many chunks around each player count. */
const DISTANCES: ReadonlySet<string> = new Set(['simulation-distance', 'view-distance']);

/** Chunks in a square of this distance around a player. */
const chunks = (distance: number): number => (2 * distance + 1) ** 2;

/** Which part of a problem would be left, and after what. */
function remaining({ kind, settings, developer }: CheckSubject): { part: number; when: string } | null {
    if (WAITS.has(kind) && developer) {
        return { part: 0, when: 'nothing waits here any more' };
    }
    const distance = settings.find(({ id, world, suggested }) => DISTANCES.has(id) && world === null && suggested !== null);
    if (distance && typeof distance.now === 'number' && typeof distance.suggested === 'number') {
        return {
            part: chunks(distance.suggested) / chunks(distance.now),
            when: `${distance.key!.split('.').at(-1)} goes from ${distance.now} to ${distance.suggested} and this cost follows the number of chunks around each player`,
        };
    }
    // what most of it goes to, when that is one thing among several
    const start = developer?.start;
    if (kind === 'plugin' && start && start.percentOfProblem >= 20) {
        return { part: Math.max(0, 1 - start.percentOfProblem / 100), when: `${start.method} costs nothing any more` };
    }
    return null;
}

/** Works out the check for one problem. */
export function checkFor(subject: CheckSubject, context: CheckContext): Check {
    const { cost, samples, unevenness } = subject;
    const share = cost.percent / 100;
    const counting = samples !== null && samples > 0 && share > 0 ? 100 * share * Math.sqrt(Math.max(0, 1 - share) / samples) : null;
    const known = [counting, unevenness].filter((value) => value !== null);
    const noise = Math.max(known.length ? CHANCE * Math.max(...known) : cost.percent / 4, cost.percent * SMALLEST_CHANGE, SMALLEST_PERCENT);
    const below = cost.percent - noise;

    const left = remaining(subject);
    const keep = left && (share * left.part) / (1 - share * (1 - left.part));
    const { command, notes } = repeatCommand(context.metadata, context.seconds, context.onlyTickThreads);
    const mode = aggregationMode(context.metadata);
    // counts of rare events differ by about their square root
    const enough = mode.kind === 'ticks-over' ? mode.includedTicks - CHANCE * Math.sqrt(mode.includedTicks) : 0;
    const per10Minutes = context.seconds ? 600 / context.seconds : 1;
    return {
        command,
        conditions: [
            context.client ? 'Play in the same place, with the same settings.'
                : context.players ? `Record with about as many players as now (${context.players}), doing about the same.`
                    : 'Record with about as many players as in this report, doing about the same.',
            'Change one thing at a time.',
            ...notes,
        ],
        now: { percent: cost.percent, msPerTick: cost.msPerTick },
        clearlyBelowPercent: below >= SMALLEST_PERCENT ? below : null,
        expected: left && keep !== null ? { percent: keep * 100, msPerTick: cost.msPerTick === null ? null : cost.msPerTick * left.part, when: left.when } : null,
        slowTicks: mode.kind === 'ticks-over' ? {
            overMs: mode.thresholdMs,
            per10Minutes: mode.includedTicks * per10Minutes,
            clearlyBelow: enough >= 1 ? enough * per10Minutes : null,
        } : null,
        optional: context.healthy,
    };
}

const percent = (value: number): string => `${value.toFixed(value < 10 ? 1 : 0)}%`;
const milliseconds = (value: number): string => `${value.toFixed(value < 10 ? 2 : 0)} ms`;

/** The target in words, for a row called `title`. */
export function targetText({ now, clearlyBelowPercent, expected, slowTicks }: Check, title: string): string[] {
    const tick = slowTicks ? 'recorded slow tick' : 'tick';
    const both = (share: number, ms: number | null): string => `${percent(share)}${ms === null ? '' : ` (${milliseconds(ms)} per ${tick})`}`;
    const out = [`The row "${title}" is at ${both(now.percent, now.msPerTick)} now.`];
    out.push(clearlyBelowPercent === null
        ? 'It is too small or too uneven for one new recording to prove a change. Compare several, or a longer one.'
        : `Below ${percent(clearlyBelowPercent)} it has really fallen. Anything above that can be chance.`);
    if (expected) {
        out.push(expected.percent < SMALLEST_PERCENT
            ? `If ${expected.when}, the row all but disappears.`
            : `If ${expected.when}, it comes to about ${both(expected.percent, expected.msPerTick)}, with the rest unchanged.`);
    }
    if (slowTicks) {
        const count = `Ticks over ${Math.round(slowTicks.overMs)} ms should get fewer too: ${slowTicks.per10Minutes.toFixed(0)} per 10 minutes now`;
        out.push(slowTicks.clearlyBelow === null
            ? `${count}, which are too few to prove anything by their number.`
            : `${count}, and fewer than ${slowTicks.clearlyBelow.toFixed(0)} is more than chance.`);
    }
    return out;
}
