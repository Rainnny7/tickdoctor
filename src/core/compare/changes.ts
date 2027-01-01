/**
 * What was set up differently between two reports of one server: plugins,
 * settings, memory flags, Java, the server software and the machine. What a
 * report does not hold is unknown, so it never counts as removed or changed.
 *
 * @author Braydon (Rainnny)
 */
import { compareVersions, parseVersion } from '../plugins/versions.ts';
import { reportText, reportTextOrNull } from '../result/text.ts';
import type { Change, KnownSetting, ReportResult, ReportText } from '../result/types.ts';

export type { Change };

/** The name under which a change of the target tick rate is listed. */
export const TARGET_TICK_RATE = 'target tick rate';

type Value = Change['before'];

const change = (what: Change['what'], before: Value, after: Value, more: Partial<Change> = {}): Change =>
    ({ what, kind: 'changed', name: null, setting: null, world: null, before, after, newer: null, ...more });

/** A change of one value, where both reports have it. */
const differs = (what: Change['what'], before: Value | undefined, after: Value | undefined): Change[] =>
    before === null || before === undefined || after === null || after === undefined || before === after ? [] : [change(what, before, after)];

/** Ticks a second the server aims for, which the game rules of the vanilla `/tick rate` and some forks can change. */
const targetOf = ({ findings }: ReportResult): number | null => findings?.verdict.numbers.targetTps ?? null;

function serverChanges(before: ReportResult, after: ReportResult): Change[] {
    const old = before.report.platform;
    const now = after.report.platform;
    const [oldCpu, newCpu] = [before.runtime?.cpu, after.runtime?.cpu];
    return [
        ...differs('server-software', old?.brand ?? old?.name, now?.brand ?? now?.name),
        ...differs('server-version', old?.version, now?.version),
        ...differs('minecraft-version', old?.minecraftVersion, now?.minecraftVersion),
        ...differs('processor', oldCpu?.model || null, newCpu?.model || null),
        ...differs('processor-threads', oldCpu?.threads || null, newCpu?.threads || null),
        ...differs('java-version', before.runtime?.java?.version || null, after.runtime?.java?.version || null),
        ...differs('collector', reportTextOrNull(before.runtime?.collector), reportTextOrNull(after.runtime?.collector)),
        ...differs('maximum-heap', before.runtime?.heap?.maxBytes, after.runtime?.heap?.maxBytes),
        ...differs('setting', targetOf(before), targetOf(after)).map((found) => ({ ...found, name: reportText(TARGET_TICK_RATE) })),
    ];
}

/** `-Xmx4G` is `Xmx`, and `-XX:+UseG1GC` is `UseG1GC`. */
const flagName = (flag: string): string => /^-(?:XX:[+-]?)?(Xm[xsn]|Xss|\w+)/.exec(flag)?.[1] ?? flag;

function flagChanges(before: ReportResult, after: ReportResult): Change[] {
    const [old, now] = [before.runtime?.memoryFlags ?? [], after.runtime?.memoryFlags ?? []];
    // no flag at all is also what a report without startup arguments gives
    if (!old.length || !now.length) {
        return [];
    }
    // the last of a flag given twice is the one Java uses
    const byName = (flags: string[]): Map<string, string> => new Map(flags.map((flag) => [flagName(flag), flag]));
    const [oldFlags, newFlags] = [byName(old), byName(now)];
    return [...new Set([...oldFlags.keys(), ...newFlags.keys()])].sort().flatMap((name) => {
        const [was, is] = [oldFlags.get(name), newFlags.get(name)];
        if (was === is) {
            return [];
        }
        const kind = was === undefined ? 'added' : is === undefined ? 'removed' : 'changed';
        return [change('memory-flag', reportTextOrNull(was), reportTextOrNull(is), { kind, name: reportText(name) })];
    });
}

function pluginChanges(before: ReportResult, after: ReportResult): Change[] {
    const [old, now] = [before.report, after.report];
    // a list without any plugin is how a platform that names none looks
    if (!old.plugins.length || !now.plugins.length) {
        return [];
    }
    const oldPlugins = new Map(old.plugins.map((plugin) => [plugin.name, plugin.version]));
    const newPlugins = new Map(now.plugins.map((plugin) => [plugin.name, plugin.version]));
    const minecraft = [old.platform?.minecraftVersion, now.platform?.minecraftVersion].filter((version) => typeof version === 'string');
    // a cut list cannot prove that a plugin was not there
    const wholeBefore = old.pluginCount <= old.plugins.length;
    const wholeAfter = now.pluginCount <= now.plugins.length;
    return [...new Set([...oldPlugins.keys(), ...newPlugins.keys()])].sort().flatMap((name) => {
        const was = oldPlugins.get(name);
        const is = newPlugins.get(name);
        if (was === undefined) {
            return wholeBefore ? [change('plugin', null, is ?? null, { kind: 'added', name })] : [];
        }
        if (is === undefined) {
            return wholeAfter ? [change('plugin', was, null, { kind: 'removed', name })] : [];
        }
        if (was === null || is === null || was === is) {
            return [];
        }
        const [oldVersion, newVersion] = [parseVersion(was, minecraft), parseVersion(is, minecraft)];
        const order = oldVersion && newVersion ? compareVersions(newVersion, oldVersion) : null;
        return [change('plugin', was, is, { name, newer: order ? order > 0 : null })];
    });
}

const settingKey = ({ id, world }: KnownSetting): string => JSON.stringify([id, world]);

/** Only settings and worlds that both reports have a value for. */
function settingChanges(before: ReportResult, after: ReportResult): Change[] {
    const old = new Map((before.knownSettings ?? []).map((setting) => [settingKey(setting), setting]));
    const now = new Map((after.knownSettings ?? []).map((setting) => [settingKey(setting), setting]));
    return [...now].flatMap(([key, { id, world, key: name, now: value }]) => {
        const was = old.get(key);
        return was === undefined || was.now === value ? [] : [change('setting', was.now, value, { name, setting: id, world })];
    });
}

/** What was set up differently in `after`, the later of two reports of one server. */
export function changesBetween(before: ReportResult, after: ReportResult): Change[] {
    return [...serverChanges(before, after), ...flagChanges(before, after), ...pluginChanges(before, after), ...settingChanges(before, after)];
}
