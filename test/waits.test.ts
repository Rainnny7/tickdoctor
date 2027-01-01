/**
 * Telling threads with nothing to do from threads that were stuck.
 *
 * Every stack is made up and written outermost frame first, as `class#method`.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { attributeFrames, ownerSelfTime } from '../src/core/tree/blame.ts';
import { activeByThread, nativeWorkKind, splitTime } from '../src/core/classify/idle.ts';
import type { Model, SamplerMode } from '../src/core/format/types.ts';
import { describeWait } from '../src/core/classify/waits/site.ts';
import { stateAt } from '../src/core/tree/calltree.ts';
import { modelOf } from './support/raw.ts';

interface Stack {
    frames: string[];
    /** Time per window. */
    times: number[];
}

/** One thread whose stacks share no nodes, so each keeps its own leaf. */
function thread(name: string, stacks: Stack[]) {
    const children: object[] = [];
    const roots: number[] = [];
    for (const { frames, times } of stacks) {
        roots.push(children.length);
        frames.forEach((frame, i) => {
            const [className, methodName] = frame.split('#');
            const last = i === frames.length - 1;
            children.push({
                class_name: className,
                method_name: methodName,
                times,
                children_refs: last ? [] : [children.length + 1],
            });
        });
    }
    const windows = stacks[0]!.times.map((_, i) => stacks.reduce((total, stack) => total + stack.times[i]!, 0));
    return { name, times: windows, children_refs: roots, children };
}

function model(threads: Array<ReturnType<typeof thread>>, mode: SamplerMode = 'EXECUTION'): Model {
    const windows = threads[0]!.times.map((_, i) => i + 1);
    return modelOf({ metadata: { sampler_mode: mode }, time_windows: windows, threads });
}

/** The state of one stack's leaf, with its wait written as "kind site". */
function read(frames: string[], mode: SamplerMode = 'EXECUTION'): string {
    const only = model([thread('any', [{ frames, times: [10] }])], mode).threads[0]!;
    const leaf = only.count - 1;
    const wait = describeWait(only, leaf);
    const state = stateAt(only, leaf);
    return wait ? `${state}: ${wait.kind} ${wait.site.className.split('.').pop()}#${wait.site.methodName}` : state;
}

const FUTEX = ['libc.so.6#___pthread_cond_wait', 'libc.so.6#__futex_abstimed_wait_common'];
const PARK = [
    'java.util.concurrent.locks.LockSupport#park',
    'jdk.internal.misc.Unsafe#park',
    'libjvm.so#Unsafe_Park',
    'libjvm.so#Parker::park',
    ...FUTEX,
];
const MONITOR = ['libjvm.so#ObjectMonitor::enter_with_contention_mark', 'libjvm.so#ObjectMonitor::enter_internal', 'libjvm.so#PlatformEvent::park', ...FUTEX];
const SERVER = ['java.lang.Thread#run', 'net.minecraft.server.MinecraftServer#runServer'];
const TICK = [...SERVER, 'net.minecraft.server.MinecraftServer#tickServer', 'net.minecraft.server.level.ServerLevel#tick'];
const LISTENER = ['org.bukkit.plugin.RegisteredListener#callEvent', 'com.example.shop.MoveListener#onMove'];
const POOL = [
    'java.lang.Thread#run',
    'java.util.concurrent.ThreadPoolExecutor$Worker#run',
    'java.util.concurrent.ThreadPoolExecutor#runWorker',
];
const FOLIA = [
    'java.lang.Thread#run',
    'ca.spottedleaf.concurrentutil.scheduler.StealingScheduledThreadPool$TickThreadRunner#run',
    'ca.spottedleaf.concurrentutil.scheduler.StealingScheduledThreadPool$TickThreadRunner#mainLoop',
];
/** A Paper chunk or I/O worker, and the task it runs. */
const PAPER_WORKER = [
    'java.lang.Thread#run',
    'ca.spottedleaf.concurrentutil.executor.QueueExecutorRunnable#run',
    'ca.spottedleaf.concurrentutil.executor.QueueExecutorRunnable#doRun',
    'ca.spottedleaf.concurrentutil.executor.QueueExecutorRunnable#mainLoop',
];
const PAPER_TASK = [
    ...PAPER_WORKER,
    'ca.spottedleaf.concurrentutil.executor.thread.BalancedPrioritisedThreadPool$WorkerThread#pollTasks',
    'ca.spottedleaf.concurrentutil.executor.thread.BalancedPrioritisedThreadPool$OrderedStreamGroup#executeTask',
    'net.minecraft.world.level.chunk.storage.RegionFile#read',
];
const NOTIFIER = [
    'ca.spottedleaf.concurrentutil.lock.Notifier#waitUntilReady',
    'ca.spottedleaf.concurrentutil.lock.Notifier$Lock#waitUntilReady',
    'java.util.concurrent.locks.AbstractQueuedLongSynchronizer#acquireShared',
    'java.util.concurrent.locks.AbstractQueuedLongSynchronizer#acquire',
    ...PARK,
];
const FOLIA_TICK = [
    ...FOLIA,
    'io.papermc.paper.threadedregions.TickRegionScheduler$RegionScheduleHandle#runTick',
    'net.minecraft.server.MinecraftServer#tickServer',
];

