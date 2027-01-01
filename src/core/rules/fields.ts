/**
 * Reads the fields of a rule file one by one, so that every mistake can name
 * the file, the entry and the field.
 *
 * @author Braydon (Rainnny)
 */
import { printable, RuleFileError, type Value } from './yaml.ts';

const MAX_TEXT = 1_500;
const MAX_LIST = 200;

/** Without `URL.canParse`, which browsers learned only late in 2023. */
function urlOf(text: string): URL | null {
    try {
        return new URL(text);
    } catch {
        return null;
    }
}

/** One map of a file, with the place it came from. */
export class Fields {
    readonly #values: Map<string, Value>;
    readonly #used = new Set<string>();
    /** What an error starts with: the file and the entry. */
    readonly #place: string;
    /** The path of this map inside the entry, e.g. `when.under`. */
    readonly #path: string;

    constructor(value: Value | undefined, place: string, path = '') {
        this.#place = place;
        this.#path = path;
        if (!(value instanceof Map)) {
            this.fail('', value === undefined || value === null ? 'is missing' : 'must be a group of named fields');
        }
        this.#values = value as Map<string, Value>;
    }

    /** Stops with an error about one field. */
    fail(field: string, message: string): never {
        const path = [this.#path, field].filter(Boolean).join('.');
        throw new RuleFileError(`${this.#place}${path ? `, field "${printable(path, 120)}"` : ''}: ${message}`);
    }

    has(field: string): boolean {
        return this.#values.has(field);
    }

    /** The value as it is, marked as known. */
    raw(field: string): Value | undefined {
        this.#used.add(field);
        return this.#values.get(field);
    }

    /** Text on one or more lines. */
    text(field: string, limit = MAX_TEXT): string {
        return this.#checkText(field, this.raw(field), limit);
    }

    optionalText(field: string, limit = MAX_TEXT): string | null {
        return this.has(field) ? this.text(field, limit) : (this.raw(field), null);
    }

    /** A list of text. One text on its own counts as a list of one. */
    list(field: string, limit = 300): string[] {
        const value = this.raw(field);
        const items = Array.isArray(value) ? value : [value ?? null];
        if (value === undefined) {
            this.fail(field, 'is missing');
        }
        if (items.length === 0 || items.length > MAX_LIST) {
            this.fail(field, `must hold 1 to ${MAX_LIST} entries`);
        }
        return items.map((item) => this.#checkText(field, item, limit));
    }

    /** A list of maps. */
    groups(field: string, limit: number): Value[] {
        const value = this.raw(field);
        if (!Array.isArray(value) || value.length === 0) {
            this.fail(field, value === undefined ? 'is missing' : 'must be a list with at least one entry');
        }
        if ((value as Value[]).length > limit) {
            this.fail(field, `holds more than ${limit} entries`);
        }
        return value as Value[];
    }

    /** A map inside this one. */
    group(field: string): Fields {
        const value = this.raw(field);
        return new Fields(value, this.#place, [this.#path, field].filter(Boolean).join('.'));
    }

    /** An entry of a list inside this map. */
    child(value: Value, name: string): Fields {
        return new Fields(value, this.#place, [this.#path, name].filter(Boolean).join('.'));
    }

    /** A web address that may be shown to people. */
    link(field: string): string {
        const text = this.text(field, 400);
        const url = urlOf(text);
        if (!url || url.protocol !== 'https:' || url.username || url.password || !/^https:\/\/[\x21-\x7e]+$/.test(text)) {
            this.fail(field, 'must be a link that starts with https://');
        }
        return text;
    }

    /** A day written as yyyy-mm-dd. */
    date(field: string): string {
        const text = this.text(field, 40);
        const day = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
        if (!day || Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== text) {
            this.fail(field, 'must be a day written as yyyy-mm-dd');
        }
        return text;
    }

    /** Stops when the map holds a field nothing asked for, which is most often a typing mistake. */
    done(): void {
        for (const name of this.#values.keys()) {
            if (!this.#used.has(name)) {
                this.fail(name, `is not a known field here. Known: ${[...this.#used].join(', ')}`);
            }
        }
    }

    #checkText(field: string, value: Value | undefined, limit: number): string {
        if (value === undefined || value === null) {
            return this.fail(field, 'is missing');
        }
        if (typeof value === 'number' || typeof value === 'boolean') {
            return this.fail(field, `must be text. Put it in quotes: "${value}"`);
        }
        if (typeof value !== 'string') {
            return this.fail(field, 'must be text');
        }
        const text = value.trim();
        if (text === '') {
            return this.fail(field, 'is empty');
        }
        if (text.length > limit) {
            return this.fail(field, `is longer than ${limit} characters`);
        }
        return text;
    }
}
