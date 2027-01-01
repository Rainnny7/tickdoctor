/**
 * Splits Java, Kotlin and Groovy source into names, texts and signs.
 *
 * Everything that decides where code ends lives here: comments, strings with code
 * inside them, and which bracket closes which. What reads the tokens can then
 * trust that a brace is a brace. It never fails: a file that is half written has
 * brackets without a partner, and those end where the text does.
 *
 * @author Braydon (Rainnny)
 */

export type Language = 'java' | 'kotlin' | 'groovy';

export const NAME = 1;
export const TEXT = 2;
export const SIGN = 3;

/** A comment, by position in the text and by line. */
export interface Comment {
    start: number;
    end: number;
    line: number;
    endLine: number;
}

/** Code inside strings inside strings, deeper than anyone writes it, is left as text. */
const MAX_NESTING = 40;

const NEWLINE = 10;
const QUOTE = 34;
const DOLLAR = 36;
const APOSTROPHE = 39;
const STAR = 42;
const SLASH = 47;
const BACKSLASH = 92;
const BACKTICK = 96;
const OPEN_BRACE = 123;
const CLOSE_BRACE = 125;

/** Letters, digits, `_` and `$`. Everything beyond ASCII counts, which is right for all that code really uses. */
function isWord(code: number): boolean {
    return (code >= 97 && code <= 122) || (code >= 65 && code <= 90) || (code >= 48 && code <= 57) || code === 95 || code === DOLLAR || code > 160;
}

const openerOf = (closer: number): number => (closer === 41 ? 40 : closer === 93 ? 91 : OPEN_BRACE);

/** The tokens of one file, as arrays indexed by token number: an object for each would take most of the time. */
export class Tokens {
    readonly text: string;
    readonly language: Language;
    count = 0;
    /** Lines in the file. */
    lines = 1;
    readonly comments: Comment[] = [];
    kind = new Uint8Array(1024);
    start = new Int32Array(1024);
    /** A text has its quotes left out of `start` and `end`. */
    end = new Int32Array(1024);
    /** The line a token starts on, from 1. */
    line = new Int32Array(1024);
    /**
     * For a bracket the token that closes it, or `count` when none does. For a text the
     * token after the code inside it, which directly follows the text. Else -1.
     */
    pair = new Int32Array(1024);
    private readonly open: number[] = [];
    /** The same brackets by their kind, as places in `open`, so that a closer finds its partner without looking at the others. */
    private readonly openOfKind: Record<number, number[]> = { 40: [], 91: [], [OPEN_BRACE]: [] };

    constructor(text: string, language: Language) {
        this.text = text;
        this.language = language;
        this.read(0, 0);
        this.closeDownTo(0, this.count);
    }

    /** The name or text at a token. */
    value(at: number): string {
        return this.text.slice(this.start[at], this.end[at]);
    }

    /** Whether a token is this name. */
    is(at: number, word: string): boolean {
        return this.kind[at] === NAME && at < this.count && this.end[at]! - this.start[at]! === word.length && this.text.startsWith(word, this.start[at]);
    }

    isName(at: number): boolean {
        return at >= 0 && at < this.count && this.kind[at] === NAME;
    }

    /** The sign at a token, or an empty text when it is something else. */
    sign(at: number): string {
        return at >= 0 && at < this.count && this.kind[at] === SIGN ? this.text[this.start[at]!]! : '';
    }

    /** The token after a bracket and all it holds, or the next token when it is not a bracket. Never beyond `limit`. */
    after(at: number, limit: number): number {
        // the arrays hold 0 past the last token, which would send a reader back to the start of the file
        if (at >= this.count) {
            return limit;
        }
        return Math.min(limit, this.pair[at]! >= 0 ? this.pair[at]! + (this.kind[at] === TEXT ? 0 : 1) : at + 1);
    }

    /**
     * The token after a list in angle brackets, or -1 when `<` means less than.
     * The arrow of a function type does not close one.
     */
    afterAngles(at: number, limit: number): number {
        let depth = 0;
        for (let i = at; i < limit;) {
            const sign = this.sign(i);
            if (sign === '<') {
                depth++;
            } else if (sign === '>' && this.sign(i - 1) !== '-') {
                depth--;
                if (depth === 0) {
                    return i + 1;
                }
            } else if (sign === ';' || sign === '{' || sign === '}' || sign === ')' || sign === ']') {
                return -1;
            }
            i = this.after(i, limit);
        }
        return -1;
    }