test('a thread that had work is blocked, and the wait is named after the code that waited', () => {
    const cases: Array<[string, string[], string]> = [
        [
            'contended monitor',
            [...FOLIA_TICK, 'net.minecraft.server.level.ChunkMap#tick', 'net.minecraft.world.entity.ai.village.poi.PoiManager#tick', ...MONITOR],
            'blocked: lock PoiManager#tick',
        ],
        [
            'monitor on JDK 21 inside a JDK class',
            [...TICK, 'com.example.shop.Prices#get', 'java.util.Hashtable#get', 'libjvm.so#ObjectMonitor::enter', 'libjvm.so#ObjectMonitor::EnterI', ...FUTEX],
            'blocked: lock Prices#get',
        ],
        ['spinning for a monitor', [...TICK, 'com.example.shop.Prices#get', 'libjvm.so#ObjectMonitor::try_spin'], 'blocked: lock Prices#get'],
        [
            'ReentrantLock',
            [...POOL, 'com.example.shop.Saver#save', 'java.util.concurrent.locks.ReentrantLock#lock', 'java.util.concurrent.locks.AbstractQueuedSynchronizer#acquire', ...PARK],
            'blocked: lock Saver#save',
        ],
        [
            'Folia chunk ticket lock',
            [
                ...FOLIA_TICK,
                'ca.spottedleaf.moonrise.patches.chunk_system.scheduling.ChunkHolderManager#processTicketUpdates',
                'ca.spottedleaf.moonrise.patches.chunk_system.scheduling.ThreadedTicketLevelPropagator#performUpdates',
                'ca.spottedleaf.moonrise.patches.chunk_system.scheduling.ThreadedTicketLevelPropagator$UpdateQueue#await',
                ...PARK,
            ],
            'blocked: lock ThreadedTicketLevelPropagator#performUpdates',
        ],
        [
            'synchronous chunk load',
            [
                ...TICK,
                ...LISTENER,
                'org.bukkit.craftbukkit.CraftWorld#getChunkAt',
                'net.minecraft.server.level.ServerChunkCache#getChunk',
                'net.minecraft.server.level.ServerChunkCache$MainThreadExecutor#managedBlock',
                'net.minecraft.util.thread.BlockableEventLoop#managedBlock',
                'net.minecraft.util.thread.BlockableEventLoop#waitForTasks',
                ...PARK,
            ],
            'blocked: chunk ServerChunkCache#getChunk',
        ],
        ['future', [...TICK, ...LISTENER, 'java.util.concurrent.CompletableFuture#join', ...PARK], 'blocked: future MoveListener#onMove'],
        ['future in a pool task', [...POOL, 'com.example.shop.Saver#save', 'java.util.concurrent.CompletableFuture#join', ...PARK], 'blocked: future Saver#save'],
        [
            'connection pool',
            [
                ...TICK,
                ...LISTENER,
                'com.example.libs.hikari.pool.HikariPool#getConnection',
                'com.example.libs.hikari.util.ConcurrentBag#borrow',
                'java.util.concurrent.SynchronousQueue#poll',
                ...PARK,
            ],
            'blocked: database HikariPool#getConnection',
        ],
        [
            'query, seen by the Java engine',
            [
                ...POOL,
                'com.example.shop.Saver#save',
                'org.postgresql.jdbc.PgPreparedStatement#executeQuery',
                'org.postgresql.core.PGStream#receiveChar',
                'java.net.SocketInputStream#read',
                'java.net.SocketInputStream#socketRead0',
            ],
            'blocked: database PgPreparedStatement#executeQuery',
        ],
        [
            'web request',
            [...TICK, ...LISTENER, 'sun.net.www.protocol.http.HttpURLConnection#getInputStream', 'java.net.SocketInputStream#socketRead0'],
            'blocked: network MoveListener#onMove',
        ],
        ['lock in a task of a Paper worker', [...PAPER_TASK, ...MONITOR], 'blocked: lock RegionFile#read'],
        [
            'future in a task of a Paper worker',
            [...PAPER_TASK, 'java.util.concurrent.CompletableFuture#join', ...PARK],
            'blocked: future RegionFile#read',
        ],
        ['a signal the tick waits for', [...TICK, ...LISTENER, ...NOTIFIER], 'blocked: other MoveListener#onMove'],
        ['region file', [...POOL, 'net.minecraft.world.level.chunk.storage.RegionFile#read', 'sun.nio.ch.FileDispatcherImpl#pread0', 'libc.so.6#pread64'], 'blocked: file RegionFile#read'],
        ['sleep on the tick thread', [...TICK, ...LISTENER, 'java.lang.Thread#sleep', 'java.lang.Thread#sleepNanos0'], 'blocked: other MoveListener#onMove'],
        [
            'a task run while waiting for the next tick',
            [
                ...SERVER,
                'net.minecraft.server.MinecraftServer#waitUntilNextTick',
                'net.minecraft.util.thread.BlockableEventLoop#managedBlock',
                'net.minecraft.server.MinecraftServer#pollTask',
                'com.example.shop.Saver#save',
                'java.util.concurrent.CompletableFuture#join',
                ...PARK,
            ],
            'blocked: future Saver#save',
        ],
        [
            'blocking call in a packet handler',
            [
                'java.lang.Thread#run',
                'io.netty.channel.nio.NioEventLoop#run',
                'io.netty.channel.AbstractChannelHandlerContext#invokeChannelRead',
                'com.example.shop.PacketTap#channelRead',
                'java.util.concurrent.CompletableFuture#get',
                ...PARK,
            ],
            'blocked: future PacketTap#channelRead',
        ],
    ];
    for (const [name, frames, expected] of cases) {
        assert.equal(read(frames), expected, name);
    }
});

