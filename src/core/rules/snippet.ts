/**
 * Finds a piece of code in a line of source.
 *
 * A pattern is written as the code itself, such as `.getChunkAt(` or
 * `new SimpleDateFormat`, and compared name by name, so spaces do not matter and
 * half a name never matches. Four things stand for something else:
 *
 *   *Map    a name that ends in Map (also `Map*`)
 *   _       any one name or number
 *   ...     anything in between, on the same line
 *   "*x*"   text that contains x; "*" is any text
 *
 * The time a line takes grows with its length and nothing else, so a pattern
 * from a stranger cannot slow the scan down the way a regular expression can.
 *
 * @author Braydon (Rainnny)
 */
import type { Fields } from './fields.ts';
import type { SourceMatcher } from './types.ts';

const MAX_PATTERN = 120;
const MAX_PATTERNS = 40;
/** Longer lines are generated or minified code, which nobody reads advice about. */
const MAX_LINE = 2_000;

type Kind = 'name' | 'text' | 'sign';

interface Token {
    kind: Kind;
    value: string;
}

type TokenTest = (token: Token) => boolean;

/** A pattern as runs of neighbouring tokens, with anything between two runs. */
type Pattern = TokenTest[][];

/** Builds the check of a rule's `scan` field: any of `match`, and none of `except`. */
export function readSnippets(fields: Fields): SourceMatcher {
    const read = (field: string): Pattern[] => {
        const list = fields.list(field, MAX_PATTERN);
        if (list.length > MAX_PATTERNS) {
            fields.fail(field, `holds more than ${MAX_PATTERNS} patterns`);
        }
        return list.map((text) => readPattern(fields, field, text));
    };
    const wanted = read('match');
    const unwanted = fields.has('except') ? read('except') : [];
    fields.raw('except');
    return {
        test(line) {
            if (line.length > MAX_LINE) {
                return false;
            }
            const tokens = tokensOf(line);
            return wanted.some((pattern) => occurs(pattern, tokens)) && !unwanted.some((pattern) => occurs(pattern, tokens));
        },
    };
}

function readPattern(fields: Fields, field: string, text: string): Pattern {
    const runs: Pattern = [];
    let named = false;
    for (const part of text.split('...')) {
        const run = tokensOf(part, true).map((token): TokenTest => {
            named ||= token.kind === 'name' && token.value.replace(/[*_]/g, '').length > 1;
            return tokenTest(token);
        });
        if (run.length > 0) {
            runs.push(run);
        }
        named ||= run.length > 2;
    }
    if (!named) {
        fields.fail(field, 'each pattern needs a name of at least two letters or three signs in a row, or it would match nearly every line');
    }
    return runs;
}

function tokenTest({ kind, value }: Token): TokenTest {
    if (kind === 'name' && value === '_') {
        return (token) => token.kind === 'name';
    }
    if (kind === 'sign' || !value.includes('*')) {
        return (token) => token.kind === kind && token.value === value;
    }
    const pieces = value.split('*');
    return (token) => token.kind === kind && fits(pieces, token.value);
}

/** Whether text is made of the pieces in order, with anything between them. */
function fits(pieces: string[], text: string): boolean {
    const first = pieces[0]!;
    const last = pieces.at(-1)!;
    if (text.length < first.length + last.length || !text.startsWith(first) || !text.endsWith(last)) {
        return false;
    }
    let from = first.length;
    for (const piece of pieces.slice(1, -1)) {
        const at = text.indexOf(piece, from);
        if (at < 0) {
            return false;
        }
        from = at + piece.length;
    }
    return from <= text.length - last.length;
}

/** Whether every run occurs, each after the one before it. The first place each fits is enough. */
function occurs(pattern: Pattern, tokens: Token[]): boolean {
    let from = 0;
    for (const run of pattern) {
        let found = -1;
        for (let i = from; i + run.length <= tokens.length; i++) {
            if (run.every((test, j) => test(tokens[i + j]!))) {
                found = i;
                break;
            }
        }
        if (found < 0) {
            return false;
        }
        from = found + run.length;
    }
    return true;
}

/** Splits a line of code into names, texts and signs. Comments are left out. */
function tokensOf(line: string, isPattern = false): Token[] {
    const tokens: Token[] = [];
    let i = 0;
    while (i < line.length) {
        const character = line[i]!;
        if (/\s/.test(character)) {
            i++;
        } else if (character === '"' || character === "'") {
            const quote = line.startsWith(character.repeat(3), i) ? character.repeat(3) : character;
            const start = i + quote.length;
            let end = start;
            while (end < line.length && !line.startsWith(quote, end)) {
                end += line[end] === '\\' ? 2 : 1;
            }
            tokens.push({ kind: 'text', value: line.slice(start, end) });
            i = end + quote.length;
        } else if (!isPattern && line.startsWith('//', i)) {
            break;
        } else if (!isPattern && line.startsWith('/*', i)) {
            const end = line.indexOf('*/', i + 2);
            i = end < 0 ? line.length : end + 2;
        } else if (/[\w$]/.test(character) || (isPattern && character === '*' && /[\w$]/.test(line[i + 1] ?? ''))) {
            let end = i + 1;
            while (end < line.length && (/[\w$]/.test(line[end]!) || (isPattern && line[end] === '*'))) {
                end++;
            }
            tokens.push({ kind: 'name', value: line.slice(i, end) });
            i = end;
        } else {
            tokens.push({ kind: 'sign', value: character });
            i++;
        }
    }
    return tokens;
}
