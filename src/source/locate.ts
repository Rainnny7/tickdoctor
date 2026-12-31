/**
 * Finds the line behind a stack frame, and says so when it is not certain.
 *
 * A wrong line costs more than none, because people read it and believe it. So a line
 * from the report counts only if the method has code there, and in every other
 * case the place is where the method is declared.
 *
 * @author Braydon (Rainnny)
 */
import type { SourceFrame } from '../core/format/source.ts';
import { textOf } from './files.ts';
import { fitting, writtenAs, type Origin } from './read/descriptor.ts';
import { groovyMethod, groovyTypes, linesOf } from './read/groovy.ts';
import { languageOf, readSource } from './read/read.ts';
import { contains, methodHas, type SourceFile, type SourceMethod, type SourceType } from './read/structure.ts';
import type { SourceIndex } from './source.ts';

/** A place in a file. The note says what is not certain about it, and is null when nothing is. */
export interface Place {
    file: string;
    line: number;
    note: string | null;
}

/** How much of a frame was found, best first. A class can be declared in several files, and the best wins. */
type Answer = Omit<Place, 'file'> & { rank: 'exact' | 'method' | 'class' };

const RANKS: Array<Answer['rank']> = ['exact', 'method', 'class'];

/** The methods a frame can mean. */
interface Meant {
    methods: SourceMethod[];
    origin: Origin;
    prefix: string[];
}

type FileReader = (frame: SourceFrame) => Answer | null;

/** Looks up frames in an index, and reads each file once. */
export function locator(index: SourceIndex): (frame: SourceFrame) => Promise<Place | null> {
    const readers = new Map<string, Promise<FileReader>>();
    const readerOf = (file: string): Promise<FileReader> => {
        const reader = readers.get(file) ?? openFile(file);
        readers.set(file, reader);
        return reader;
    };
    return async (frame) => {
        const files = filesOf(index, frame.className);
        const answers: Array<{ file: string; answer: Answer }> = [];
        for (const file of files) {
            const answer = (await readerOf(file))(frame);
            if (answer) {
                answers.push({ file, answer });
            }
        }
        const rank = RANKS.find((wanted) => answers.some(({ answer }) => answer.rank === wanted));
        const best = answers.filter(({ answer }) => answer.rank === rank);
        const first = best[0];
        if (!first) {
            return null;
        }
        const { line, note } = first.answer;
        return { file: first.file, line, note: note ?? (best.length > 1 ? `${best.length} files in your source declare this, and it can be any of them` : null) };
    };
}

/** The files that declare a class or the outermost one around it. */
function filesOf(index: SourceIndex, className: string): string[] {
    for (let name = className; name; name = name.slice(0, Math.max(0, name.lastIndexOf('$')))) {
        const files = index.get(name);
        if (files) {
            return files;
        }
    }
    return [];
}

async function openFile(file: string): Promise<FileReader> {
    const text = await textOf(file);
    if (text === null) {
        return () => null;
    }
    const language = languageOf(file);
    if (language === 'groovy') {
        return groovyReader(linesOf(text));
    }
    const source = readSource(text, file);
    return source === null ? () => null : (frame) => (language === 'java' ? inJava(source, frame) : inKotlin(source, frame));
}

/** Nothing is checked here: the line in the report is taken as it is. */
function groovyReader(lines: string[]): FileReader {
    const types = groovyTypes(lines);
    return ({ className, methodName, line }) => {
        const outer = className.split('$')[0]!;
        const writtenIn = /\$_([A-Za-z0-9]+)_closure\d+/.exec(className)?.[1];
        const classLine = types.get(outer) ?? 1;
        const declared = line ? null : groovyMethod(lines, classLine, writtenIn ?? methodName);
        return { line: line || (declared ?? classLine), note: null, rank: line || declared ? 'exact' : 'class' };
    };
}

/** Turns the methods that a frame can mean into one place. */
function choose(source: SourceFile, frame: SourceFrame, { methods, origin, prefix }: Meant, sure: (line: number) => boolean = () => false): Answer {
    const { line, descriptor } = frame;
    if (line > 0 && ((source.code[line] === 1 && methods.some((method) => methodHas(method, line))) || sure(line))) {
        return { line, note: null, rank: 'exact' };
    }
    const fit = fitting(methods, descriptor, prefix, origin);
    const at = fit[0]!.line;
    if (line > 0) {
        const note = `the report says line ${line}, which is not in this method, so your source is not the version that ran`;
        return { line: at, note, rank: 'method' };
    }
    const lines = new Set(fit.map((method) => method.line));
    return { line: at, note: lines.size > 1 ? `one of ${lines.size} methods with this name, and the report does not say which` : null, rank: 'exact' };
}

