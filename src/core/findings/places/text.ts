/**
 * Places in words, the same on the command line, in a task and for an agent.
 * Names from the report stand in backticks, which they cannot contain themselves.
 *
 * @author Braydon (Rainnny)
 */
import type { Place, TypeCount } from './types.ts';

const MAX_TYPES = 3;

const count = (value: number): string => value.toLocaleString('en-US');
const typeName = (type: string): string => `\`${type.replace(/^minecraft:/, '')}\``;

const moreTypes = (many: number): string => `${many} more type${many === 1 ? '' : 's'}`;

/** The most frequent types with their counts. Give `all` when the list was cut before. */
export const typesText = (types: TypeCount[], shown = MAX_TYPES, all = types.length): string =>
    `${types.slice(0, shown).map(({ type, count: many }) => `${count(many)} ${typeName(type)}`).join(', ')}${all > shown ? ` and ${moreTypes(all - shown)}` : ''}`;

/** One place in a line, with coordinates to go to. Give `all` when its types were cut before. */
export function placeText({ world, x, z, chunks, entities, types }: Place, all = types.length): string {
    const listed = types.slice(0, MAX_TYPES).map(({ type, count: many, percentOfType }) => `${count(many)} ${typeName(type)} (${percentOfType < 1 ? 'under 1' : percentOfType.toFixed(0)}% of all)`);
    const more = all - listed.length;
    return `x ${x}, z ${z} in \`${world}\`: ${count(entities)} entities ${chunks === 1 ? 'in one chunk' : `in ${chunks} chunks side by side`}. ${listed.join(', ')}${more > 0 ? `, and ${moreTypes(more)}` : ''}`;
}
