/**
 * Reads the game rules a report lists, each with its value in every world.
 *
 * @author Braydon (Rainnny)
 */
import type { WorldStatistics } from '../../format/types.ts';

/** Stands in the catalogue where other settings have their file. */
export const GAME_RULES = 'the game rules';

/** The rules as spark writes them. */
export type GameRules = NonNullable<WorldStatistics['game_rules']>;

type RuleValue = number | boolean;

/** One rule on one server. */
export interface GameRule {
    /** The server's own default. */
    usual: RuleValue;
    /** The value most worlds have. */
    shared: RuleValue;
    /** The worlds with another value. */
    worlds: Array<{ world: string; value: RuleValue }>;
}

const readValue = (text: string | undefined): RuleValue | null =>
    text === 'true' || text === 'false' ? text === 'true' : text !== undefined && /^-?\d{1,10}$/.test(text) ? Number(text) : null;

/** One rule, or why it cannot be read. */
export function readGameRule(rules: GameRules, name: string): GameRule | string {
    if (!rules.length) {
        return 'the report lists no game rules';
    }
    const rule = rules.find((candidate) => candidate.name?.replace(/^minecraft:/, '') === name);
    if (!rule) {
        return 'the report does not list this game rule';
    }
    const usual = readValue(rule.default_value);
    if (usual === null) {
        return 'the report does not say what its default is';
    }
    const worlds = Object.entries(rule.world_values ?? {}).flatMap(([world, text]) => {
        const value = readValue(text);
        return value === null || typeof value !== typeof usual ? [] : [{ world, value }];
    });
    if (!worlds.length) {
        return 'the report lists no value of it that spark-reader can read';
    }
    const counts = new Map<RuleValue, number>();
    for (const { value } of worlds) {
        counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    const [shared] = [...counts].sort((a, b) => b[1] - a[1] || Number(b[0] === usual) - Number(a[0] === usual))[0]!;
    return { usual, shared, worlds: worlds.filter(({ value }) => value !== shared) };
}
