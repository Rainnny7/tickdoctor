import { isGlue, normaliseClass, type Classifier, type Owner } from '../classify/attribute.ts';
import type { SourceFrame, SourceLine, SourceLookup } from '../format/source.ts';
import { addSelf, displayStack, perFrame, sourceFrameAt } from '../tree/calltree.ts';
import { aggregationMode, profileDurationMs } from '../tree/windows.ts';
import type { Model, SamplerMetadata, Thread } from '../format/types.ts';

/**
 * Allocation-profile analysis.
 *
 * In ALLOCATION mode spark's `times[]` are BYTES, not milliseconds, and
 * async-profiler records each sample at the JVM primitive that actually
 * allocates (`InstanceKlass::allocate_instance`, `TypeArrayKlass::allocate_common`,
 * …). So nearly all self-bytes pile onto a handful of shared native leaves, and
 * the execution-mode model, which ranks frames by self time, would just report
 * "InstanceKlass::allocate_instance: 16GB" and show 0 for every method you own.
 *
 * The fix is to attribute per NODE, not per frame: each allocating node's bytes
 * are walked UP its own call stack to the responsible method, and summed there.
 * The responsible method is, in priority order:
 *   1. the nearest frame in a codebase you configured (the real answer);
 *   2. failing that, when the profile is from a server whose code you did not
 *      configure, a best-effort judgement: the nearest *application* frame
 *      (a plugin, then unknown app code, then a platform library), skipping the
 *      JVM stubs, invokedynamic glue and generic JDK plumbing that you can't act
 *      on. The report says which mode it used.
 */

export interface AllocVia {
    frame: string;
    bytes: number;
}

export interface AllocSite {
    key: string;
    title: string;
    blame: { className: string; methodName: string; owner: Owner; viaClosure: boolean };
    /** The note says what is not certain about the line. */
    location: { file: string; line: number; note: string | null } | null;
    repoPath: string | null;
    bytes: number;
    bytesByWindow: Float64Array;
    bytesPerTick: number | null;
    /** What the method called on the way to allocating, biggest first. */
    via: AllocVia[];
    threads: string[];
    stack: string[];
    source: SourceLine[];
}

export interface AllocReport {
    mode: 'ALLOCATION';
    metadata: SamplerMetadata;
    /** 'owned' = attributed to your configured codebases; 'best-effort' = nearest app frame. */
    attribution: 'owned' | 'best-effort';
    totalBytes: number;
    ticks: number | null;
    bytesPerTick: number | null;
    /** How long the samples cover. Null when the report does not say. */
    durationMs: number | null;
    /** Null without a duration, and when only slow ticks were sampled. */
    bytesPerSecond: number | null;
    windowCount: number;
    /** Where the allocation originates, by owner. The full picture. */
    ownerBytes: Array<{ owner: Owner; bytes: number; share: number }>;
    oursBytes: number;
    oursShare: number;
    /** Methods ranked by bytes allocated. The worklist. */
    sites: AllocSite[];
    threadCount: number;
}

const zeros = (n: number) => new Float64Array(n);

/**
 * How blameable a frame is when we have to guess. Higher wins. Your own code is
 * always caught first (tier 1 here would only be reached with no owned frame in
 * the stack), so this ranks the rest: a plugin's own class over unknown app code
 * over a platform library, and never the JDK or native plumbing underneath.
 */
function appTier(owner: Owner): number {
    if (owner.startsWith('plugin:')) return 3;
    if (owner === 'other') return 2;
    if (owner === 'minecraft' || owner === 'adventure' || owner === 'netty' || owner === 'groovy') return 1;
    return 0; // jdk, native*, unknown: not actionable as an allocator
}

interface Target {
    /** Node the bytes are attributed to. */
    target: number;
    /** The child of `target` on this path, meaning what it called to allocate. */
    via: number;
}

// Third-party libraries that get shaded into a plugin jar, so their frames carry
// the plugin's owner (plugin:core) but are NOT code the plugin author can change.
// Best-effort blame should walk through them to the plugin's own method. Covers
// both un-relocated (kotlin.) and relocated (net.foo.libs.…caffeine.) forms.
const VENDOR_PREFIX = ['kotlin.', 'kotlinx.', 'scala.'];
const VENDOR_SUBSTR = [
    '.libs.',
    '.shaded.',
    '.shadow.',
    '.repackaged.',
    '.jarjar.',
    '.dependencies.',
    'it.unimi.dsi.fastutil.',
    'com.github.benmanes.caffeine.',
    'com.google.common.',
    'com.fasterxml.jackson.',
    'org.apache.commons.',
    'org.yaml.snakeyaml.',
];

