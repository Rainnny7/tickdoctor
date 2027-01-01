/**
 * Prints what is worth a look beside the ranked problems: settings far from their
 * default, plugins that do the same job, and newer versions when asked for.
 *
 * @author Braydon (Rainnny)
 */
import type { SettingAdvice } from '../core/findings/index.ts';
import type { ServerState } from '../core/health/index.ts';
import type { PluginUpdate } from '../core/plugins/updates.ts';
import { bold, wrap } from './style.ts';

const WIDTH = 92;

/** A line under a dash, broken to the width. */
export const item = (text: string): string[] => wrap(text, WIDTH, '    ').map((line, i) => (i === 0 ? `  - ${line.trimStart()}` : line));

const setting = ({ key, file, world, now, reason, effect }: SettingAdvice): string[] =>
    item(`${key} is ${now} in ${file}${world === null ? '' : ` for ${world}`}. ${reason} Players notice a change: ${effect}`);

/** Newer versions first, then those nobody can compare, and the rest as a count. */
export function renderUpdates(updates: PluginUpdate[]): string[] {
    const listed = [...updates.filter(({ status }) => status === 'newer'), ...updates.filter(({ status }) => status === 'cannot compare')];
    const rest = new Map<string, number>();
    for (const { status } of updates.filter((update) => !listed.includes(update))) {
        rest.set(status, (rest.get(status) ?? 0) + 1);
    }
    const counted = [...rest].map(([status, count]) => `${count} ${status}`).join(', ');
    return [
        '', bold('Newer versions (newer does not mean faster)'),
        ...(updates.length ? [] : item('the report lists no plugins or mods')),
        ...listed.flatMap(({ text, newest }) => [...item(text), `    ${newest!.url}`]),
        ...(counted ? item(`${listed.length ? 'the others: ' : ''}${counted}`) : []),
    ];
}

/** In one line what `renderState` tells in full, for the short output. */
export function stateNote({ worthChecking, overlaps }: ServerState): string | null {
    const counted = (count: number, one: string, several: string): string | null => (count ? `${count} ${count === 1 ? one : several}` : null);
    const found = [
        counted(worthChecking.length, 'setting worth checking', 'settings worth checking'),
        counted(overlaps.length, 'group of plugins or mods that do the same job', 'groups of plugins or mods that do the same job'),
    ].filter((part) => part !== null);
    return found.length ? `Also found: ${found.join(' and ')}.` : null;
}

/** Each part with an empty line before it, or nothing. */
export function renderState({ worthChecking, overlaps }: ServerState, updates: PluginUpdate[] | undefined): string[] {
    return [
        ...(worthChecking.length ? ['', bold('Worth checking (not proven to cost anything here)'), ...worthChecking.flatMap(setting)] : []),
        ...(overlaps.length ? ['', bold('Plugins or mods that do the same job'), ...overlaps.flatMap(({ text }) => item(text))] : []),
        ...(updates ? renderUpdates(updates) : []),
    ];
}
