/**
 * Is there a problem with this proxy? A proxy has no ticks, so the answer comes
 * from its threads: who keeps the network threads waiting, and how full they are.
 *
 * Nobody publishes limits for these figures. Every limit here is a judgement, set
 * well away from what a healthy proxy showed in test recordings, and none of them
 * is a known border between good and bad.
 *
 * @author Braydon (Rainnny)
 */
import type { Environment } from '../../runtime/environment.ts';
import type { Model } from '../../format/types.ts';
import { profilerCommand } from '../capture.ts';
import { proxyStops } from '../machine/pauses.ts';
import type { Verdict, VerdictLevel, VerdictNumbers } from '../types.ts';
import type { ProxyLoad } from './load.ts';
import type { ProxyFigures } from './types.ts';

/** Judgement: waits of a plugin on network threads, as part of one thread's time. Low, because there should be none. */
export const BLOCKED_SHARE = 0.01;
/** Judgement: the same for a plugin that handles events on threads of its own, where only that login or ping waits. */
export const SLOW_HANDLER_SHARE = 0.05;
/** Judgement: a network thread that works this much has little left for a busier moment. */
const FULL_SHARE = 0.8;
/** Judgement: work of one plugin on network threads, as part of one thread's time. */
const PLUGIN_WORK_SHARE = 0.5;
/** Judgement: below this, spark's samples are too rough to quote the share as exact. */
const NEARLY_IDLE = 0.1;
/** Judgement: with this much of the machine in use, threads have to queue for a core. */
export const MACHINE_FULL = 0.95;
/** Judgement: this much of the machine used by others is worth telling. */
const OTHERS_SHARE = 0.25;

const NO_TICKS: VerdictNumbers = { tps1m: null, tps5m: null, targetTps: null, medianMs: null, p95Ms: null, maxMs: null, idealMs: null, worstWindowMs: null, medianDeviationMs: null };

const percent = (value: number): string => `${Math.round(value * 100)}%`;
const seconds = (ms: number): string => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;

const isWaterfall = ({ metadata }: Model): boolean => /waterfall/i.test(`${metadata.platform_metadata?.name} ${metadata.platform_metadata?.brand}`);

/** How much of their time the network threads worked, and what an average of several cannot show. */
function workOf({ loops, combined, loopMs, awakeMs, fullest }: ProxyLoad): string[] {
    if (loops === 0) {
        return ['no thread that carries players shows in the recording, which fits a proxy without connections'];
    }
    const average = awakeMs / (loops * loopMs);
    const who = loops === 1 ? 'the network thread' : `the ${loops} network threads`;
    const work = average < NEARLY_IDLE
        ? `${who} ${loops === 1 ? 'was' : 'were'} nearly idle, with less than ${percent(NEARLY_IDLE)} of the time spent working`
        : `${who} worked ${percent(average)} of the time${loops === 1 ? '' : ' on average'}`;
    if (loops === 1) {
        return [work];
    }
    if (!combined) {
        return [fullest >= NEARLY_IDLE ? `${work}, the busiest one ${percent(fullest)}` : work];
    }
    return [work, awakeMs < loopMs * FULL_SHARE
        ? 'spark shows them as one, but together they worked less than a single full thread would, so none was full for the whole recording'
        : `spark shows them as one, so this is an average: one full thread among ${loops} would add only ${percent(1 / loops)} to it`];
}

/**
 * Judges a proxy. Without `load` there was no recording, only the figures of a
 * health report, which cannot answer this.
 */
