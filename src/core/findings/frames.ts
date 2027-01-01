/**
 * Looks each distinct method up once and remembers what the ranking needs.
 *
 * A large report has 300,000 tree nodes but some 20,000 methods. Everything that
 * needs a pattern or the classifier happens here, so the passes over the tree
 * only compare numbers.
 *
 * @author Braydon (Rainnny)
 */
import { isGlue, isShadedLibrary, type Classifier } from '../classify/attribute.ts';
import { frameTraits } from '../classify/waits/frames.ts';
import { BETWEEN_TICKS, FRAME_PACING, framePlace, type ContextId, type FramePlace } from './areas.ts';

/** What one method is to the ranking. */
export interface FrameFacts {
    id: number;
    className: string;
    methodName: string;
    /** `className#methodName`, with a lambda named after the method it was written in. */
    key: string;
    /** The first method with the same key, so methods that differ only in a lambda's number count as one. */
    keyId: number;
    /** Plumbing nobody would name as a cost: the JDK, native code, shaded libraries, lambdas. */
    library: boolean;
    place: FramePlace;
    /**
     * Code of the game, the server or its loader. Nobody knows whose a class is that spark
     * names no source for: on a fork it counts as the fork's own, elsewhere as a library.
     */
    server: boolean;
    /** The server's own scheduler or event manager, which only hands work on. As a caller it says nothing. */
    dispatch: boolean;
    /** Code of a server fork's own, which is neither Minecraft's nor Bukkit's or Paper's. */
    feature: boolean;
    /** Index into FrameTable.plugins, or -1 for server and library code. */
    plugin: number;
    /** The server's own loop, where a plugin that wrapped it stops being responsible. */
    endsPlugin: boolean;
    pacing: boolean;
    /** The server's wait for its next tick. */
    betweenTicks: boolean;
    /** Code a mod wrapped around one of the game's methods. */
    wrapper: boolean;
    /** Code a mod put in the place of one call: what it calls in turn is the call it replaced. */
    replacement: boolean;
    /** Where such a wrapper calls the game's own method again, which it is not to blame for. */
    unwraps: boolean;
}

/** A plugin, a mod or one of the user's own codebases. */
export interface PluginRef {
    name: string;
    yours: boolean;
}

export interface FrameTable {
    frames: FrameFacts[];
    plugins: PluginRef[];
    idOf(className: string, methodName: string): number;
}

export interface FrameTableOptions {
    fork?: boolean;
    placeOf?: (className: string, methodName: string) => FramePlace;
}

/** Loaders report themselves and the game as mods. */
const NOT_A_PLUGIN = /^(minecraft|java|fabricloader|fabric(-.+|_api.*)?|forge|neoforge|fml|mcp|mixinextras|quilt_?loader|quilted_fabric_api|bukkit|craftbukkit|paper|spigot|folia|velocity|bungeecord|unknown)$/i;

/** Mixin renames the code a mod injects to `handler$abc123$modid$name`. */
const INJECTED = /^(?:handler|redirect|modify\w*|wrap\w*|localvar|constant|args|md)\$\w+\$([a-z][a-z0-9_-]*)\$/;

/** What mixin puts around the name of a method a mod injected. */
const INJECTED_NAME = /^(?:handler|redirect|modify\w*|wrap\w*|localvar|constant|args|md)\$\w+\$(?:[\w-]+\$)*(?=\w)/;

/** Handing a packet to the next netty handler ends the previous one's responsibility. */
const NEXT_HANDLER = /^io\.netty\.channel\.AbstractChannelHandlerContext#(fire|invoke)/;

/** Passed-through work that a plugin can really have asked for, unlike the tick itself. */
const TRIGGERED: ReadonlySet<ContextId | null> = new Set<ContextId | null>(['events', 'tasks', 'saving', 'proxy-events', 'proxy-packets']);

/** The game, and the layers every Bukkit server shares. */
const COMMON_SERVER = /^(net\.minecraft|com\.mojang|org\.bukkit|org\.spigotmc|io\.papermc|com\.destroystokyo|ca\.spottedleaf|co\.aikar|alternate\.current)\./;

/** Owners from the classifier that are the game or what runs it, and no library. */
const SERVER_OWNERS: ReadonlySet<string> = new Set(['minecraft', 'fabric', 'neoforge', 'forge', 'velocity', 'bungeecord']);

/** Classes and methods that start the work of others. Those for chunks have work of their own. */
const DISPATCH = /(^|[.$])(?!\w*Chunk)\w*(Scheduler|(Scheduled|Craft|Tick|Universe|Repeating|Async)Task)(\$\w+)*#|Event#callEvent$|(ForgeEventFactory|ForgeHooks|EventHooks|CommonHooks)#(on|fire|post)\w*$/;

/** Whether a plugin is spark, which works because it records. */
export const isSpark = (name: string): boolean => name.toLowerCase() === 'spark';