/** For a method that the source does not have. */
const onlyClass = (type: SourceType): Answer => ({
    line: type.line, note: 'the class, because it does not declare this method: the compiler or a tool made it, or your source is not the version that ran', rank: 'class',
});

/** The class with the longest name that a class name starts with. */
function around(source: SourceFile, className: string): SourceType | null {
    for (let name = className; name; name = name.slice(0, Math.max(0, name.lastIndexOf('$')))) {
        const type = source.types.find((entry) => entry.name === name || entry.name.startsWith(`${name}__`));
        if (type) {
            return type;
        }
    }
    return null;
}

const named = (type: SourceType, name: string): SourceMethod[] => type.methods.filter((method) => method.name === name);

/** The methods of a class that a name in a Java class file stands for. */
function javaMethods(type: SourceType, methodName: string): Meant {
    const lambda = /^lambda\$(.*)\$\d+$/.exec(methodName)?.[1];
    // before Java 9 a lambda inside another one did not keep the name
    const methods = lambda === 'null' ? type.methods : named(type, lambda === 'new' ? '<init>' : lambda === 'static' ? '<clinit>' : lambda ?? methodName);
    return { methods, origin: lambda === undefined ? 'written' : 'code', prefix: methodName === '<init>' ? type.constructorPrefix : [] };
}

function inJava(source: SourceFile, frame: SourceFrame): Answer | null {
    const { className, methodName, line } = frame;
    const type = around(source, className);
    if (!type) {
        return null;
    }
    if (type.name === className) {
        const fits = (candidate: SourceType): boolean => javaMethods(candidate, methodName).methods.some((method) => line === 0 || methodHas(method, line));
        // javac numbers anonymous classes in the order it needs them, which now and then is not that of the text
        const others = type.within === null || fits(type) ? [] : source.types.filter((other) => other.within === type.within && fits(other));
        const meant = javaMethods(others.length === 1 ? others[0]! : type, methodName);
        if (meant.methods.length > 0) {
            return choose(source, frame, meant);
        }
        return /^(?:access\$\d+|\$deserializeLambda\$)$/.test(methodName) ? { line: type.line, note: null, rank: 'class' } : onlyClass(type);
    }
    if (/^\$\d+$/.test(className.slice(type.name.length)) && methodName === '<clinit>') {
        // the class that javac makes for a switch over an enum, with the line of the switch
        const inside = contains(type, line) && source.code[line] === 1;
        return { line: inside ? line : type.line, note: null, rank: 'class' };
    }
    return onlyClass(type);
}

/**
 * The names in the source that a name in a Kotlin class file can come from, longest first:
 * `open$lambda$0`, `open$default`, `open$my_module` and `open-aBc12_d` are all `open`.
 */
function kotlinNames(methodName: string): string[] {
    const parts = methodName.replace(/^access\$/, '').split('$');
    const names: string[] = [];
    for (let length = parts.length; length > 0; length--) {
        const name = parts.slice(0, length).join('$');
        const plain = name.replace(/-(?:impl\d*|[\w-]{7})$/, '');
        const special = /^_(init|get|set)_(?:(.+)_)?$/.exec(plain);
        names.push(name, plain, ...(special ? [special[2] ?? '<init>'] : []), ...(plain.endsWith('_delegate') ? [plain.slice(0, -9)] : []));
    }
    return names.filter(Boolean);
}

/** With `code` the name is that of a class made for code in the method, and not of the method itself. */
function kotlinMethods(source: SourceFile, type: SourceType, methodName: string, code = false): Meant {
    const companion = source.types.find((entry) => entry.name === `${type.name}$Companion`);
    const origin: Origin = methodName.endsWith('$default') ? 'defaults' : code || methodName.includes('$lambda$') ? 'code' : 'written';
    for (const name of kotlinNames(methodName)) {
        const methods = named(type, name);
        const properties = type.properties.filter((property) => property.name === name);
        // code can come from the value of a property as well as from a method with the same name
        const lists = [origin === 'code' ? [...methods, ...properties] : methods, properties, companion ? named(companion, name) : []];
        const found = lists.find((list) => list.length > 0);
        if (found) {
            return { methods: found, origin, prefix: name === '<init>' ? type.constructorPrefix : [] };
        }
    }
    return { methods: [], origin: 'written', prefix: [] };
}

