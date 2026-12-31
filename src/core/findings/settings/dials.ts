/**
 * Which settings bear on which cost, and which way each of them saves work.
 *
 * Files, keys and defaults are in the catalogue (rules/settings.yaml). Only what
 * the catalogue does not say is here.
 *
 * @author Braydon (Rainnny)
 */
import type { AreaId, ContextId } from '../areas.ts';
import type { SettingValue } from '../types.ts';

/** How a setting changes the work the server does. */
export interface Dial {
    /** Which way is less work. A value is the one that saves work, for settings that are a choice. */
    less: 'lower' | 'higher' | { value: SettingValue };
    /** A first step to try from the default, when there is a sensible one. Never a known optimum. */
    step?: number;
    /** Whether 0 is simply the least. Otherwise 0 and below mean something else, and no advice is built on them. */
    zero?: true;
    /** The setting that gives a single world another value than this one. */
    worlds?: string;
}

const limit = (step?: number): Dial => ({ less: 'lower', zero: true, ...(step ? { step } : {}) });
const pause: Dial = { less: 'higher' };
const range = (step: number): Dial => ({ less: 'lower', step });

const KINDS = ['monsters', 'animals', 'water-animals', 'water-ambient', 'water-underground', 'axolotls', 'ambient'];
const SEEN = ['players', 'animals', 'monsters', 'misc', 'display', 'other'];

const DIALS: Record<string, Dial> = {
    'view-distance': { less: 'lower', step: 1, worlds: 'world-view-distance' },
    'simulation-distance': { less: 'lower', step: 1, worlds: 'world-simulation-distance' },
    ...Object.fromEntries(KINDS.map((kind) => [`spawn-limit-${kind}`, limit(kind === 'monsters' ? 10 : undefined)])),
    ...Object.fromEntries(KINDS.map((kind) => [`spawn-interval-${kind}`, pause])),
    'mob-spawn-range': { less: 'lower' },
    'activation-range-animals': range(4),
    'activation-range-monsters': range(4),
    'activation-range-raiders': range(8),
    'activation-range-misc': range(4),
    'activation-range-water': range(4),
    'activation-range-villagers': range(4),
    'activation-range-flying-monsters': range(4),
    ...Object.fromEntries(SEEN.map((kind) => [`tracking-range-${kind}`, range(16)])),
    'merge-radius-item': { less: 'higher' },
    'merge-radius-experience': { less: 'higher' },
    'item-despawn-rate': { less: 'lower' },
    'arrow-despawn-rate': { less: 'lower' },
    'hopper-transfer': { less: 'higher' },
    'hopper-check': { less: 'higher', step: 1 },
    'max-entity-collisions': limit(),
    'max-tnt-per-tick': { less: 'lower' },
    'optimize-explosions': { less: { value: true } },
    'redstone-implementation': { less: { value: 'ALTERNATE_CURRENT' } },
    'autosave-interval': { less: 'higher' },
    'max-auto-save-chunks-per-tick': { less: 'lower' },
};

/** The dial of a setting, or null when the catalogue has one nobody judged yet. */
export const dialOf = (id: string): Dial | null => (Object.hasOwn(DIALS, id) ? DIALS[id]! : null);

/** Settings that bear on a cost. */
export interface SettingUse {
    /** Always told, whatever they are set to. */
    main: string[];
    /** Told only when they are set to more work than the default. */
    also: string[];
}

const NONE: SettingUse = { main: [], also: [] };
const use = (main: string[], also: string[] = []): SettingUse => ({ main, also });

