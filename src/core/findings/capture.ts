/**
 * The spark command that would answer what this report cannot.
 *
 * @author Braydon (Rainnny)
 */
import type { SamplerMetadata } from '../format/types.ts';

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

/** The flags that record the same thing again. */
export function modeFlags(metadata: SamplerMetadata): string[] {
    if (metadata.sampler_mode === 'ALLOCATION') {
        return ['--alloc'];
    }
    return metadata.sampler_mode === 'LOCK' ? ['--lock', '--thread *'] : [];
}
