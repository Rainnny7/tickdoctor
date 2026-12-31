/**
 * Matches frames by exact class, package, and method name or prefix.
 *
 * There are no regular expressions on purpose: a rule file may come from a
 * stranger, and one bad expression can keep the tool busy forever.
 *
 * @author Braydon (Rainnny)
 */
import type { Fields } from './fields.ts';
import type { FrameMatcher } from './types.ts';
import type { Value } from './yaml.ts';

const MAX_DEPTH = 6;
const MAX_CONDITIONS = 200;
/** Conditions one file may hold. Every frame of a profile is tested against them. */
const MAX_CONDITIONS_PER_FILE = 5_000;

/** Counts the conditions of a file, so that many small rules cannot add up to a slow one. */
export interface Budget {
    conditions: number;
}

type Test = (className: string, methodName: string) => boolean;

interface Condition {
    test: Test;
    nativeOnly: boolean;
}

/** The game loop of the tick thread and of Folia's region threads. Work beneath it delays a tick. */
const TICK_LOOP = new Set([
    'net.minecraft.server.MinecraftServer#runServer',
    'net.minecraft.server.MinecraftServer#tickServer',
    'net.minecraft.server.MinecraftServer#tickChildren',
    'net.minecraft.server.dedicated.DedicatedServer#tickServer',
    'net.minecraft.server.level.ServerLevel#tick',
    'io.papermc.paper.threadedregions.TickRegionScheduler$RegionScheduleHandle#runTick',
    'io.papermc.paper.threadedregions.TickRegions$ConcreteRegionTickHandle#tickRegion',
    'io.papermc.paper.threadedregions.RegionizedServer$GlobalTickTickHandle#tickRegion',
]);

/** Names that can be used instead of writing a condition out. */
const NAMED: Record<string, Condition> = {
    tick: { test: (className, methodName) => TICK_LOOP.has(`${className}#${methodName}`), nativeOnly: false },
};

/** Builds the check described by a field of a rule. */
export function readMatcher(fields: Fields, field: string, budget: Budget): FrameMatcher {
    const value = fields.raw(field);
    if (typeof value === 'string') {
        if (!Object.hasOwn(NAMED, value)) {
            fields.fail(field, `must be a condition, or the word ${Object.keys(NAMED).join(' or ')}`);
        }
        return compile(NAMED[value]!);
    }
    const count = { conditions: 0 };
    const condition = readCondition(fields.group(field), 1, count);
    budget.conditions += count.conditions;
    if (budget.conditions > MAX_CONDITIONS_PER_FILE) {
        fields.fail(field, `the file holds more than ${MAX_CONDITIONS_PER_FILE} conditions`);
    }
    return compile(condition);
}

function compile({ test, nativeOnly }: Condition): FrameMatcher {
    return {
        nativeOnly,
        test(name) {
            const split = name.indexOf('#');
            return split < 0 ? test(plainClass(name), '') : test(plainClass(name.slice(0, split)), name.slice(split + 1));
        },
    };
}

/**
 * The class without the parts that change between runs or builds: Spigot's
 * versioned package, and the address of a class made while the server runs.
 */
function plainClass(className: string): string {
    const slash = className.indexOf('/');
    const plain = slash > 0 ? className.slice(0, slash) : className;
    return plain.startsWith('org.bukkit.craftbukkit.v') ? plain.replace(/^org\.bukkit\.craftbukkit\.v\d+_\d+_R\d+\./, 'org.bukkit.craftbukkit.') : plain;
}

function readCondition(fields: Fields, depth: number, count: Budget): Condition {
    if (depth > MAX_DEPTH) {
        fields.fail('', `conditions are nested deeper than ${MAX_DEPTH} levels`);
    }
    if (++count.conditions > MAX_CONDITIONS) {
        fields.fail('', `holds more than ${MAX_CONDITIONS} conditions`);
    }

    const parts: Condition[] = [];
    const names = (field: string): Set<string> => new Set(fields.list(field).map((name) => plainName(fields, field, name)));
    if (fields.has('class')) {
        const classes = names('class');
        parts.push({ test: (className) => classes.has(className), nativeOnly: [...classes].every(isNative) });
    }
    if (fields.has('package')) {
        const packages = [...names('package')].map((name) => `${name}.`);
        parts.push({ test: (className) => packages.some((start) => className.startsWith(start)), nativeOnly: false });
    }
    if (fields.has('method') || fields.has('methodPrefix')) {
        // both together mean either, since no name has to be both
        const methods = fields.has('method') ? names('method') : new Set<string>();
        const prefixes = fields.has('methodPrefix') ? [...names('methodPrefix')] : [];
        parts.push({ test: (_, methodName) => methods.has(methodName) || prefixes.some((start) => methodName.startsWith(start)), nativeOnly: false });
    }
    for (const [field, combine] of [['any', anyOf], ['all', allOf], ['not', noneOf]] as const) {
        if (!fields.has(field)) {
            continue;
        }
        const value = fields.raw(field)!;
        const items: Value[] = Array.isArray(value) ? value : [value];
        if (items.length === 0) {
            fields.fail(field, 'needs at least one condition');
        }
        parts.push(combine(items.map((item, i) => readCondition(fields.child(item, items.length > 1 ? `${field}[${i + 1}]` : field), depth + 1, count))));
    }
    for (const field of ['class', 'package', 'method', 'methodPrefix', 'any', 'all', 'not']) {
        fields.raw(field);
    }
    fields.done();
    if (parts.length === 0 || (parts.length === 1 && fields.has('not'))) {
        fields.fail('', 'must name at least one class, package or method');
    }
    return allOf(parts);
}

function anyOf(parts: Condition[]): Condition {
    return { test: (c, m) => parts.some(({ test }) => test(c, m)), nativeOnly: parts.every(({ nativeOnly }) => nativeOnly) };
}

function allOf(parts: Condition[]): Condition {
    if (parts.length === 1) {
        return parts[0]!;
    }
    return { test: (c, m) => parts.every(({ test }) => test(c, m)), nativeOnly: parts.some(({ nativeOnly }) => nativeOnly) };
}

function noneOf(parts: Condition[]): Condition {
    return { test: (c, m) => !parts.some(({ test }) => test(c, m)), nativeOnly: false };
}

/** Frames of a native library carry the name of its file as their class. */
function isNative(className: string): boolean {
    return /\.(?:so|dylib|dll)$/.test(className);
}

function plainName(fields: Fields, field: string, name: string): string {
    if (/[*?]/.test(name) && !name.includes('::') && !name.includes('operator')) {
        fields.fail(field, 'wildcards do not work here. Use package or methodPrefix');
    }
    if (field !== 'method' && field !== 'methodPrefix' && (/[#\s/]/.test(name) || name.endsWith('.'))) {
        fields.fail(field, 'must be a full name such as com.example.Shop, without a method or a dot at the end');
    }
    return name;
}
