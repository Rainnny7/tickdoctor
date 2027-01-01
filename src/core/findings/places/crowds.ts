/**
 * Finds where entities gather, from the counts per chunk that spark adds to a report.
 *
 * What counts as crowded follows from the server itself, with the game's own
 * limits as the least: a quiet server has no crowded place just because one chunk
 * holds more than the others.
 *
 * @author Braydon (Rainnny)
 */
import type { WorldStatistics } from '../../format/types.ts';
import type { Crowds, FilledChunk, Place, TypeCount } from './types.ts';

/** The game itself starts to hurt mobs from this many in one spot: the default of the rule for entity cramming. */
const LEAST_PER_CHUNK = 24;
/** A chunk has to hold this many times what a usual one does. */
const TIMES_USUAL = 5;
/** With fewer chunks than this there is no usual one. */
const MIN_CHUNKS = 20;
/** As many monsters as the game spawns around one player over 17 by 17 chunks. Fewer in one place are no crowd. */
const LEAST_PER_PLACE = 70;
/** Chunks are 16 blocks wide, and spark gives chunk coordinates. */
const CHUNK_BLOCKS = 16;
/** Beyond the border of any world, so the coordinates are broken. */
const FARTHEST_CHUNK = 2_000_000;
/** Makes one number of two chunk coordinates. */
const ROW = 2 ** 23;

/** Entities that are only there to be looked at or clicked. They have no behaviour, so many of them are no crowd. */
const SHOWN_ONLY: ReadonlySet<string> = new Set(['block_display', 'item_display', 'text_display', 'interaction', 'marker']);
/** Others that are no mobs: nothing pushes them, so they never count as crammed. */
const NO_MOBS: ReadonlySet<string> = new Set([
    'item', 'experience_orb', 'item_frame', 'glow_item_frame', 'painting', 'leash_knot', 'arrow', 'spectral_arrow', 'trident', 'snowball', 'egg', 'ender_pearl',
    'experience_bottle', 'potion', 'splash_potion', 'lingering_potion', 'fireball', 'small_fireball', 'dragon_fireball', 'wither_skull', 'firework_rocket', 'fishing_bobber',
    'falling_block', 'tnt', 'end_crystal', 'area_effect_cloud', 'evoker_fangs', 'eye_of_ender', 'lightning_bolt', 'armor_stand',
]);

const plainType = (type: string): string => type.replace(/^minecraft:/, '');

const positive = (value: number | undefined): number => (value !== undefined && value > 0 ? value : 0);

const add = (all: Map<string, number>, counts: Record<string, number> | undefined): void => {
    for (const [type, count] of Object.entries(counts ?? {})) {
        if (count > 0) {
            all.set(type, (all.get(type) ?? 0) + count);
        }
    }
};

const ranked = (counts: Map<string, number>): TypeCount[] =>
    [...counts].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count || (a.type < b.type ? -1 : 1));

/** What a chunk holds without the entities that are only shown. Without counts per type, all of them. */
function fill(world: string, x: number, z: number, total: number, all: Record<string, number>): FilledChunk {
    const types = Object.keys(all);
    if (!types.some((type) => SHOWN_ONLY.has(plainType(type)))) {
        return { world, x, z, entities: total, counts: all };
    }
    const counts = Object.fromEntries(Object.entries(all).filter(([type]) => !SHOWN_ONLY.has(plainType(type))));
    const shown = types.reduce((sum, type) => sum + (SHOWN_ONLY.has(plainType(type)) ? positive(all[type]) : 0), 0);
    return { world, x, z, entities: Math.max(0, total - shown), counts };
}

/** The most mobs in one chunk, over the worlds that `within` takes. Null when none of those has a chunk with counts per type. */
export function mostMobsInChunk({ filled }: Crowds, within: (world: string) => boolean): number | null {
    let most: number | null = null;
    for (const { world, counts } of filled) {
        if (within(world)) {
            const mobs = Object.entries(counts).reduce((sum, [type, count]) => (NO_MOBS.has(plainType(type)) ? sum : sum + positive(count)), 0);
            most = Math.max(most ?? 0, mobs);
        }
    }
    return most;
}

