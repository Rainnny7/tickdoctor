/**
 * Finds plugins and mods of one server that do the same job, from the groups in
 * rules/plugins.yaml.
 *
 * A name is not enough, since anyone can call a plugin "Prism": a class of it in the
 * report has to be in the right package. One whose classes the report does not show
 * is not claimed. A report that names no class of any plugin, such as a health
 * report, leaves only the names, and then the text says so.
 *
 * It only says that two are installed. Whether that costs anything is for the
 * report to measure and for the owner to judge.
 *
 * @author Braydon (Rainnny)
 */
import type { PluginOrMod } from '../format/types.ts';
import { Fields } from '../rules/fields.ts';
import { PLATFORMS, type Platform } from '../rules/types.ts';
import { printable, readYaml, RuleFileError } from '../rules/yaml.ts';

const MAX_GROUPS = 100;
const MAX_PLUGINS = 30;

/** One plugin or mod of a group. */
export interface GroupMember {
    name: string;
    /** Other names it is known by. */
    also: string[];
    /** Where its classes are. Another plugin can have the same name, and never the same package. */
    packages: string[];
    /** An https link to where its name and job can be checked. */
    source: string;
}

/** Plugins or mods that do the same job. */
export interface OverlapGroup {
    id: string;
    job: string;
    platforms: Platform[];
    plugins: GroupMember[];
    why: string;
    action: string;
    checked: string;
}

/** Two or more members of a group that one server runs. */
export interface Overlap {
    id: string;
    job: string;
    /** The names as the report gives them. */
    plugins: string[];
    text: string;
    /** One link for each of the plugins. */
    sources: string[];
    checked: string;
}

/** Reads the groups. Throws a RuleFileError naming the file, group and field. */
export function parseOverlapGroups(text: string, file: string): OverlapGroup[] {
    const name = printable(file, 200);
    const top = new Fields(readYaml(text, file), name);
    const entries = top.groups('groups', MAX_GROUPS);
    top.done();

    const ids = new Set<string>();
    return entries.map((entry, i) => {
        const id = entry instanceof Map ? entry.get('id') : undefined;
        const place = `${name}: group ${typeof id === 'string' ? `"${printable(id)}"` : `number ${i + 1}`}`;
        const group = readGroup(new Fields(entry, place));
        if (ids.has(group.id)) {
            throw new RuleFileError(`${place}, field "id": is used by an earlier group of this file`);
        }
        ids.add(group.id);
        return group;
    });
}

function readGroup(fields: Fields): OverlapGroup {
    const platforms = fields.list('platforms', 20);
    if (platforms.some((platform) => !(PLATFORMS as readonly string[]).includes(platform))) {
        fields.fail('platforms', `must be of: ${PLATFORMS.join(', ')}`);
    }
    const group: OverlapGroup = {
        id: fields.text('id', 80),
        job: fields.text('job', 200),
        platforms: platforms as Platform[],
        plugins: fields.groups('plugins', MAX_PLUGINS).map((entry, i) => readMember(fields.child(entry, `plugins[${i + 1}]`))),
        why: fields.text('why', 500),
        action: fields.text('action', 500),
        checked: fields.date('checked'),
    };
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(group.id)) {
        fields.fail('id', 'must be lower case words joined by hyphens');
    }
    const names = group.plugins.flatMap((member) => [member.name, ...member.also]).map((each) => each.toLowerCase());
    if (group.plugins.length < 2 || new Set(names).size !== names.length) {
        fields.fail('plugins', 'must hold at least two plugins, and no name twice');
    }
    fields.done();
    return group;
}

function readMember(fields: Fields): GroupMember {
    const member: GroupMember = {
        name: fields.text('name', 80),
        also: fields.has('also') ? fields.list('also', 80) : [],
        packages: fields.list('packages', 120),
        source: fields.link('source'),
    };
    fields.done();
    return member;
}

/**
 * The groups of which this server runs two or more. With an unknown platform
 * every group is looked at, as the names alone are telling.
 *
 * @param classSources the plugin of each class the report names one for. Without any, the names decide
 * @param measured the percent of busy time the report shows for a plugin, under its name as the report gives it
 */
export function findOverlaps(groups: OverlapGroup[], sources: Record<string, PluginOrMod> | undefined, platform: Platform | null, measured: ReadonlyMap<string, number> = new Map(), classSources: Record<string, string> = {}): Overlap[] {
    const installed = new Map<string, string>();
    for (const [key, source] of Object.entries(sources ?? {})) {
        if (!source.builtin) {
            const name = source.name || key;
            installed.set(name.toLowerCase(), name);
        }
    }
    const classes = Object.entries(classSources);
    const isIn = (name: string, packages: string[]): boolean =>
        !classes.length || classes.some(([className, source]) => source.toLowerCase() === name.toLowerCase() && packages.some((prefix) => className.startsWith(`${prefix}.`)));
    const costs = new Map([...measured].map(([name, percent]) => [name.toLowerCase(), percent]));
    return groups.flatMap((group) => {
        if (platform !== null && !group.platforms.includes(platform)) {
            return [];
        }
        const found = group.plugins.flatMap((member) => {
            const name = [member.name, ...member.also].map((each) => installed.get(each.toLowerCase())).find((each) => each !== undefined);
            return name === undefined || !isIn(name, member.packages) ? [] : [{ name, source: member.source }];
        });
        if (found.length < 2) {
            return [];
        }
        const names = found.map(({ name }) => name);
        const shown = found.flatMap(({ name }) => {
            const percent = costs.get(name.toLowerCase());
            return percent === undefined ? [] : [`${name} ${Math.round(percent * 10) / 10}%`];
        });
        const list = `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
        const text = [
            `${list} ${names.length === 2 ? 'both' : 'all'} ${group.job}. Check whether you need ${names.length === 2 ? 'both' : 'all of them'}.`,
            group.why,
            group.action,
            ...(classes.length ? [] : ['This goes by the names alone, because the report does not show the code of any plugin. Another plugin can have the same name.']),
            ...(shown.length ? [`Measured in this report, as a share of busy time: ${shown.join(', ')}.`] : []),
        ].join(' ');
        return [{ id: group.id, job: group.job, plugins: names, text, sources: found.map(({ source }) => source), checked: group.checked }];
    });
}
