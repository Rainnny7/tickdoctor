/**
 * Reads which classes and functions a Kotlin file declares.
 *
 * Kotlin has no sign at the end of a statement, so where one ends is told by what
 * the next line starts with. kotlinc names the classes it makes for lambdas and
 * anonymous objects after the function around them and a number. It gives numbers to
 * more than can be seen in the source, so those keep the function and no number.
 *
 * @author Braydon (Rainnny)
 */
import { goesOn } from './statements.ts';
import { newMethod, type LineRange, type SourceMethod, type SourceType } from './structure.ts';
import type { Tokens } from './tokens.ts';

const MODIFIERS = new Set([
    'public', 'private', 'protected', 'internal', 'open', 'final', 'abstract', 'sealed', 'const', 'lateinit', 'inner', 'data', 'enum', 'annotation', 'value', 'inline',
    'suspend', 'tailrec', 'operator', 'infix', 'external', 'override', 'expect', 'actual', 'vararg', 'noinline', 'crossinline', 'companion', 'in', 'out', 'reified',
]);
/** After one of these a modifier is no modifier but a name, as in `fun copy(out: Buffer, value: Int)`. */
const NAME_ENDS = new Set([':', '=', ',', ')', '.', '>', '?']);
/** Words that start a declaration and can be nothing else. */
const DECLARES = new Set(['class', 'interface', 'object', 'fun', 'val', 'var', 'typealias', 'constructor', 'init']);

/** Kotlin types that are something else in a class file, when they cannot be null. */
const PRIMITIVES: Record<string, string> = {
    Int: 'int', Long: 'long', Short: 'short', Byte: 'byte', Char: 'char', Boolean: 'boolean', Float: 'float', Double: 'double',
};
const RENAMED: Record<string, string> = {
    Int: 'Integer', Char: 'Character', Any: 'Object', Nothing: 'Void', MutableList: 'List', MutableSet: 'Set', MutableMap: 'Map', MutableCollection: 'Collection',
    MutableIterable: 'Iterable', MutableIterator: 'Iterator', MutableListIterator: 'ListIterator', KFunction: 'KFunction',
};
const ARRAYS: Record<string, string> = {
    IntArray: 'int[]', LongArray: 'long[]', ShortArray: 'short[]', ByteArray: 'byte[]', CharArray: 'char[]', BooleanArray: 'boolean[]', FloatArray: 'float[]', DoubleArray: 'double[]',
};

interface Modifiers {
    next: number;
    words: Set<string>;
    /** The name from `@JvmName`, by what it is for: `get`, `set`, or empty for the declaration itself. */
    names: Map<string, string>;
    jvmStatic: boolean;
}

interface Scope {
    type: SourceType;
    /** What the names of classes in here start with: the class, or the class and function. */
    prefix: string;
    /** What goes before the name of a class declared directly in here. */
    classPrefix: string;
    variables: Map<string, string>;
    /** Lines that run when an object is made, and when the class is loaded. */
    instance: LineRange[];
    statics: LineRange[];
    /** The function that a local function is written in, as part of its name. */
    localName: string;
}

const capital = (name: string): string => name.slice(0, 1).toUpperCase() + name.slice(1);

/** The name kotlinc gives the class for the functions of a file. */
function fileClass(file: string): string {
    const plain = file.replace(/^.*[\\/]/, '').replace(/\.kts?$/, '').replace(/[^\p{L}\p{N}_$]/gu, '_');
    return `${capital(/^\d/.test(plain) ? `_${plain}` : plain)}Kt`;
}

