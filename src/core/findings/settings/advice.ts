/**
 * Compares the settings that bear on a problem with their defaults, and says
 * which to change, to what, and what that rests on.
 *
 * A number is only suggested when it is the server's own default, or as a named
 * first step to try. Everything else is told as it is, or as not checked.
 *
 * @author Braydon (Rainnny)
 */
import { findSetting, type Setting, type SettingPlace, type Target } from '../../rules/index.ts';
import type { KnownSetting, SettingAdvice, SettingValue } from '../types.ts';
import { mostMobsInChunk, type Crowds } from '../places/index.ts';
import { dialOf, type Dial, type SettingUse } from './dials.ts';
import { plainValue, type SettingsFiles, type WorldValue } from './files.ts';
import { GAME_RULES, readGameRule, type GameRules } from './rules.ts';

/** The settings of one server, and what is needed to look them up. */
export interface SettingsContext {
    catalogue: Map<string, Setting>;
    files: SettingsFiles;
    target: Pick<Target, 'platform' | 'minecraft'>;
    /** The game rules as the report lists them. Without this nothing is said about any. */
    gameRules: GameRules;
    /** Whether the server keeps up, so that nothing has to change. */
    healthy: boolean;
    /** Where the entities were, or null when the report does not say. Left out by who does not know. */
    crowds?: Crowds | null;
}

/** A cost smaller than this percent is not worth giving players less for. */
const MIN_PERCENT_FOR_STEP = 5;
/** Worlds told apart for one setting. */
const MAX_WORLDS = 4;
/** Where Paper keeps its settings per world, also those it only moved there later. */
const PAPER_WORLDS = 'config/paper-world-defaults.yml';

/** One value in force, for a world or for all without a value of their own. */
interface InForce extends Omit<WorldValue, 'value'> {
    value: SettingValue | null;
    note: string | null;
}

const REASONS: Record<string, string> = {
    'setting unknown': 'TickDoctor does not know this setting',
    'version unknown': 'the report does not name its Minecraft version',
    'version not covered': 'TickDoctor does not know where this Minecraft version keeps it',
    'platform unknown': 'the report does not name its server software',
};

/** What each setting that bears on a problem is set to, the changes first. */
export function adviseSettings(uses: SettingUse, percent: number, context: SettingsContext): SettingAdvice[] {
    const main = uses.main.flatMap((id) => adviseOne(id, percent, context));
    const also = uses.also.filter((id) => !uses.main.includes(id))
        .flatMap((id) => adviseOne(id, percent, context)).filter(({ status }) => status === 'change');
    const order: Array<SettingAdvice['status']> = ['change', 'try', 'shown', 'low', 'could-not-check'];
    return [...main, ...also].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
}

/** A setting with its values in force: that of all worlds first, then those of worlds that differ. */
interface Values {
    setting: Setting;
    place: SettingPlace;
    values: InForce[];
}

/** What one setting is set to: for all worlds first, then for those that differ. */
export function adviseOne(id: string, percent: number, context: SettingsContext): SettingAdvice[] {
    const read = valuesOf(id, context);
    return Array.isArray(read) ? read : judgeAll(read.setting, read.place, dialOf(id), read.values, percent, context);
}

/** Every setting of the catalogue that the report has a value for, at the default or not. */
export function knownSettings(context: SettingsContext): KnownSetting[] {
    // the setting that overrules another is in the catalogue too, and both read the same line of a file
    const seen = new Set<string>();
    return [...context.catalogue.keys()].flatMap((id) => {
        const read = valuesOf(id, context);
        return Array.isArray(read) ? [] : read.values.flatMap(({ world, file, key, value }) => {
            const line = JSON.stringify([world, file, key]);
            if (value === null || seen.has(line)) {
                return [];
            }
            seen.add(line);
            return [{ id, world, key, now: value }];
        });
    });
}

