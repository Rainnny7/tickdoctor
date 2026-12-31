/**
 * Reads the rule files a user adds.
 *
 * @author Braydon (Rainnny)
 */
import { readFileSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { MAX_FILE_LENGTH, parseRulePack, RuleFileError, type RulePack } from '../core/rules/index.ts';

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
