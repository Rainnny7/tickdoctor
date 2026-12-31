/**
 * How the core asks for a user's own source code.
 *
 * The core also has to run in a browser, which has no file system, so it only
 * knows this shape. Reading and indexing files lives in `src/source/`.
 *
 * @author Braydon (Rainnny)
 */

/** One line of a source file, with its 1-based number. */
export interface SourceLine {
    n: number;
    text: string;
}

/** Where a class or method is declared. */
export interface SourceLocation {
    file: string;
    /** The path shown to people and tools, which leaves out where the project lives on this computer. */
    repoPath: string;
    line: number;
}

/** Finds the code behind a stack frame. */
export interface SourceLookup {
    /** Null when the class is not in the configured source. */
    locate(className: string, methodName: string): Promise<SourceLocation | null>;
    /** The lines around `line`, or none when the file cannot be read. */
    readAround(file: string, line: number, context: number): Promise<SourceLine[]>;
}

/** For when no source is configured. */
export const NO_SOURCE: SourceLookup = { locate: async () => null, readAround: async () => [] };
