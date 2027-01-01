/**
 * How to prove that a fix worked: what to record again, and which number has to
 * fall by how much before it is more than chance.
 *
 * @author Braydon (Rainnny)
 */
import type { SamplerMetadata } from '../../format/types.ts';
import { claimLimit, countingError, measuredCost, problemUsual, provablePart, SERVER_USUAL, shareLeft, STRICT, UNSEEN_SAMPLES } from '../../compare/chance.ts';
import { aggregationMode } from '../../tree/windows.ts';
import { repeatCommand } from '../capture.ts';
import { shortName, stableName } from '../../tree/names.ts';
import type { Check, Cost, DeveloperTask, Deviation, MethodCheck, PluginCost, ProblemKind, SettingAdvice } from '../types.ts';

/** Below this percent a row is lost among the others. */
const SMALLEST_PERCENT = 0.5;

/** What all problems of one report are checked with. */
export interface CheckContext {
    metadata: SamplerMetadata;
    seconds: number | null;
    onlyTickThreads: boolean;
    client: boolean;
    /** On average over the recording, as a comparison counts them. */
    players: number | null;
    /** Whether the server keeps up, by its own measurements. */
    healthy: boolean;
}

/** What the problems of one group of threads are checked with besides. */
export interface GroupCheck {
    /** How many costs of the report a comparison would judge, which share the chance of a false claim. */
    tested: number;
    /** A smaller change does not matter, in percent of the group. */
    smallestPercent: number;
    /** Whether spark's Java sampler recorded the time, which puts it on the wrong methods of a thread. */
    misplaced: boolean;
}