test('a thread with nothing to do stays idle', () => {
    const cases: Array<[string, string[]]> = [
        ['pool worker', [...POOL.slice(0, 3), 'java.util.concurrent.ThreadPoolExecutor#getTask', 'java.util.concurrent.LinkedBlockingQueue#take', ...PARK]],
        [
            'pool worker queueing for its own task queue',
            [...POOL, 'java.util.concurrent.ThreadPoolExecutor#getTask', 'java.util.concurrent.LinkedBlockingQueue#poll', 'java.util.concurrent.locks.ReentrantLock#lockInterruptibly', ...PARK],
        ],
        ['fork join worker', ['java.util.concurrent.ForkJoinWorkerThread#run', 'java.util.concurrent.ForkJoinPool#runWorker', 'java.util.concurrent.ForkJoinPool#awaitWork', ...PARK]],
        ['Paper chunk or I/O worker', [...PAPER_WORKER, ...NOTIFIER]],
        ['consumer loop on a pool', [...POOL, 'com.example.shop.Consumer#run', 'java.util.concurrent.LinkedBlockingQueue#take', ...PARK]],
        ['own thread waiting for a signal', ['java.lang.Thread#run', 'com.example.shop.Mailer#run', 'com.example.shop.Mailer$Inbox#next', 'java.lang.Object#wait', 'java.lang.Object#wait0']],
        ['between ticks', [...SERVER, 'net.minecraft.server.MinecraftServer#waitUntilNextTick', 'net.minecraft.util.thread.BlockableEventLoop#managedBlock', ...PARK]],
        ['between ticks on Paper', [...SERVER, 'net.minecraft.server.MinecraftServer#recordTaskExecutionTimeWhileWaiting', ...PARK]],
        ['between ticks on Forge', ['net.minecraft.server.MinecraftServer#m_130011_', 'net.minecraft.server.MinecraftServer#m_130012_', 'net.minecraft.util.thread.BlockableEventLoop#m_18701_', ...PARK]],
        ['between ticks on Fabric', ['net.minecraft.server.MinecraftServer#method_29741', 'net.minecraft.server.MinecraftServer#method_16208', 'net.minecraft.class_1255#method_18857', ...PARK]],
        ['between ticks on 1.12', ['net.minecraft.server.v1_12_R1.MinecraftServer#run', 'java.lang.Thread#sleep']],
        ['between region ticks', [...FOLIA, 'ca.spottedleaf.concurrentutil.scheduler.StealingScheduledThreadPool$TickThreadRunner#executeTasksUntil', ...PARK]],
        ['netty epoll', ['io.netty.channel.epoll.EpollEventLoop#run', 'io.netty.channel.epoll.EpollEventLoop#epollWait', 'io.netty.channel.epoll.Native#epollWait0', 'libc.so.6#epoll_wait']],
        ['netty on macOS', ['io.netty.channel.kqueue.KQueueEventLoop#run', 'io.netty.channel.kqueue.Native#keventWait', 'libsystem_kernel.dylib#kevent']],
        ['selector on Windows', ['io.netty.channel.nio.NioEventLoop#run', 'sun.nio.ch.SelectorImpl#select', 'sun.nio.ch.WEPollSelectorImpl#doSelect', 'sun.nio.ch.WEPoll#wait']],
        ['selector on Windows, Java 11', ['io.netty.channel.nio.NioEventLoop#run', 'sun.nio.ch.WindowsSelectorImpl$SubSelector#poll0']],
        ['park on musl', ['jdk.internal.misc.Unsafe#park', 'libjvm.so#Parker::park', 'ld-musl-x86_64.so.1#pthread_cond_timedwait', 'ld-musl-x86_64.so.1#__timedwait_cp']],
        ['native thread on musl', ['libjvm.so#Monitor::wait', 'ld-musl-x86_64.so.1#__timedwait_cp']],
        ['native thread on macOS', ['libjvm.dylib#Monitor::wait', 'libsystem_kernel.dylib#__psynch_cvwait']],
        ['wait on OpenJ9', ['java.lang.Thread#run', 'com.example.shop.Mailer#run', 'java.lang.Object#wait', 'java.lang.Object#waitImpl']],
        ['virtual thread', ['java.lang.VirtualThread#run', 'com.example.shop.Mailer#run', 'java.lang.VirtualThread#park']],
        ['housekeeping sleep', ['java.lang.Thread#run', 'com.example.shop.Cleaner#run', 'com.example.lib.Naps#nap', 'java.lang.Thread#sleep', 'java.lang.Thread#sleep0']],
        ['reference cleaner', ['com.mysql.cj.jdbc.AbandonedConnectionCleanupThread#run', 'java.lang.ref.ReferenceQueue#remove', 'java.lang.Object#wait']],
        [
            'Redis subscription',
            [...POOL, 'com.example.shop.Bus#run', 'redis.clients.jedis.JedisPubSub#process', 'redis.clients.jedis.util.RedisInputStream#ensureFill', 'java.net.SocketInputStream#socketRead0'],
        ],
        ['server socket', ['com.example.shop.Web#run', 'java.net.ServerSocket#accept', 'sun.nio.ch.NioSocketImpl#timedAccept', 'sun.nio.ch.Net#poll', 'libc.so.6#__poll']],
    ];
    for (const [name, frames] of cases) {
        assert.equal(read(frames), 'idle', name);
    }
});

