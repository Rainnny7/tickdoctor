/**
 * What single minutes of a recording cost, and what ran almost only in one of them.
 *
 * The list of problems speaks for the whole recording. Someone who remembers a lag
 * at a certain time needs the minute it came in.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../../format/types.ts';
import { addSelf } from '../../tree/calltree.ts';
import { WINDOW_MS } from '../../tree/windows.ts';
import type { Forest } from '../forest.ts';
import type { FrameTable } from '../frames.ts';
import { costByWindow } from '../inspect.ts';
import { findGaps, gapText } from '../machine/stall.ts';
import type { Pick } from '../pick.ts';
import { minutePeaks } from '../spikes.ts';
import type { MinuteCosts } from '../types.ts';
import { findRareWork, type RareWork } from './unusual.ts';

/** A minute needs this many samples before a share of it means anything. */
const MIN_SAMPLES = 100;
/** With fewer minutes, "almost only in this one" means nothing. */
const MIN_MINUTES = 5;
/** Other minutes have at most this part of rare work ... */
const ELSEWHERE = 1 / 3;
/** ... or this, when it is long enough to explain a long tick. */
const ELSEWHERE_LONG = 1 / 2;
const MAX_COSTS = 5;
const MAX_UNUSUAL = 3;
/** A tick this many times over its limit is looked into. */
const LONG = 3;
/** ... when it is also this many times a normal one of its minute. */
const STANDS_OUT = 2;
/** Rare work is a suspect when it can be this much of what the tick took beyond a normal one ... */
const EXPLAINS = 0.5;
/** ... is not longer than the tick itself ... */
const ROUNDING = 1.1;
/** ... and is next to nothing in the other minutes. */
const NEAR_ZERO = 0.1;

/** What the minutes of the tick thread are read from. */
export interface MinuteInput {
    model: Model;
    forest: Forest;
    table: FrameTable;
    picks: Pick[];
    samplesPerCost: number;
    idealMs: number;
}

const milliseconds = (value: number): string => `${Math.round(value)} ms`;

/** What is said of the long tick of a minute. Rare work is no proof: samples are kept by the minute, not by the tick. */
function textOf(tickMs: number, unusual: RareWork[], suspects: Set<RareWork>): string {
    const tick = `The longest tick of this minute took ${milliseconds(tickMs)}.`;
    const nameOf = ({ name, plugin }: RareWork): string => `${name}${plugin ? ` (${plugin})` : ''}`;
    const suspect = unusual.find((work) => suspects.has(work));
    if (suspect) {
        return `${tick} ${nameOf(suspect)} took ${milliseconds(suspect.ms)} in this minute and next to nothing in the others, so it may have been this tick. That is no proof, because the report holds minutes and not single ticks.`;
    }
    return unusual.length
        ? `${tick} ${nameOf(unusual[0]!)} took ${milliseconds(unusual[0]!.ms)}, much more than in other minutes. That is a hint at most, and the report cannot say what made this tick long.`
        : `${tick} Nothing that ran almost only in this minute is large enough to explain it.`;
}

/** The costs of every recorded minute, in their order. Empty with a single minute, which has nothing to be compared with. */
export function costsByMinute({ model, forest, table, picks, samplesPerCost, idealMs }: MinuteInput): MinuteCosts[] {
    const { windows, windowCount, windowStats } = model;
    if (windowCount < 2) {
        return [];
    }
    const total = new Float64Array(windowCount);
    for (let i = 0; i < forest.count; i++) {
        if (forest.cost[i]! > 0) {
            addSelf(total, forest.owners[i]!, forest.index[i]!);
        }
    }
    const costs = picks.map(({ key, samples, cost }) => ({ key, cost, byWindow: costByWindow(forest, samples, windowCount) }));
    const peaks = new Map(minutePeaks(model).peaks.map(({ window, ms }) => [window, ms]));
    const ticks = windows.map((id, window) => {
        const longestMs = peaks.get(window) ?? 0;
        const normalMs = windowStats[String(id)]?.mspt_median ?? 0;
        return { longestMs, long: longestMs >= idealMs * LONG && longestMs >= normalMs * STANDS_OUT, explainsMs: (longestMs - normalMs) * EXPLAINS };
    });
    const rare = windowCount < MIN_MINUTES ? [] : findRareWork(forest, table, samplesPerCost, ticks.map(({ long }) => (long ? ELSEWHERE_LONG : ELSEWHERE)))
        .filter(({ window, ms, nextMs }) => nextMs <= ms * ELSEWHERE || ms >= ticks[window]!.explainsMs);
    const gaps = new Map(findGaps(model).map((gap) => [gap.window, gap]));

    return windows.map((id, window) => {
        const stats = windowStats[String(id)];
        const { longestMs: tickMs, long, explainsMs } = ticks[window]!;
        const gap = gaps.get(window);
        const here = rare.filter((work) => work.window === window);
        const suspects = new Set(long && !gap ? here.filter(({ ms, usualMs, nextMs }) => ms >= explainsMs
            && ms <= tickMs * ROUNDING + 1 / samplesPerCost && Math.max(usualMs, nextMs) <= ms * NEAR_ZERO) : []);
        const unusual = [...here].sort((a, b) => Number(suspects.has(b)) - Number(suspects.has(a)) || b.ms - a.ms).slice(0, MAX_UNUSUAL);
        const others = forest.total - total[window]!;
        return {
            startedAt: stats?.start_time || id * WINDOW_MS,
            costs: total[window]! * samplesPerCost < MIN_SAMPLES ? [] : costs
                .map(({ key, cost, byWindow }) => ({
                    problem: key,
                    percent: (byWindow[window]! / total[window]!) * 100,
                    usualPercent: others > 0 ? ((cost - byWindow[window]!) / others) * 100 : 0,
                    ms: byWindow[window]!,
                }))
                .filter(({ ms }) => ms > 0).sort((a, b) => b.ms - a.ms).slice(0, MAX_COSTS),
            unusual: unusual.map((work) => ({ name: work.name, plugin: work.plugin, ms: work.ms, usualMs: work.usualMs, suspect: suspects.has(work) })),
            text: gap ? `The longest tick of this minute took ${milliseconds(tickMs)}. ${gapText(gap)}` : long ? textOf(tickMs, unusual, suspects) : null,
        };
    });
}
