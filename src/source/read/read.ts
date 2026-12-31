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
export function readSource(text: string, file: string, tokens = new Tokens(text, languageOf(file))): SourceFile | null {
    try {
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
    for (let i = tokens.text.indexOf('\n', tokens.start[at]); i >= 0 && i < tokens.end[at]!; i = tokens.text.indexOf('\n', i + 1)) {
        code[++line] = 1;
    }
}
