/**
 * What Modrinth and Hangar hold, read from their public APIs into one shape.
 *
 * Only names of plugins and mods are sent. Which software and Minecraft version
 * a server runs is never asked with, so it is filtered here.
 *
 * API docs: https://docs.modrinth.com and https://hangar.papermc.io/api-docs
 *
 * @author Braydon (Rainnny)
 */
import type { Site } from '../core/plugins/updates.ts';
import { cleanText } from '../core/result/clean.ts';
import type { Platform } from '../core/rules/types.ts';
import type { GetJson } from './http.ts';

/** The server a version has to fit. */
export interface UpdateTarget {
    platform: Platform;
    /** Null when the report does not say. Not used for a proxy. */
    minecraft: string | null;
}

/** A project that has the name of an installed plugin or mod. */
export interface Project {
    site: Site;
    /** What the API is asked with. */
    id: string;
    slug: string;
    /** Hangar only. */
    owner: string;
    downloads: number;
    url: string;
}

export interface PublishedVersion {
    number: string;
    /** yyyy-mm-dd. */
    date: string;
    url: string;
    stable: boolean;
    /** The Minecraft versions it lists. Empty for a proxy. */
    minecraft: string[];
}

const MODRINTH = 'https://api.modrinth.com/v2';
const HANGAR = 'https://hangar.papermc.io/api/v1';
/** Modrinth's loaders that a platform can run. */
const LOADERS: Record<Platform, string[]> = {
    paper: ['paper', 'spigot', 'bukkit'],
    folia: ['folia'],
    spigot: ['spigot', 'bukkit'],
    fabric: ['fabric'],
    forge: ['forge'],
    neoforge: ['neoforge'],
    velocity: ['velocity'],
    bungeecord: ['bungeecord', 'waterfall'],
};
/** Hangar has no mods, and does not say per version what runs on Folia or plain Spigot. */
const HANGAR_PLATFORMS: Partial<Record<Platform, string>> = { paper: 'PAPER', velocity: 'VELOCITY', bungeecord: 'WATERFALL' };
/** A project this much larger than the next of its name is the one that is meant. */
const DOMINANT = 100;
const PAGE = 25;
const PAGES = 3;
const MAX_VERSIONS = 3000;

type Entry = Record<string, unknown>;

