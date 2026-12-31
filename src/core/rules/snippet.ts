/**
 * Finds a piece of code in a line or statement of source.
 *
 * A pattern is written as the code itself, such as `.getChunkAt(` or
 * `new SimpleDateFormat`, and compared name by name, so spaces do not matter and
 * half a name never matches. Four things stand for something else:
 *
 *   *Map    a name that ends in Map (also `Map*`)
 *   _       any one name or number
 *   ...     anything in between, on the same line or in the same statement
 *   "*x*"   text that contains x; "*" is any text
 *
 * The time a line takes grows with its length and nothing else, so a pattern
 * from a stranger cannot slow the scan down the way a regular expression can.
 *
 * @author Braydon (Rainnny)
 */
import type { Fields } from './fields.ts';
import type { CodeRange, CodeToken, SourceMatcher } from './types.ts';

const MAX_PATTERN = 120;
const MAX_PATTERNS = 40;
/** Longer lines are generated or minified code, which nobody reads advice about. */
const MAX_LINE = 2_000;

type TokenTest = (token: CodeToken) => boolean;

/** A pattern as runs of neighbouring tokens, with anything between two runs. */
interface Pattern {
    runs: TokenTest[][];
    /** The longest plain text in it, without which it cannot be in a file. */
    needs: string;
}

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
            return this.onLine(tokens) !== null && !this.excuses(tokens);
        },
        possibleIn: (file) => wanted.some(({ needs }) => file.includes(needs)),
        onLine(tokens) {
            for (const { runs } of wanted) {
                const found = firstOf(runs, tokens);
                if (found) {
                    return found;
                }
            }
            return null;
        },
        inStatement(tokens) {
            const depths = depthsOf(tokens);
            return wanted.flatMap(({ runs }) => allOf(runs, tokens, depths));
        },
        excuses: (tokens) => unwanted.some(({ runs }) => firstOf(runs, tokens) !== null),
    };
}

function readPattern(fields: Fields, field: string, text: string): Pattern {
    const runs: TokenTest[][] = [];
    let needs = '';
    let named = false;
    for (const part of text.split('...')) {
        const run = tokensOf(part, true).map((token): TokenTest => {
            named ||= token.kind === 'name' && token.value.replace(/[*_]/g, '').length > 1;
            if (token.kind !== 'sign' && token.value !== '_') {
                needs = token.value.split('*').reduce((longest, piece) => (piece.length > longest.length ? piece : longest), needs);
            }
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
    return { runs, needs };
}

function tokenTest({ kind, value }: CodeToken): TokenTest {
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

const isAt = (run: TokenTest[], tokens: CodeToken[], at: number): boolean => at + run.length <= tokens.length && run.every((test, i) => test(tokens[at + i]!));

/** Where the runs occur, each after the one before it. The first place each fits is enough. */
function firstOf(runs: TokenTest[][], tokens: CodeToken[]): CodeRange | null {
    let start = -1;
    let end = 0;
    for (const run of runs) {
        while (end < tokens.length && !isAt(run, tokens, end)) {
            end++;
        }
        if (end >= tokens.length) {
            return null;
        }
        start = start < 0 ? end : start;
        end += run.length;
    }
    return { start, end };
}

/** How many brackets are open before each token, and after the last. */
function depthsOf(tokens: CodeToken[]): number[] {
    const depths = [0];
    for (const { kind, value } of tokens) {
        const change = kind !== 'sign' ? 0 : '([{'.includes(value) ? 1 : ')]}'.includes(value) ? -1 : 0;
        depths.push(depths.at(-1)! + change);
    }
    return depths;
}

/** Everywhere the runs occur in one statement. */
function allOf(runs: TokenTest[][], tokens: CodeToken[], depths: number[]): CodeRange[] {
    const [first, ...others] = runs;
    const found: CodeRange[] = [];
    for (let start = 0; first && start < tokens.length; start++) {
        if (!isAt(first, tokens, start)) {
            continue;
        }
        let end: number | null = start + first.length;
        for (const run of others) {
            end = end === null ? null : nextRun(run, tokens, depths, end, depths[start]!);
        }
        if (end !== null) {
            found.push({ start, end });
        }
    }
    return found;
}

/** The end of the next run in the same brackets as `from`. A comma ends the search, unless the pattern itself opened them. */
function nextRun(run: TokenTest[], tokens: CodeToken[], depths: number[], from: number, outside: number): number | null {
    const depth = depths[from]!;
    for (let i = from; i < tokens.length && depths[i]! >= depth; i++) {
        if (depths[i] !== depth) {
            continue;
        }
        if (isAt(run, tokens, i)) {
            return i + run.length;
        }
        const { kind, value } = tokens[i]!;
        if (kind === 'sign' && value === ',' && depth <= outside) {
            return null;
        }
    }
    return null;
}

/** Splits a line of code into names, texts and signs. Comments are left out. */
function tokensOf(line: string, isPattern = false): CodeToken[] {
    const tokens: CodeToken[] = [];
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
