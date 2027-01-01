import { nativeWorkKind } from './idle.ts';
import type { Config } from '../format/types.ts';

/**
 * Classifies a stack frame by owner.
 *
 * "Ours" is defined entirely by config, not hardcoded. Point config.json at any
 * repo with any package prefixes and this works on it. The built-in categories
 * below only cover the platform underneath, and are checked AFTER the configured
 * codebases so your own packages always win.
 */

export type Owner = string;

export const PLATFORM_OWNERS: Array<{ owner: Owner; prefixes: string[] }> = [
    { owner: 'groovy', prefixes: ['org.codehaus.groovy.', 'groovy.lang.', 'groovy.util.', 'groovy.transform.'] },
    {
        owner: 'minecraft',
        prefixes: [
            'net.minecraft.',
            'org.bukkit.',
            'io.papermc.',
            'com.destroystokyo.',
            'org.spigotmc.',
            'ca.spottedleaf.', // regionised threading / concurrentutil
            'io.github.togar2.', // common Folia-fork utils
            'gg.pufferfish.',
            'org.purpurmc.',
            'org.dreeam.leaf.',
            'cn.dreeam.leaf.',
            'io.canvasmc.',
            'me.earthme.luminol.',
            'org.galemc.',
            'com.mojang.',
            'me.jellysquid.',
        ],
    },
    { owner: 'fabric', prefixes: ['net.fabricmc.'] },
    { owner: 'neoforge', prefixes: ['net.neoforged.'] },
    { owner: 'forge', prefixes: ['net.minecraftforge.', 'cpw.mods.'] },
    { owner: 'mixin', prefixes: ['org.spongepowered.asm.'] },
    { owner: 'velocity', prefixes: ['com.velocitypowered.'] },
    // Spigot and Paper bundle BungeeCord's chat classes under the same root
    { owner: 'bungeecord', prefixes: ['net.md_5.', 'io.github.waterfallmc.'] },
    { owner: 'adventure', prefixes: ['net.kyori.'] },
    { owner: 'netty', prefixes: ['io.netty.'] },
    { owner: 'jdk', prefixes: ['java.', 'javax.', 'jdk.', 'sun.', 'com.sun.'] },
];

// async-profiler emits native frames with the shared object as the class name, and
// marks a library that was removed from disk after loading with ` (deleted)`
const NATIVE_CLASS = /^(native|\[unknown\]|\[vdso\]|.*\.(so(\.\d+)*|dll|dylib)( \(deleted\))?)$/;

export interface Normalised {
    className: string;
    /** For a closure frame, the method it was written inside. */
    declaredIn: string | null;
    synthetic: boolean;
}

/**
 * Groovy compiles a closure written in method `foo` of class `Bar` into
 * `Bar$_foo_closure1`, nesting further for closures inside closures. Peel that
 * back to the declaring class plus the method it was written in.
 */
export function normaliseClass(className: string): Normalised {
    if (!className) return { className: '', declaredIn: null, synthetic: false };

    // closure form: Bar$_foo_closure1 -> Bar, written inside foo()
    const closure = /\$_([A-Za-z0-9]+)_closure\d+/.exec(className);
    if (closure) {
        return { className: className.slice(0, className.indexOf('$_')), declaredIn: closure[1] ?? null, synthetic: true };
    }

    // inner/anonymous class: Vanish$1, Foo$Bar -> the outer class, which is the
    // file you'd actually open
    const dollar = className.indexOf('$');
    if (dollar > 0) return { className: className.slice(0, dollar), declaredIn: null, synthetic: true };

    return { className, declaredIn: null, synthetic: false };
}

// Code compiled with invokedynamic (dynamic JVM languages especially) sits under
// a layer of glue. These frames are the bridge, never the cause, so blame
// walks straight through them to find the code someone actually wrote.
const GLUE_PREFIXES = [
    'java.lang.invoke.',
    'org.codehaus.groovy.runtime.callsite',
    'org.codehaus.groovy.runtime.ScriptBytecodeAdapter',
    'org.codehaus.groovy.vmplugin.',
    'org.codehaus.groovy.reflection.',
    'groovy.lang.MetaClass',
    'groovy.lang.Closure',
    'jdk.internal.reflect.',
];

export function isGlue(className: string): boolean {
    return GLUE_PREFIXES.some((p) => className.startsWith(p));
}

export interface Classifier {
    ownerOf(className: string, methodName?: string): Owner;
    isOurs(owner: Owner): boolean;
    /** Names of the configured codebases, in config order. */
    ourNames: string[];
}

/**
 * Third-party roots that get shaded into plugin jars.
 *
 * spark maps a class to whichever jar loaded it, which is a fact about the
 * classloader and not about responsibility. `it.unimi.dsi.fastutil` credited to
 * one chat plugin is true and useless: the server's fastutil time is almost all
 * NMS calling it. So these never terminate a blame walk and never widen to a
 * package prefix. A row still reads `plugin:X` when spark named it and nothing
 * called it, because at that point spark's answer is the only one there is.
 */
