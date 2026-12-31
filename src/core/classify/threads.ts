/**
 * Says what each thread is for, and finds the tick threads among them.
 *
 * A real profile samples every thread, 221 on the one this was built against, and
 * about 99% of them are parked. Knowing a thread's job makes the numbers
 * comparable: a second lost on a tick thread is not a second lost on a chunk worker.
 *
 * A tick thread is recognised by structure first: its call tree contains the
 * server's tick loop. Every Paper fork shares those method names, and modded
 * servers have the same methods under SRG or intermediary names. Names are used as
 * well, for world threads of forks whose tick frame is not listed here. Plugin
 * scheduler pools are left out on purpose: they do real work, but not the tick.
 *
 * @author Braydon (Rainnny)
 */
import type { Model, RawThreadNode, Thread } from '../format/types.ts';

/** What a thread is for. */
export type ThreadRole = 'tick' | 'network' | 'chunk' | 'plugin' | 'jvm' | 'other';

// Only the methods that ARE the loop. Helpers on the same classes are called from
// every thread, so matching a whole class would turn chunk workers into tick threads.
const TICK_FRAMES: Array<{ owner: RegExp; method: RegExp }> = [
    {
        // Mojang, SRG (m_), old SRG (func_) and intermediary (method_) names. Spigot
        // before 1.17 put the version in the package and kept only `run`.
        owner: /^net\.minecraft\.server\.(v\w+\.)?(MinecraftServer|DedicatedServer|dedicated\.DedicatedServer)$/,
        method: /^(tickServer|tickChildren|runServer|waitUntilNextTick|run|m_5705_|m_5703_|m_130011_|m_130012_|func_71217_p|func_71190_q|method_3748|method_3813|method_29741|method_16208)$/,
    },
    { owner: /^net\.minecraft\.server\.level\.ServerLevel$/, method: /^(tick|m_8793_)$/ },
    { owner: /^net\.minecraft\.class_3218$/, method: /^method_18765$/ },
    { owner: /^net\.minecraft\.server\.v\w+\.WorldServer$/, method: /^doTick$/ },
    // regionised servers
    { owner: /^io\.papermc\.paper\.threadedregions\.TickRegionScheduler\$RegionScheduleHandle$/, method: /^(runTick|runTasks)$/ },
    { owner: /^io\.papermc\.paper\.threadedregions\.TickRegions\$ConcreteRegionTickHandle$/, method: /^(tickRegion|runRegionTasks)$/ },
    { owner: /^io\.papermc\.paper\.threadedregions\.RegionizedServer(\$GlobalTickTickHandle)?$/, method: /^(tick|tickRegion|globalTick)$/ },
    // the game client, whose render thread also ticks
    { owner: /^net\.minecraft\.client\.Minecraft$/, method: /^(run|runTick|tick)$/ },
    { owner: /^net\.minecraft\.class_310$/, method: /^(method_1514|method_1523|method_1574)$/ },
];

