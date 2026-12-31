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
import type { Crowds, Place, TypeCount } from './types.ts';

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

/** A crowded chunk that belongs to no place yet. */
interface CrowdedChunk {
    x: number;
    z: number;
    entities: number;
    counts: Record<string, number>;
}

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

/** The crowded places of a report. Null when it does not say where its entities are. */
export function findCrowds(statistics: WorldStatistics | undefined): Crowds | null {
    const worlds = (statistics?.worlds ?? []).map(({ name = '', regions = [] }) => ({
        name,
        chunks: regions.flatMap(({ chunks = [] }) => chunks).filter(({ x = 0, z = 0, total_entities }) =>
            positive(total_entities) > 0 && Math.abs(x) <= FARTHEST_CHUNK && Math.abs(z) <= FARTHEST_CHUNK),
    }));
    const sizes = Float64Array.from(worlds.flatMap(({ chunks }) => chunks.map(({ total_entities }) => positive(total_entities)))).sort();
    if (!sizes.length) {
        return null;
    }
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

    const places = worlds.flatMap(({ name, chunks }) => {
        const crowded = new Map<number, CrowdedChunk>();
        for (const { x = 0, z = 0, total_entities, entity_counts = {} } of chunks) {
            const entities = positive(total_entities);
            if (entities >= crowdedFrom) {
                crowded.set(x * ROW + z, { x, z, entities, counts: entity_counts });
            }
        }
        return join(crowded).map((group) => describePlace(name, group, everywhere));
    });
    return {
        total: sizes.reduce((sum, size) => sum + size, 0),
        chunks: sizes.length,
        crowdedFrom,
        types: ranked(everywhere),
        places: places.filter(({ entities }) => entities >= LEAST_PER_PLACE).sort((a, b) => b.entities - a.entities),
    };
}

/** Puts chunks that touch, also at a corner, into one group, because a farm seldom fits one chunk. Empties the map. */
function join(crowded: Map<number, CrowdedChunk>): CrowdedChunk[][] {
    const groups: CrowdedChunk[][] = [];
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

function describePlace(world: string, chunks: CrowdedChunk[], everywhere: Map<string, number>): Place {
    const fullest = chunks.reduce((most, chunk) => (chunk.entities > most.entities ? chunk : most));
    const counts = new Map<string, number>();
    for (const chunk of chunks) {
        add(counts, chunk.counts);
    }
    return {
        world,
        x: fullest.x * CHUNK_BLOCKS + CHUNK_BLOCKS / 2,
        z: fullest.z * CHUNK_BLOCKS + CHUNK_BLOCKS / 2,
        chunks: chunks.length,
        entities: chunks.reduce((sum, { entities }) => sum + entities, 0),
        types: ranked(counts).map(({ type, count }) => ({ type, count, percentOfType: Math.min(100, (count / Math.max(count, everywhere.get(type) ?? 0)) * 100) })),
    };
}
