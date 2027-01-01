/**
 * Reads the config that names the user's own source, and says exactly what is wrong with one.
 *
 * @author Braydon (Rainnny)
 */
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Codebase, Config } from '../core/format/types.ts';
import { PACKS, resolveRules } from '../rules/builtin.ts';
import { homeFolder } from './home.ts';
import { decodeText } from './text.ts';

/** Refuses a field by name, with what it has to hold. */
type Refuse = (field: string, expected: string) => never;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

function textList(value: unknown, field: string, refuse: Refuse): string[] {
    return Array.isArray(value) && value.every(isText) ? value : refuse(field, 'a list of texts, such as ["..."]');
}

function codebaseOf(value: unknown, field: string, folder: string, refuse: Refuse): Codebase {
    if (!isObject(value)) {
        return refuse(field, 'an object with name, path, sourceRoots, packages and extensions');
    }
    const text = (key: string): string => {
        const given = value[key];
        return isText(given) ? given : refuse(`${field}.${key}`, 'a text');
    };
    const list = (key: string): string[] => textList(value[key], `${field}.${key}`, refuse);
    return {
        name: text('name'),
        // the same starting point as rulesFiles, so a config means the same wherever the command runs
        path: resolve(folder, text('path')),
        sourceRoots: list('sourceRoots'),
        packages: list('packages'),
        extensions: list('extensions'),
        ...(value['exclude'] === undefined ? {} : { exclude: list('exclude') }),
    };
}

function rulePacksOf(value: unknown, refuse: Refuse): 'auto' | string[] {
    if (value === 'auto') {
        return value;
    }
    const expected = `"auto" or a list of rule packs: ${PACKS.join(', ')}`;
    const names = Array.isArray(value) && value.every(isText) ? value : refuse('rulePacks', expected);
    try {
        resolveRules(names);
    } catch {
        return refuse('rulePacks', expected);
    }
    return names;
}

function configIn(parsed: unknown, folder: string, refuse: Refuse): Config {
    if (!isObject(parsed)) {
        return refuse('the file', 'an object with a list called codebases');
    }
    const { rulePacks, rulesFiles } = parsed;
    // a config can be there for its rules alone
    const codebases = parsed['codebases'] ?? (rulePacks === undefined && rulesFiles === undefined ? undefined : []);
    if (!Array.isArray(codebases)) {
        return refuse('codebases', 'a list of projects, which may be empty');
    }
    return {
        codebases: codebases.map((codebase, i) => codebaseOf(codebase, `codebases[${i}]`, folder, refuse)),
        ...(rulePacks === undefined ? {} : { rulePacks: rulePacksOf(rulePacks, refuse) }),
        ...(rulesFiles === undefined ? {} : { rulesFiles: textList(rulesFiles, 'rulesFiles', refuse) }),
    };
}

/**
 * Loads the source config, most specific first: --config, then $TICKDOCTOR_CONFIG, then config.json in
 * ~/.tickdoctor. Only a file the user named has to exist; without the default one, no source is configured.
 * The paths of the codebases come back absolute, looked up from the folder of the config.
 */
export async function loadConfig(explicit?: string): Promise<{ config: Config; path: string | null }> {
    const named = explicit || process.env['TICKDOCTOR_CONFIG'];
    const path = named ? resolve(named) : join(homeFolder(), 'config.json');
    let text: string;
    try {
        text = decodeText(await readFile(path));
    } catch (error) {
        if (!named && (error as NodeJS.ErrnoException).code === 'ENOENT') {
            return { config: { codebases: [] }, path: null };
        }
        throw new Error(`cannot read config at ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        throw new Error(`config at ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    const refuse: Refuse = (field, expected) => {
        throw new Error(`config at ${path}: ${field} has to be ${expected}`);
    };
    return { config: configIn(parsed, dirname(path), refuse), path };
}
