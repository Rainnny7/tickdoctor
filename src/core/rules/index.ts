/**
 * The rules: reading a rule file, matching it, and picking the rules that fit a
 * server. Takes text and never reads files itself, so it also runs in a browser.
 * src/rules/ reads the built-in packs and the files a user adds.
 *
 * @author Braydon (Rainnny)
 */
export { outcomesOf, selectRules, targetOf, type Obstacle, type Outcome, type Selection, type Target } from './checks.ts';
export { matchesStack, MAX_RULES, parseRulePack } from './schema.ts';
export { findSetting, parseSettings, type Setting, type SettingLookup, type SettingPlace } from './settings.ts';
export type { Applies, CodeRange, CodeToken, FrameMatcher, Gameplay, Origin, Platform, Rule, RulePack, SourceMatcher } from './types.ts';
export { MAX_FILE_LENGTH, RuleFileError } from './yaml.ts';
import type { Model } from '../format/types.ts';
import type { Rule, RulePack } from './types.ts';

/** The packs that fit what is in a profile, so a vanilla server, a Folia server and a proxy each get their own. */
export function detectPacks(packs: RulePack[], model: Model): string[] {
    const missing = new Set(packs);
    const found = packs.filter(({ detect }) => detect === null);
    found.forEach((pack) => missing.delete(pack));
    for (const { className } of model.frames.values()) {
        for (const pack of missing) {
            if (pack.detect!.test(className)) {
                missing.delete(pack);
            }
        }
        if (missing.size === 0) {
            break;
        }
    }
    return packs.filter((pack) => !missing.has(pack)).map(({ name }) => name);
}

/** Puts packs together. A later rule replaces an earlier one with the same id. */
export function mergeRules(packs: RulePack[]): Rule[] {
    return [...new Map(packs.flatMap(({ rules }) => rules).map((rule) => [rule.id, rule])).values()];
}