/** The values in force of one setting, or the advice that says why there are none. */
function valuesOf(id: string, context: SettingsContext): Values | SettingAdvice[] {
    const { catalogue, files, target } = context;
    const lookup = findSetting(catalogue, id, target);
    if (!lookup.place) {
        // a setting this software does not have is no gap in the report
        return lookup.reason === 'wrong platform' ? [] : [notChecked(lookup.setting, id, null, REASONS[lookup.reason] ?? lookup.reason)];
    }
    const { setting, place } = lookup;
    if (place.file === GAME_RULES) {
        return gameRuleValues(setting, place, context);
    }
    if (!files.any) {
        return [notChecked(setting, id, place, 'the report holds no settings files')];
    }
    const content = files.read(place.file, place.path);
    if (!content.found) {
        return [notChecked(setting, id, place, content.reason)];
    }
    const dial = dialOf(id);
    let shared: InForce = { world: null, file: place.file, key: place.path, value: content.shared === null ? null : plainValue(content.shared, place.default), note: null };
    let worlds: InForce[] = content.worlds.map((world) => ({ ...world, value: plainValue(world.value, place.default), note: null }));

    const newer = place.file === PAPER_WORLDS ? undefined : setting.places.find(({ file }) => file === PAPER_WORLDS);
    for (const over of [newer ? overruling(newer, files) : null, dial?.worlds ? overrulingWorlds(dial.worlds, context) : null]) {
        if (over?.shared) {
            const before = shared;
            shared = { ...over.shared, note: before.value === null || before.value === over.shared.value ? null : `The ${show(before.value)} in ${before.file} is not used, because this file decides for every world.` };
        }
        worlds = over ? [...worlds, ...over.worlds] : worlds;
    }

    if (shared.value === null) {
        const reason = content.shared === null ? `${shared.file} in the report does not have this key` : 'its value in the report is not one TickDoctor can read';
        return [notChecked(setting, id, place, reason)];
    }
    const different = worlds.filter((world) => world.value !== null && world.value !== 'default' && world.value !== shared.value);
    return { setting, place, values: [shared, ...different] };
}

/** A game rule is compared with the default that the server itself names, since mods and forks change them. */
function gameRuleValues(setting: Setting, place: SettingPlace, context: SettingsContext): Values | SettingAdvice[] {
    const rule = readGameRule(context.gameRules, place.path);
    if (typeof rule === 'string') {
        return [notChecked(setting, setting.id, place, rule)];
    }
    const inForce = [{ world: null, value: rule.shared }, ...rule.worlds].map((entry): InForce => ({ ...entry, file: place.file, key: place.path, note: null }));
    return { setting, place: { ...place, default: rule.usual }, values: inForce };
}

function judgeAll(setting: Setting, place: SettingPlace, dial: Dial | null, values: InForce[], percent: number, context: SettingsContext): SettingAdvice[] {
    const own = new Set(values.flatMap(({ world }) => world ?? []));
    const judged = values.map((value) => onlyWhereCrowded(judge(setting, place, dial, value, percent, context), own, context.crowds));
    // of many worlds, those with a change to make matter most
    const [first, ...others] = judged;
    const shown = others.sort((a, b) => Number(b.suggested !== null) - Number(a.suggested !== null)).slice(0, MAX_WORLDS);
    if (others.length > shown.length) {
        first!.reason += ` ${others.length - shown.length} more worlds have a value of their own.`;
    }
    return [first!, ...shown];
}

/** Limits on how many mobs count in one spot. They do nothing where fewer stand together. */
const PER_SPOT: ReadonlySet<string> = new Set(['max-entity-cramming', 'max-entity-collisions']);

/**
 * Takes back the advice to lower such a limit where no chunk holds that many mobs.
 * `own` are the worlds with a value of their own, which the shared one is not for.
 */
function onlyWhereCrowded(advice: SettingAdvice, own: ReadonlySet<string>, crowds: Crowds | null | undefined): SettingAdvice {
    const { id, world, suggested } = advice;
    if (crowds === undefined || !PER_SPOT.has(id) || typeof suggested !== 'number') {
        return advice;
    }
    const most = crowds && mostMobsInChunk(crowds, (name) => (world === null ? !own.has(name) : name === world));
    if (most !== null && most > suggested) {
        return advice;
    }
    const reason = most === null ? 'The report does not say how many mobs stand together, so nobody can tell whether a lower limit would change anything.'
        : `No chunk ${world === null ? '' : 'there '}held more than ${most} mobs, so a limit of ${show(suggested)} would change nothing now.`;
    return { ...advice, status: 'shown', suggested: null, reason };
}

/**
 * Paper lets a value in its own file go before the one in bukkit.yml, under the key
 * that later versions use alone. A negative number or `default` there hands the
 * decision back.
 */
