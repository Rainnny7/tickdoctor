/**
 * The rule packs, settings and plugin groups that come with the program. Runs in a
 * browser too.
 *
 * @author Braydon (Rainnny)
 */
import { parseOverlapGroups, type OverlapGroup } from '../core/plugins/overlaps.ts';
import { detectPacks as detect, mergeRules, parseRulePack, parseSettings, type Rule, type RulePack, type Setting } from '../core/rules/index.ts';
import type { Model } from '../core/format/types.ts';
import { readShipped } from '../files/shipped.ts';

/** The names of the built-in packs, in order: a later pack replaces a rule of an earlier one. */
export const PACKS: readonly string[] = ['jvm', 'kotlin', 'groovy', 'paper', 'folia', 'velocity', 'bungeecord'];

const loaded = new Map<string, RulePack>();

function builtIn(name: string): RulePack {
    const known = loaded.get(name);
    if (known) {
        return known;
    }
    const file = `rules/${name}.yaml`;
    const pack = parseRulePack(readShipped(file), file, true);
    loaded.set(name, pack);
    return pack;
}

/** The built-in packs that fit what is in a profile. */
export function detectPacks(model: Model): string[] {
    return detect(PACKS.map(builtIn), model);
}

/**
 * The rules of the named packs, then those of files the user added, which win
 * over a built-in rule with the same id. Throws on a name that is not a pack, so
 * a typing mistake cannot silently check nothing.
 */
export function resolveRules(packs: readonly string[], added: RulePack[] = []): Rule[] {
    const unknown = packs.filter((name) => !PACKS.includes(name));
    if (unknown.length) {
        throw new Error(`unknown rule pack: ${unknown.join(', ')}\nValid packs: ${PACKS.join(', ')}`);
    }
    return mergeRules([...PACKS.filter((name) => packs.includes(name)).map(builtIn), ...added]);
}

/** The built-in catalogue of server settings. */
export const readSettings = (): Map<string, Setting> => parseSettings(readShipped('rules/settings.yaml'), 'rules/settings.yaml');

/** The built-in groups of overlapping plugins and mods. */
export const readOverlapGroups = (): OverlapGroup[] => parseOverlapGroups(readShipped('rules/plugins.yaml'), 'rules/plugins.yaml');