function isVendorLib(className: string): boolean {
    return VENDOR_PREFIX.some((p) => className.startsWith(p)) || VENDOR_SUBSTR.some((s) => className.includes(s));
}

/** What a frame says about who allocated. */
interface FrameFacts {
    owner: Owner;
    ours: boolean;
    /** See `appTier`. 0 also for glue, which is never the answer. */
    tier: number;
    vendored: boolean;
    title: string;
}

/** Nearest frame in a configured codebase, walking up from the allocating node. */
function nearestOwned(thread: Thread, node: number, factsOf: (frame: number) => FrameFacts): Target | null {
    let below = node;
    for (let up = node; up >= 0; up = thread.parent[up]!) {
        if (factsOf(thread.frame[up]!).ours) {
            return { target: up, via: below };
        }
        below = up;
    }
    return null;
}

/** Best-effort: the highest-tier application frame on the stack (deepest on ties). */
function nearestApp(thread: Thread, node: number, factsOf: (frame: number) => FrameFacts): Target | null {
    let below = node;
    let best: (Target & { tier: number }) | null = null;
    // a shaded dep: remember it, but keep looking for real plugin code
    let vendorFallback: (Target & { tier: number }) | null = null;
    for (let up = node; up >= 0; up = thread.parent[up]!) {
        const { tier, vendored } = factsOf(thread.frame[up]!);
        if (tier > ((vendored ? vendorFallback : best)?.tier ?? 0)) {
            const candidate = { target: up, via: below, tier };
            if (vendored) {
                vendorFallback = candidate;
            } else {
                best = candidate;
            }
        }
        below = up;
    }
    return best ?? vendorFallback;
}

/** Same overview attribution, in owner terms. */
function overviewOwner(thread: Thread, node: number, factsOf: (frame: number) => FrameFacts): Owner {
    let fallback: Owner | null = null;
    for (let up = node; up >= 0; up = thread.parent[up]!) {
        const { owner, ours } = factsOf(thread.frame[up]!);
        if (ours) {
            return owner;
        }
        if (fallback === null && owner !== 'native' && owner !== 'native:gc' && owner !== 'native:jit') {
            fallback = owner;
        }
    }
    return fallback ?? 'native';
}

interface Acc {
    key: string;
    blame: AllocSite['blame'];
    /** The blamed method as the report names it, for finding its source. */
    blamed: SourceFrame;
    bytesByWindow: Float64Array;
    via: Map<string, number>;
    threads: Set<string>;
    repThread: Thread;
    repAlloc: number;
    repSelf: number;
}

export interface AllocOptions {
    limit?: number;
}