/** The crowded places of a report. Null when it does not say where its entities are. */
export function findCrowds(statistics: WorldStatistics | undefined): Crowds | null {
    const worlds = (statistics?.worlds ?? []).map(({ name = '', regions = [] }) => ({
        name,
        chunks: regions.flatMap(({ chunks = [] }) => chunks).filter(({ x = 0, z = 0, total_entities }) =>
            positive(total_entities) > 0 && Math.abs(x) <= FARTHEST_CHUNK && Math.abs(z) <= FARTHEST_CHUNK),
    }));
    const held = worlds.map(({ name, chunks }) => chunks.map(({ x = 0, z = 0, total_entities, entity_counts = {} }) => fill(name, x, z, positive(total_entities), entity_counts)));
    const filled = held.flat().filter(({ entities }) => entities > 0);
    const all = worlds.flatMap(({ chunks }) => chunks.map(({ total_entities }) => positive(total_entities)));
    if (!all.length) {
        return null;
    }
    const sizes = Float64Array.from(filled, ({ entities }) => entities).sort();
    const usual = sizes.length >= MIN_CHUNKS ? sizes[sizes.length >> 1]! : 0;
    const crowdedFrom = Math.max(LEAST_PER_CHUNK, usual * TIMES_USUAL);

    const everywhere = new Map<string, number>();
    add(everywhere, statistics!.entity_counts);
    if (!everywhere.size) {
        for (const { chunks } of worlds) {
            for (const { entity_counts } of chunks) {
                add(everywhere, entity_counts);
            }
        }
    }

    const places = held.flatMap((chunks) => placesIn(chunks.filter(({ entities }) => entities >= crowdedFrom), everywhere));
    return {
        total: all.reduce((sum, size) => sum + size, 0),
        chunks: all.length,
        crowdedFrom,
        types: ranked(everywhere),
        places: places.filter(({ entities }) => entities >= LEAST_PER_PLACE).sort((a, b) => b.entities - a.entities),
        filled,
    };
}

/** Puts chunks of one world that lie side by side together. `everywhere` counts each type on the whole server. */
export const placesIn = (chunks: FilledChunk[], everywhere: Map<string, number>): Place[] =>
    join(new Map(chunks.map((chunk) => [chunk.x * ROW + chunk.z, chunk]))).map((group) => describePlace(group, everywhere));

/** Puts chunks that touch, also at a corner, into one group, because a farm seldom fits one chunk. Empties the map. */
function join(crowded: Map<number, FilledChunk>): FilledChunk[][] {
    const groups: FilledChunk[][] = [];
    for (const [key, first] of crowded) {
        crowded.delete(key);
        const group = [first];
        // the group grows while it is walked
        for (const { x, z } of group) {
            for (let i = -1; i <= 1; i++) {
                for (let j = -1; j <= 1; j++) {
                    const beside = (x + i) * ROW + z + j;
                    const neighbour = crowded.get(beside);
                    if (neighbour) {
                        crowded.delete(beside);
                        group.push(neighbour);
                    }
                }
            }
        }
        groups.push(group);
    }
    return groups;
}

function describePlace(chunks: FilledChunk[], everywhere: Map<string, number>): Place {
    const fullest = chunks.reduce((most, chunk) => (chunk.entities > most.entities ? chunk : most));
    const counts = new Map<string, number>();
    for (const chunk of chunks) {
        add(counts, chunk.counts);
    }
    return {
        world: fullest.world,
        x: fullest.x * CHUNK_BLOCKS + CHUNK_BLOCKS / 2,
        z: fullest.z * CHUNK_BLOCKS + CHUNK_BLOCKS / 2,
        chunks: chunks.length,
        entities: chunks.reduce((sum, { entities }) => sum + entities, 0),
        types: ranked(counts).map(({ type, count }) => ({ type, count, percentOfType: Math.min(100, (count / Math.max(count, everywhere.get(type) ?? 0)) * 100) })),
    };
}
