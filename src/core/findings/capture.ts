/**
 * The spark command that would answer what this report cannot.
 *
 * @author Braydon (Rainnny)
 */
import type { SamplerMetadata } from '../format/types.ts';
import { aggregationMode } from '../tree/windows.ts';

/** `/spark`, or what spark calls itself on a proxy or a game client. */
export function sparkCommand(metadata: SamplerMetadata): string {
    const platform = metadata.platform_metadata;
    if (platform?.type === 'CLIENT') {
        return '/sparkc';
    }
    if (platform?.type === 'PROXY') {
        return /velocity/i.test(`${platform.name} ${platform.brand}`) ? '/sparkv' : '/sparkb';
    }
    return '/spark';
}

/** A profiler command that stops and uploads by itself after `seconds`. */
export function profilerCommand(metadata: SamplerMetadata, seconds: number, flags: string[] = []): string {
    return [sparkCommand(metadata), 'profiler start', ...flags, `--timeout ${seconds}`].join(' ');
}

/** What spark uses when no interval is given: milliseconds, or bytes for memory. */
const DEFAULT_INTERVAL = { EXECUTION: 4, ALLOCATION: 524_287 };
/** A thread pattern that can stand in a command and be nothing else. */
const PLAIN_PATTERN = /^(?!.*--)[\w .*+?|()#^$-]{1,80}$/;
const SHORTEST = 60;
const LONGEST = 3600;

/** The command that records what a report recorded, with the same threads, interval, limit and length. */
export function repeatCommand(metadata: SamplerMetadata, seconds: number | null, onlyTickThreads: boolean): { command: string; notes: string[] } {
    const mode = metadata.sampler_mode ?? 'EXECUTION';
    const flags: string[] = mode === 'ALLOCATION' ? ['--alloc'] : mode === 'LOCK' ? ['--lock'] : [];
    const notes: string[] = [];

    const { type, patterns = [] } = metadata.thread_dumper ?? {};
    if (type === 'REGEX' && patterns.length > 0 && patterns.length <= 5 && patterns.every((pattern) => PLAIN_PATTERN.test(pattern))) {
        flags.push('--regex', ...patterns.map((pattern) => `--thread ${pattern}`));
    } else if (type === 'ALL' || !onlyTickThreads) {
        flags.push('--thread *');
        if (type !== 'ALL') {
            notes.push('The command records all threads, because the choice made for this report cannot be repeated. The shares here are per kind of thread, so that changes nothing.');
        }
    }

    const interval = metadata.interval ?? 0;
    if (mode === 'EXECUTION' && interval > 0 && interval / 1000 !== DEFAULT_INTERVAL.EXECUTION) {
        flags.push(`--interval ${interval / 1000}`);
    } else if (mode === 'ALLOCATION' && interval > 0 && interval !== DEFAULT_INTERVAL.ALLOCATION) {
        flags.push(`--interval ${interval}`);
    }
    if (mode === 'EXECUTION' && metadata.sampler_engine === 'JAVA') {
        flags.push('--force-java-sampler');
    }
    const slow = aggregationMode(metadata);
    if (slow.kind === 'ticks-over') {
        flags.push(`--only-ticks-over ${Math.round(slow.thresholdMs)}`);
    }

    const length = Math.round(seconds ?? 600);
    if (length < SHORTEST) {
        notes.push(`This report covers only ${length} seconds. Record a new one before the change too, with the same command, or chance decides the comparison.`);
    } else if (length > LONGEST * 1.05) {
        notes.push('spark keeps one hour at most, so the new recording is an hour long.');
    }
    return { command: profilerCommand(metadata, length < SHORTEST ? 300 : Math.min(LONGEST, length), flags), notes };
}

/** The flags that record the same thing again. */
export function modeFlags(metadata: SamplerMetadata): string[] {
    if (metadata.sampler_mode === 'ALLOCATION') {
        return ['--alloc'];
    }
    return metadata.sampler_mode === 'LOCK' ? ['--lock', '--thread *'] : [];
}
