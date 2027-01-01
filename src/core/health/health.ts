/**
 * Judges a health report, which spark makes with `/spark health upload`: the
 * server's own figures of one moment, without a recording of what ran.
 *
 * It can say that a server is slow, and whether the machine explains it. It can
 * never say which code is slow, so it always ends in the recording to make next.
 *
 * @author Braydon (Rainnny)
 */
import { profilerCommand } from '../findings/capture.ts';
import type { Capture, FindingsResult, Verdict } from '../findings/types.ts';
import { findMachineCauses } from '../findings/machine/index.ts';
import { findCrowds } from '../findings/places/index.ts';
import { judge } from '../findings/verdict.ts';
import type { HealthData, Model, SamplerMetadata } from '../format/types.ts';
import { targetOf } from '../rules/index.ts';
import { describeEnvironment, type Environment } from '../runtime/environment.ts';
import { stateOf, type ServerState, type StateSettings } from './state.ts';

/** From these parts of the disk in use spark's own viewer warns, first in yellow and then in red. */
const DISK_FILLING = 0.8;
const DISK_FULL = 0.95;
/** The same for the ping, in ms. */
const PING_RAISED = 100;
const PING_HIGH = 200;
const GIGABYTE = 1024 ** 3;

/** Something beside the tick that needs attention. */
export interface HealthConcern {
    id: 'disk-nearly-full' | 'disk-filling-up' | 'high-ping' | 'raised-ping';
    title: string;
    advice: string;
}

/** What a health report says. */
export interface HealthReport {
    /** The report in the shape of a profile without threads. */
    model: Model;
    environment: Environment | null;
    /** The verdict and the causes in the machine. There are never ranked problems. */
    findings: FindingsResult;
    /** Bytes of the disk the server is on. */
    disk: { used: number; total: number } | null;
    concerns: HealthConcern[];
    state: ServerState;
}

/** A profile that recorded nothing, for judging a server by its own figures. */
export function modelWithoutThreads({ metadata = {}, time_window_statistics: windowStats = {} }: HealthData): Model {
    const windows = Object.keys(windowStats).map(Number).sort((a, b) => a - b);
    return {
        windows, windowCount: windows.length, threads: [], frames: new Map(), totalByWindow: new Float64Array(windows.length),
        total: 0, mode: 'EXECUTION', metadata, windowStats, classSources: {},
    };
}

/** The recording that shows what this report cannot. */
function nextRecording(metadata: SamplerMetadata, verdict: Verdict): Capture {
    const longer = profilerCommand(metadata, 600);
    if (verdict.level === 'overloaded') {
        return { why: 'To see which code is slow, record while players are on and it lags:', command: longer };
    }
    if (verdict.level === 'spikes') {
        return verdict.pattern?.kind === 'once'
            ? { why: 'To see what caused the freeze, leave this running until it comes back. It keeps only the slow ticks:', command: verdict.capture?.command ?? longer }
            : { why: 'To see what the slow ticks do, record only those while it lags:', command: verdict.capture?.command ?? longer };
    }
    return { why: verdict.level === 'healthy' ? 'If it lags at another time, record at that time:' : 'To see what costs time, record while it runs badly:', command: longer };
}

function concernsOf(disk: HealthReport['disk'], environment: Environment | null): HealthConcern[] {
    const concerns: HealthConcern[] = [];
    const used = disk ? disk.used / disk.total : 0;
    if (disk && used >= DISK_FILLING) {
        const full = used >= DISK_FULL;
        concerns.push({
            id: full ? 'disk-nearly-full' : 'disk-filling-up',
            title: `The disk is ${(used * 100).toFixed(0)}% full, with ${((disk.total - disk.used) / GIGABYTE).toFixed(1)} GB left`,
            advice: full
                ? 'Free some space now. On a full disk the server cannot save its worlds, and what players did is lost. Old backups, logs and heap dumps are the usual large files.'
                : 'Plan for more space. On a full disk the server cannot save its worlds. Old backups, logs and heap dumps are the usual large files.',
        });
    }
    const ping = environment?.ping?.median ?? 0;
    if (ping >= PING_RAISED) {
        concerns.push({
            id: ping >= PING_HIGH ? 'high-ping' : 'raised-ping',
            title: `Half of the players have a ping of ${ping.toFixed(0)} ms or more`,
            advice: 'Players feel this as lag even when every tick is on time. It comes from the distance to the server or from the network, and no server setting makes up for it.',
        });
    }
    return concerns;
}

/** Judges a health report. Give it what `safeReport` returned. */
export function judgeHealth(data: HealthData, settings: StateSettings): HealthReport {
    const model = modelWithoutThreads(data);
    const { metadata } = model;
    // no recording was made, so what it lacks says nothing
    const described = describeEnvironment(metadata, { hasNativeSymbols: true, engine: 'ASYNC' });
    const environment = described && { ...described, findings: described.findings.filter(({ id }) => id !== 'async-engine-unavailable') };
    const regions = targetOf(model).platform === 'folia';
    const judged = judge(model, environment, regions);
    const proxy = metadata.platform_metadata?.type === 'PROXY';
    const verdict: Verdict = { ...judged, headline: proxy ? 'A proxy has no ticks, so there is no tick rate to judge.' : judged.headline, capture: null };
    const findings: FindingsResult = {
        measure: 'time',
        verdict,
        suspect: null,
        slowdown: null,
        capacity: null, nextStep: null, minutes: [], rhythm: null,
        crowds: findCrowds(metadata.platform_statistics?.world),
        answerable: {
            ok: false,
            samples: null,
            message: 'A health report cannot say which code, plugin or mod is slow: it holds the figures of the server and no recording of what ran.',
            capture: nextRecording(metadata, judged),
        },
        recorded: null,
        main: null,
        others: [],
        machine: findMachineCauses(model, environment, verdict),
        limits: [],
    };
    const { used = 0, total = 0 } = metadata.system_statistics?.disk ?? {};
    const disk = total > 0 && used > 0 && used <= total ? { used, total } : null;
    return { model, environment, findings, disk, concerns: concernsOf(disk, environment), state: stateOf(model, findings, settings) };
}

