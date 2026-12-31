/**
 * What a source file declares, under the names that the JVM uses for it.
 *
 * @author Braydon (Rainnny)
 */

/** Lines of a file, both ends included. */
export interface LineRange {
    start: number;
    end: number;
}

/** A method or constructor. `start` counts the annotations above it. */
export interface SourceMethod extends LineRange {
    /** The name in the class file, so a constructor is `<init>`. */
    name: string;
    /** The line of the name. */
    line: number;
    /** Types without package and generics, as `int`, `String` or `long[]`. Null when they cannot be known. */
    parameters: string[] | null;
    /** Code that the compiler moves in here, such as the values of fields in a constructor. */
    elsewhere: LineRange[];
    /** Kotlin puts the body of an inline function into its callers, with its own lines. */
    inline: boolean;
}

/** A class, interface, enum, record or object, or a file of Kotlin functions. */
export interface SourceType extends LineRange {
    /** With the package, as in `shop.Menu$Entry`. Kotlin's anonymous objects have none, see `within`. */
    name: string;
    line: number;
    methods: SourceMethod[];
    /** Kotlin properties, which name the classes that are made for the code in them. */
    properties: SourceMethod[];
    /** Parameters that the compiler puts before those of a constructor. */
    constructorPrefix: string[];
    /** For an anonymous type the class it is in, and in Kotlin also the function: `shop.Menu$open`. */
    within: string | null;
}

/** All that is known about one file. */
export interface SourceFile {
    types: SourceType[];
    lines: number;
    /** 1 for every line that holds code. A line from a report has to be one of them. */
    code: Uint8Array;
}

export const contains = (range: LineRange, line: number): boolean => line >= range.start && line <= range.end;

/** Whether a method has code on a line. */
export const methodHas = (method: SourceMethod, line: number): boolean => contains(method, line) || method.elsewhere.some((range) => contains(range, line));

/** A method with nothing special about it. */
export const newMethod = (name: string, line: number, range: LineRange, parameters: string[] | null, elsewhere: LineRange[] = []): SourceMethod => ({
    name, line, start: range.start, end: range.end, parameters, elsewhere, inline: false,
});
