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

/** What a report says about a stack frame. */
export interface SourceFrame {
    /** As the JVM names it, so an inner class is `Outer$Inner`. */
    className: string;
    methodName: string;
    /** 0 when the report has none, as with every report from the async engine. */
    line: number;
    /** The JVM's descriptor, which tells overloads apart. Empty when the report has none. */
    descriptor: string;
}

/** Where the code of a frame is. */
export interface SourceLocation {
    file: string;
    /** The path shown to people and tools, which leaves out where the project lives on this computer. */
    repoPath: string;
    /** The line that ran if the source has it, else that of the method or class. */
    line: number;
    /** What is not certain about the line, or null. */
    note: string | null;
}

/** Finds the code behind a stack frame. */
export interface SourceLookup {
    /** Null when the class is not in the configured source. */
    locate(frame: SourceFrame): Promise<SourceLocation | null>;
    /** The lines around `line`, or none when the file cannot be read. */
    readAround(file: string, line: number, context: number): Promise<SourceLine[]>;
}

/** For when no source is configured. */
export const NO_SOURCE: SourceLookup = { locate: async () => null, readAround: async () => [] };
