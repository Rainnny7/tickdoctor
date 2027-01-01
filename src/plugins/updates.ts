/**
 * Looks for newer versions of the plugins and mods of a report on Modrinth and
 * Hangar. It sends their names to those sites, so it only runs when asked for.
 *
 * A report gives a name and a version, nothing that proves which project that
 * is. So a project has to carry exactly that name, and how sure the match is
 * goes with every answer. A wrong match is worse than none.
 *
 * @author Braydon (Rainnny)
 */
import type { PluginOrMod } from '../core/format/types.ts';
import type { Certainty, NewestVersion, PluginUpdate, Site } from '../core/plugins/updates.ts';
import { compareVersions, parseVersion, type PluginVersion } from '../core/plugins/versions.ts';
import type { Platform } from '../core/rules/types.ts';
import { createClient, LookupError, type GetJson } from './http.ts';
import { modrinthBySlug, publishedVersions, searchProjects, type Project, type PublishedVersion, type UpdateTarget } from './sites.ts';

const MAX_PLUGINS = 100;
const AT_ONCE = 4;
const TOTAL_MS = 90_000;
/** Under this many downloads, a project that has the name may well be another one. */
const SMALL: Record<Site, number> = { Modrinth: 10_000, Hangar: 1_000 };
/** A slug match this large needs no search for others of its name. */
const WELL_KNOWN = 100_000;
/** Modules of Fabric's API, which are listed one by one and are no projects. */
const PART_OF_ANOTHER = /^fabric-(?:.+-v\d+|api-base)$/;

export interface UpdateOptions {
    /** For tests. */
    fetch?: typeof fetch;
    totalMs?: number;
    /** The least time between two requests to Hangar. For tests. */
    hangarSpacingMs?: number;
    /** Called as each plugin is done, as the lookup can take more than a minute. */
    onProgress?: (done: number, total: number) => void;
}

interface Installed {
    name: string;
    current: string | null;
}

/** One site's match, with what it says about newer versions. */
interface Match {
    project: Project;
    certainty: Certainty;
    status: 'newer' | 'none newer' | 'cannot compare' | 'no suitable version';
    newest: NewestVersion | null;
}

function installedOf(sources: Record<string, PluginOrMod> | undefined): Installed[] {
    const installed = new Map<string, Installed>();
    for (const [key, { name, version, builtin }] of Object.entries(sources ?? {})) {
        const shown = name || key;
        if (!builtin && !PART_OF_ANOTHER.test(shown)) {
            installed.set(shown.toLowerCase(), { name: shown, current: version || null });
        }
    }
    return [...installed.values()];
}

