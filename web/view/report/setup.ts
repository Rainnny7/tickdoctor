/**
 * The measurements behind a result, closed at first: they are for people who know
 * what they look for.
 *
 * @author Braydon (Rainnny)
 */
import type { ReportResult, Share } from '../../../src/core/result/types.ts';
import { fold, h, list, prose, table, type Child } from '../dom.ts';
import { bytes, count, duration, ms, percent, plural } from '../format.ts';

const seconds = (value: number): string => `${count(value / 1000)} s`;
const shares = (title: string, parts: Share[]): Child => parts.length > 0 && fold(title, () => table(title, ['Name', 'Share'], parts.map(({ name, percent: share }) => [h('code', {}, name), percent(share)])));

/** Whether the report says anything about how the server is set up. */
export const hasSetup = ({ runtime, flags, knownSettings, report }: ReportResult): boolean =>
    Boolean(runtime || flags || knownSettings?.length || report.plugins.length);

/** What is inside the part on the setup, in one line. */
export function setupText({ runtime, flags, knownSettings, report }: ReportResult): string {
    return [
        runtime && `machine, ${runtime.java ? `Java ${runtime.java.version}` : 'Java'}`,
        flags?.changes.length ? `${plural(flags.changes.length, 'startup flag')} to change or consider` : null,
        knownSettings?.length ? plural(knownSettings.length, 'setting') : null,
        report.plugins.length ? `${report.pluginCount} ${report.pluginCount === 1 ? 'plugin or mod' : 'plugins or mods'}` : null,
    ].filter((fact) => typeof fact === 'string').join(', ').replace(/^m/, 'M');
}

/** The machine, Java and its flags, and the settings and plugins the report lists. */
export function setupView({ runtime, flags, knownSettings, report }: ReportResult, disk: string | null): Child {
    const facts: Array<[string, string | null | false | undefined]> = runtime ? [
        ['Processor', runtime.cpu && `${runtime.cpu.model || 'unknown model'}, ${runtime.cpu.threads} threads`],
        ['Processor use', runtime.cpu?.processPercent != null && `${percent(runtime.cpu.processPercent)} by this process${runtime.cpu.systemPercent !== null ? `, ${percent(runtime.cpu.systemPercent)} in all` : ''}`],
        ['Memory of the machine', runtime.memory && `${bytes(runtime.memory.usedBytes)} of ${bytes(runtime.memory.totalBytes)} used`],
        ['Memory of Java', runtime.heap && `${bytes(runtime.heap.usedBytes)}${runtime.heap.maxBytes !== null ? ` of ${bytes(runtime.heap.maxBytes)}` : ''} used`],
        ['Disk', disk],
        ['Java', runtime.java && `${runtime.java.version} (${runtime.java.vendor})`],
        ['System', runtime.os && `${runtime.os.name} ${runtime.os.arch}`],
        ['Running for', runtime.uptimeMs !== null && duration(runtime.uptimeMs)],
    ] : [];
    const known = facts.filter((fact): fact is [string, string] => Boolean(fact[1]));
    return [
        runtime && fold('Machine and Java', () => [
            h('dl', { class: 'facts' }, known.map(([name, value]) => [h('dt', {}, name), h('dd', {}, value)])),
            runtime.collections.length > 0 && table('Garbage collection', ['Garbage collector', 'Times', 'Average', 'Every'], runtime.collections.map(({ name, kind, count: times, averageMs, everyMs }) =>
                [`${name}${kind === 'concurrent' ? ' (beside the server)' : ''}`, count(times), ms(averageMs), everyMs !== null ? seconds(everyMs) : '-'])),
            runtime.notes.length > 0 && h('ul', { class: 'causes' }, runtime.notes.map(({ title, detail }) => h('li', {}, h('strong', {}, prose(title)), h('p', {}, prose(detail))))),
        ]),
        flags && (flags.changes.length > 0 || flags.kept.length > 0) && fold(`Java startup flags${flags.changes.length ? `: ${flags.changes.length} to change or consider` : ''}`, () => [
            flags.changes.length > 0 && h('ul', { class: 'causes' }, flags.changes.map(({ level, title, edit, why, cost }) => h('li', {},
                h('strong', {}, `${level === 'consider' ? 'Consider: ' : ''}${title}`), h('p', {}, h('code', {}, edit)), h('p', {}, why), h('p', { class: 'quiet' }, cost)))),
            flags.kept.length > 0 && [h('p', {}, 'Fine as they are:'), h('ul', {}, flags.kept.map(({ flag, why }) => h('li', {}, h('code', {}, flag), ` ${why}`)))],
        ]),
        knownSettings && knownSettings.length > 0 && fold('Settings the report shows', () => table('Settings', ['Setting', 'World', 'Value'],
            knownSettings.map(({ id, key, world, now }) => [h('code', {}, key ?? id), world ?? 'all', h('code', {}, String(now))]), [1])),
        report.plugins.length > 0 && fold(`Plugins or mods (${report.pluginCount})`, () => list(report.plugins.map(({ name, version }) => `${name}${version !== null ? ` ${version}` : ''}`), 'columns')),
    ];
}

/** Threads, owners and methods, and who allocates memory. */
export function codeView({ details, allocation }: ReportResult): Child {
    return [
        details && [
            fold(`Threads (${details.threadCount})`, () => table('Threads', ['Thread', 'Active', 'Working', 'Blocked', 'Unclear'],
                details.threads.map(({ name, threadCount, activeMs, runningMs, blockedMs, unclearMs }) => [`${name}${threadCount > 1 ? ` (${threadCount})` : ''}`, ...[activeMs, runningMs, blockedMs, unclearMs].map(seconds)]))),
            shares('Whose code ran', details.owners),
            details.methods.length > 0 && fold('Most expensive methods', () => [
                h('p', { class: 'quiet' }, 'Of the active time of all threads, with the library code each method called.'),
                table('Methods', ['Method', 'Owner', 'Share', 'Per tick'], details.methods.map(({ name, owner, percent: share, msPerTick, state }) =>
                    [[h('code', {}, name), state !== 'running' && h('small', {}, state === 'blocked' ? ' waiting' : ' maybe waiting')], owner ?? '', percent(share), msPerTick !== null ? ms(msPerTick) : '-']), [1]),
            ]),
        ],
        allocation && [
            shares('Whose code allocated memory', allocation.owners),
            allocation.sites.length > 0 && fold('Where most memory was allocated', () => table('Allocations', ['Method', 'Owner', 'Share', 'Size'],
                allocation.sites.map(({ method, owner, percent: share, bytes: size }) => [h('code', {}, method), owner, percent(share), bytes(size)]), [1])),
        ],
    ];
}