/** What is known about one problem. */
export interface CheckSubject {
    kind: ProblemKind;
    cost: Cost;
    samples: number | null;
    deviation: Deviation | null;
    settings: SettingAdvice[];
    developer: DeveloperTask | null;
    /** All costs of the plugin the problem belongs to. Null for other owners. */
    plugin: PluginCost | null;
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

/** A row of this percent, and of this many ms per tick, is too large to be lost for its size. */
const NOT_SMALL = { percent: 5, msPerTick: 0.5 };

/** Waits the Java sampler sees for what they are. */
const CLEAR_WAITS: ReadonlySet<string> = new Set([...WAITS, 'other-wait']);

const SAMPLER = "spark's Java sampler puts time on the wrong methods of a thread. Only whole plugins and waits can be compared with it, so record with the async sampler if the system allows it (Linux or macOS).";

/** The part of a cost that one new recording may still show for the fall to be proven. Null when none would do. */
function provable({ percent, samples, deviation }: { percent: number; samples: number | null; deviation: Deviation | null }, context: CheckContext, { tested, smallestPercent }: GroupCheck): number | null {
    const now = measuredCost(1, samples, deviation?.ratePercent ?? null, (context.seconds ?? 0) * 1000);
    // the new recording can hold a cost or two more to judge
    const part = provablePart(now, samples, problemUsual(context.client ? null : context.players), claimLimit(tested + 2));
    return part !== null && percent * (1 - part) >= smallestPercent && 100 * shareLeft(percent / 100, part) >= SMALLEST_PERCENT ? part : null;
}

/** A method holds this much of what starts with it when both are about the same. */
const SAME_METHOD = 0.8;

/** The check for the plugin's own method the developer is sent to, which a comparison judges on its own. */
function methodCheck({ kind, cost, developer, plugin }: CheckSubject, context: CheckContext, group: GroupCheck): MethodCheck | null {
    const waitsFor = kind === 'plugin' ? null : kind;
    const start = developer?.start && stableName(developer.start.method);
    const found = plugin?.methods.find((method) => shortName(method.method) === start && (method.waitsFor === waitsFor || (kind === 'plugin' && method.waitsFor !== null)));
    // a start holds all that it calls, and a comparison counts each method without the others
    if (!found || (kind === 'plugin' && found.percent < (cost.percent * developer!.start!.percentOfProblem) / 100 * SAME_METHOD)) {
        return null;
    }
    const msPerTick = cost.msPerTick === null ? null : (cost.msPerTick * found.percent) / cost.percent;
    const part = group.misplaced && !CLEAR_WAITS.has(found.waitsFor ?? '') ? null : provable(found, context, group);
    return {
        method: found.method,
        waitsFor: found.waitsFor,
        now: { percent: found.percent, msPerTick },
        clearlyBelowPercent: part === null ? null : 100 * shareLeft(found.percent / 100, part),
        clearlyBelowMsPerTick: part === null || msPerTick === null ? null : msPerTick * part,
    };
}

/** Why a comparison never judges this row by itself. Null when it does. */
function notJudged({ kind, cost, plugin }: CheckSubject, { misplaced }: GroupCheck): string | null {
    if (misplaced && kind !== 'plugin' && !CLEAR_WAITS.has(kind)) {
        return SAMPLER;
    }
    return kind === 'plugin' && plugin && plugin.percent > cost.percent * 1.05
        ? 'A comparison counts the waits of this plugin or mod with it, so look at its methods there.' : null;
}

/** Works out the check for one problem. */
export function checkFor(subject: CheckSubject, context: CheckContext, group: GroupCheck): Check {
    const { cost } = subject;
    const share = cost.percent / 100;
    const never = notJudged(subject, group);
    const part = never ? null : provable({ percent: cost.percent, samples: subject.samples, deviation: subject.deviation }, context, group);

    const left = remaining(subject);
    const keep = left && shareLeft(share, left.part);
    const { command, notes } = repeatCommand(context.metadata, context.seconds, context.onlyTickThreads);
    const mode = aggregationMode(context.metadata);
    const slow = mode.kind === 'ticks-over' ? mode.includedTicks : 0;
    const enough = slow > UNSEEN_SAMPLES ? slow * (provablePart({ value: 1, counted: countingError(slow), uneven: null }, slow, SERVER_USUAL, STRICT) ?? 0) : 0;
    const per10Minutes = context.seconds ? 600 / context.seconds : 1;
    return {
        command,
        conditions: [
            context.client ? 'Play in the same place, with the same settings.'
                : context.players && context.players >= 0.5 ? `Record with about as many players as in this report (${Math.round(context.players)} on average), doing about the same.`
                    : 'Record with about as many players as in this report, doing about the same.',
            'Change one thing at a time.',
            ...notes,
        ],
        now: { percent: cost.percent, msPerTick: cost.msPerTick },
        clearlyBelowPercent: part === null ? null : 100 * shareLeft(share, part),
        clearlyBelowMsPerTick: part === null || cost.msPerTick === null ? null : cost.msPerTick * part,
        notJudged: never,
        method: methodCheck(subject, context, group),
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
export function targetText({ now, clearlyBelowPercent, clearlyBelowMsPerTick, notJudged: never, method, expected, slowTicks }: Check, title: string): string[] {
    const tick = slowTicks ? 'recorded slow tick' : 'tick';
    const both = (share: number, ms: number | null): string => `${percent(share)}${ms === null ? '' : ` (${milliseconds(ms)} per ${tick})`}`;
    const out = [`The row "${title}" is at ${both(now.percent, now.msPerTick)} now.`];
    out.push(never ?? (clearlyBelowPercent === null
        ? `${now.percent >= NOT_SMALL.percent && (now.msPerTick ?? Infinity) >= NOT_SMALL.msPerTick
            ? 'This recording is too short, or this cost differs too much between its minutes,' : 'It is too small or too uneven'} for one new recording to prove a change. Compare several from before the fix with several from after it.`
        : `With as many players, one new recording proves a fall only below ${both(clearlyBelowPercent, clearlyBelowMsPerTick)}. Anything above that can be chance. Several recordings from before and several from after the fix can prove a smaller one, when TickDoctor compares them.`));
    if (method) {
        out.push(`${shortName(method.method)} alone ${method.waitsFor ? 'waits for' : 'is at'} ${both(method.now.percent, method.now.msPerTick)}. ${method.clearlyBelowPercent === null
            ? 'One new recording cannot prove a fall of it by itself.'
            : `A fall of it is proven below ${both(method.clearlyBelowPercent, method.clearlyBelowMsPerTick)}, whatever the rest of the row does.`}`);
    }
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
