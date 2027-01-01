/**
 * Says which crowded places bear on a problem, and says so when the report cannot.
 *
 * Places are only named for a cost that was measured. The counts are from one
 * moment, so they show where to look and never what caused the cost.
 *
 * @author Braydon (Rainnny)
 */
import type { Part, Problem } from '../types.ts';
import { placesIn } from './crowds.ts';
import { typesOfClass } from './kinds.ts';
import type { Crowds, FilledChunk, Place, ProblemPlaces, TypeCount } from './types.ts';

/** A smaller part of the tick than this percent is not worth a walk. */
const MIN_PERCENT = 5;
const MAX_PLACES = 3;
/** For a cost of one type: this many of it, and this percent of all of it, make a place worth naming. */
const LEAST_OF_TYPE = 24;
const LEAST_PERCENT_OF_TYPE = 10;

/** What every use of the counts has to say. */
export const ONE_MOMENT = 'The counts are from the one moment the report was made, so entities may have moved, died or spawned since.';

/** What has to be known about a problem. */
type Described = Pick<Problem, 'id' | 'rule' | 'owner' | 'cost'> & { evidence: Pick<Problem['evidence'], 'inside'> };

/** What a problem is about, as far as places go. */
type Subject = { about: 'entities' | 'tracking' | 'spawning' | 'block-entities' } | { about: 'class'; className: string; ofTheGame: boolean };

function subjectOf({ id, rule, owner }: Described): Subject | null {
    const [kind, name = ''] = id.split(/:(.*)/s) as [string, string?];
    if (id === 'area:entity-tracking' || rule === 'entity-tracker-broadcast') {
        return { about: 'tracking' };
    }
    if (id === 'area:mob-spawning') {
        return { about: 'spawning' };
    }
    if (kind === 'block-entities' || id === 'rest:block-entities') {
        return { about: 'block-entities' };
    }
    if (id === 'rest:entities') {
        return { about: 'entities' };
    }
    return kind === 'entities' ? { about: 'class', className: name, ofTheGame: owner.type === 'server' } : null;
}

const plain = (type: string): string => type.replace(/^minecraft:/, '');
const amount = (count: number, what: string): string => `${count.toLocaleString('en-US')} ${what}`;

/** The places for one problem of the tick in a time profile. Null when it has nothing to do with places. */
export function placesFor(problem: Described, crowds: Crowds | null): ProblemPlaces | null {
    const subject = subjectOf(problem);
    if (!subject || problem.cost.percent < MIN_PERCENT) {
        return null;
    }
    const answer = (status: ProblemPlaces['status'], text: string, places: Place[] = []): ProblemPlaces => ({ status, text, places: places.slice(0, MAX_PLACES) });
    if (subject.about === 'block-entities') {
        return answer('cannot-say', 'The report cannot say where these blocks are: it has positions of entities only, not of hoppers, furnaces or machines.');
    }
    if (subject.about === 'spawning') {
        return answer('cannot-say', 'No place can be named for this: spawning costs time in every loaded chunk near a player, whether or not mobs are there already.');
    }
    if (!crowds) {
        return answer('cannot-say', 'The report does not list where its entities are, so no place can be named.');
    }
    if (subject.about === 'class') {
        return placesOfType(subject.className, typesOfClass(subject.className, subject.ofTheGame, crowds.types), crowds, answer);
    }
    const costly = subject.about === 'entities' ? placesOfCostliest(problem.evidence.inside, crowds) : null;
    if (costly) {
        return answer('found', costly.text, costly.places);
    }
    if (!crowds.places.length) {
        return answer('spread', `The ${amount(crowds.total, 'entities')} are spread over ${amount(crowds.chunks, 'chunks')}, and no place stands out.`);
    }
    return subject.about === 'tracking'
        ? answer('found', 'These places hold the most entities. This cost also grows with the number of players nearby, and the report does not say where players are.', crowds.places)
        : answer('found', 'These places hold the most entities. The report counts them but does not measure what each place costs.', crowds.places);
}

/**
 * The places that hold the most of the kinds of mobs that cost the most. The fullest
 * chunks are often full of something cheap. A kind counts by the time it takes, shared
 * over all of it on the server. Null when no kind can be matched with the counts, or
 * they gather nowhere.
 */
function placesOfCostliest(inside: Part[], { filled, types }: Crowds): { text: string; places: Place[] } | null {
    const weights = new Map<string, number>();
    for (const { name, percentOfProblem } of inside) {
        const matched = typesOfClass(name, true, types);
        const all = matched.reduce((sum, { count }) => sum + count, 0);
        for (const { type } of matched) {
            weights.set(type, percentOfProblem / all);
        }
    }
    const wanted = ({ counts }: FilledChunk): number => [...weights.keys()].reduce((sum, type) => sum + Math.max(0, counts[type] ?? 0), 0);
    const near = filled.filter((chunk) => wanted(chunk) >= LEAST_OF_TYPE);
    if (!near.length) {
        return null;
    }
    const everywhere = new Map(types.map(({ type, count }) => [type, count]));
    const worth = ({ types: there }: Place): number => there.reduce((sum, { type, count }) => sum + count * (weights.get(type) ?? 0), 0);
    const byWorld = Map.groupBy(near, ({ world }) => world);
    const places = [...byWorld.values()].flatMap((chunks) => placesIn(chunks, everywhere)).sort((a, b) => worth(b) - worth(a)).slice(0, MAX_PLACES).map((place) => wantedFirst(place, weights));
    const present = [...weights.keys()].filter((type) => places.some((place) => place.types.some((each) => each.type === type)));
    return {
        text: `These places hold the most of the kinds that cost the most here (${present.slice(0, 4).map(plain).join(', ')}${present.length > 4 ? ', …' : ''}). The report counts them but does not measure what each place costs.`,
        places,
    };
}

/** What the problem is about comes first, also where something else is more frequent. */
const wantedFirst = (place: Place, wanted: { has(type: string): boolean }): Place => ({
    ...place,
    types: [...place.types.filter(({ type }) => wanted.has(type)), ...place.types.filter(({ type }) => !wanted.has(type))],
});

function placesOfType(className: string, types: TypeCount[], { places }: Crowds, answer: (status: ProblemPlaces['status'], text: string, places?: Place[]) => ProblemPlaces): ProblemPlaces {
    if (!types.length) {
        return answer('cannot-say', `The entities counted in the report cannot be matched with ${className} for certain, so no place is named.`);
    }
    const names = new Set(types.map(({ type }) => type));
    const all = types.reduce((sum, { count }) => sum + count, 0);
    const what = types.length > 1 ? `of the kinds that run this code (${types.slice(0, 4).map(({ type }) => plain(type)).join(', ')}${types.length > 4 ? ', …' : ''})` : `of the type ${plain(types[0]!.type)}`;
    const near = places.map((place) => ({ place, count: place.types.reduce((sum, { type, count }) => (names.has(type) ? sum + count : sum), 0) }))
        .filter(({ count }) => count >= LEAST_OF_TYPE && count >= all * LEAST_PERCENT_OF_TYPE / 100)
        .sort((a, b) => b.count - a.count).slice(0, MAX_PLACES);
    if (!near.length) {
        return answer('spread', `The report counts ${amount(all, what)}, and no place holds a large part of them.`);
    }
    const together = near.reduce((sum, { count }) => sum + count, 0);
    return answer('found', `The report counts ${amount(all, what)}. ${near.length === 1 ? 'This place holds' : 'These places hold'} ${((together / all) * 100).toFixed(0)}% of them.`, near.map(({ place }) => wantedFirst(place, names)));
}
