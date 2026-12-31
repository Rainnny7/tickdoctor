/**
 * Decides which rules can say something about a profile, and afterwards what
 * became of each: found, not found, or could not check and why.
 *
 * Without this, "the rule did not fire" and "nobody could look" read the same.
 *
 * @author Braydon (Rainnny)
 */
import type { Model } from '../format/types.ts';
import type { Applies, Platform, Rule } from './types.ts';

/** What a profile says about the server it came from. */
export interface Target {
    /** Null when the software is not one the rules know. */
    platform: Platform | null;
    /** The Minecraft version, null when the report does not say. */
    minecraft: string | null;
    /** False for spark's Java sampler, which cannot see inside native libraries. */
    nativeFrames: boolean;
    /** False when the classes of Minecraft carry other names than the rules know, as on Fabric before 26.1. */
    minecraftNames: boolean;
    /** True when the profile counts allocated bytes instead of time. */
    allocation: boolean;
}

/** Why a check could not be done. */
export type Obstacle = 'wrong platform' | 'platform unknown' | 'version not covered' | 'version unknown' | 'native frames missing' | 'names not readable' | 'no waits in an allocation profile' | 'only visible in source code';

/** What became of one rule. */
export type Outcome = { id: string; result: 'found' | 'not found' } | { id: string; result: 'could not check'; reason: Obstacle };

/** The rules to look for, and those that cannot be looked for in this profile. */
export interface Selection {
    rules: Rule[];
    unchecked: Array<{ rule: Rule; reason: Obstacle }>;
}

/** Rules with this tag recognise Minecraft by the names of its own classes. */
const NEEDS_NAMES = 'minecraft';
/** Classes every server has, under the names Fabric's and Spigot's own mappings give them. */
const OTHER_NAMES = /^net\.minecraft\.(?:class_\d+|server\.v1_|server\.level\.(?:WorldServer|ChunkProviderServer|EntityPlayer)\b)/;
const FOLIA_CLASSES = ['TickRegionScheduler', 'TickRegions', 'RegionizedServer'].map((name) => `io.papermc.paper.threadedregions.${name}`);

/** Reads the software and version from a profile. Forks name themselves, so the frames decide before the name does. */
export function targetOf(model: Model): Target {
    const { platform_metadata: platform, sampler_engine: engine } = model.metadata;
    return {
        platform: platformOf(model, `${platform?.name ?? ''} ${platform?.brand ?? ''}`.toLowerCase()),
        minecraft: platform?.minecraft_version || null,
        nativeFrames: String(engine) !== 'JAVA',
        minecraftNames: ![...model.frames.values()].some(({ className }) => OTHER_NAMES.test(className)),
        allocation: model.mode === 'ALLOCATION',
    };
}

function platformOf(model: Model, name: string): Platform | null {
    // proxies share library classes with servers, so only their name tells them apart
    for (const [word, platform] of [['velocity', 'velocity'], ['bungee', 'bungeecord'], ['waterfall', 'bungeecord'], ['neoforge', 'neoforge'], ['forge', 'forge'], ['fabric', 'fabric'], ['quilt', 'fabric']] as const) {
        if (name.includes(word)) {
            return platform;
        }
    }
    let paper = name.includes('paper');
    let bukkit = name.includes('bukkit') || name.includes('spigot');
    if (name.includes('folia')) {
        return 'folia';
    }
    for (const { className } of model.frames.values()) {
        // Paper ships the scheduler classes of Folia too, but not these
        if (FOLIA_CLASSES.some((start) => className.startsWith(start))) {
            return 'folia';
        }
        paper ||= className.startsWith('io.papermc.') || className.startsWith('com.destroystokyo.paper.') || className.startsWith('ca.spottedleaf.moonrise.');
        bukkit ||= className.startsWith('org.bukkit.');
    }
    return paper ? 'paper' : bukkit ? 'spigot' : null;
}

/** Why something does not hold for this server, or null when it does. */
export function mismatch(applies: Applies, target: Pick<Target, 'platform' | 'minecraft'>): Obstacle | null {
    if (applies.platforms !== 'any' && !applies.platforms.includes(target.platform!)) {
        return target.platform === null ? 'platform unknown' : 'wrong platform';
    }
    const covered = applies.minecraft.includes(target.minecraft);
    return covered === null ? 'version unknown' : covered ? null : 'version not covered';
}

/** Splits rules into those this profile can answer and those it cannot. */
export function selectRules(rules: Rule[], target: Target): Selection {
    const selection: Selection = { rules: [], unchecked: [] };
    for (const rule of rules) {
        const reason = obstacle(rule, target);
        if (reason) {
            selection.unchecked.push({ rule, reason });
        } else {
            selection.rules.push(rule);
        }
    }
    return selection;
}

function obstacle(rule: Rule, target: Target): Obstacle | null {
    if (!rule.trace && !rule.wait) {
        return 'only visible in source code';
    }
    const wrong = mismatch(rule.applies, target);
    if (wrong) {
        return wrong;
    }
    if (!rule.trace && target.allocation) {
        return 'no waits in an allocation profile';
    }
    if (rule.tags.includes(NEEDS_NAMES) && !target.minecraftNames) {
        return 'names not readable';
    }
    return rule.trace?.nativeOnly && !rule.wait && !target.nativeFrames ? 'native frames missing' : null;
}

/** What became of every rule, given the ids of those that explained a problem. */
export function outcomesOf({ rules, unchecked }: Selection, found: Iterable<string>): Outcome[] {
    const ids = new Set(found);
    return [
        ...rules.map(({ id }): Outcome => ({ id, result: ids.has(id) ? 'found' : 'not found' })),
        ...unchecked.map(({ rule, reason }): Outcome => ({ id: rule.id, result: 'could not check', reason })),
    ];
}
