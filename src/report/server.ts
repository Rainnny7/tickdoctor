/**
 * What a report says about the server itself: its software, machine, memory,
 * settings and plugins, as short text for an agent.
 *
 * @author Braydon (Rainnny)
 */
import { playersText, isAverage } from '../core/result/players.ts';
import type { ReportResult } from '../core/result/index.ts';
import type { Quote } from './lookup.ts';

const number = (value: number): string => (value >= 10 ? value.toFixed(0) : value.toFixed(1));
const size = (bytes: number): string => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${number(bytes / 1024 ** 2)} MB`);

/** The server of a report. `name` quotes what was copied from the report. */
export function serverText({ report, runtime, flags, knownSettings }: ReportResult, name: Quote = (text) => text): string {
    const out: string[] = [];
    const add = (label: string, ...parts: Array<string | null | false | undefined>): void => {
        const known = parts.filter((part): part is string => Boolean(part));
        if (known.length) {
            out.push(`${label}: ${known.join(', ')}`);
        }
    };
    const { platform, players } = report;
    if (platform) {
        add('Platform', platform.type, platform.name && name(platform.name), platform.brand && name(platform.brand),
            platform.version && `version ${name(platform.version)}`, platform.minecraftVersion && `Minecraft ${name(platform.minecraftVersion)}`);
    }
    add('Players', players !== null && playersText(players, isAverage(report)));
    if (runtime) {
        const { java, os, cpu, memory, heap, tps, tickTimes, ping, network } = runtime;
        add('Java', java && name(java.build || java.vendor), java && `version ${name(java.version)}`);
        add('Machine', os && `${name(os.name)} ${name(os.arch)}`, cpu && `${name(cpu.model)} with ${cpu.threads} threads`,
            cpu?.processPercent !== null && cpu && `${number(cpu.processPercent)}% processor used by this process`,
            cpu?.systemPercent !== null && cpu && `${number(cpu.systemPercent)}% by the whole machine`,
            memory && `${size(memory.usedBytes)} of ${size(memory.totalBytes)} memory used`);
        add('Heap', heap && `${size(heap.usedBytes)} used`, heap && `${size(heap.committedBytes)} committed`, heap?.maxBytes !== null && heap && `${size(heap.maxBytes)} at most`);
        add('Ticks', tps && `${tps.last1m.toFixed(2)} TPS${tps.target === null ? '' : ` of ${tps.target}`}`,
            tickTimes && `${number(tickTimes.medianMs)} ms median, ${number(tickTimes.p95Ms)} ms p95, ${number(tickTimes.maxMs)} ms longest`);
        add('Ping', ping && `${number(ping.medianMs)} ms median, ${number(ping.p95Ms)} ms p95`);
        add('Network of the machine', network && `${size(network.receivedBytesPerSecond)}/s in`, network && `${size(network.sentBytesPerSecond)}/s out`);
        add('Uptime', runtime.uptimeMs !== null && `${(runtime.uptimeMs / 3_600_000).toFixed(1)} hours`);
        add('Garbage collector', runtime.collector, ...runtime.collections.map((gc) =>
            `${name(gc.name)} (${gc.kind}) ${number(gc.averageMs)} ms each${gc.everyMs === null ? '' : `, one every ${number(gc.everyMs / 1000)} s`}`));
        add('Memory and collector flags', runtime.memoryFlags.join(' '));
        out.push(...runtime.notes.map((note) => `- ${note.title}. ${note.detail}`));
    } else {
        out.push('This report holds no figures about the machine or Java.');
    }
    if (flags?.changes.length) {
        out.push('', 'Flags to change, from the figures above:', ...flags.changes.map((change) => `- ${change.title}: ${change.edit}. ${change.why}`));
    }
    if (knownSettings?.length) {
        out.push('', 'Settings and game rules:', ...knownSettings.map(({ key, id, world, now }) =>
            `- ${key === null ? id : name(key)}${world === null ? '' : ` for ${name(world)}`} = ${typeof now === 'string' ? name(now) : now}`));
    }
    if (report.plugins.length) {
        out.push('', `Plugins or mods (${report.pluginCount}): ${report.plugins.map(({ name: plugin, version }) => `${name(plugin)}${version === null ? '' : ` ${name(version)}`}`).join(', ')}`);
        if (report.pluginCount > report.plugins.length) {
            out.push(`and ${report.pluginCount - report.plugins.length} more that are not listed`);
        }
    }
    return out.join('\n');
}