test('a wait the frames do not explain is unclear, never blocked', () => {
    assert.equal(
        read([...POOL, 'com.example.shop.Mailer#run', 'java.lang.Object#wait']),
        'unclear: other Mailer#run',
        'a pool task on a bare wait may be a loop or may be stuck',
    );
    assert.equal(
        read(['java.lang.Thread#run', 'com.example.shop.Main#run', 'java.util.concurrent.CountDownLatch#await', ...PARK]),
        'unclear: future Main#run',
        'a thread of its own may be waiting for the shutdown signal',
    );
    assert.equal(
        read([...TICK, 'com.example.shop.Engine#step', 'libengine.so#wait_ready', 'libc.so.6#__futex_abstimed_wait_common']),
        'unclear: other Engine#step',
        'asleep inside a native library',
    );
});

test('spinning, non-blocking sockets and memory copies are running', () => {
    assert.equal(read([...TICK, 'java.lang.Thread#onSpinWait']), 'running');
    assert.equal(read([...TICK, 'java.lang.Thread#yield', 'java.lang.Thread#yield0', 'libc.so.6#sched_yield']), 'running');
    assert.equal(
        read(['io.netty.channel.nio.NioEventLoop#run', 'io.netty.channel.socket.nio.NioSocketChannel#doWrite', 'sun.nio.ch.SocketChannelImpl#write', 'sun.nio.ch.SocketDispatcher#write0', 'libc.so.6#__write']),
        'running',
    );
    for (const libc of ['native#/usr/lib/libc.so.6', 'native#libc.so.6']) {
        assert.equal(read([...TICK, 'java.lang.System#arraycopy', libc]), 'running');
        assert.equal(read([...TICK, 'com.example.shop.Price#<init>', libc]), 'running', 'room for a new object is cleared in the C library');
    }
    assert.equal(read([...TICK, 'java.util.HashMap#getNode']), 'running');
    assert.equal(read([...TICK, 'com.example.shop.Prices#get', 'libjvm.so#ObjectMonitor::exit']), 'running', 'leaving a lock is not waiting for it');
});

