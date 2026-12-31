/**
 * The catalogue of server settings that advice can name: what each does, and
 * which file and key holds it on a given platform and version.
 *
 * Settings move between files as servers change, so advice looks the place up
 * here instead of spelling it out.
 *
 * @author Braydon (Rainnny)
 */
import { mismatch, type Obstacle, type Target } from './checks.ts';
import { Fields } from './fields.ts';
import { oneLine, readApplies } from './schema.ts';
import type { Applies } from './types.ts';
import { printable, readYaml, RuleFileError } from './yaml.ts';

/** Where a setting lives on some platforms and versions. */
export interface SettingPlace {
    applies: Applies;
    /** The path of the file from the server folder. */
    file: string;
    /** The key, with a dot between levels. */
    path: string;
    default: string | number | boolean;
    /** An https link to the code or page that proves it. */
    source: string;
    checked: string;
}

/** One server setting. */
export interface Setting {
    id: string;
    name: string;
    /** What it does. */
    does: string;
    /** What players notice when it is changed to save time. */
    effect: string;
    undo: string;
    places: SettingPlace[];
}

/** A setting's place on one server, or why it is not known. */
export type SettingLookup = { setting: Setting; place: SettingPlace } | { setting: Setting | null; place: null; reason: Obstacle | 'setting unknown' };

const MAX_SETTINGS = 300;
const MAX_PLACES = 30;

/** Reads the catalogue. Throws a RuleFileError naming the file, setting and field. */
export function parseSettings(text: string, file: string): Map<string, Setting> {
    const name = printable(file, 200);
    const top = new Fields(readYaml(text, file), name);
    const entries = top.groups('settings', MAX_SETTINGS);
    top.done();

    const settings = new Map<string, Setting>();
    entries.forEach((entry, i) => {
        const id = entry instanceof Map ? entry.get('id') : undefined;
        const place = `${name}: setting ${typeof id === 'string' ? `"${printable(id)}"` : `number ${i + 1}`}`;
        const setting = readSetting(new Fields(entry, place));
        if (settings.has(setting.id)) {
            throw new RuleFileError(`${place}, field "id": is used by an earlier setting of this file`);
        }
        settings.set(setting.id, setting);
    });
    return settings;
}

function readSetting(fields: Fields): Setting {
    const setting: Setting = {
        id: fields.text('id', 80),
        name: oneLine(fields, 'name', 80),
        does: fields.text('does', 500),
        effect: fields.text('effect', 500),
        undo: fields.text('undo', 500),
        places: fields.groups('places', MAX_PLACES).map((entry, i) => readPlace(fields.child(entry, `places[${i + 1}]`))),
    };
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(setting.id)) {
        fields.fail('id', 'must be lower case words joined by hyphens');
    }
    fields.done();
    return setting;
}

function readPlace(fields: Fields): SettingPlace {
    const value = fields.raw('default');
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        fields.fail('default', 'must be text, a number, or true or false');
    }
    const place: SettingPlace = {
        applies: readApplies(fields.group('applies'), null),
        file: oneLine(fields, 'file', 120),
        path: oneLine(fields, 'path', 200),
        default: value as SettingPlace['default'],
        source: fields.link('source'),
        checked: fields.date('checked'),
    };
    if (/^(?:[/\\~]|[A-Za-z]:)|\.\./.test(place.file)) {
        fields.fail('file', 'must be a path inside the server folder');
    }
    fields.done();
    return place;
}

/** Finds the file, key and default of a setting for one server. */
export function findSetting(settings: Map<string, Setting>, id: string, server: Pick<Target, 'platform' | 'minecraft'>): SettingLookup {
    const setting = settings.get(id);
    if (!setting) {
        return { setting: null, place: null, reason: 'setting unknown' };
    }
    const reasons = new Set<Obstacle>();
    for (const place of setting.places) {
        const reason = mismatch(place.applies, server);
        if (!reason) {
            return { setting, place };
        }
        reasons.add(reason);
    }
    // the reason that came closest: a place for this software exists, but not for this version
    const order: Obstacle[] = ['version unknown', 'version not covered', 'platform unknown', 'wrong platform'];
    return { setting, place: null, reason: order.find((reason) => reasons.has(reason))! };
}
