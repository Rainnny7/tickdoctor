/**
 * Reads one source file, whatever is in it.
 *
 * @author Braydon (Rainnny)
 */
import { readJava } from './java.ts';
import { readKotlin } from './kotlin.ts';
import type { SourceFile } from './structure.ts';
import { TEXT, Tokens, type Language } from './tokens.ts';

/** The language of a file by its name. All that is not Java or Kotlin is read as Groovy, line by line. */
export const languageOf = (file: string): Language => (file.endsWith('.java') ? 'java' : /\.kts?$/.test(file) ? 'kotlin' : 'groovy');

/** What a Java or Kotlin file declares. Null when it is too strange to read, which must not end a run. */
export function readSource(text: string, file: string, known?: Tokens): SourceFile | null {
    try {
        const tokens = known ?? new Tokens(text, languageOf(file));
        const types = tokens.language === 'java' ? readJava(tokens) : readKotlin(tokens, file);
        const code = new Uint8Array(tokens.lines + 2);
        for (let i = 0; i < tokens.count; i++) {
            code[tokens.line[i]!] = 1;
            if (tokens.kind[i] === TEXT) {
                markLines(tokens, i, code);
            }
        }
        // the end of the last line does not start another one
        return { types, lines: Math.max(1, tokens.lines - (text.endsWith('\n') ? 1 : 0)), code };
    } catch {
        // thousands of brackets inside each other are more than the call stack holds
        return null;
    }
}

/** A text over several lines can be charged to its last one. */
function markLines(tokens: Tokens, at: number, code: Uint8Array): void {
    let line = tokens.line[at]!;
    // not indexOf, which looks on to the next line break: on a very long line that is the rest of the file, for every text
    for (let i = tokens.start[at]!; i < tokens.end[at]!; i++) {
        if (tokens.text.charCodeAt(i) === 10) {
            code[++line] = 1;
        }
    }
}