    private add(kind: number, start: number, end: number): number {
        const at = this.count++;
        if (at === this.kind.length) {
            this.grow();
        }
        this.kind[at] = kind;
        this.start[at] = start;
        this.end[at] = end;
        this.line[at] = this.lines;
        this.pair[at] = -1;
        return at;
    }

    private grow(): void {
        const larger = <Numbers extends Uint8Array | Int32Array>(from: Numbers, to: Numbers): Numbers => {
            to.set(from);
            return to;
        };
        const size = this.kind.length * 4;
        this.kind = larger(this.kind, new Uint8Array(size));
        this.start = larger(this.start, new Int32Array(size));
        this.end = larger(this.end, new Int32Array(size));
        this.line = larger(this.line, new Int32Array(size));
        this.pair = larger(this.pair, new Int32Array(size));
    }

    /** Brackets still open above `depth` end at this token. */
    private closeDownTo(depth: number, at: number): void {
        while (this.open.length > depth) {
            const bracket = this.open.pop()!;
            this.openOfKind[this.text.charCodeAt(this.start[bracket]!)]!.pop();
            this.pair[bracket] = at;
        }
    }

    /** Closes the nearest open bracket of the same kind, when there is one above `base`. */
    private close(at: number, closer: number, base: number): void {
        const place = this.openOfKind[openerOf(closer)]!.at(-1);
        if (place !== undefined && place >= base) {
            this.closeDownTo(place, at);
        }
    }

    /** Reads code from a position. Code inside a string ends at the brace that closes it, and its position is returned. */
    private read(from: number, nesting: number): number {
        const { text, language } = this;
        const base = this.open.length;
        let i = from;
        if (from === 0 && text.startsWith('#!')) {
            i = this.lineEnd(0);
        }
        while (i < text.length) {
            const code = text.charCodeAt(i);
            if (code === NEWLINE) {
                this.lines++;
                i++;
            } else if (code <= 32 || code === 0xfeff || code === 160) {
                i++;
            } else if (code === SLASH && text.charCodeAt(i + 1) === SLASH) {
                const end = this.lineEnd(i);
                this.comments.push({ start: i, end, line: this.lines, endLine: this.lines });
                i = end;
            } else if (code === SLASH && text.charCodeAt(i + 1) === STAR) {
                i = this.blockComment(i);
            } else if (language === 'kotlin' && code === DOLLAR && this.dollarsBeforeQuote(i) > 0) {
                const dollars = this.dollarsBeforeQuote(i);
                i = this.string(i + dollars, dollars, nesting);
            } else if (isWord(code)) {
                let end = i + 1;
                while (end < text.length && isWord(text.charCodeAt(end))) {
                    end++;
                }
                this.add(NAME, i, end);
                i = end;
            } else if (code === QUOTE || code === APOSTROPHE) {
                i = this.string(i, language === 'java' || code === APOSTROPHE ? 0 : 1, nesting);
            } else if (code === BACKTICK && language === 'kotlin') {
                let end = i + 1;
                while (end < text.length && text.charCodeAt(end) !== BACKTICK && text.charCodeAt(end) !== NEWLINE) {
                    end++;
                }
                this.add(NAME, i + 1, end);
                i = end + 1;
            } else if (code === SLASH && language === 'groovy' && this.slashyEnd(i) > 0) {
                const end = this.slashyEnd(i);
                this.add(TEXT, i + 1, end);
                this.pair[this.count - 1] = this.count;
                i = end + 1;
            } else {
                if (nesting > 0 && code === CLOSE_BRACE && (this.openOfKind[OPEN_BRACE]!.at(-1) ?? -1) < base) {
                    break;
                }
                const at = this.add(SIGN, i, i + 1);
                if (code === 40 || code === 91 || code === OPEN_BRACE) {
                    this.openOfKind[code]!.push(this.open.push(at) - 1);
                } else if (code === 41 || code === 93 || code === CLOSE_BRACE) {
                    this.close(at, code, base);
                }
                i++;
            }
        }
        this.closeDownTo(base, this.count);
        return i;
    }