/** The methods that kotlinc writes for an enum. */
const KOTLIN_ENUM = new Set(['values', 'valueOf', 'getEntries', '$values']);

function inKotlin(source: SourceFile, frame: SourceFrame): Answer | null {
    const { className, methodName, line } = frame;
    const type = around(source, className);
    if (!type) {
        return null;
    }
    // code of an inline function keeps its own lines wherever it is put
    const inlined = (at: number): boolean => source.code[at] === 1 && source.types.some((entry) => entry.methods.some((method) => method.inline && contains(method, at)));
    const settle = (meant: Meant, descriptor = frame.descriptor): Answer => {
        const answer = choose(source, { ...frame, descriptor }, meant, inlined);
        // kotlinc gives code from inline functions of other files numbers past the end of this one
        return line > source.lines
            ? { ...answer, rank: 'exact', note: `the report says line ${line}, past the end of this file: code of an inline function that ran in this method, or another version of the file` }
            : answer;
    };
    const rest = className.slice(type.name.length).replace(/^\$DefaultImpls/, '').split('$').filter(Boolean);
    if (/^(?:WhenMappings|EntriesMappings)$/.test(rest[0] ?? '')) {
        return { line: type.line, note: null, rank: 'class' };
    }
    if (rest.length === 0 || type.name.startsWith(`${className}__`)) {
        if (line >= type.start && line < type.line && source.code[line] !== 1) {
            // the doc comment, where kotlinc puts what a class gets from its interfaces
            return { line: type.line, note: null, rank: 'class' };
        }
        if (KOTLIN_ENUM.has(methodName) && type.methods.some((method) => method.name === '$values')) {
            // their line in the report is the last one of the file
            return { line: type.line, note: null, rank: 'exact' };
        }
        const meant = kotlinMethods(source, type, methodName);
        if (line === 0 && /-[\w-]{7}(?:\$default)?$/.test(methodName)) {
            const changed = meant.methods.filter((method) => !writtenAs(method, frame.descriptor));
            const replaced = (method: SourceMethod): boolean => changed.some((other) => other.parameters?.length === method.parameters?.length);
            meant.methods = meant.methods.filter((method) => changed.includes(method) || !replaced(method));
        }
        return meant.methods.length > 0 ? settle(meant) : onlyClass(type);
    }
    if (className.includes('$$inlined$')) {
        // a copy of a class from an inline function, with the lines of the file that function is in
        const answer = inMadeClass(source, type, rest, { ...frame, line: 0 }, (meant, descriptor = frame.descriptor) => choose(source, { ...frame, line: 0, descriptor }, meant));
        return { ...answer, note: answer.note ?? 'the method that calls an inline function, whose code this is' };
    }
    return inMadeClass(source, type, rest, frame, settle);
}

/** A class that kotlinc made for an anonymous object, a lambda or a suspend function: `Menu$open$1`. */
function inMadeClass(source: SourceFile, type: SourceType, rest: string[], { methodName, line }: SourceFrame, settle: (meant: Meant, descriptor?: string) => Answer): Answer {
    const written = rest.slice(0, rest.includes('inlined') ? rest.indexOf('inlined') : undefined).filter((part) => !/^\d+$/.test(part));
    const prefixes = [[type.name, ...written], [type.name, ...written.slice(0, -1)]].map((parts) => parts.join('$'));
    const objects = source.types
        .filter((entry) => entry.within !== null && prefixes.includes(entry.within) && (line === 0 || contains(entry, line)))
        .map((entry) => kotlinMethods(source, entry, methodName))
        .filter((meant) => meant.methods.length > 0);
    if (objects.length === 1) {
        return settle(objects[0]!);
    }
    const outer = written.length > 0
        ? kotlinMethods(source, type, written[0]!, true)
        : { methods: type.methods.filter((method) => method.name === '<init>' || method.name === '<clinit>'), origin: 'code' as const, prefix: [] };
    if (outer.methods.length === 0) {
        return onlyClass(type);
    }
    const answer = settle(outer, '');
    return objects.length > 1 && line === 0 && answer.note === null
        ? { ...answer, note: `the method around it, because it holds ${objects.length} anonymous objects with this method` }
        : answer;
}
