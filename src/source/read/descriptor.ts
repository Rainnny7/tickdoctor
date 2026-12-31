/**
 * Tells overloads apart by the descriptor that the JVM gives a method, such as
 * `(ILjava/lang/String;)V`.
 *
 * @author Braydon (Rainnny)
 */
import type { SourceMethod } from './structure.ts';

const PRIMITIVES: Record<string, string> = { B: 'byte', C: 'char', D: 'double', F: 'float', I: 'int', J: 'long', S: 'short', Z: 'boolean' };

/** Kotlin's value classes that everyone uses, which are something else in a descriptor. */
const UNSIGNED: Record<string, string> = {
    UInt: 'int', ULong: 'long', UShort: 'short', UByte: 'byte', UIntArray: 'int[]', ULongArray: 'long[]', UShortArray: 'short[]', UByteArray: 'byte[]',
};

/** The types of the parameters without package. Null when it is no descriptor. */
export function parametersOf(descriptor: string): string[] | null {
    const list = /^\(([^)]*)\)/.exec(descriptor)?.[1];
    if (list === undefined) {
        return null;
    }
    const parameters: string[] = [];
    for (const [, dimensions, className, primitive] of list.matchAll(/(\[*)(?:L([^;]+);|([BCDFIJSZ]))/g)) {
        const type = className ? className.replace(/^.*[/.$](?=.)/, '') : PRIMITIVES[primitive!]!;
        parameters.push(type + '[]'.repeat(dimensions!.length));
    }
    return parameters;
}

/** What a method in a class file has in common with the one it comes from: its parameters, those and a sign for each default used, or only the code. */
export type Origin = 'written' | 'defaults' | 'code';

/**
 * The methods that fit a descriptor best. More than one when it does not decide.
 * `prefix` stands for parameters that the compiler puts before the written ones.
 */
export function fitting(methods: SourceMethod[], descriptor: string, prefix: string[], origin: Origin): SourceMethod[] {
    const given = parametersOf(descriptor);
    if (methods.length < 2 || given === null) {
        return methods;
    }
    if (origin === 'defaults' || given.at(-1) === 'DefaultConstructorMarker') {
        return bestOf(methods, defaultsScore(prefix, given));
    }
    if (origin === 'code') {
        // a lambda takes what it uses from around it, so its parameters are a hint of which method to name first, and no more
        const likely = bestOf(methods, (parameters) => ([0, 1, 2].some((offset) => same(parameters, given, offset) === parameters.length) ? parameters.length : -1));
        return [...new Set([...likely, ...methods])];
    }
    return bestOf(methods, (parameters) => {
        const all = [...prefix, ...parameters];
        // names that differ, such as a typealias or a mapped class, count against a method and do not rule it out
        return all.length === given.length ? same(all, given, 0) : -1;
    });
}

/** Methods whose parameters are written just as in the descriptor. Kotlin changes the name of those with a value class, which never are. */
export function writtenAs(method: SourceMethod, descriptor: string): boolean {
    const given = parametersOf(descriptor);
    return given !== null && method.parameters !== null && method.parameters.length <= given.length && method.parameters.every((type, i) => type === given[i]);
}

const same = (parameters: string[], given: string[], offset: number): number => parameters.filter((type, i) => (UNSIGNED[type] ?? type) === given[offset + i] || type === given[offset + i]).length;

/** The methods with the highest score. All of them when none has one, and unknown parameters are never ruled out. */
function bestOf(methods: SourceMethod[], score: (parameters: string[]) => number): SourceMethod[] {
    const scores = methods.map((method) => (method.parameters === null ? -1 : score(method.parameters)));
    const highest = Math.max(...scores);
    return highest < 0 ? methods : methods.filter((method, i) => scores[i] === highest || method.parameters === null);
}

/** Kotlin adds an int for every 32 parameters and one object, and puts the instance first when there is one. */
function defaultsScore(prefix: string[], given: string[]): (parameters: string[]) => number {
    const written = given.length - 1 - Math.ceil((given.length - 1) / 33);
    return (parameters) => {
        const all = [...prefix, ...parameters];
        return all.length === written ? same(all, given, 0) : all.length === written - 1 ? same(all, given, 1) : -1;
    };
}