export function judgeProxy(model: Model, environment: Environment | null, load: ProxyLoad | null): Verdict {
    const { metadata } = model;
    const endOfLife = isWaterfall(model)
        ? ['Waterfall has reached its end of life and gets no more fixes. Move to a proxy that is still maintained before you spend time on tuning it']
        : [];
    if (!load) {
        return {
            level: 'unknown', headline: 'A proxy has no ticks, so there is no tick rate to judge.', reasons: endOfLife,
            numbers: NO_TICKS, pattern: null, capture: null, proxy: null,
        };
    }
    const { loops, combined, loopMs, awakeMs, fullest, busiestPlugin, blocked, slowHandlers, handlerMs } = load;
    const allMs = loops * loopMs;
    const blockedMs = blocked.reduce((all, { ms }) => all + ms, 0);
    const figures: ProxyFigures = {
        cause: null,
        networkThreads: loops,
        combined,
        awakePercent: allMs > 0 ? (awakeMs / allMs) * 100 : null,
        blockedPercent: allMs > 0 ? (blockedMs / allMs) * 100 : null,
        plugin: null,
        method: null,
    };
    const work = workOf(load);
    const separate = { why: 'To see each network thread on its own, record again while players are on:', command: profilerCommand(metadata, 600, ['--not-combined']) };
    const verdict = (level: VerdictLevel, headline: string, reasons: string[], found: Partial<ProxyFigures> = {}, capture: Verdict['capture'] = null): Verdict => ({
        level, headline, reasons: [...endOfLife, ...reasons], numbers: NO_TICKS, pattern: null, capture, proxy: { ...figures, ...found },
    });

    const [blocker] = blocked;
    if (blocker && blockedMs >= loopMs * BLOCKED_SHARE) {
        const several = blocked.length > 1 ? ` (${blocked.length} plugins did, and this is the largest)` : '';
        return verdict('problem', `A plugin holds up players: ${blocker.plugin} waits on network threads.${several}`, [
            `it waited in ${blocker.method} for ${seconds(blocker.ms)}, which is ${percent(blocker.ms / allMs)} of the time of all network threads`,
            `each network thread carries many players, and all of them wait while one plugin does`,
            ...work,
            ...(awakeMs < allMs * NEARLY_IDLE ? ['the processor is not the problem here: a thread that waits does not use it'] : []),
        ], { cause: 'blocked-network-thread', plugin: blocker.plugin, method: blocker.method });
    }
    const pluginWork = busiestPlugin && busiestPlugin.ms >= loopMs * PLUGIN_WORK_SHARE ? busiestPlugin : null;
    const byPlugin = pluginWork
        ? [`${pluginWork.plugin} is ${percent(pluginWork.ms / awakeMs)} of that work, most of it in ${pluginWork.method}`] : [];
    // the average of several says something certain only when all of them are full
    if (fullest >= FULL_SHARE) {
        return verdict('overloaded', combined && loops > 1 ? 'Overloaded: the network threads have hardly any time left.' : 'Overloaded: a network thread has hardly any time left.',
            [...work, ...byPlugin, 'players on a full thread wait for each other, however idle the rest of the machine is'],
            { cause: 'full-network-thread', plugin: pluginWork?.plugin ?? null, method: pluginWork?.method ?? null });
    }
    if (pluginWork) {
        return verdict('problem', `A plugin does heavy work on network threads: ${pluginWork.plugin}.`, [
            `it worked ${seconds(pluginWork.ms)} there, ${percent(pluginWork.ms / awakeMs)} of all their work, most of it in ${pluginWork.method}`,
            'each network thread carries many players, and all of them wait while the plugin works',
            ...work,
        ], { cause: 'plugin-on-network', plugin: pluginWork.plugin, method: pluginWork.method }, combined ? separate : null);
    }
    const [slowest] = slowHandlers;
    if (slowest && slowest.ms >= handlerMs * SLOW_HANDLER_SHARE) {
        return verdict('problem', `A plugin is slow to handle events, and single players wait for it: ${slowest.plugin}.`, [
            `it waited in ${slowest.method} for ${seconds(slowest.ms)}, on threads of its own`,
            'this holds up the one login, ping or other event it handles, and not the players who are already online',
            'the report has the sum of these waits, not how many there were or how long each one took',
            ...work,
        ], { cause: 'slow-handler', plugin: slowest.plugin, method: slowest.method });
    }
    const { system = null, process = null } = environment?.cpu ?? {};
    if (system !== null && system >= MACHINE_FULL) {
        const others = process !== null && system - process >= OTHERS_SHARE;
        return verdict('problem', `The machine has no processor time left${others ? ', and it is not the proxy that uses it' : ''}.`, [
            `the processor was ${percent(system)} busy${process !== null ? `, ${percent(process)} of it with this proxy` : ''}`,
            'threads have to queue for a core, so packets can wait although the proxy has little to do',
            ...work,
        ], { cause: 'machine-busy' });
    }
    const stops = environment ? proxyStops(environment) : [];
    if (stops.length > 0) {
        return verdict('problem', 'Java stops the whole proxy too long or too often to clean its memory.', [
            'each stop delays every player at once. The figures are below',
            ...work,
        ], { cause: 'collector' });
    }
    if (loops === 0 && !load.networkRecorded) {
        return verdict('unknown', 'The recording has no network threads, so it cannot say whether players are held up.', [], {},
            { why: 'Record all threads:', command: profilerCommand(metadata, 600, ['--thread *']) });
    }
    if (combined && awakeMs >= loopMs * FULL_SHARE) {
        return verdict('unknown', 'No plugin holds players up, but a full network thread could hide in this recording.', work, {}, separate);
    }
    return verdict('healthy', 'No sign of a problem in this recording.', [
        ...work,
        ...(loops > 0 ? ['no plugin kept them waiting for long'] : []),
        'if players still lag, record at that time, and look at the server they are on: a report of the proxy cannot show that one',
    ]);
}