/** The class without its package, keeping the nested part. */
export const shortClass = (className: string): string => className.slice(className.lastIndexOf('.') + 1);

/** `ServerLevel#tick`, the way methods are shown to people. */
export const shortMethod = (facts: FrameFacts): string => facts.key.slice(facts.key.lastIndexOf('.', facts.key.indexOf('#')) + 1);

/** `Outer` for `a.b.Outer$Inner`. */
export const outerClass = (className: string): string => {
    const dollar = className.indexOf('$', 1);
    return dollar > 0 ? className.slice(0, dollar) : className;
};

/**
 * Builds the lookup for one report. `knownMods` are the mod ids the report lists.
 * On a `fork`, server code that no other server has is marked as its own feature.
 * A proxy has parts of its own, which `placeOf` names.
 */
export function createFrameTable(classifier: Classifier, knownMods: ReadonlySet<string>, { fork = false, placeOf = framePlace }: FrameTableOptions = {}): FrameTable {
    const frames: FrameFacts[] = [];
    const plugins: PluginRef[] = [];
    const pluginIds = new Map<string, number>();
    const ids = new Map<string, Map<string, number>>();
    const firstWithKey = new Map<string, number>();

    const pluginId = (name: string, yours: boolean): number => {
        const known = pluginIds.get(name);
        if (known !== undefined) {
            return known;
        }
        plugins.push({ name, yours });
        pluginIds.set(name, plugins.length - 1);
        return plugins.length - 1;
    };

    const pluginOf = (className: string, methodName: string): number => {
        const owner = classifier.ownerOf(className, methodName);
        if (classifier.isOurs(owner)) {
            return pluginId(owner, true);
        }
        // older reports do not list spark itself among the plugins
        if (className.startsWith('me.lucko.spark.')) {
            return pluginId('spark', false);
        }
        if (owner.startsWith('plugin:')) {
            const name = owner.slice('plugin:'.length);
            return NOT_A_PLUGIN.test(name) || isShadedLibrary(className) ? -1 : pluginId(name, false);
        }
        const mod = INJECTED.exec(methodName)?.[1];
        return mod && knownMods.has(mod) && !NOT_A_PLUGIN.test(mod) ? pluginId(mod, false) : -1;
    };

    const keyIdOf = (key: string, id: number): number => {
        const first = firstWithKey.get(key);
        if (first === undefined) {
            firstWithKey.set(key, id);
        }
        return first ?? id;
    };

    const describe = (className: string, methodName: string): FrameFacts => {
        const lambda = className.endsWith('$$Lambda');
        const traits = frameTraits(className, methodName);
        const named = (/^lambda\$(.+?)\$\d+$/.exec(methodName)?.[1] ?? methodName.replace(/(?<=.)\$lambda(\$\d+)+$/, ''))
            .replace(/^mixinextras\$bridge\$/, '').replace(INJECTED_NAME, '').replace(/\$mixinextras\$wrapped.*$|(?<=_)\$\d+$/, '');
        const plugin = traits.native || lambda ? -1 : pluginOf(className, methodName);
        const place = traits.native || lambda || plugin >= 0 ? null : placeOf(className, named);
        const key = `${className}#${named}`;
        const owner = plugin >= 0 ? '' : classifier.ownerOf(className, methodName);
        const library = plugin < 0 && place === null
            && (traits.native || traits.library || lambda || owner === 'jdk' || owner === 'groovy' || owner === 'netty' || owner === 'mixin'
                || isGlue(className) || isShadedLibrary(className) || className.startsWith('org.lwjgl.'));
        const dispatch = plugin < 0 && !library && DISPATCH.test(key);
        const feature = fork && plugin < 0 && !library && place === null && className.includes('.') && !COMMON_SERVER.test(className);
        return {
            id: frames.length,
            className,
            methodName,
            key,
            keyId: keyIdOf(key, frames.length),
            library,
            place,
            // old game versions have classes without a package
            server: plugin < 0 && !library && (place !== null || feature || SERVER_OWNERS.has(owner) || !className.includes('.')),
            dispatch,
            feature,
            plugin,
            endsPlugin: (place?.type === 'pass' && !TRIGGERED.has(place.context)) || NEXT_HANDLER.test(key),
            pacing: FRAME_PACING.test(key),
            betweenTicks: BETWEEN_TICKS.test(key),
            wrapper: /^wrap(Operation|Method|WithCondition)\$/.test(methodName),
            replacement: methodName.startsWith('redirect$'),
            unwraps: methodName.startsWith('mixinextras$bridge$'),
        };
    };

    return {
        frames,
        plugins,
        idOf(className, methodName) {
            let methods = ids.get(className);
            if (!methods) {
                methods = new Map();
                ids.set(className, methods);
            }
            let id = methods.get(methodName);
            if (id === undefined) {
                const facts = describe(className, methodName);
                frames.push(facts);
                id = facts.id;
                methods.set(methodName, id);
            }
            return id;
        },
    };
}
