/**
 * Reads rule files: the built-in packs in rules/ and the ones a user adds.
 *
 * @author Braydon (Rainnny)
 */
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { detectPacks as detect, MAX_FILE_LENGTH, mergeRules, parseRulePack, parseSettings, RuleFileError, type Rule, type RulePack, type Setting } from '../core/rules/index.ts';
import type { Model } from '../core/format/types.ts';

const FOLDER = new URL('../../rules/', import.meta.url);

/** The built-in packs and their files, in order: a later pack replaces a rule of an earlier one. */
export const PACKS: Record<string, URL> = Object.fromEntries(['jvm', 'kotlin', 'groovy', 'paper', 'folia', 'velocity', 'bungeecord'].map((name) => [name, new URL(`${name}.yaml`, FOLDER)]));

const loaded = new Map<string, RulePack>();

function builtIn(name: string): RulePack {
    const known = loaded.get(name);
    if (known) {
        return known;
    }
    const pack = parseRulePack(readFileSync(PACKS[name]!, 'utf8'), `rules/${name}.yaml`, true);
    loaded.set(name, pack);
    return pack;
}

/** The built-in packs that fit what is in a profile. */
export function detectPacks(model: Model): string[] {
    return detect(Object.keys(PACKS).map(builtIn), model);
}

/**
 * The rules of the named packs, then those of files the user added, which win
 * over a built-in rule with the same id. Throws on a name that is not a pack, so
 * a typing mistake cannot silently check nothing.
 */
export function resolveRules(packs: string[], added: RulePack[] = []): Rule[] {
    const unknown = packs.filter((name) => !Object.hasOwn(PACKS, name));
    if (unknown.length) {
        throw new Error(`unknown rule pack: ${unknown.join(', ')}\nValid packs: ${Object.keys(PACKS).join(', ')}`);
    }
    return mergeRules([...Object.keys(PACKS).filter((name) => packs.includes(name)).map(builtIn), ...added]);
}

/** Reads rule files the user named. Paths are looked up from `folder`. */
export function readRuleFiles(paths: string[], folder: string): RulePack[] {
    return paths.map((path) => {
        const file = resolve(folder, path);
        const info = statSync(file, { throwIfNoEntry: false });
        if (!info?.isFile()) {
            throw new RuleFileError(`rule file not found: ${path}`);
        }
        // checked before reading, so a huge file is never held in memory
        if (info.size > MAX_FILE_LENGTH) {
            throw new RuleFileError(`${basename(file)}: the file is too large (limit ${MAX_FILE_LENGTH / 1024} KB)`);
        }
        return parseRulePack(readFileSync(file, 'utf8'), basename(file));
    });
}

/** The rule files a config names, looked up from the folder the config is in. */
export function configuredRuleFiles(paths: string[] | undefined, configPath: string | null): RulePack[] {
    return readRuleFiles(paths ?? [], configPath ? dirname(configPath) : process.cwd());
}

/** The built-in catalogue of server settings. */
export function readSettings(): Map<string, Setting> {
    return parseSettings(readFileSync(new URL('settings.yaml', FOLDER), 'utf8'), 'rules/settings.yaml');
}
