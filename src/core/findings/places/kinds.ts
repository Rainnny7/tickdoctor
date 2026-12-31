/**
 * Matches the class a cost was measured in with the entity types a report counts.
 *
 * A profile names the class that holds the code, a report counts by registry name,
 * and several kinds share the code of one class. An unknown pair stays unknown.
 *
 * @author Braydon (Rainnny)
 */
import type { TypeCount } from './types.ts';

const MINECARTS = ['minecart', 'chest_minecart', 'furnace_minecart', 'hopper_minecart', 'tnt_minecart', 'spawner_minecart', 'command_block_minecart'];

/** Classes that are not simply called like their type, or whose code other types run too. Read from the source of the game. */
const TYPES_OF_CLASS: Record<string, string[]> = {
    // several types
    Zombie: ['zombie', 'husk', 'drowned', 'zombie_villager', 'zombified_piglin', 'frostbite'],
    AbstractSkeleton: ['skeleton', 'stray', 'wither_skeleton', 'bogged', 'parched'],
    AbstractCubeMob: ['slime', 'magma_cube', 'sulfur_cube'],
    Slime: ['slime', 'magma_cube'],
    Spider: ['spider', 'cave_spider'],
    Guardian: ['guardian', 'elder_guardian'],
    AbstractPiglin: ['piglin', 'piglin_brute'],
    AbstractVillager: ['villager', 'wandering_trader'],
    AbstractCow: ['cow', 'mooshroom'],
    Cow: ['cow', 'mooshroom'],
    Squid: ['squid', 'glow_squid'],
    Llama: ['llama', 'trader_llama'],
    AbstractFish: ['cod', 'salmon', 'tropical_fish', 'pufferfish', 'tadpole'],
    ItemFrame: ['item_frame', 'glow_item_frame'],
    AbstractArrow: ['arrow', 'spectral_arrow', 'trident'],
    AbstractMinecart: MINECARTS,
    Minecart: ['minecart'],
    // one type under another name
    EnderMan: ['enderman'],
    ItemEntity: ['item'],
    PrimedTnt: ['tnt'],
    FallingBlockEntity: ['falling_block'],
    LeashFenceKnotEntity: ['leash_knot'],
    FishingHook: ['fishing_bobber'],
    ThrownEnderpearl: ['ender_pearl'],
    ThrownTrident: ['trident'],
    ThrownEgg: ['egg'],
    ThrownExperienceBottle: ['experience_bottle'],
    LargeFireball: ['fireball'],
    FireworkRocketEntity: ['firework_rocket'],
    MushroomCow: ['mooshroom'],
    WitherBoss: ['wither'],
    ServerPlayer: ['player'],
    MinecartChest: ['chest_minecart'],
    MinecartHopper: ['hopper_minecart'],
    MinecartTNT: ['tnt_minecart'],
    MinecartSpawner: ['spawner_minecart'],
    MinecartFurnace: ['furnace_minecart'],
    MinecartCommandBlock: ['command_block_minecart'],
};

const inWords = (className: string): string => className.replace(/(?<=[a-z\d])(?=[A-Z])/g, '_').toLowerCase();

/**
 * The counted types that run the code of a class, given its short name. Code of the
 * game stands for types of the game, and code of a mod for types of a mod. Empty
 * when no type fits for certain.
 */
export function typesOfClass(className: string, ofTheGame: boolean, types: TypeCount[]): TypeCount[] {
    const own = Object.hasOwn(TYPES_OF_CLASS, className) && ofTheGame ? TYPES_OF_CLASS[className]! : [inWords(className)];
    const found = types.filter(({ type }) => {
        const [name, namespace = null] = type.split(':').reverse() as [string, string?];
        return own.includes(name) && (ofTheGame ? namespace === null || namespace === 'minecraft' : namespace !== null && namespace !== 'minecraft');
    });
    // two mods with a creature of the same name cannot be told apart
    return ofTheGame || found.length === 1 ? found : [];
}