export async function analyseAllocations(
    model: Model,
    lookup: SourceLookup,
    classifier: Classifier,
    opts: AllocOptions = {},
): Promise<AllocReport> {
    const windowCount = model.windowCount;
    const ownedAcc = new Map<string, Acc>();
    const appAcc = new Map<string, Acc>();
    const ownerBytes = new Map<Owner, number>();
    let totalBytes = 0;

    const describe = perFrame((className, methodName): FrameFacts => {
        const owner = classifier.ownerOf(className, methodName);
        return {
            owner,
            ours: classifier.isOurs(owner),
            tier: isGlue(className) ? 0 : appTier(owner),
            vendored: isVendorLib(className),
            title: `${className}.${methodName}`,
        };
    });
    const blameOf = perFrame((className, methodName): AllocSite['blame'] => {
        const norm = normaliseClass(className);
        return {
            className: norm.className,
            methodName: norm.declaredIn ?? methodName,
            owner: classifier.ownerOf(className, methodName),
            viaClosure: norm.synthetic,
        };
    });

    const add = (map: Map<string, Acc>, thread: Thread, node: number, { target, via }: Target) => {
        const self = thread.selfTotal[node]!;
        const blame = blameOf(thread.names)(thread.frame[target]!);
        const key = `${blame.className}#${blame.methodName}`;
        let acc = map.get(key);
        if (!acc) {
            acc = {
                key,
                blame,
                blamed: sourceFrameAt(thread, target),
                bytesByWindow: zeros(windowCount),
                via: new Map(),
                threads: new Set(),
                repThread: thread,
                repAlloc: node,
                repSelf: -1,
            };
            map.set(key, acc);
        }
        addSelf(acc.bytesByWindow, thread, node);
        acc.threads.add(thread.name);
        const { title } = describe(thread.names)(thread.frame[via]!);
        acc.via.set(title, (acc.via.get(title) ?? 0) + self);
        if (self > acc.repSelf) {
            acc.repSelf = self;
            acc.repThread = thread;
            acc.repAlloc = node;
            if (thread.line[target] || !acc.blamed.line) {
                acc.blamed = sourceFrameAt(thread, target);
            }
        }
    };

    for (const thread of model.threads) {
        const factsOf = describe(thread.names);
        for (let node = 0; node < thread.count; node++) {
            const self = thread.selfTotal[node]!;
            if (self <= 0) {
                continue;
            }
            totalBytes += self;
            const overview = overviewOwner(thread, node, factsOf);
            ownerBytes.set(overview, (ownerBytes.get(overview) ?? 0) + self);

            const owned = nearestOwned(thread, node, factsOf);
            if (owned) {
                add(ownedAcc, thread, node, owned);
            } else {
                // no configured code in this stack, so accumulate the best-effort
                // view so we can fall back to it if NOTHING is owned server-wide
                const app = nearestApp(thread, node, factsOf);
                if (app) {
                    add(appAcc, thread, node, app);
                }
            }
        }
    }

    const mode = aggregationMode(model.metadata);
    let ticks = 0;
    if (mode.kind === 'ticks-over') {
        // the async engine's per-window counts include the ticks it threw away
        ticks = mode.includedTicks;
    } else {
        for (const s of Object.values(model.windowStats)) {
            ticks += s.ticks ?? 0;
        }
    }
    const durationMs = profileDurationMs(model);
    // the duration covers every tick, so it cannot turn slow-tick bytes into a rate
    const bytesPerSecond = mode.kind === 'all' && durationMs ? totalBytes / (durationMs / 1000) : null;
    const bytesPerTick = ticks > 0 ? totalBytes / ticks : null;

    const useOwned = ownedAcc.size > 0;
    const chosen = useOwned ? ownedAcc : appAcc;

    const built = await Promise.all(
        [...chosen.values()].map(async (acc): Promise<AllocSite> => {
            let location: AllocSite['location'] = null;
            let repoPath: string | null = null;
            let source: SourceLine[] = [];
            const resolved = await lookup.locate(acc.blamed);
            if (resolved) {
                const { file, line, note } = resolved;
                location = { file, line, note };
                repoPath = resolved.repoPath;
                source = await lookup.readAround(file, line, 5);
            }

            const bytes = acc.bytesByWindow.reduce((a, b) => a + b, 0);
            const via = [...acc.via.entries()]
                .map(([frame, b]) => ({ frame, bytes: b }))
                .sort((a, b) => b.bytes - a.bytes)
                .slice(0, 4);

            return {
                key: acc.key,
                title: `${acc.blame.className}.${acc.blame.methodName}`,
                blame: acc.blame,
                location,
                repoPath,
                bytes,
                bytesByWindow: acc.bytesByWindow,
                bytesPerTick: ticks > 0 ? bytes / ticks : null,
                via,
                threads: [...acc.threads],
                stack: displayStack(acc.repThread, acc.repAlloc),
                source,
            };
        }),
    );

    const sites = built.sort((a, b) => b.bytes - a.bytes).slice(0, opts.limit ?? 25);

    const ownerRanked = [...ownerBytes.entries()]
        .map(([owner, bytes]) => ({ owner, bytes, share: totalBytes > 0 ? bytes / totalBytes : 0 }))
        .sort((a, b) => b.bytes - a.bytes);
    const oursBytes = ownerRanked.filter((o) => classifier.isOurs(o.owner)).reduce((a, o) => a + o.bytes, 0);

    return {
        mode: 'ALLOCATION',
        metadata: model.metadata,
        attribution: useOwned ? 'owned' : 'best-effort',
        totalBytes,
        ticks: ticks > 0 ? ticks : null,
        bytesPerTick,
        durationMs,
        bytesPerSecond,
        windowCount,
        ownerBytes: ownerRanked,
        oursBytes,
        oursShare: totalBytes > 0 ? oursBytes / totalBytes : 0,
        sites,
        threadCount: model.threads.length,
    };
}