/** What can be a project's name. Anything else is not sent. */
const sendable = (name: string): boolean => /^[A-Za-z0-9][A-Za-z0-9 _.'+-]{1,63}$/.test(name);

function judge(project: Project, versions: PublishedVersion[], current: string | null, server: string | null, proxy: boolean): Match {
    const read = (text: string, minecraft: string[]): PluginVersion | null => parseVersion(text, server ? [...minecraft, server] : minecraft);
    const same = current === null ? undefined : versions.find((version) => {
        const [a, b] = [read(current, version.minecraft), read(version.number, version.minecraft)];
        return version.number.toLowerCase() === current.toLowerCase() || (a !== null && b !== null && compareVersions(a, b) === 0 && !a.stage === !b.stage);
    });
    const certainty: Certainty = project.downloads < SMALL[project.site] ? 'unsure' : same ? 'sure' : project.downloads >= 10 * SMALL[project.site] ? 'likely' : 'unsure';

    const early = (current !== null && Boolean(parseVersion(current)?.stage)) || same?.stable === false;
    const suitable = versions
        .filter((version) => (early || version.stable) && (proxy || (server !== null && version.minecraft.includes(server))))
        .sort((a, b) => b.date.localeCompare(a.date));
    let newest = suitable[0];
    for (const version of suitable) {
        const [a, b] = [read(version.number, version.minecraft), read(newest!.number, newest!.minecraft)];
        // the latest upload can be a fix for an older line
        if (a && b && compareVersions(a, b) === 1) {
            newest = version;
        }
    }
    if (!newest) {
        return { project, certainty, status: 'no suitable version', newest: null };
    }
    const [a, b] = [current === null ? null : read(current, newest.minecraft), read(newest.number, newest.minecraft)];
    const order = current?.toLowerCase() === newest.number.toLowerCase() ? 0 : a && b ? compareVersions(b, a) : null;
    return {
        project,
        certainty,
        status: order === null ? 'cannot compare' : order > 0 ? 'newer' : 'none newer',
        newest: { version: newest.number, date: newest.date, url: newest.url, site: project.site },
    };
}

const RANKS: Record<Certainty, number> = { sure: 2, likely: 1, unsure: 0 };

/** The surer match of two sites, then the one with a version, then the newer one. Modrinth when all is equal. */
function better(a: Match, b: Match): Match {
    if (a.certainty !== b.certainty) {
        return RANKS[b.certainty] > RANKS[a.certainty] ? b : a;
    }
    if (!a.newest || !b.newest) {
        return a.newest ? a : b;
    }
    const [first, second] = [parseVersion(a.newest.version), parseVersion(b.newest.version)];
    return first && second && compareVersions(second, first) === 1 ? b : a;
}

function describe(plugin: Installed, match: Match, server: string): string {
    const { project, certainty, status, newest } = match;
    const inUse = plugin.current === null ? 'an unknown version' : plugin.current;
    const found = newest ? `${newest.version} (${newest.date}) on ${project.site}` : '';
    const main = {
        'newer': `${plugin.name} ${inUse} is in use, and ${found} is newer and lists ${server}.`,
        'none newer': `${plugin.name} ${inUse} is in use. The newest found for ${server} is ${found}, which is not newer.`,
        'cannot compare': `${plugin.name} ${inUse} is in use and the newest found for ${server} is ${found}. These two cannot be ordered.`,
        'no suitable version': `${plugin.name}: the project on ${project.site} has no version for ${server}.`,
    }[status];
    const doubt = {
        sure: '',
        likely: ' The version in use is not listed there, so check that it is the same project.',
        unsure: ' Unsure: a project of this name can be another one. Check before using it.',
    }[certainty];
    return `${main}${doubt}`;
}

async function checkOne(get: GetJson, plugin: Installed, target: UpdateTarget, bySlug: Map<string, Project>): Promise<PluginUpdate> {
    const none = { name: plugin.name, current: plugin.current, certainty: null, newest: null, projects: [] as string[] };
    const proxy = target.platform === 'velocity' || target.platform === 'bungeecord';
    const minecraft = /^\d+(?:\.\d+){1,2}/.exec(target.minecraft ?? '')?.[0] ?? null;
    const matches: Match[] = [];
    /** Projects of the name that publish nothing this server software can load. */
    const empty: Match[] = [];
    const several: Project[] = [];
    const failures: string[] = [];

    for (const site of ['Modrinth', 'Hangar'] as const) {
        try {
            const known = site === 'Modrinth' ? bySlug.get(plugin.name) : undefined;
            const projects = known && known.downloads >= WELL_KNOWN ? [known] : await searchProjects(get, site, plugin.name, target.platform);
            if (projects.length === 1) {
                const versions = await publishedVersions(get, projects[0]!, target.platform);
                (versions.length ? matches : empty).push(judge(projects[0]!, versions, plugin.current, proxy ? null : minecraft, proxy));
            } else {
                several.push(...projects);
            }
        } catch (error) {
            if (!(error instanceof LookupError)) {
                throw error;
            }
            failures.push(error.message);
        }
    }

    // a site that failed may know of a newer version than the one that answered
    const missed = failures.length ? ` Not every site was checked: ${failures[0]}.` : '';

    // an empty project is the answer only when neither site has more to say
    const found = matches.length || several.length ? matches : empty;
    if (found.length) {
        const match = found.reduce(better);
        // the other site having several of this name leaves doubt about this one too
        const certainty: Certainty = several.length ? 'unsure' : match.certainty;
        const server = proxy ? 'this proxy' : `Minecraft ${minecraft}`;
        const text = !proxy && minecraft === null
            ? `${plugin.name}: found on ${match.project.site}, but the report does not say the Minecraft version, so no version is offered.`
            : describe(plugin, { ...match, certainty }, server);
        return { ...none, status: match.status, certainty, newest: match.newest, projects: [match.project.url], text: `${text}${missed}` };
    }
    if (several.length) {
        return { ...none, status: 'several projects', projects: several.slice(0, 5).map((project) => project.url), text: `${plugin.name}: several projects have this name, so none is picked.${missed}` };
    }
    if (failures.length) {
        return { ...none, status: 'not checked', text: `${plugin.name}: not checked, ${failures[0]}.` };
    }
    return { ...none, status: 'not found', text: `${plugin.name}: not found on Modrinth or Hangar.` };
}

/**
 * Newer versions of the plugins and mods of a report, one entry for each in the
 * order of the report. Call it only when the user asked, as the names are sent to
 * Modrinth and Hangar. Never throws for a site that fails.
 */
export async function checkUpdates(sources: Record<string, PluginOrMod> | undefined, target: { platform: Platform | null; minecraft: string | null }, options: UpdateOptions = {}): Promise<PluginUpdate[]> {
    const installed = installedOf(sources);
    const skipped = (plugin: Installed, why: string): PluginUpdate => ({
        name: plugin.name, current: plugin.current, status: 'not checked', certainty: null, newest: null, projects: [], text: `${plugin.name}: not checked, ${why}.`,
    });
    const { platform, minecraft } = target;
    if (platform === null) {
        return installed.map((plugin) => skipped(plugin, 'the server software is not known'));
    }
    const names = installed.filter(({ name }) => sendable(name)).slice(0, MAX_PLUGINS).map(({ name }) => name);
    const get = createClient({
        fetch: options.fetch ?? fetch,
        deadline: Date.now() + (options.totalMs ?? TOTAL_MS),
        // Hangar allows 20 requests in 5 seconds
        spacing: { 'hangar.papermc.io': options.hangarSpacingMs ?? 250 },
    });
    let bySlug = new Map<string, Project>();
    try {
        bySlug = await modrinthBySlug(get, names, platform);
    } catch (error) {
        // the searches still answer, and say so when they cannot
        if (!(error instanceof LookupError)) {
            throw error;
        }
    }

    const asked = new Set(names);
    const results = installed.map((plugin) => skipped(plugin, sendable(plugin.name) ? `only the first ${MAX_PLUGINS} are looked up` : 'its name cannot be a project name'));
    const queue = installed.map((plugin, i) => ({ plugin, i })).filter(({ plugin }) => asked.has(plugin.name));
    const total = queue.length;
    let done = 0;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        for (let job = queue.shift(); job; job = queue.shift()) {
            results[job.i] = await checkOne(get, job.plugin, { platform, minecraft }, bySlug);
            options.onProgress?.(++done, total);
        }
    }));
    return results;
}