const object = (value: unknown): Entry => (typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Entry : {});
const objects = (value: unknown): Entry[] => (Array.isArray(value) ? value.map(object) : []);
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const string = (value: unknown): string => (typeof value === 'string' ? value : '');
/** Only such text goes into an address. */
const safe = (text: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$/.test(text);
const day = (value: unknown): string => /^\d{4}-\d{2}-\d{2}/.exec(string(value))?.[0] ?? '';

/** A name without what differs between a plugin's name, its title and its slug. */
const plain = (name: string): string => name.toLowerCase().replace(/[\s_®™©-]/g, '');
const slugOf = (name: string): string => name.toLowerCase().replace(/[\s_]+/g, '-');

/** The projects that fit a name, or the largest alone when it dwarfs the rest. */
function best(projects: Project[]): Project[] {
    const sorted = [...new Map(projects.map((project) => [project.id, project])).values()].sort((a, b) => b.downloads - a.downloads);
    return sorted.length > 1 && sorted[0]!.downloads >= DOMINANT * Math.max(1, sorted[1]!.downloads) ? [sorted[0]!] : sorted;
}

function modrinthProject(entry: Entry, name: string, loaders: string[], platform: Platform): Project | null {
    const id = string(entry['id']) || string(entry['project_id']);
    const slug = string(entry['slug']);
    const kinds = [string(entry['project_type']), ...strings(entry['all_project_types'])];
    const named = plain(slug) === plain(name) || plain(string(entry['title'])) === plain(name);
    if (!named || !safe(id) || !safe(slug) || !kinds.some((kind) => kind === 'mod' || kind === 'plugin') || !loaders.some((loader) => LOADERS[platform].includes(loader))) {
        return null;
    }
    return { site: 'Modrinth', id, slug, owner: '', downloads: Number(entry['downloads']) || 0, url: `https://modrinth.com/project/${slug}` };
}

/** Looks every name up by slug at once, which answers for well known projects without a search each. */
export async function modrinthBySlug(get: GetJson, names: string[], platform: Platform): Promise<Map<string, Project>> {
    const found = new Map<string, Project>();
    for (let i = 0; i < names.length; i += 100) {
        const chunk = names.slice(i, i + 100);
        const slugs = chunk.map(slugOf).filter(safe);
        const projects = objects(await get(`${MODRINTH}/projects?ids=${encodeURIComponent(JSON.stringify(slugs))}`));
        for (const name of chunk) {
            const entry = projects.find((each) => string(each['slug']).toLowerCase() === slugOf(name));
            const project = entry ? modrinthProject(entry, name, strings(entry['loaders']), platform) : null;
            if (project) {
                found.set(name, project);
            }
        }
    }
    return found;
}

/** The projects on a site under this name, for this software. */
export async function searchProjects(get: GetJson, site: Site, name: string, platform: Platform): Promise<Project[]> {
    if (site === 'Modrinth') {
        const hits = objects(object(await get(`${MODRINTH}/search?query=${encodeURIComponent(name)}&limit=20`))['hits']);
        return best(hits.flatMap((hit) => modrinthProject(hit, name, strings(hit['categories']), platform) ?? []));
    }
    const hangar = HANGAR_PLATFORMS[platform];
    if (!hangar) {
        return [];
    }
    const results = objects(object(await get(`${HANGAR}/projects?query=${encodeURIComponent(name)}&limit=${PAGE}`))['result']);
    return best(results.flatMap((entry): Project[] => {
        const namespace = object(entry['namespace']);
        const [slug, owner] = [string(namespace['slug']), string(namespace['owner'])];
        const named = plain(slug) === plain(name) || plain(string(entry['name'])) === plain(name);
        if (!named || !safe(slug) || !safe(owner) || !(hangar in object(entry['supportedPlatforms']))) {
            return [];
        }
        return [{ site, id: slug, slug, owner, downloads: Number(object(entry['stats'])['downloads']) || 0, url: `https://hangar.papermc.io/${owner}/${slug}` }];
    }));
}

/** The published versions of a project that run on this software, for any Minecraft version. */
export async function publishedVersions(get: GetJson, project: Project, platform: Platform): Promise<PublishedVersion[]> {
    const proxy = platform === 'velocity' || platform === 'bungeecord';
    if (project.site === 'Modrinth') {
        const all = objects(await get(`${MODRINTH}/project/${project.id}/version?include_changelog=false`)).slice(0, MAX_VERSIONS);
        return all.flatMap((entry) => {
            const id = string(entry['id']);
            const number = cleanText(string(entry['version_number']), 64);
            const listed = !entry['status'] || entry['status'] === 'listed' || entry['status'] === 'archived';
            if (!number || !safe(id) || !listed || !strings(entry['loaders']).some((loader) => LOADERS[platform].includes(loader))) {
                return [];
            }
            return [{ number, date: day(entry['date_published']), url: `${project.url}/version/${id}`, stable: entry['version_type'] === 'release', minecraft: proxy ? [] : strings(entry['game_versions']) }];
        });
    }

    const hangar = HANGAR_PLATFORMS[platform]!;
    const versions: PublishedVersion[] = [];
    for (let page = 0; page < PAGES; page++) {
        const answer = object(await get(`${HANGAR}/projects/${project.id}/versions?limit=${PAGE}&offset=${page * PAGE}`));
        const results = objects(answer['result']);
        for (const entry of results) {
            const name = string(entry['name']);
            const number = cleanText(name, 64);
            if (number && hangar in object(entry['downloads'])) {
                versions.push({
                    number,
                    date: day(entry['createdAt']),
                    url: `${project.url}/versions/${encodeURIComponent(name)}`,
                    stable: string(object(entry['channel'])['name']).toLowerCase() === 'release',
                    minecraft: proxy ? [] : strings(object(entry['platformDependencies'])[hangar]),
                });
            }
        }
        if (results.length < PAGE) {
            break;
        }
    }
    return versions;
}