test('a lock-mode report is blocked throughout, and an allocation report has no waits', () => {
    const stack = [...TICK, 'net.minecraft.world.entity.ai.village.poi.PoiManager#tick'];
    assert.equal(read(stack, 'LOCK'), 'blocked: lock PoiManager#tick');
    assert.equal(read(stack), 'running', 'the same stack in a normal report');
    assert.equal(read(['com.example.shop.Mailer#run', 'java.lang.Object#wait'], 'ALLOCATION'), 'running');
});

/**
 * Two windows, by hand:
 *   idle     40 + 10 between ticks, 100 + 100 in the pool       = 250
 *   blocked  30 + 50 on the PoiManager monitor                  =  80
 *   unclear   5 +  0 in a pool task                             =   5
 *   running  30 + 40 in the entity tick                         =  70
 */
function mixed(): Model {
    return model([
        thread('Folia Region Scheduler Thread (x4)', [
            { frames: [...FOLIA, ...PARK], times: [40, 10] },
            { frames: [...FOLIA_TICK, 'net.minecraft.world.entity.ai.village.poi.PoiManager#tick', ...MONITOR], times: [30, 50] },
            { frames: [...FOLIA_TICK, 'net.minecraft.world.entity.Mob#aiStep'], times: [30, 40] },
        ]),
        thread('Craft Scheduler Thread (x2)', [
            { frames: [...POOL, 'java.util.concurrent.ThreadPoolExecutor#getTask', ...PARK], times: [100, 100] },
            { frames: [...POOL, 'com.example.shop.Mailer#run', 'java.lang.Object#wait'], times: [5, 0] },
        ]),
    ]);
}

test('time splits by state, in total, per window and per thread', () => {
    const time = splitTime(mixed());
    assert.deepEqual(
        [time.total, time.idle, time.blocked, time.unclear, time.running, time.active],
        [405, 250, 80, 5, 70, 155],
    );
    assert.deepEqual([...time.idleByWindow], [140, 110]);
    assert.deepEqual([...time.blockedByWindow], [30, 50]);
    assert.deepEqual([...time.unclearByWindow], [5, 0]);
    assert.deepEqual([...time.runningByWindow], [30, 40]);
    assert.deepEqual([...time.activeByWindow], [65, 90]);

    assert.deepEqual(activeByThread(mixed()), [
        { name: 'Folia Region Scheduler Thread (x4)', role: 'tick', threadCount: 4, total: 200, active: 150, blocked: 80, unclear: 0, running: 70 },
        { name: 'Craft Scheduler Thread (x2)', role: 'plugin', threadCount: 2, total: 205, active: 5, blocked: 0, unclear: 5, running: 0 },
    ]);
});

test('blocked time ranks under the method that waited and counts for its owner', () => {
    const report = mixed();
    const classifier = buildClassifier({ codebases: [], rulePacks: 'auto' }, report.classSources);

    const blocked = attributeFrames(report, classifier).filter((frame) => frame.state === 'blocked');
    assert.deepEqual(
        blocked.map((frame) => [frame.className, frame.methodName, frame.wait, frame.selfTotal]),
        [['net.minecraft.world.entity.ai.village.poi.PoiManager', 'tick', 'lock', 80]],
        'one row for the lock, not one for the futex',
    );
    assert.equal(ownerSelfTime(report, classifier).get('minecraft'), 150, '80 blocked and 70 running');
});

