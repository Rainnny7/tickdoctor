/**
 * Reads the settings files a report carries.
 *
 * spark stores each file as JSON text under its name. Paper's own files are one
 * entry, `paper/`, that holds `global.yml`, `world-defaults.yml` and one file per
 * world, and forks do the same under their name. All of it is private and none of
 * it can be trusted, so callers ask for single keys and only get plain values.
 *
 * @author Braydon (Rainnny)
 */
import type { SettingValue } from '../types.ts';

/** A setting as one world, or every other world, has it. */
export interface WorldValue {
    /** Null for the value all worlds share. */
    world: string | null;
    file: string;
    key: string;
    value: SettingValue;
}

/** What one place in a file holds. */
export type PlaceContent =
    | { found: true; shared: SettingValue | null; worlds: WorldValue[] }
    | { found: false; reason: string };

/** The settings files of one report. */
export interface SettingsFiles {
    /** Whether the report holds any file at all. */
    any: boolean;
    /** The values at a path of a file, named the way the server folder names it. */
    read(file: string, path: string): PlaceContent;
    /** Every key with a value in the files only this fork has. */
    forkKeys(): Array<{ file: string; path: string[]; value: unknown }>;
}

type Tree = Record<string, unknown>;

/** Real files stay far below this, and a report is written by a stranger. */
const MAX_LENGTH = 1_000_000;
const MAX_DEPTH = 12;
const MAX_KEYS = 5000;
/** Worlds beyond these are left out. A minigame server can have hundreds. */
const MAX_WORLDS = 200;
const COMMON_FILES = /^(server\.properties|bukkit\.yml|spigot\.yml|paper\.yml|paper\/|plugins\/.*)$/i;
/** `config/paper-world-defaults.yml` is `world-defaults.yml` of the entry `paper/`. */
const GROUPED = /^config\/([\w]+)-(global|world-defaults)\.yml$/;
const WORLD_SECTION = 'world-settings.default.';
const SAFE_KEY = /^[\w-]{1,60}$/;

const isTree = (value: unknown): value is Tree => typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (tree: unknown, key: string): unknown => (isTree(tree) && Object.hasOwn(tree, key) ? tree[key] : undefined);

const PLAYER_ID = /[\da-f]{8}-?(?:[\da-f]{4}-?){3}[\da-f]{12}/gi;
/** World names are free text, so only visible characters of a usual folder name stay, and never the id of a player it belongs to. */
export const worldName = (name: string): string => name.replace(/[^\p{L}\p{N} _.,:/-]|\p{Default_Ignorable_Code_Point}/gu, '?').replace(PLAYER_ID, '(id)').slice(0, 40);

/**
 * A value that is safe to show: a number, a switch, or one short word such as
 * `10s` where the setting takes words. Any other text stays private.
 */
export function plainValue(value: unknown, usual: SettingValue): SettingValue | null {
    if (typeof value === 'boolean') {
        return value;
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? value : null;
    }
    if (typeof value !== 'string') {
        return null;
    }
    if (/^-?\d{1,12}(\.\d{1,6})?$/.test(value)) {
        return Number(value);
    }
    if (value === 'default') {
        return value;
    }
    // words are only shown in the shape the setting's own default has
    const shape = typeof usual !== 'string' ? null : /^\d+[a-z]+$/.test(usual) ? /^\d{1,6}[a-z]{1,2}$/ : /^[A-Z_]+$/.test(usual) ? /^[A-Z][A-Z_]{1,30}$/ : null;
    return shape?.test(value) ? value : null;
}

/** Opens the files of a report. Each is parsed when it is first asked for. */
export function openSettings(files: Record<string, string> | undefined): SettingsFiles {
    const names = Object.keys(files ?? {});
    const parsed = new Map<string, Tree | string>();

    /** The content of a file, or why it cannot be read. */
    const open = (name: string): Tree | string => {
        let content = parsed.get(name);
        if (content === undefined) {
            content = parse(files, name);
            parsed.set(name, content);
        }
        return content;
    };

    const valueAt = (tree: unknown, path: string): unknown => {
        const whole = own(tree, path);
        return whole !== undefined ? whole : path.split('.').reduce<unknown>(own, tree);
    };

    return {
        any: names.length > 0,

        read(file, path) {
            const grouped = GROUPED.exec(file);
            const content = open(grouped ? `${grouped[1]}/` : file);
            if (typeof content === 'string') {
                return { found: false, reason: content === '' ? `the report does not hold ${file}` : content };
            }
            const worlds: WorldValue[] = [];
            const add = (world: string, where: string, key: string, value: unknown): void => {
                if (worlds.length < MAX_WORLDS && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')) {
                    worlds.push({ world: worldName(world), file: where, key, value });
                }
            };
            let shared: unknown;
            if (grouped) {
                const main = own(content, `${grouped[2]}.yml`);
                if (!isTree(main)) {
                    return { found: false, reason: `the report does not hold ${file}` };
                }
                shared = valueAt(main, path);
                for (const [name, tree] of Object.entries(content)) {
                    if (grouped[2] === 'world-defaults' && name !== 'global.yml' && name !== 'world-defaults.yml') {
                        add(name.replace(/\.yml$/, ''), `${grouped[1]}-world.yml`, path, valueAt(tree, path));
                    }
                }
            } else {
                shared = valueAt(content, path);
                const section = path.startsWith(WORLD_SECTION) ? own(content, 'world-settings') : null;
                for (const [name, tree] of isTree(section) ? Object.entries(section) : []) {
                    if (name !== 'default') {
                        const rest = path.slice(WORLD_SECTION.length);
                        add(name, file, `world-settings.${worldName(name)}.${rest}`, valueAt(tree, rest));
                    }
                }
            }
            const known = typeof shared === 'string' || typeof shared === 'number' || typeof shared === 'boolean';
            return { found: true, shared: known ? shared as SettingValue : null, worlds };
        },

        forkKeys() {
            const keys: Array<{ file: string; path: string[]; value: unknown }> = [];
            const walk = (file: string, tree: Tree, path: string[]): void => {
                for (const [key, value] of Object.entries(tree)) {
                    if (keys.length >= MAX_KEYS || path.length >= MAX_DEPTH || !SAFE_KEY.test(key)) {
                        continue;
                    }
                    if (isTree(value)) {
                        walk(file, value, [...path, key]);
                    } else {
                        keys.push({ file, path: [...path, key], value });
                    }
                }
            };
            for (const name of names.filter((candidate) => !COMMON_FILES.test(candidate) && /^[\w./-]{1,80}$/.test(candidate))) {
                const content = open(name);
                if (typeof content === 'string') {
                    continue;
                }
                if (!name.endsWith('/')) {
                    walk(name, content, []);
                    continue;
                }
                // the files of single worlds repeat what the defaults say
                for (const part of ['global.yml', 'world-defaults.yml']) {
                    const tree = own(content, part);
                    if (isTree(tree)) {
                        walk(`config/${name.slice(0, -1)}-${part}`, tree, []);
                    }
                }
            }
            return keys;
        },
    };
}

/** An empty text means the file is not in the report. */
function parse(files: Record<string, string> | undefined, name: string): Tree | string {
    const text = own(files, name);
    if (typeof text !== 'string') {
        return '';
    }
    const damaged = `the copy of ${name === 'paper/' ? "Paper's files" : name} in the report is damaged`;
    if (text.length > MAX_LENGTH) {
        return damaged;
    }
    try {
        const content: unknown = JSON.parse(text);
        return isTree(content) ? content : damaged;
    } catch {
        return damaged;
    }
}