/** The classes of a file. The one for the functions outside any class comes first, when there are some. */
export function readKotlin(tokens: Tokens, file: string): SourceType[] {
    const types: SourceType[] = [];
    const { line, count } = tokens;
    const newLine = (at: number): boolean => at > 0 && at < count && line[at]! > endLine(at - 1);

    /** The line a token ends on, which matters for a raw string. */
    function endLine(at: number): number {
        if (tokens.kind[at] !== 2 || line[at] === line[at + 1]) {
            return line[at]!;
        }
        let lines = line[at]!;
        for (let i = tokens.start[at]!; i < tokens.end[at]!; i++) {
            lines += tokens.text.charCodeAt(i) === 10 ? 1 : 0;
        }
        return lines;
    }

    /** The first line of the doc comment above a token. kotlinc puts the methods it writes for a class there. */
    function docLine(at: number): number | null {
        const comment = tokens.comments.findLast((entry) => entry.end <= tokens.start[at]!);
        return comment && comment.start >= (at > 0 ? tokens.end[at - 1]! : 0) && tokens.text.startsWith('/**', comment.start) ? comment.line : null;
    }

    function readModifiers(from: number, limit: number): Modifiers {
        const out: Modifiers = { next: from, words: new Set(), names: new Map(), jvmStatic: false };
        let i = from;
        while (i < limit) {
            if (tokens.sign(i) === '@') {
                i = readAnnotation(i, limit, out);
            } else if (tokens.isName(i) && MODIFIERS.has(tokens.value(i)) && !NAME_ENDS.has(tokens.sign(i + 1))) {
                out.words.add(tokens.value(i++));
            } else if (tokens.is(i, 'context') && tokens.sign(i + 1) === '(') {
                i = tokens.after(i + 1, limit);
            } else if (tokens.is(i, 'fun') && tokens.is(i + 1, 'interface')) {
                i++;
            } else {
                break;
            }
        }
        out.next = Math.min(i, limit);
        return out;
    }

    function readAnnotation(at: number, limit: number, out: Modifiers): number {
        let i = at + 1;
        let target = '';
        if (tokens.isName(i) && tokens.sign(i + 1) === ':') {
            target = tokens.value(i);
            i += 2;
        }
        const several = tokens.sign(i) === '[';
        const end = several ? tokens.after(i, limit) : limit;
        i += several ? 1 : 0;
        do {
            let name = '';
            while (tokens.isName(i) && i < end) {
                name = tokens.value(i++);
                if (tokens.sign(i) !== '.') {
                    break;
                }
                i++;
            }
            if (tokens.sign(i) === '<') {
                i = Math.max(i + 1, tokens.afterAngles(i, end));
            }
            if (name === 'JvmStatic') {
                out.jvmStatic = true;
            } else if (name === 'JvmMultifileClass') {
                out.words.add('multifile');
            }
            if (tokens.sign(i) === '(' && !newLine(i)) {
                if (name === 'JvmName') {
                    const text = [i + 1, i + 3].find((value) => tokens.kind[value] === 2 && value < end);
                    out.names.set(target === 'file' ? '' : target, text === undefined ? '' : tokens.value(text));
                }
                i = tokens.after(i, end);
            }
        } while (several && i < end - 1 && tokens.isName(i));
        return several ? end : Math.max(i, at + 1);
    }

    /** The token after a type, which can be a function type. */
    function afterType(from: number, limit: number): number {
        let i = readModifiers(from, limit).next;
        while (i < limit) {
            const sign = tokens.sign(i);
            if (sign === '(') {
                i = tokens.after(i, limit);
            } else if (tokens.isName(i)) {
                i++;
            } else {
                return i;
            }
            while (i < limit) {
                const angles = tokens.sign(i) === '<' ? tokens.afterAngles(i, limit) : -1;
                if (angles > 0) {
                    i = angles;
                } else if (tokens.sign(i) === '?' || tokens.sign(i) === '&' || tokens.sign(i) === '*') {
                    i++;
                } else {
                    break;
                }
            }
            if (tokens.sign(i) === '.') {
                i++;
            } else if (tokens.sign(i) === '-' && tokens.sign(i + 1) === '>') {
                i = readModifiers(i + 2, limit).next;
            } else if (!(tokens.sign(i - 1) === '&')) {
                return i;
            }
        }
        return i;
    }

    /** A type as the class file has it, without package and generics. */
    function typeName(from: number, limit: number, variables: Map<string, string>): string {
        const { next, words } = readModifiers(from, limit);
        let last = '';
        let parameterCount = 0;
        let isFunction = false;
        let nullable = false;
        let argument = -1;
        let i = next;
        while (i < limit) {
            const sign = tokens.sign(i);
            if (tokens.isName(i)) {
                last = tokens.value(i);
                nullable = false;
                i++;
            } else if (sign === '(') {
                const close = tokens.after(i, limit);
                if (tokens.sign(close) !== '-') {
                    // brackets around a type
                    const inner = typeName(i + 1, close - 1, variables);
                    if (close >= limit || tokens.sign(close) === '?') {
                        return boxed(inner);
                    }
                    last = inner;
                    i = close;
                    continue;
                }
                parameterCount += (last ? 1 : 0) + listLength(i, limit);
                isFunction = true;
                break;
            } else if (sign === '<') {
                argument = i + 1;
                const end = tokens.afterAngles(i, limit);
                if (end < 0) {
                    break;
                }
                i = end;
            } else {
                nullable ||= sign === '?';
                i++;
            }
        }
        if (isFunction) {
            return `Function${parameterCount + (words.has('suspend') ? 1 : 0)}`;
        }
        const variable = variables.get(last);
        if (variable !== undefined) {
            return nullable ? boxed(variable) : variable;
        }
        if (last === 'Array' && argument > 0) {
            return `${boxed(typeName(argument, tokens.afterAngles(argument - 1, limit) - 1, variables))}[]`;
        }
        return ARRAYS[last] ?? (nullable ? undefined : PRIMITIVES[last]) ?? RENAMED[last] ?? last;
    }

    const boxed = (type: string): string => (type === 'int' ? 'Integer' : type === 'char' ? 'Character' : PRIMITIVES[capital(type)] === type ? capital(type) : type);

    /** How many things are in a list, not counting an empty end. */
    function listLength(open: number, limit: number): number {
        const close = Math.min(tokens.pair[open]!, limit);
        let length = 0;
        let filled = false;
        for (let i = open + 1; i < close;) {
            const angles = tokens.sign(i) === '<' ? tokens.afterAngles(i, close) : -1;
            if (tokens.sign(i) === ',') {
                length++;
                filled = false;
            } else {
                filled = true;
            }
            i = angles > 0 ? angles : tokens.after(i, close);
        }
        return length + (filled ? 1 : 0);
    }

    function typeVariables(at: number, limit: number, variables: Map<string, string>): number {
        const end = tokens.afterAngles(at, limit);
        if (end < 0) {
            return at + 1;
        }
        let i = at + 1;
        while (i < end - 1) {
            i = readModifiers(i, end).next;
            const name = tokens.value(i);
            const typeEnd = tokens.sign(i + 1) === ':' ? afterType(i + 2, end - 1) : i + 1;
            variables.set(name, typeEnd > i + 1 ? typeName(i + 2, typeEnd, variables) : 'Object');
            i = Math.max(typeEnd, i + 1);
            while (i < end - 1 && tokens.sign(i) !== ',') {
                i++;
            }
            i++;
        }
        return end;
    }

    interface Parameter {
        name: string;
        type: string;
        at: number;
        /** `val` or `var`, when the constructor makes it a property. */
        property: string;
        names: Map<string, string>;
    }

    /** Reads the parameters between two brackets, and the code in their defaults. */
    function parameters(open: number, scope: Scope, variables: Map<string, string>): Parameter[] {
        const limit = Math.min(tokens.pair[open]!, count);
        const out: Parameter[] = [];
        let i = open + 1;
        while (i < limit) {
            const { next, words, names } = readModifiers(i, limit);
            i = next;
            const property = tokens.is(i, 'val') || tokens.is(i, 'var') ? tokens.value(i++) : '';
            const at = i;
            if (tokens.isName(at) && tokens.sign(at + 1) === ':') {
                const end = afterType(at + 2, limit);
                const type = typeName(at + 2, end, variables);
                out.push({ name: tokens.value(at), type: words.has('vararg') ? `${type}[]` : type, at, property, names });
                i = end;
            }
            const defaultFrom = i;
            while (i < limit && tokens.sign(i) !== ',') {
                i = tokens.after(i, limit);
            }
            readCode(defaultFrom, i, scope);
            i++;
        }
        return out;
    }

    /** Whether a declaration of a class or file starts here, and not an expression. */
    function startsDeclaration(at: number, limit: number): boolean {
        if (tokens.sign(at) === '@') {
            return true;
        }
        if (!tokens.isName(at)) {
            return false;
        }
        if (DECLARES.has(tokens.value(at)) && !(tokens.is(at, 'init') && tokens.sign(at + 1) !== '{')) {
            return true;
        }
        if ((tokens.is(at, 'get') || tokens.is(at, 'set')) && tokens.sign(at + 1) === '(') {
            return true;
        }
        const { next, words } = readModifiers(at, limit);
        return words.size > 0 && next > at && next < limit && (DECLARES.has(tokens.value(next)) || tokens.is(next, 'set') || tokens.is(next, 'get'));
    }

    /** The token after an expression. In a class only a declaration can follow, which is the surer sign. */
    function afterExpression(from: number, limit: number, inClass: boolean): number {
        let i = from;
        while (i < limit) {
            const sign = tokens.sign(i);
            if (sign === ';' || sign === '}' || sign === ')' || sign === ']' || (sign === ',' && !inClass)) {
                return i;
            }
            if (i > from && newLine(i) && !goesOn(tokens, i) && (inClass ? startsDeclaration(i, limit) : sign !== '{')) {
                return i;
            }
            i = tokens.after(i, limit);
        }
        return limit;
    }

    function rangeOf(from: number, end: number): LineRange {
        const last = Math.min(Math.max(from, end - 1), count - 1);
        return { start: line[from]!, end: endLine(last) };
    }

    function newType(name: string, nameAt: number, range: LineRange, within: string | null): SourceType {
        const type: SourceType = { name, line: line[nameAt]!, ...range, methods: [], properties: [], constructorPrefix: [], within };
        types.push(type);
        return type;
    }

    /** The scope inside a function or property, whose name becomes part of the names in it. */
    const inside = (scope: Scope, name: string, variables = scope.variables): Scope => ({
        ...scope, variables, prefix: `${scope.prefix}$${name}`, localName: scope.localName ? `${scope.localName}$${name}` : name,
    });

    /** Reads what follows the name of a class or object, and returns the token after it. */
    function readClass(start: number, at: number, limit: number, type: SourceType, words: Set<string>, outer: Scope | null): number {
        const variables = new Map(outer?.variables);
        const scope: Scope = { type, prefix: type.name || type.within!, classPrefix: `${type.name || type.within!}$`, variables, instance: [], statics: [], localName: '' };
        let i = at;
        if (tokens.sign(i) === '<') {
            i = typeVariables(i, limit, variables);
        }
        const beforeConstructor = readModifiers(i, limit).next;
        const constructorAt = tokens.is(beforeConstructor, 'constructor') ? beforeConstructor + 1 : tokens.sign(i) === '(' ? i : -1;
        let given: Parameter[] | null = null;
        if (constructorAt >= 0 && tokens.sign(constructorAt) === '(') {
            given = parameters(constructorAt, scope, variables);
            i = tokens.after(constructorAt, limit);
        }
        if (tokens.sign(i) === ':') {
            i = readSupertypes(i + 1, limit, scope);
        }
        if (tokens.is(i, 'where')) {
            while (i < limit && tokens.sign(i) !== '{' && !(newLine(i) && startsDeclaration(i, limit))) {
                i = tokens.after(i, limit);
            }
        }
        const header = rangeOf(start, i + (tokens.sign(i) === '{' ? 1 : 0));
        scope.instance.push(header);
        scope.statics.push(header);
        type.constructorPrefix = words.has('enum') ? ['String', 'int'] : words.has('inner') && outer ? [outer.type.name.replace(/^.*[.$]/, '')] : [];
        let end = i;
        if (tokens.sign(i) === '{') {
            const close = Math.min(tokens.pair[i]!, limit);
            end = Math.min(close + 1, limit);
            type.end = Math.max(type.start, line[Math.min(close, count - 1)]!);
            const body = words.has('enum') ? readConstants(i + 1, close, scope) : i + 1;
            readMembers(body, close, scope);
        } else {
            type.end = header.end;
        }
        addImplied(scope, given, words, header, outer);
        return end;
    }

    function readSupertypes(from: number, limit: number, scope: Scope): number {
        let i = from;
        while (i < limit) {
            i = afterType(i, limit);
            if (tokens.sign(i) === '(' ) {
                const end = tokens.after(i, limit);
                readCode(i + 1, end - 1, scope);
                i = end;
            }
            if (tokens.is(i, 'by')) {
                const start = i + 1;
                i = start;
                while (i < limit && tokens.sign(i) !== ',' && tokens.sign(i) !== '{' && !(newLine(i) && !goesOn(tokens, i) && i > start)) {
                    i = tokens.after(i, limit);
                }
                readCode(start, i, scope);
            }
            if (tokens.sign(i) !== ',') {
                break;
            }
            i++;
        }
        return i;
    }

    /** Methods that kotlinc writes. They point to the line that asks for them. */
    function addImplied(scope: Scope, given: Parameter[] | null, words: Set<string>, header: LineRange, outer: Scope | null): void {
        const { type, instance, statics } = scope;
        const has = (name: string): boolean => type.methods.some((method) => method.name === name);
        const imply = (name: string, parameterTypes: string[] | null, at = type.line): void => {
            if (!has(name)) {
                type.methods.push(newMethod(name, at, { start: at, end: at }, parameterTypes, [header]));
            }
        };
        for (const { name, type: parameterType, at, property, names } of given ?? []) {
            if (property) {
                addAccessors(scope, name, line[at]!, rangeOf(at, at + 1), property === 'var', names, parameterType);
            }
        }
        if (words.has('data') || words.has('value')) {
            const types = (given ?? []).map((parameter) => parameter.type);
            if (words.has('data')) {
                (given ?? []).forEach(({ at }, i) => imply(`component${i + 1}`, [], line[at]));
                imply('copy', types);
            }
            imply('toString', []);
            imply('hashCode', []);
            imply('equals', ['Object']);
        }
        if (words.has('value')) {
            ['box', 'unbox', 'constructor'].forEach((name) => imply(name, null));
        }
        if (words.has('enum')) {
            imply('values', []);
            imply('valueOf', ['String']);
            imply('getEntries', []);
            imply('$values', []);
        }
        if (given || !has('<init>')) {
            type.methods.push(newMethod('<init>', type.line, header, given ? given.map((parameter) => parameter.type) : type.within ? null : []));
        }
        for (const method of type.methods) {
            if (method.name === '<init>') {
                method.elsewhere = instance;
            }
        }
        if (words.has('companion') && outer) {
            // a companion keeps its values in the class around it
            outer.statics.push(...instance);
        }
        // whether an object sets its values in one or the other depends on the compiler
        const loaded = words.has('object') ? [...statics, ...instance] : statics;
        type.methods.push(newMethod('<clinit>', type.line, header, [], loaded));
    }

    function addAccessors(scope: Scope, name: string, at: number, range: LineRange, isVar: boolean, names: Map<string, string>, type: string | null, receiver: string[] = []): { get: SourceMethod; set: SourceMethod | null } {
        const is = /^is[^a-z]/.test(name);
        const get = newMethod(names.get('get') ?? (is ? name : `get${capital(name)}`), at, range, receiver);
        const set = isVar ? newMethod(names.get('set') ?? `set${capital(is ? name.slice(2) : name)}`, at, range, type === null ? null : [...receiver, type]) : null;
        scope.type.methods.push(get, ...(set ? [set] : []));
        scope.type.properties.push(newMethod(name, at, range, null));
        return { get, set };
    }

    function readConstants(from: number, limit: number, scope: Scope): number {
        let i = from;
        while (i < limit) {
            const start = i;
            i = readModifiers(i, limit).next;
            if (tokens.sign(i) === ';') {
                return i + 1;
            }
            if (!tokens.isName(i) || DECLARES.has(tokens.value(i))) {
                return start;
            }
            const nameAt = i++;
            if (tokens.sign(i) === '(') {
                const end = tokens.after(i, limit);
                readCode(i + 1, end - 1, scope);
                i = end;
            }
            if (tokens.sign(i) === '{') {
                const constant = newType(`${scope.type.name}$${tokens.value(nameAt)}`, nameAt, rangeOf(start, start + 1), null);
                i = readClass(start, i, limit, constant, new Set(['enum']), scope);
            }
            scope.statics.push(rangeOf(start, i));
            if (tokens.sign(i) === ',') {
                i++;
            } else if (tokens.sign(i) !== ';') {
                break;
            }
        }
        return i;
    }

    function readMembers(from: number, limit: number, scope: Scope): void {
        let i = from;
        while (i < limit) {
            const start = i;
            const modifiers = readModifiers(i, limit);
            i = modifiers.next;
            if (i >= limit) {
                return;
            }
            if (modifiers.words.has('expect')) {
                // only a promise, and the class file comes from the file that keeps it
                i = afterExpression(i, limit, true);
                continue;
            }
            if (tokens.is(i, 'class') || tokens.is(i, 'interface') || (tokens.is(i, 'object') && (tokens.isName(i + 1) || modifiers.words.has('companion')))) {
                i = readNamedClass(start, i, limit, modifiers, scope);
            } else if (tokens.is(i, 'fun')) {
                i = readFunction(start, i, limit, modifiers, scope, true);
            } else if (tokens.is(i, 'val') || tokens.is(i, 'var')) {
                i = readProperty(start, i, limit, modifiers, scope);
            } else if (tokens.is(i, 'init') && tokens.sign(i + 1) === '{') {
                const end = tokens.after(i + 1, limit);
                scope.instance.push(rangeOf(start, end));
                readCode(i + 2, end - 1, scope);
                i = end;
            } else if (tokens.is(i, 'constructor') && tokens.sign(i + 1) === '(') {
                i = readConstructor(start, i, limit, scope);
            } else if (tokens.is(i, 'typealias')) {
                i = afterExpression(i + 1, limit, true);
            } else {
                // a statement of a script, or something half written
                const end = Math.max(i + 1, afterExpression(i, limit, true));
                readCode(i, end, scope);
                i = end;
            }
        }
    }

    function readNamedClass(start: number, keyword: number, limit: number, { words }: Modifiers, scope: Scope): number {
        const named = tokens.isName(keyword + 1) && !(newLine(keyword + 1) && startsDeclaration(keyword + 1, limit));
        const nameAt = named ? keyword + 1 : keyword;
        const type = newType(`${scope.classPrefix}${named ? tokens.value(nameAt) : 'Companion'}`, nameAt, rangeOf(start, nameAt + 1), null);
        words.add(tokens.value(keyword));
        type.start = docLine(start) ?? type.start;
        return readClass(start, nameAt + 1, limit, type, words, scope);
    }

    function readConstructor(start: number, at: number, limit: number, scope: Scope): number {
        const given = parameters(at + 1, scope, scope.variables).map((parameter) => parameter.type);
        let i = tokens.after(at + 1, limit);
        if (tokens.sign(i) === ':') {
            // this(...) or super(...)
            const open = i + 2;
            i = tokens.sign(open) === '(' ? tokens.after(open, limit) : open;
            readCode(open, i, scope);
        }
        if (tokens.sign(i) === '{') {
            const end = tokens.after(i, limit);
            readCode(i + 1, end - 1, scope);
            i = end;
        }
        scope.type.methods.push(newMethod('<init>', line[at]!, rangeOf(start, i), given));
        return i;
    }

    /** Reads a function from `fun` on. Without a name it is an expression, and only its body counts. */
    function readFunction(start: number, keyword: number, limit: number, { words, names, jvmStatic }: Modifiers, scope: Scope, inClass: boolean): number {
        const variables = new Map(scope.variables);
        let i = keyword + 1;
        if (tokens.sign(i) === '<') {
            i = typeVariables(i, limit, variables);
        }
        const from = i;
        while (i < limit && !(tokens.sign(i) === '(' && tokens.isName(i - 1) && i > from)) {
            const sign = tokens.sign(i);
            if (sign === '{' || sign === '}' || sign === '=' || sign === ';' || (sign === '(' && tokens.sign(tokens.after(i, limit)) !== '.' && tokens.sign(tokens.after(i, limit)) !== '?' && tokens.sign(tokens.after(i, limit)) !== '-')) {
                break;
            }
            const angles = sign === '<' ? tokens.afterAngles(i, limit) : -1;
            i = angles > 0 ? angles : tokens.after(i, limit);
        }
        const isNamed = tokens.sign(i) === '(' && tokens.isName(i - 1) && i > from;
        if (tokens.sign(i) !== '(') {
            return Math.max(i, keyword + 1);
        }
        const nameAt = isNamed ? i - 1 : keyword;
        const name = isNamed ? tokens.value(nameAt) : '';
        const body = isNamed ? inside(scope, name, variables) : scope;
        const receiver = isNamed && nameAt > from ? [typeName(from, nameAt - 1, variables)] : [];
        const given = parameters(i, body, variables).map((parameter) => parameter.type);
        i = tokens.after(i, limit);
        if (tokens.sign(i) === ':') {
            i = afterType(i + 1, limit);
        }
        if (tokens.is(i, 'where')) {
            while (i < limit && tokens.sign(i) !== '{' && tokens.sign(i) !== '=' && !(newLine(i) && startsDeclaration(i, limit))) {
                i = tokens.after(i, limit);
            }
        }
        if (tokens.sign(i) === '{') {
            const end = tokens.after(i, limit);
            readCode(i + 1, end - 1, body);
            i = end;
        } else if (tokens.sign(i) === '=') {
            const end = afterExpression(i + 1, limit, inClass);
            readCode(i + 1, end, body);
            i = end;
        }
        if (isNamed) {
            const method = newMethod(names.get('') ?? (inClass ? name : body.localName), line[nameAt]!, rangeOf(start, i), [...receiver, ...given, ...(words.has('suspend') ? ['Continuation'] : [])]);
            method.inline = words.has('inline');
            scope.type.methods.push(method);
            if (method.name !== name && inClass) {
                // classes made inside it still have the name from the source
                scope.type.properties.push({ ...method, name });
            }
            if (jvmStatic) {
                const outer = types.find((type) => type.name === scope.type.name.replace(/\$[^$]*$/, ''));
                outer?.methods.push(method);
            }
        }
        return i;
    }

    function readProperty(start: number, keyword: number, limit: number, { words, names }: Modifiers, scope: Scope): number {
        const variables = new Map(scope.variables);
        let i = keyword + 1;
        if (tokens.sign(i) === '<') {
            i = typeVariables(i, limit, variables);
        }
        i = readModifiers(i, limit).next;
        const from = i;
        let nameAt = -1;
        while (i < limit) {
            const sign = tokens.sign(i);
            if (tokens.isName(i)) {
                if (nameAt >= 0 && tokens.sign(i - 1) !== '.') {
                    break;
                }
                nameAt = i++;
            } else if (sign === '.' || sign === '?') {
                i++;
            } else if (sign === '(' && nameAt < 0) {
                i = tokens.after(i, limit);
            } else {
                const angles = sign === '<' ? tokens.afterAngles(i, limit) : -1;
                if (angles < 0) {
                    break;
                }
                i = angles;
            }
        }
        if (nameAt < 0) {
            return Math.max(i, keyword + 1);
        }
        const name = tokens.value(nameAt);
        const receiver = nameAt > from ? [typeName(from, nameAt - 1, variables)] : [];
        let type: string | null = null;
        if (tokens.sign(i) === ':') {
            const end = afterType(i + 1, limit);
            type = typeName(i + 1, end, variables);
            i = end;
        }
        const body = inside(scope, name, variables);
        if (tokens.sign(i) === '=' || tokens.is(i, 'by')) {
            const end = afterExpression(i + 1, limit, true);
            readCode(i + 1, end, body);
            i = end;
            scope.instance.push(rangeOf(start, i));
        }
        const declared = rangeOf(start, Math.max(i, nameAt + 1));
        const { get, set } = addAccessors(scope, name, line[nameAt]!, declared, tokens.is(keyword, 'var'), names, type, receiver);
        i = readAccessors(i, limit, body, get, set, words.has('inline'));
        scope.type.properties.at(-1)!.end = rangeOf(start, i).end;
        return i;
    }

    function readAccessors(from: number, limit: number, body: Scope, get: SourceMethod, set: SourceMethod | null, inline: boolean): number {
        let i = from;
        while (i < limit) {
            const start = tokens.sign(i) === ';' ? i + 1 : i;
            const { next, names, words } = readModifiers(start, limit);
            const accessor = tokens.is(next, 'get') ? get : tokens.is(next, 'set') ? set : null;
            if (!accessor || next >= limit) {
                break;
            }
            accessor.name = names.get('') ?? accessor.name;
            accessor.inline = inline || words.has('inline');
            i = next + 1;
            if (tokens.sign(i) !== '(') {
                // `private set` has a line of its own, while the value stays where it was
                Object.assign(accessor, { elsewhere: [{ start: accessor.start, end: accessor.end }], line: line[next]!, ...rangeOf(start, i) });
                continue;
            }
            i = tokens.after(i, limit);
            if (tokens.sign(i) === ':') {
                i = afterType(i + 1, limit);
            }
            const open = i;
            if (tokens.sign(i) === '{') {
                i = tokens.after(i, limit);
                readCode(open + 1, i - 1, body);
            } else if (tokens.sign(i) === '=') {
                i = afterExpression(i + 1, limit, true);
                readCode(open + 1, i, body);
            }
            Object.assign(accessor, { line: line[next]!, ...rangeOf(start, i) });
        }
        return i;
    }

    /** Looks for classes, objects and functions inside statements. */
    function readCode(from: number, limit: number, scope: Scope): void {
        let i = from;
        while (i < limit) {
            if (!tokens.isName(i) || tokens.sign(i - 1) === '.' || tokens.sign(i - 1) === ':' && tokens.sign(i - 2) === ':') {
                i++;
            } else if (tokens.is(i, 'object') && (tokens.sign(i + 1) === ':' || tokens.sign(i + 1) === '{')) {
                const type = newType('', i, rangeOf(i, i + 1), scope.prefix);
                i = Math.max(i + 1, readClass(i, i + 1, limit, type, new Set(), scope));
            } else if ((tokens.is(i, 'class') || tokens.is(i, 'interface')) && tokens.isName(i + 1)) {
                i = readNamedClass(i, i, limit, readModifiersBefore(i, from), { ...scope, classPrefix: `${scope.prefix}$` });
            } else if (tokens.is(i, 'fun')) {
                i = readFunction(i, i, limit, readModifiersBefore(i, from), scope, false);
            } else {
                i++;
            }
        }
    }

    function readModifiersBefore(at: number, from: number): Modifiers {
        let i = at;
        while (i > from && tokens.isName(i - 1) && MODIFIERS.has(tokens.value(i - 1))) {
            i--;
        }
        return readModifiers(i, at);
    }

    let packageName = '';
    let i = 0;
    // `@file:` has to come before everything else
    const about: Modifiers = { next: 0, words: new Set(), names: new Map(), jvmStatic: false };
    while (tokens.sign(i) === '@' && tokens.is(i + 1, 'file')) {
        i = readAnnotation(i, count, about);
    }
    const given = about.names.get('');
    const facade = about.words.has('multifile') ? `${given ?? fileClass(file)}__${fileClass(file)}` : given ?? fileClass(file);
    if (tokens.is(i, 'package')) {
        for (i++; i < count && !newLine(i) && tokens.sign(i) !== ';'; i++) {
            packageName += tokens.isName(i) ? `${tokens.value(i)}.` : '';
        }
    }
    // what `import a.Path as OtherPath` calls something else has its real name in a descriptor
    const variables = new Map<string, string>();
    while (tokens.is(i, 'import') || tokens.sign(i) === ';') {
        i++;
        while (i < count && !newLine(i) && tokens.sign(i) !== ';') {
            if (tokens.is(i, 'as') && tokens.isName(i + 1)) {
                variables.set(tokens.value(i + 1), tokens.value(i - 1));
            }
            i++;
        }
    }

    const top = newType(packageName + facade, 0, { start: 1, end: tokens.lines }, null);
    const statics: LineRange[] = [];
    readMembers(i, count, { type: top, prefix: top.name, classPrefix: packageName, variables, instance: statics, statics, localName: '' });
    const first = top.methods[0];
    if (first) {
        top.line = first.line;
        top.methods.push(newMethod('<clinit>', first.line, { start: first.line, end: first.line }, [], statics));
    } else {
        types.shift();
    }
    return types;
}