const AREA_SETTINGS: Partial<Record<AreaId | ContextId, SettingUse>> = {
    'mob-spawning': use(['spawn-limit-monsters', 'spawn-interval-monsters'],
        [...KINDS.flatMap((kind) => [`spawn-limit-${kind}`, `spawn-interval-${kind}`]), 'mob-spawn-range']),
    'random-ticks': use(['simulation-distance']),
    'chunk-ticking': use(['simulation-distance']),
    'chunk-sending': use(['view-distance']),
    'entity-tracking': use(['tracking-range-monsters', 'tracking-range-animals', 'tracking-range-misc'], SEEN.map((kind) => `tracking-range-${kind}`)),
    explosions: use(['optimize-explosions'], ['max-tnt-per-tick']),
    saving: use(['autosave-interval'], ['max-auto-save-chunks-per-tick']),
    entities: use(['activation-range-monsters', 'activation-range-animals'],
        ['activation-range-villagers', 'activation-range-misc', 'activation-range-water', 'max-entity-collisions', 'item-despawn-rate']),
    'block-entities': use([], ['hopper-transfer', 'hopper-check']),
};

const ITEMS = use(['merge-radius-item', 'item-despawn-rate'], ['activation-range-misc']);

/** Kinds of entities and blocks that have settings of their own, by class. The first match counts. */
const CLASS_SETTINGS: Array<[RegExp, SettingUse]> = [
    [/\.world\.entity\.item\.ItemEntity\b/, ITEMS],
    [/\.world\.entity\.ExperienceOrb\b/, use(['merge-radius-experience'], ['activation-range-misc'])],
    [/\.world\.entity\.projectile\.(\w+\.)*\w*Arrow\b/, use(['arrow-despawn-rate'], ['activation-range-misc'])],
    [/\.world\.entity\.(raid\.|monster\.(\w+\.)*(Pillager|Vindicator|Evoker|Ravager|Witch|Illusioner)\b)/, use(['activation-range-raiders'], ['max-entity-collisions'])],
    [/\.world\.entity\.monster\.(Phantom|Ghast)\b/, use(['activation-range-flying-monsters'])],
    [/\.world\.entity\.monster\./, use(['activation-range-monsters'], ['max-entity-collisions'])],
    [/\.world\.entity\.npc\./, use(['activation-range-villagers'], ['max-entity-collisions'])],
    [/\.world\.entity\.animal\.(\w+\.)*(Squid|GlowSquid|Dolphin|Cod|Salmon|Pufferfish|TropicalFish|WaterAnimal)\b/, use(['activation-range-water'])],
    [/\.world\.entity\.animal\./, use(['activation-range-animals'], ['max-entity-collisions'])],
    [/\.HopperBlockEntity\b/, use(['hopper-check', 'hopper-transfer'])],
    // another block or entity has nothing in common with the usual ones
    [/\.world\.(entity\.(decoration|vehicle|projectile|player|boss|Display)|level\.block\.entity)\b/, NONE],
];

/** Rules of this tool that speak of a setting, for costs that belong to no area. */
const RULE_SETTINGS: Record<string, SettingUse> = {
    'pathfinder-cost': use(['spawn-limit-monsters']),
    'mob-ai-goal-cost': use(['activation-range-monsters', 'activation-range-animals']),
    'entity-tracker-broadcast': AREA_SETTINGS['entity-tracking']!,
};

/** What a problem is, as far as its settings go. */
export interface SettingSubject {
    area: AreaId | null;
    context: ContextId | null;
    /** The class of one kind of entity or block, when the problem is about that kind alone. */
    className: string | null;
    /** The built-in rule that explains it. */
    rule: string | null;
    /** Names of the methods and parts it splits into, the largest first. */
    parts: string[];
}

/** The settings that bear on a problem. */
export function settingsFor({ area, context, className, rule, parts }: SettingSubject): SettingUse {
    if (area === 'scheduled-ticks') {
        return parts.some((name) => /redstone/i.test(name)) ? use(['redstone-implementation']) : NONE;
    }
    if (context === 'entities' && className === null && parts[0] === 'ItemEntity') {
        return ITEMS;
    }
    const kind = className === null ? undefined : CLASS_SETTINGS.find(([pattern]) => pattern.test(className))?.[1];
    if (kind) {
        return kind;
    }
    const place = area ?? context;
    return (place && AREA_SETTINGS[place]) || (rule && Object.hasOwn(RULE_SETTINGS, rule) ? RULE_SETTINGS[rule]! : NONE);
}