// Whole names, apart from a world name or a number at the end. A prefix match
// took "Server thread-memory-mapping" for the server thread.
const TICK_THREAD_NAME =
    /^(Server thread|Render thread|Client thread|(Folia )?Region Scheduler Thread|Region Thread|TickRegionScheduler|Global Tick Thread|(Async World Thread|Paper Async World)( ?-.*| .*)?)([-# ]+(\d+|\(#?\d+\)))?$/i;

const ROLE_NAMES: Array<[ThreadRole, RegExp]> = [
    ['network', /^((Netty|Velocity Netty)\b|(nio|epoll|kqueue|default|ioUring|multiThreadIo)EventLoopGroup\b)/i],
    ['chunk', /^(Worker-(Main|Bootstrap)|IO-Worker|Chunk|Moonrise|Tuinity|C2ME|RegionFile|Paper (Common Worker|Async Chunk|Chunk|RegionFile|IO Worker)|Folia (Chunk|I\/O|IO))/i],
    ['jvm', /^(C[12] CompilerThread|JVMCI|GC Thread|G1 |Parallel(GC| GC)|Shenandoah|[ZX](Driver|Worker|Stat|Director|Uncommitter|Unmapper)|VM (Periodic Task )?Thread|Reference Handler|Finalizer|Signal Dispatcher|Common-Cleaner|Attach Listener|Service Thread|Monitor Deflation Thread|Notification Thread|Sweeper thread|StringDedup|JFR |process reaper|DestroyJavaVM|Cleaner-)/],
    ['plugin', /^(Craft (Async )?Scheduler|Folia Async Scheduler|Velocity (Async|Scheduler|Task)|HikariPool|luckperms|pool\b.*thread|Timer\b)|[-_ ](scheduler|task executor|plugin|async)\b/i],
];

/** The thread a game client draws on. It also ticks, but it is not the built-in server. */
export const RENDER_THREAD = /^(Render|Client) thread\b/i;

/**
 * Whether the report comes from a player's game. spark calls a single player
 * world a server when its command ran there, so a render thread counts too.
 */
export function isGameClient(model: Model): boolean {
    return model.metadata.platform_metadata?.type === 'CLIENT' || model.threads.some((thread) => RENDER_THREAD.test(thread.name));
}

/** spark's name for every thread of the server merged into one. */
const EVERY_THREAD = /^All( \(x\d+\))?$/;

/**
 * Splits spark's pooled label into the pool's name and size: "Worker-Main (x8)"
 * is one entry holding the time of eight threads.
 */
export function parseThreadLabel(label: string): { name: string; count: number } {
    const pooled = /^(.*?) \(x(\d+)\)$/.exec(label);
    return pooled ? { name: pooled[1]!, count: Math.max(1, Number(pooled[2])) } : { name: label, count: 1 };
}

/** Finds a tick frame. Owners repeat across thousands of nodes, so each is matched once. */
function createTickFrameTest(): (className: string, methodName: string) => boolean {
    const methodsOf = new Map<string, RegExp | null>();
    return (className, methodName) => {
        let methods = methodsOf.get(className);
        if (methods === undefined) {
            methods = TICK_FRAMES.find(({ owner }) => owner.test(className))?.method ?? null;
            methodsOf.set(className, methods);
        }
        return methods !== null && methods.test(methodName);
    };
}

/** The job of a thread in a rebuilt model. Unrecognised threads are `other`, never a guess. */
export function threadRole(thread: Thread): ThreadRole {
    // with every thread merged into one, no single role is true
    if (EVERY_THREAD.test(thread.name)) {
        return 'other';
    }
    const { name } = parseThreadLabel(thread.name);
    if (TICK_THREAD_NAME.test(name)) {
        return 'tick';
    }
    const isTickFrame = createTickFrameTest();
    if (thread.nodes.some((node) => isTickFrame(node.className, node.methodName))) {
        return 'tick';
    }
    return ROLE_NAMES.find(([, pattern]) => pattern.test(name))?.[0] ?? 'other';
}

export interface Detection {
    /** Exact thread names to keep. Empty means "keep everything". */
    names: Set<string>;
    /** How each was matched, for a transparent scope note. Pools count all their threads. */
    byFrame: number;
    byName: number;
}

/** Finds the tick threads of a raw report, before the call trees are built. */
export function detectTickThreads(threads: RawThreadNode[]): Detection {
    const names = new Set<string>();
    const isTickFrame = createTickFrameTest();
    let byFrame = 0;
    let byName = 0;

    for (const thread of threads) {
        const label = thread.name ?? '';
        if (EVERY_THREAD.test(label) || names.has(label)) {
            continue;
        }
        const { name, count } = parseThreadLabel(label);
        if ((thread.children ?? []).some((node) => isTickFrame(node.class_name ?? '', node.method_name ?? ''))) {
            byFrame += count;
        } else if (TICK_THREAD_NAME.test(name)) {
            byName += count;
        } else {
            continue;
        }
        names.add(label);
    }

    return { names, byFrame, byName };
}

/** One line on how the tick threads were found. */
export function describeDetection(detection: Detection): string {
    const parts: string[] = [];
    if (detection.byFrame) {
        parts.push(`${detection.byFrame} by tick frame`);
    }
    if (detection.byName) {
        parts.push(`${detection.byName} by thread name`);
    }
    return parts.join(', ');
}
