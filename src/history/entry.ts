/**
 * Reads results that were saved, by the history or from `--json`. Anyone can
 * write such a file, so its shape is checked against the published schema, only
 * fields of the schema are kept, and its text is cleaned like that of a report.
 * No reason for refusing a file ever repeats any of it.
 *
 * @author Braydon (Rainnny)
 */
import { readFileSync } from 'node:fs';
import { cleanText } from '../core/result/clean.ts';
import type { ReportResult } from '../core/result/types.ts';

/** Marks a file as one the store wrote. */
export const FORMAT = 'spark-reader-history';
/** Many times the size of the largest result seen. */
const MAX_BYTES = 32 * 1024 * 1024;
/** Longer than any text of a result. */
const LONGEST_LINE = 20_000;
/** Far more than spark-reader ever lists, so that a made-up file cannot keep it busy. */
const MAX_GROUPS = 20;
const MAX_ROWS = 200;

/** One saved result. */
export interface SavedResult {
    /** Names the report within its server: when it was recorded, and its kind. */
    id: string;
    savedAt: string;
    result: ReportResult;
}

interface Schema {
    $ref?: string;
    const?: unknown;
    enum?: unknown[];
    anyOf?: Schema[];
    type?: string | string[];
    items?: Schema;
    properties?: Record<string, Schema>;
}
type Definitions = Record<string, Schema>;

let published: Definitions | undefined;
const definitionsOf = (): Definitions =>
    (published ??= (JSON.parse(readFileSync(new URL('../../docs/result.schema.json', import.meta.url), 'utf8')) as { $defs: Definitions }).$defs);

const typeOf = (value: unknown): string => (value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value);

/** Marks a value that does not fit, since null is one that can. */
const WRONG = Symbol('wrong');

/** What stands for a field that an older spark-reader did not write yet: null, or an empty list. */
function absent(schema: Schema, definitions: Definitions): unknown {
    const empty = fit(null, schema, definitions);
    return empty === WRONG ? fit([], schema, definitions) : empty;
}

/** A copy with only the fields of the schema and cleaned text. It knows the few words the published schema uses. */
function fit(value: unknown, schema: Schema, definitions: Definitions): unknown {
    if (schema.$ref !== undefined) {
        return fit(value, definitions[schema.$ref.replace('#/$defs/', '')]!, definitions);
    }
    if (schema.anyOf) {
        for (const option of schema.anyOf) {
            const fitted = fit(value, option, definitions);
            if (fitted !== WRONG) {
                return fitted;
            }
        }
        return WRONG;
    }
    if (schema.enum || 'const' in schema) {
        return (schema.enum ?? [schema.const]).includes(value) ? value : WRONG;
    }
    if (![schema.type].flat().includes(typeOf(value)) || (typeof value === 'number' && !Number.isFinite(value))) {
        return WRONG;
    }
    if (typeof value === 'string') {
        return value.split('\n').map((line) => cleanText(line, LONGEST_LINE)).join('\n');
    }
    if (Array.isArray(value)) {
        const items = value.map((item) => fit(item, schema.items!, definitions));
        return items.includes(WRONG) ? WRONG : items;
    }
    if (typeof value === 'object' && value !== null) {
        const out: Record<string, unknown> = {};
        for (const [name, inner] of Object.entries(schema.properties!)) {
            const fitted = Object.hasOwn(value, name) ? fit((value as Record<string, unknown>)[name], inner, definitions) : absent(inner, definitions);
            if (fitted === WRONG) {
                return WRONG;
            }
            out[name] = fitted;
        }
        return out;
    }
    return value;
}

/** A shell on Windows can save text in two bytes for each character. */
const textOf = (buffer: Buffer): string => new TextDecoder(buffer[0] === 0xff && buffer[1] === 0xfe ? 'utf-16le' : 'utf-8').decode(buffer);

interface Parsed {
    format?: unknown;
    version?: unknown;
    savedAt?: unknown;
    result?: unknown;
}

function parse(buffer: Buffer): Parsed {
    if (buffer.length > MAX_BYTES) {
        throw new Error(`it is larger than ${MAX_BYTES / 1024 / 1024} MB, which no saved result is`);
    }
    try {
        // anything but an object has none of the fields asked for below
        return Object(JSON.parse(textOf(buffer))) as Parsed;
    } catch {
        throw new Error('it is not valid JSON');
    }
}

function resultIn(saved: Parsed): ReportResult {
    if (saved.format !== 'spark-reader') {
        throw new Error('spark-reader did not write it');
    }
    if (saved.version !== 1) {
        throw new Error('another version of spark-reader wrote it, and this one cannot read it');
    }
    const definitions = definitionsOf();
    const result = fit(saved, definitions['ReportResult']!, definitions) as ReportResult | typeof WRONG;
    if (result === WRONG) {
        throw new Error('parts of its result are missing or damaged');
    }
    const groups = result.findings ? [result.findings.main, ...result.findings.others].filter((group) => group !== null) : [];
    if (groups.length > MAX_GROUPS || groups.some(({ problems, unlisted, plugins }) => [problems, unlisted, plugins, ...plugins.map(({ methods }) => methods)].some((rows) => rows.length > MAX_ROWS))) {
        throw new Error('it lists more problems than spark-reader ever does');
    }
    return result;
}

/** Whether a file is text that starts like JSON. No report of spark does. */
export const looksSaved = (buffer: Buffer): boolean => textOf(buffer.subarray(0, 200)).trimStart().startsWith('{');

/** Whether the store wrote a file, which is what allows it to be deleted. */
export function isOwnFile(buffer: Buffer): boolean {
    try {
        return parse(buffer).format === FORMAT;
    } catch {
        return false;
    }
}

/** The saved result in a file of the store. Throws the reason when there is none. */
export function readEntry(id: string, buffer: Buffer): SavedResult {
    const { format, version, savedAt, result } = parse(buffer);
    if (format !== FORMAT) {
        throw new Error('spark-reader did not write it');
    }
    if (version !== 1 || typeof savedAt !== 'string') {
        throw new Error('another version of spark-reader wrote it, or it was changed');
    }
    return { id, savedAt: cleanText(savedAt), result: resultIn(Object(result) as Parsed) };
}

/** The result in a file from `--json`, or in one of the store that is named by its path. Throws the reason when there is none. */
export function readSaved(buffer: Buffer): ReportResult {
    const parsed = parse(buffer);
    return parsed.format === FORMAT ? readEntry('', buffer).result : resultIn(parsed);
}