test('collector and compiler frames are told apart on every collector', () => {
    const kinds = ['ZBarrier::mark', 'ShenandoahMark::mark_loop', 'PSPromotionManager::drain_stacks', 'DefNewGeneration::collect', 'G1ParScanThreadState::trim_queue'];
    for (const method of kinds) {
        assert.equal(nativeWorkKind('libjvm.so', method), 'gc', method);
    }
    assert.equal(nativeWorkKind('libjvm.so', 'Parse::do_one_block'), 'jit');
    assert.equal(nativeWorkKind('libjvmcicompiler.so', 'anything'), 'jit');
    assert.equal(nativeWorkKind('libjvm.so', 'CompiledMethod::oop_at'), 'vm', 'reads a constant, compiles nothing');
    assert.equal(nativeWorkKind('java.lang.Compiler', 'compile'), null, 'a Java class is not JVM work');
});

test('a library that sleeps between rounds or waits for a peer is idle', () => {
    const thread = ['java.lang.Thread#run'];
    const napping = ['java.lang.Object#wait', 'java.lang.Object#wait0'];
    const cases: Array<[string, string[]]> = [
        ['local netty loop', ['io.netty.channel.local.LocalIoHandler#run', ...PARK]],
        ['file watcher', ['sun.nio.fs.WindowsWatchService$Poller#run', 'sun.nio.fs.WindowsNativeDispatcher#GetQueuedCompletionStatus0']],
        ['file watcher on Linux', ['sun.nio.fs.LinuxWatchService$Poller#run', 'sun.nio.fs.LinuxWatchService#poll']],
        ['address listener', ['sun.net.dns.ResolverConfigurationImpl$AddressChangeListener#run', 'sun.net.dns.ResolverConfigurationImpl#notifyAddrChange0']],
        ['virtual thread unblocker', ['java.lang.VirtualThread#unblockVirtualThreads', 'java.lang.VirtualThread#takeVirtualThreadListToUnblock']],
        ['HTTP connections kept open', ['sun.net.www.http.KeepAliveCache#run', 'java.lang.Thread#sleep']],
        ['H2 writer', ['org.h2.mvstore.MVStore$BackgroundWriterThread#run', ...napping]],
        ['MongoDB events', ['com.mongodb.internal.connection.AsynchronousClusterEventListener#publishEvents', 'java.util.concurrent.LinkedBlockingQueue#take', ...PARK]],
        ['shaded OkHttp pool', ['com.example.shaded.okhttp3.ConnectionPool#lambda$new$0', ...napping]],
        ['shaded websocket writer', ['com.example.shaded.ws.client.WritingThread#waitForFrames', ...napping]],
        ['shaded websocket reader', ['com.example.shaded.ws.client.ReadingThread#main', 'com.example.shaded.ws.client.WebSocketInputStream#readBytes', 'sun.nio.ch.Net#poll']],
        ['XNIO pool', ['org.jboss.threads.EnhancedQueueExecutor$PoolThreadNode#park', ...PARK]],
        ['frame limit', ['net.minecraft.client.FramerateLimiter#limitDisplayFPS', ...PARK]],
        ['chunk builder', ['net.caffeinemc.mods.sodium.client.render.chunk.compile.executor.ChunkJobQueue#waitForNextJob', 'java.util.concurrent.Semaphore#acquire', ...PARK]],
        ['sound engine', ['net.minecraft.client.sounds.SoundEngineExecutor#waitForTasks', ...PARK]],
    ];
    for (const [name, frames] of cases) {
        assert.equal(read([...thread, ...frames]), 'idle', name);
    }

    assert.match(
        read([...thread, 'org.h2.mvstore.MVStore$BackgroundWriterThread#run', 'org.h2.mvstore.MVStore#commit', 'sun.nio.ch.FileDispatcherImpl#write0']),
        /^blocked: database/,
        'what a round does is no sleep',
    );
    assert.match(
        read([...TICK, 'org.h2.mvstore.MVStore#commit', ...napping]),
        /^blocked: database/,
        'a tick that waits for the database',
    );
});
