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
    /** What 0 stands for. Unless it is known, 0 and below mean something else, and no advice is built on them. */
    zero?: 'least' | 'no limit';
    /** When the choice that saves work takes something away, whom it is for. It is then told and never suggested. */
    onlyFor?: string;
    /** How the work grows with the number: like the number itself, or like the area around a player. Left out when nobody knows. */
    grows?: 'number' | 'area';
    /** The setting that gives a single world another value than this one. */
    worlds?: string;
}

const limit = (step?: number): Dial => ({ less: 'lower', zero: 'least', grows: 'number', ...(step ? { step } : {}) });
const pause: Dial = { less: 'higher', grows: 'number' };
const range = (step: number): Dial => ({ less: 'lower', step, grows: 'area' });

const KINDS = ['monsters', 'animals', 'water-animals', 'water-ambient', 'water-underground', 'axolotls', 'ambient'];
const SEEN = ['players', 'animals', 'monsters', 'misc', 'display', 'other'];

const DIALS: Record<string, Dial> = {
    'view-distance': { less: 'lower', step: 1, grows: 'area', worlds: 'world-view-distance' },
    'simulation-distance': { less: 'lower', step: 1, grows: 'area', worlds: 'world-simulation-distance' },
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
    'item-despawn-rate': { less: 'lower', grows: 'number' },
    'arrow-despawn-rate': { less: 'lower', grows: 'number' },
    'hopper-transfer': { less: 'higher', grows: 'number' },
    'hopper-check': { less: 'higher', step: 1 },
    'max-entity-collisions': limit(),
    'max-tnt-per-tick': { less: 'lower', grows: 'number' },
    'optimize-explosions': { less: { value: true } },
    'redstone-implementation': { less: { value: 'ALTERNATE_CURRENT' } },
    'autosave-interval': { less: 'higher', grows: 'number' },
    'max-auto-save-chunks-per-tick': { less: 'lower' },
    'random-tick-speed': { less: 'lower', zero: 'least', grows: 'number' },
    'max-entity-cramming': { less: 'lower', zero: 'no limit', grows: 'number' },
    'spawn-mobs': { less: { value: false }, onlyFor: 'In a world that needs no mobs, such as a lobby, false saves most of this work. Everywhere else leave it.' },
};

/** Every setting with a dial. */
export const DIAL_IDS = Object.keys(DIALS);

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
    'mob-spawning': use(['spawn-limit-monsters', 'spawn-interval-monsters', 'spawn-mobs'],
        [...KINDS.flatMap((kind) => [`spawn-limit-${kind}`, `spawn-interval-${kind}`]), 'mob-spawn-range']),
    'random-ticks': use(['random-tick-speed', 'simulation-distance']),
    'chunk-ticking': use(['simulation-distance']),
    'chunk-sending': use(['view-distance']),
    'entity-tracking': use(['tracking-range-monsters', 'tracking-range-animals', 'tracking-range-misc'], SEEN.map((kind) => `tracking-range-${kind}`)),
    explosions: use(['optimize-explosions'], ['max-tnt-per-tick']),
    saving: use(['autosave-interval'], ['max-auto-save-chunks-per-tick']),
    entities: use(['activation-range-monsters', 'activation-range-animals'],
        ['activation-range-villagers', 'activation-range-misc', 'activation-range-water', 'max-entity-collisions', 'max-entity-cramming', 'item-despawn-rate']),
    'block-entities': use([], ['hopper-transfer', 'hopper-check']),
};

const ITEMS = use(['merge-radius-item', 'item-despawn-rate'], ['activation-range-misc']);

/** Kinds of entities and blocks that have settings of their own, by class. The first match counts. */
/** What stops helping once mobs are packed into one place. */
const CROWDING: string[] = ['max-entity-collisions', 'max-entity-cramming'];

const CLASS_SETTINGS: Array<[RegExp, SettingUse]> = [
    [/\.world\.entity\.item\.ItemEntity\b/, ITEMS],
    [/\.world\.entity\.ExperienceOrb\b/, use(['merge-radius-experience'], ['activation-range-misc'])],
    [/\.world\.entity\.projectile\.(\w+\.)*\w*Arrow\b/, use(['arrow-despawn-rate'], ['activation-range-misc'])],
    // these have no activation range to lower: Paper ticks them however far away the players are
    [/\.world\.entity\.(item\.(PrimedTnt|FallingBlockEntity)|LightningBolt)\b/, NONE],
    // from here on the order of Paper's ActivationType, which goes by what a class is and not by the package it is in
    [/\.world\.entity\.animal\.(\w+\.)*(Squid|GlowSquid|Dolphin|AbstractFish|AbstractSchoolingFish|Cod|Salmon|Pufferfish|TropicalFish|Tadpole|AbstractNautilus|Nautilus|ZombieNautilus|WaterAnimal|AgeableWaterCreature)\b/, use(['activation-range-water'])],
    [/\.world\.entity\.npc\.(\w+\.)*Villager\b/, use(['activation-range-villagers'], CROWDING)],
    // the base class of villagers and wandering traders
    [/\.world\.entity\.npc\.(\w+\.)*AbstractVillager\b/, use(['activation-range-villagers', 'activation-range-animals'], CROWDING)],
    [/\.world\.entity\.monster\.(Phantom|Ghast)\b/, use(['activation-range-flying-monsters'])],
    [/\.world\.entity\.(raid\.|monster\.(\w+\.)*(AbstractIllager|SpellcasterIllager|Pillager|Vindicator|Evoker|Ravager|Witch|Illusioner)\b)/, use(['activation-range-raiders'], CROWDING)],
    // not Enemy, so Paper counts them as animals
    [/\.world\.entity\.(ambient\.|TamableAnimal\b|monster\.(\w+\.)*(Strider|SulfurCube)\b|npc\.(\w+\.)*WanderingTrader\b)/, use(['activation-range-animals'], CROWDING)],
    // the base class of slimes, which are monsters, and sulfur cubes, which are not
    [/\.world\.entity\.monster\.(\w+\.)*AbstractCubeMob\b/, use(['activation-range-monsters', 'activation-range-animals'], CROWDING)],
    [/\.world\.entity\.monster\./, use(['activation-range-monsters'], CROWDING)],
    [/\.world\.entity\.animal\./, use(['activation-range-animals'], CROWDING)],
    [/\.HopperBlockEntity\b/, use(['hopper-check', 'hopper-transfer'])],
    // another block or entity has nothing in common with the usual ones
    [/\.world\.(entity\.(decoration|vehicle|projectile|player|boss|Display)|entity\.npc|level\.block\.entity)\b/, NONE],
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