const SHADED_ROOTS = [
    'it.unimi.dsi.',
    'com.google.',
    'org.apache.',
    'kotlin.',
    'kotlinx.',
    'net.kyori.',
    'io.netty.',
    'com.mojang.',
    'org.slf4j.',
    'com.zaxxer.',
    'org.bson.',
    'com.mongodb.',
    'dev.morphia.',
    'org.sqlite.',
    'com.fasterxml.',
    'org.objectweb.',
    'com.github.benmanes.',
];

const OWNER_NAMES: Record<string, string> = {
    'native': 'Native code',
    'native:gc': "Java's memory cleaning",
    'native:jit': "Java's compiler",
    'jdk': "Java's own library",
    'minecraft': 'Minecraft and the server',
    'unknown': 'Unknown code',
    'other': 'Other code',
};

/** An owner as a person reads it. Comparisons and ids go by the owner itself. */
export const ownerName = (owner: Owner): string =>
    owner.startsWith('plugin:') ? `${owner.slice('plugin:'.length)} (plugin)` : OWNER_NAMES[owner] ?? owner;

/** True for a library whose caller, not its classloader, is the responsible party. */
export function isShadedLibrary(className: string): boolean {
    return SHADED_ROOTS.some((r) => className.startsWith(r));
}

const PACKAGE_GUESS_SEGMENTS = 3;

const PRIMITIVE_ARRAY = /^(boolean|byte|char|short|int|long|float|double)(\[\])+$/;

/**
 * package prefix -> the one plugin it belongs to, where that is unambiguous.
 *
 * spark only records a source for classes it resolved, so a plugin's hot inner
 * class routinely misses. Widening a miss to the longest package prefix that
 * maps to exactly one plugin recovers it.
 */
function buildPackageIndex(classSources: Record<string, string>): Map<string, string | null> {
    const seen = new Map<string, string | null>();

    for (const [className, source] of Object.entries(classSources)) {
        if (isShadedLibrary(className)) continue;
        const segments = className.split('.');
        // three segments at least: two (`me.author`) is often one person's every plugin
        for (let i = PACKAGE_GUESS_SEGMENTS; i < segments.length; i++) {
            const prefix = segments.slice(0, i).join('.');
            const current = seen.get(prefix);
            if (current === undefined) seen.set(prefix, source);
            else if (current !== source) seen.set(prefix, null); // ambiguous
        }
    }

    return seen;
}

export function buildClassifier(config: Config, classSources: Record<string, string> = {}): Classifier {
    const packageIndex = buildPackageIndex(classSources);
    const ours = config.codebases.map((c) => ({ name: c.name, prefixes: c.packages, exclude: c.exclude ?? [] }));
    const ourNames = ours.map((o) => o.name);
    const ourSet = new Set(ourNames);
    /** By class, because only native code needs the method too. Null marks native code. */
    const ownerOfClass = new Map<string, Owner | null>();
    const ownerOfNative = new Map<string, Owner>();

    return {
        ourNames,
        isOurs: (owner) => ourSet.has(owner),
        ownerOf(className, methodName = '') {
            let owner = ownerOfClass.get(className);
            if (owner === undefined) {
                owner = classify(className);
                ownerOfClass.set(className, owner);
            }
            if (owner !== null) {
                return owner;
            }
            const key = `${className}#${methodName}`;
            const native = ownerOfNative.get(key) ?? nativeOwner(className, methodName);
            ownerOfNative.set(key, native);
            return native;
        },
    };

    function nativeOwner(className: string, methodName: string): Owner {
        const kind = methodName ? nativeWorkKind(normaliseClass(className).className, methodName) : null;
        return kind === 'gc' || kind === 'jit' ? `native:${kind}` : 'native';
    }

    function classify(className: string): Owner | null {
        if (!className) return 'unknown';

        const { className: base } = normaliseClass(className);

        // configured codebases win over everything, except a more-specific
        // exclude prefix (a shaded/vendored dep inside an owned namespace)
        for (const o of ours) {
            if (o.prefixes.some((p) => base.startsWith(p)) && !o.exclude.some((p) => base.startsWith(p))) {
                return o.name;
            }
        }

        if (NATIVE_CLASS.test(base)) {
            return null;
        }

        // a heap summary names them by their element, which has no package
        if (PRIMITIVE_ARRAY.test(base)) {
            return 'jdk';
        }

        for (const { owner, prefixes } of PLATFORM_OWNERS) {
            if (prefixes.some((p) => base.startsWith(p))) return owner;
        }

        // spark records which plugin/mod each class came from
        const source = classSources[base] ?? classSources[className] ?? inferSource(base);
        return source ? `plugin:${source}` : 'other';
    }

    function inferSource(className: string): string | null {
        if (isShadedLibrary(className)) return null;
        const segments = className.split('.');
        for (let i = segments.length - 1; i >= PACKAGE_GUESS_SEGMENTS; i--) {
            const hit = packageIndex.get(segments.slice(0, i).join('.'));
            if (hit) return hit;
        }
        return null;
    }
}
