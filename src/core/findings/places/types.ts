/**
 * Where entities gather, as plain data.
 *
 * @author Braydon (Rainnny)
 */

/** One type of entity and how many there are. */
export interface TypeCount {
    type: string;
    count: number;
}

/** One type at a place, with its part of all entities of that type on the server. */
export interface TypeAtPlace extends TypeCount {
    percentOfType: number;
}

/** Neighbouring chunks that hold far more entities than usual. */
export interface Place {
    /** The name of the world, or of the region for servers that report regions. */
    world: string;
    /** Block coordinates of the middle of its fullest chunk. Reports have no height. */
    x: number;
    z: number;
    chunks: number;
    /** Without displays and markers, which do nothing on their own. */
    entities: number;
    /** All types there, the most frequent first. */
    types: TypeAtPlace[];
}

/** What one chunk holds, without what is only there to be looked at. */
export interface FilledChunk {
    world: string;
    /** Chunk coordinates. */
    x: number;
    z: number;
    entities: number;
    counts: Record<string, number>;
}

/** What the statistics of a report say about its entities. */
export interface Crowds {
    total: number;
    /** Chunks with at least one entity. */
    chunks: number;
    /** From how many entities on a chunk counts as crowded on this server. */
    crowdedFrom: number;
    /** All types, the most frequent first. */
    types: TypeCount[];
    /** The crowded places, the fullest first. */
    places: Place[];
    /** Every chunk with at least one entity that costs more than being shown. */
    filled: FilledChunk[];
}

/** The places that bear on one problem, or why none can be named. */
export interface ProblemPlaces {
    /**
     * found       `places` lists them
     * spread      the entities are there, but gather nowhere
     * cannot-say  `text` says why
     */
    status: 'found' | 'spread' | 'cannot-say';
    text: string;
    places: Place[];
}
