/**
 * Reads the built-in groups of overlapping plugins and mods.
 *
 * @author Braydon (Rainnny)
 */
import { readFileSync } from 'node:fs';
import { parseOverlapGroups, type OverlapGroup } from '../core/plugins/overlaps.ts';

/** The groups of rules/plugins.yaml. */
export function readOverlapGroups(): OverlapGroup[] {
    return parseOverlapGroups(readFileSync(new URL('../../rules/plugins.yaml', import.meta.url), 'utf8'), 'rules/plugins.yaml');
}