function overruling(place: SettingPlace, files: SettingsFiles): { shared: InForce | null; worlds: InForce[] } | null {
    const content = files.read(place.file, place.path);
    if (!content.found) {
        return null;
    }
    const decides = (value: SettingValue | null): value is number | boolean => (typeof value === 'number' ? value >= 0 : typeof value === 'boolean');
    return {
        shared: decides(content.shared) ? { world: null, file: place.file, key: place.path, value: content.shared, note: null } : null,
        worlds: content.worlds.filter(({ value }) => decides(value)).map((world) => ({ ...world, note: null })),
    };
}

/** The setting that replaces one of server.properties, for all worlds or for some. */
function overrulingWorlds(id: string, { catalogue, files, target }: SettingsContext): { shared: InForce | null; worlds: InForce[] } | null {
    const { place } = findSetting(catalogue, id, target);
    const content = place && files.read(place.file, place.path);
    if (!place || !content?.found) {
        return null;
    }
    const shared = plainValue(content.shared, 0);
    return {
        shared: typeof shared === 'number' && shared > 0 ? { world: null, file: place.file, key: place.path, value: shared, note: null } : null,
        worlds: content.worlds.map((world) => ({ ...world, value: plainValue(world.value, 0), note: null })).filter(({ value }) => typeof value === 'number' && value > 0),
    };
}

/** A value as people write it in the file. */
export const show = (value: SettingValue): string => String(value);

/** What to say about one value. */
function judge(setting: Setting, place: SettingPlace, dial: Dial | null, { world, file, key, value, note }: InForce, percent: number, { healthy }: SettingsContext): SettingAdvice {
    const usual = place.default;
    const advice = (status: SettingAdvice['status'], suggested: SettingValue | null, reason: string): SettingAdvice => ({
        ...basics(setting, setting.id, place), status, world, file, key, now: value, suggested, reason: note ? `${reason} ${note}` : reason,
    });
    const step = (to: SettingValue): SettingAdvice => {
        if (healthy) {
            return advice('shown', null, 'The server keeps up, so there is no need to change it.');
        }
        return percent < MIN_PERCENT_FOR_STEP
            ? advice('shown', null, 'This cost is too small to give players less for it.')
            : advice('try', to, 'This is one step to try and not a known best value. Measure, and keep it only if it helped.');
    };

    if (!dial) {
        return advice('shown', null, 'TickDoctor does not know which value costs less.');
    }
    if (typeof dial.less === 'object') {
        return value === dial.less.value ? advice('low', null, 'It is already set to the choice that saves work.')
            : dial.onlyFor ? advice('shown', null, dial.onlyFor) : step(dial.less.value);
    }
    if (typeof value !== 'number' || typeof usual !== 'number') {
        return advice('shown', null, 'There is no number to compare it with.');
    }
    if (value === 0 && dial.zero === 'no limit' && usual > 0) {
        return advice('change', usual, `${show(usual)} is the default, and 0 removes the limit, which allows the most work.`);
    }
    if (value < 0 || (value === 0 && dial.zero !== 'least')) {
        return value === usual
            ? advice('shown', null, 'It is at the default.')
            : advice('shown', null, `${value} has a special meaning here and is no amount. Look it up before changing it.`);
    }
    const lower = dial.less === 'lower';
    if (value === usual) {
        return dial.step ? step(lower ? usual - dial.step : usual + dial.step) : advice('shown', null, 'It is at the default, and no better value is known.');
    }
    if (lower ? value < usual : value > usual) {
        return advice('low', null, `It is already set to less work than the default of ${show(usual)}.`);
    }
    return usual <= 0
        ? advice('shown', null, 'The default switches it off, so there is no number to go back to.')
        : advice('change', usual, `${show(usual)} is the default, and ${lower ? 'more' : 'less'} than that is more work for the server.`);
}

const basics = (setting: Setting | null, id: string, place: SettingPlace | null) => ({
    id,
    name: setting?.name ?? id,
    does: setting?.does ?? '',
    effect: setting?.effect ?? '',
    undo: setting?.undo ?? '',
    default: place?.default ?? null,
    source: place?.source ?? null,
});

const notChecked = (setting: Setting | null, id: string, place: SettingPlace | null, reason: string): SettingAdvice => ({
    ...basics(setting, id, place), status: 'could-not-check', world: null, file: place?.file ?? null, key: place?.path ?? null, now: null, suggested: null, reason,
});
