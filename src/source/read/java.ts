/**
 * Reads which classes and methods a Java file declares.
 *
 * It knows the parts of the grammar that decide a name in the class file, and
 * steps over the rest. Anonymous and local classes are counted in the order of the
 * text, which is the order in which javac numbers them in all but rare cases.
 *
 * @author Braydon (Rainnny)
 */
import { newMethod, type LineRange, type SourceMethod, type SourceType } from './structure.ts';
import type { Tokens } from './tokens.ts';

const MODIFIERS = new Set(['public', 'private', 'protected', 'static', 'final', 'abstract', 'native', 'synchronized', 'transient', 'volatile', 'strictfp', 'default', 'sealed']);

type Kind = 'class' | 'interface' | 'enum' | 'record';

/** The class whose body is read, with what its members need to know. */
interface Scope {
    type: SourceType;
    simpleName: string;
    kind: Kind;
    /** Type variables and what they are once generics are gone. */
    variables: Map<string, string>;
    /** How many local classes have each name so far. The empty name is for anonymous ones. */
    counts: Map<string, number>;
    /** Lines that run in the static initialiser, and in every constructor. */
    statics: LineRange[];
    instance: LineRange[];
}

/** The classes of a file, outer ones before those inside them. */
export function readJava(tokens: Tokens): SourceType[] {
    const types: SourceType[] = [];
    const { line, count } = tokens;
    const isType = (at: number): boolean =>
        ((tokens.is(at, 'class') || tokens.is(at, 'interface') || tokens.is(at, 'enum')) && tokens.isName(at + 1)) ||
        // `case Shop record when (…)` names a variable, and no record can have these names
        (tokens.is(at, 'record') && tokens.isName(at + 1) && !tokens.is(at + 1, 'when') && !tokens.is(at + 1, 'instanceof') && '(<'.includes(tokens.sign(at + 2) || ' '));

    function afterAnnotation(at: number, limit: number): number {
        let i = at + 2;
        while (i < limit && tokens.sign(i) === '.' && tokens.isName(i + 1)) {
            i += 2;
        }
        return tokens.sign(i) === '(' ? tokens.after(i, limit) : i;
    }

    /** Steps over annotations and modifiers. */
    function afterModifiers(from: number, limit: number): { next: number; isStatic: boolean } {
        let i = from;
        let isStatic = false;
        while (i < limit) {
            if (tokens.sign(i) === '@' && !tokens.is(i + 1, 'interface')) {
                i = afterAnnotation(i, limit);
            } else if (tokens.is(i, 'non') && tokens.sign(i + 1) === '-') {
                i += 3;
            } else if (tokens.isName(i) && MODIFIERS.has(tokens.value(i))) {
                isStatic ||= tokens.is(i, 'static');
                i++;
            } else {
                break;
            }
        }
        return { next: Math.min(i, limit), isStatic };
    }

    /** Reads `<T extends Shop, U>` into the variables, and returns the token after it. */
    function typeVariables(at: number, limit: number, variables: Map<string, string>): number {
        const end = tokens.afterAngles(at, limit);
        if (end < 0) {
            return at + 1;
        }
        let i = at + 1;
        while (i < end - 1) {
            i = afterModifiers(i, end).next;
            const name = tokens.value(i);
            const bounded = tokens.is(i + 1, 'extends');
            variables.set(name, bounded ? typeName(i + 2, end, variables) : 'Object');
            while (i < end - 1 && tokens.sign(i) !== ',') {
                const inner = tokens.sign(i) === '<' ? tokens.afterAngles(i, end) : -1;
                i = inner > 0 ? inner : tokens.after(i, end);
            }
            i++;
        }
        return end;
    }

    /** The type that starts at a token, without package and generics. */
    function typeName(from: number, limit: number, variables: Map<string, string>): string {
        let name = '';
        let dimensions = '';
        let i = from;
        while (i < limit) {
            const sign = tokens.sign(i);
            if (sign === '@') {
                i = afterAnnotation(i, limit);
                continue;
            }
            if (tokens.isName(i)) {
                if (name && tokens.sign(i - 1) !== '.') {
                    break;
                }
                name = tokens.value(i);
            } else if (sign === '[') {
                dimensions += '[]';
            } else if (sign === '<') {
                const end = tokens.afterAngles(i, limit);
                if (end < 0) {
                    break;
                }
                i = end;
                continue;
            } else if (sign === '.' && tokens.sign(i + 1) === '.') {
                dimensions += '[]';
                break;
            } else if (sign !== '.') {
                break;
            }
            i = tokens.after(i, limit);
        }
        const known = variables.get(name);
        return (known ?? name) + dimensions;
    }

    /** Reads the parameters between two brackets, with the token of each name. */
    function parameters(open: number, variables: Map<string, string>): Array<{ type: string; at: number }> {
        const limit = Math.min(tokens.pair[open]!, count);
        const out: Array<{ type: string; at: number }> = [];
        let i = open + 1;
        while (i < limit) {
            const from = afterModifiers(i, limit).next;
            let at = from;
            let dimensions = '';
            for (i = from; i < limit && tokens.sign(i) !== ',';) {
                const sign = tokens.sign(i);
                const angles = sign === '<' ? tokens.afterAngles(i, limit) : -1;
                if (sign === '@') {
                    i = afterAnnotation(i, limit);
                    continue;
                }
                if (tokens.isName(i)) {
                    at = i;
                    dimensions = '';
                } else if (sign === '[') {
                    dimensions += '[]';
                }
                i = angles > 0 ? angles : tokens.after(i, limit);
            }
            // `this` as a parameter only carries annotations
            if (at > from && !tokens.is(at, 'this')) {
                out.push({ type: typeName(from, at, variables) + dimensions, at });
            }
            i++;
        }
        return out;
    }

    function newScope(name: string, simpleName: string, kind: Kind, from: number, nameAt: number, open: number, variables: Map<string, string>): Scope {
        const header = { start: line[from]!, end: line[Math.min(open, count - 1)]! };
        const close = Math.min(tokens.pair[open]!, count - 1);
        const type: SourceType = {
            name, line: line[nameAt]!, start: header.start, end: line[close]!, methods: [], properties: [], constructorPrefix: [], within: null,
        };
        types.push(type);
        return { type, simpleName, kind, variables, counts: new Map(), statics: [header], instance: [header] };
    }

    /** Reads a type from its keyword on. `name` turns the plain name into that of the class file. Returns the token after it. */
    function readType(from: number, keyword: number, limit: number, name: (simple: string) => string, prefix: string[], outerVariables: Map<string, string>): number {
        const nameAt = keyword + 1;
        const kind = tokens.value(keyword) as Kind;
        const simpleName = tokens.value(nameAt);
        const variables = new Map(outerVariables);
        let i = nameAt + 1;
        if (tokens.sign(i) === '<') {
            i = typeVariables(i, limit, variables);
        }
        const components = kind === 'record' && tokens.sign(i) === '(' ? parameters(i, variables) : [];
        while (i < limit && tokens.sign(i) !== '{') {
            if (tokens.sign(i) === ';' || tokens.sign(i) === '}') {
                return i + 1;
            }
            i = tokens.after(i, limit);
        }
        if (i >= limit) {
            return limit;
        }
        const scope = newScope(name(simpleName), simpleName, kind, from, nameAt, i, variables);
        const { type } = scope;
        type.constructorPrefix = kind === 'enum' ? ['String', 'int'] : prefix;
        const close = Math.min(tokens.pair[i]!, limit);
        let body = i + 1;
        if (kind === 'enum') {
            body = readConstants(body, close, scope);
        }
        readMembers(body, close, scope, components.map((component) => component.type));
        addImplied(scope, components);
        return close + 1;
    }

    /** Methods that the compiler writes. They point to the line that asks for them. */
    function addImplied(scope: Scope, components: Array<{ type: string; at: number }>): void {
        const { type, kind, statics, instance } = scope;
        const has = (name: string, parameterCount: number): boolean => type.methods.some((method) => method.name === name && method.parameters?.length === parameterCount);
        const header = instance[0]!;
        const imply = (name: string, given: string[], at = type.line): void => {
            if (!has(name, given.length)) {
                type.methods.push(newMethod(name, at, { start: at, end: at }, given, [header]));
            }
        };
        if (kind === 'record') {
            components.forEach(({ at }) => imply(tokens.value(at), [], line[at]));
            imply('toString', []);
            imply('hashCode', []);
            imply('equals', ['Object']);
            const canonical = components.map((component) => component.type);
            if (!type.methods.some((method) => method.name === '<init>' && method.parameters?.join() === canonical.join())) {
                type.methods.push(newMethod('<init>', type.line, header, canonical));
            }
        } else if (kind !== 'interface' && !type.methods.some((method) => method.name === '<init>')) {
            // an anonymous class takes what its superclass needs
            type.methods.push(newMethod('<init>', type.line, header, type.within === null ? [] : null));
        }
        if (kind === 'enum') {
            imply('values', []);
            imply('valueOf', ['String']);
            imply('$values', []);
        }
        for (const method of type.methods) {
            if (method.name === '<init>') {
                method.elsewhere = instance;
            }
        }
        const first = statics[1] ?? header;
        type.methods.push(newMethod('<clinit>', statics[1] ? first.start : type.line, first, [], statics));
    }

    function readConstants(from: number, limit: number, scope: Scope): number {
        let i = from;
        while (i < limit) {
            const start = i;
            i = afterModifiers(i, limit).next;
            if (tokens.sign(i) === ';') {
                return i + 1;
            }
            if (!tokens.isName(i)) {
                break;
            }
            const nameAt = i++;
            if (tokens.sign(i) === '(') {
                const end = tokens.after(i, limit);
                readCode(i + 1, end - 1, scope);
                i = end;
            }
            if (tokens.sign(i) === '{') {
                i = readAnonymous(nameAt, i, limit, scope);
            }
            scope.statics.push({ start: line[start]!, end: line[i - 1]! });
            if (tokens.sign(i) === ',') {
                i++;
            } else if (tokens.sign(i) !== ';') {
                break;
            }
        }
        return i;
    }

    function readMembers(from: number, limit: number, scope: Scope, components: string[]): void {
        let i = from;
        while (i < limit) {
            const start = i;
            if (tokens.sign(i) === ';' || tokens.sign(i) === '}') {
                i++;
                continue;
            }
            const { next, isStatic } = afterModifiers(i, limit);
            i = next;
            if (i >= limit) {
                return;
            }
            if (tokens.sign(i) === '{') {
                const end = tokens.after(i, limit);
                (isStatic ? scope.statics : scope.instance).push({ start: line[start]!, end: line[end - 1]! });
                readCode(i + 1, end - 1, scope);
                i = end;
            } else if (tokens.sign(i) === '@' || isType(i)) {
                i = readMemberType(start, tokens.sign(i) === '@' ? i + 1 : i, limit, scope, isStatic);
            } else {
                i = readMember(start, i, limit, scope, isStatic, components);
            }
        }
    }

    function readMemberType(start: number, keyword: number, limit: number, scope: Scope, isStatic: boolean): number {
        const inner = !isStatic && tokens.is(keyword, 'class') && scope.kind !== 'interface';
        return readType(start, keyword, limit, (simple) => `${scope.type.name}$${simple}`, inner ? [scope.simpleName] : [], scope.variables);
    }

    /** Reads a method, constructor or field, and returns the token after it. */
    function readMember(start: number, from: number, limit: number, scope: Scope, isStatic: boolean, components: string[]): number {
        let variables = scope.variables;
        let first = from;
        if (tokens.sign(from) === '<') {
            variables = new Map(variables);
            first = typeVariables(from, limit, variables);
        }
        let i = first;
        while (i < limit) {
            const sign = tokens.sign(i);
            if (sign === '(' && tokens.isName(i - 1) && i > first) {
                return readMethod(start, first, i, limit, scope, variables);
            }
            if (sign === '{' && i === first + 1 && scope.kind === 'record') {
                const end = tokens.after(i, limit);
                scope.type.methods.push(newMethod('<init>', line[first]!, { start: line[start]!, end: line[end - 1]! }, components));
                readCode(i + 1, end - 1, scope);
                return end;
            }
            if (sign === '=' || sign === ';' || sign === ',' || sign === '{') {
                break;
            }
            const angles = sign === '<' ? tokens.afterAngles(i, limit) : -1;
            i = angles > 0 ? angles : sign === '@' ? afterAnnotation(i, limit) : tokens.after(i, limit);
        }
        let end = i;
        while (end < limit && tokens.sign(end) !== ';') {
            end = tokens.after(end, limit);
        }
        if (i < end) {
            (isStatic || scope.kind === 'interface' ? scope.statics : scope.instance).push({ start: line[start]!, end: line[Math.min(end, limit - 1)]! });
            readCode(i, end, scope);
        }
        return end + 1;
    }

    function readMethod(start: number, first: number, open: number, limit: number, scope: Scope, variables: Map<string, string>): number {
        const nameAt = open - 1;
        const given = parameters(open, variables).map((parameter) => parameter.type);
        let i = tokens.after(open, limit);
        while (i < limit && tokens.sign(i) !== '{' && tokens.sign(i) !== ';') {
            if (tokens.is(i, 'default')) {
                // the value of an annotation may be a list in braces
                while (i < limit && tokens.sign(i) !== ';') {
                    i = tokens.after(i, limit);
                }
                break;
            }
            i = tokens.after(i, limit);
        }
        const end = tokens.after(i, limit);
        const name = nameAt === first ? '<init>' : tokens.value(nameAt);
        scope.type.methods.push(newMethod(name, line[nameAt]!, { start: line[start]!, end: line[Math.max(open, end - 1)]! }, given));
        if (tokens.sign(i) === '{') {
            readCode(i + 1, end - 1, { ...scope, variables });
        }
        return end;
    }

    const localName = (scope: Scope, simple: string): string => {
        const number = (scope.counts.get(simple) ?? 0) + 1;
        scope.counts.set(simple, number);
        return `${scope.type.name}$${number}${simple}`;
    };

    /** Reads the body of an anonymous class at a brace, and returns the token after it. */
    function readAnonymous(from: number, open: number, limit: number, scope: Scope): number {
        const inner = newScope(localName(scope, ''), '', 'class', from, from, open, scope.variables);
        inner.type.within = scope.type.name;
        const close = Math.min(tokens.pair[open]!, limit);
        readMembers(open + 1, close, inner, []);
        addImplied(inner, []);
        // never past the end, where there is no line
        return Math.min(close + 1, limit);
    }

    /** Looks for classes inside statements. */
    function readCode(from: number, limit: number, scope: Scope): void {
        let i = from;
        while (i < limit) {
            // `.class` declares nothing, while `outer.new Inner() {}` makes a class
            if (!tokens.isName(i) || (tokens.sign(i - 1) === '.' && !tokens.is(i, 'new'))) {
                i++;
            } else if (tokens.is(i, 'new')) {
                i = readNew(i, limit, scope);
            } else if (isType(i)) {
                i = readType(i, i, limit, (simple) => localName(scope, simple), [], scope.variables);
            } else {
                i++;
            }
        }
    }

    function readNew(at: number, limit: number, scope: Scope): number {
        let i = at + 1;
        while (i < limit) {
            if (tokens.sign(i) === '@') {
                i = afterAnnotation(i, limit);
            } else if (tokens.sign(i) === '<') {
                const end = tokens.afterAngles(i, limit);
                if (end < 0) {
                    return i;
                }
                i = end;
            } else if (tokens.isName(i) || tokens.sign(i) === '.') {
                i++;
            } else {
                break;
            }
        }
        if (tokens.sign(i) !== '(') {
            return i;
        }
        const end = tokens.after(i, limit);
        // what is passed to the constructor is numbered before the class itself
        readCode(i + 1, end - 1, scope);
        return tokens.sign(end) === '{' && end < limit ? readAnonymous(at, end, limit, scope) : end;
    }

    let packageName = '';
    let i = 0;
    while (i < count) {
        const start = i;
        i = afterModifiers(i, count).next;
        if (tokens.is(i, 'package') || tokens.is(i, 'import')) {
            const isPackage = tokens.is(i, 'package');
            const from = i + 1;
            while (i < count && tokens.sign(i) !== ';') {
                i++;
            }
            packageName = isPackage ? tokens.text.slice(tokens.start[from], tokens.start[i] ?? tokens.start[from]).replace(/\/\*.*?\*\/|\/\/.*|\s/g, '') : packageName;
            i++;
        } else if (isType(i) || (tokens.sign(i) === '@' && isType(i + 1))) {
            const keyword = tokens.sign(i) === '@' ? i + 1 : i;
            i = readType(start, keyword, count, (simple) => (packageName ? `${packageName}.${simple}` : simple), [], new Map());
        } else {
            i = Math.max(start + 1, tokens.after(i, count));
        }
    }
    return types;
}