    private lineEnd(from: number): number {
        const end = this.text.indexOf('\n', from);
        return end < 0 ? this.text.length : end;
    }

    private blockComment(from: number): number {
        const { text } = this;
        const line = this.lines;
        let depth = 1;
        let i = from + 2;
        while (i < text.length && depth > 0) {
            const code = text.charCodeAt(i);
            if (code === STAR && text.charCodeAt(i + 1) === SLASH) {
                depth--;
                i += 2;
            } else if (code === SLASH && text.charCodeAt(i + 1) === STAR && this.language === 'kotlin') {
                depth++;
                i += 2;
            } else {
                this.lines += code === NEWLINE ? 1 : 0;
                i++;
            }
        }
        this.comments.push({ start: from, end: i, line, endLine: this.lines });
        return i;
    }

    /** `$$"..."`, where only `$${` starts code. Returns 0 when the dollars are part of a name. */
    private dollarsBeforeQuote(from: number): number {
        let i = from;
        while (this.text.charCodeAt(i) === DOLLAR) {
            i++;
        }
        return this.text.charCodeAt(i) === QUOTE ? i - from : 0;
    }

    /** Reads a string or a character. `dollars` before a brace start code, and 0 means that nothing does. */
    private string(from: number, dollars: number, nesting: number): number {
        const { text } = this;
        const quote = text.charCodeAt(from);
        const triple = text.charCodeAt(from + 1) === quote && text.charCodeAt(from + 2) === quote;
        // in a raw Kotlin string a backslash is only a backslash
        const escapes = !(triple && this.language === 'kotlin');
        const start = from + (triple ? 3 : 1);
        const at = this.add(TEXT, start, start);
        let i = start;
        let after = -1;
        while (i < text.length) {
            const code = text.charCodeAt(i);
            if (code === NEWLINE) {
                if (!triple) {
                    after = i;
                    break;
                }
                this.lines++;
                i++;
            } else if (code === BACKSLASH && escapes) {
                // an escaped line break still has to be counted
                i += text.charCodeAt(i + 1) === NEWLINE ? 1 : 2;
            } else if (code === quote && !triple) {
                after = i + 1;
                break;
            } else if (code === quote && text.charCodeAt(i + 1) === quote && text.charCodeAt(i + 2) === quote) {
                // the last three quotes close it, and those before belong to the text
                while (this.language !== 'java' && text.charCodeAt(i + 3) === quote) {
                    i++;
                }
                after = i + 3;
                break;
            } else if (code === DOLLAR && dollars > 0 && nesting < MAX_NESTING && this.startsCode(i, dollars)) {
                const end = this.read(i + dollars + 1, nesting + 1);
                i = Math.min(text.length, end + 1);
            } else {
                i++;
            }
        }
        this.end[at] = Math.min(i, text.length);
        this.pair[at] = this.count;
        return after < 0 ? text.length : after;
    }

    private startsCode(from: number, dollars: number): boolean {
        for (let i = 0; i < dollars; i++) {
            if (this.text.charCodeAt(from + i) !== DOLLAR) {
                return false;
            }
        }
        return this.text.charCodeAt(from + dollars) === OPEN_BRACE;
    }

    /** Where Groovy's `/pattern/` ends, or 0 for a division. A value before the slash makes it a division. */
    private slashyEnd(from: number): number {
        const last = this.count - 1;
        if (last >= 0 && (this.kind[last] === TEXT || ')]}'.includes(this.sign(last) || ' ') || (this.kind[last] === NAME && !this.is(last, 'return') && !this.is(last, 'case')))) {
            return 0;
        }
        for (let i = from + 1; i < this.text.length && this.text.charCodeAt(i) !== NEWLINE; i++) {
            if (this.text.charCodeAt(i) === BACKSLASH) {
                i++;
            } else if (this.text.charCodeAt(i) === SLASH) {
                return i;
            }
        }
        return 0;
    }
}
