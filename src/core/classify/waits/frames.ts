/**
 * What single stack frames say about waiting.
 *
 * One frame rarely settles anything: the futex under an idle worker and the one
 * under a contended lock are the same call. So each frame only gets labels here,
 * and classify.ts reads the labels of a whole stack in order.
 *
 * @author Braydon (Rainnny)
 */

/** A frame that is itself a wait. Says how the thread stopped, not why. */
export type WaitSource =
    | 'park'
    | 'sleep'
    | 'select'
    | 'listen'
    | 'network'
    | 'file'
    /** Looks like a wait but burns CPU. */
    | 'spin';

/** A frame that says why the frames below it were waiting, or what the thread was busy with. */
export type Marker =
    /** Only ever waits for the next thing to do. */
    | 'idle'
    /** A library's own loop between two rounds of upkeep. Its sleep is idle, what it does in a round is not. */
    | 'housekeeping'
    | 'lock'
    | 'permit'
    | 'future'
    | 'queue'
    /** Waiting for room in a full queue, which is a stuck producer and not an idle consumer. */
    | 'producer'
    | 'receive'
    | 'chunk'
    | 'database'
    /** A client waiting for the answer to a request it sent. */
    | 'request'
    /** Socket code that never blocks, so time in it is work. */
    | 'nonblocking'
    /** Work that somebody is waiting for: a tick, an event, a command, a packet. */
    | 'foreground'
    /** A task on a thread pool. */
    | 'task'
    /** The server's main loop, outside any tick. */
    | 'loop';

/** Bits for what a native frame shows. */
export const NATIVE_MONITOR = 1;
export const NATIVE_PAUSE = 2;
export const NATIVE_ASLEEP = 4;
export const NATIVE_FILE = 8;
export const NATIVE_SOCKET = 16;
export const NATIVE_UNRESOLVED = 32;

/** Everything a frame says on its own. */
export interface FrameTraits {
    native: boolean;
    /** NATIVE_* bits, 0 for Java frames. */
    nativeBits: number;
    /** Plumbing nobody would name as the thing waited for. */
    library: boolean;
    wait: WaitSource | null;
    marker: Marker | null;
}

/**
 * Native frames carry the shared object as their class name, or plain `native`.
 * A library unpacked to a temp dir and removed again has ` (deleted)` appended.
 * `java` is the program that starts the JVM. Its thread sleeps until the JVM ends.
 */
const NATIVE_CLASS = /^(native|javaw?|\[.*\]|[^/]*\.(so|dylib|dll)([.\d]*)( \(deleted\))?)$/;

const JVM = String.raw`lib(jvm|j9\w*)\.(so|dylib)`;
const LIBC = String.raw`(lib(c|pthread)(-[\d.]+)?\.so[.\d]*|ld-musl-[\w-]+\.so[.\d]*|libc\.musl-[\w-]+\.so[.\d]*|libsystem_\w+\.dylib)`;

/**
 * Entering a contended monitor. JDK 24 renamed EnterI to enter_internal, and
 * spinning for the monitor is part of the same wait. Leaving a monitor is not.
 */
const MONITOR_ENTER = new RegExp(
    `^${JVM}#(ObjectMonitor::(enter\\w*|EnterI|ReenterI|reenter_internal|try_spin\\w*|TrySpin\\w*|try_lock|TryLock|spin_enter)|ObjectSynchronizer::(fast_|slow_|quick_)?enter|monitorEnter|objectMonitorEnterBlocking)`,
);

/**
 * Stopped by the JVM for a safepoint or a VM operation, usually a GC pause. The
 * leaf is a bare syscall that names nothing. Charging a pause to every thread it
 * stopped once made it the top hotspot of a 228-thread profile, and the pause is
 * already in the collector statistics.
 */
const JVM_PAUSE = new RegExp(`^${JVM}#(SafepointSynchronize::block|VMThread::(execute|wait_until_executed)|LinuxWaitBarrier::wait)`);

/** Sleeping in the C library or the JVM: glibc, musl and macOS names. */
const ASLEEP = [
    new RegExp(
        `^${LIBC}#(_*(epoll_wait|epoll_pwait2?|poll|ppoll|select|pselect6?|futex|futex_wait|pthread_join|nanosleep|clock_nanosleep|sigwait|sigwaitinfo|sem_wait|sem_timedwait)|_+futex_abstimed_wait\\w*|_*pthread_cond_(timed)?wait(64)?|_*pthread_clockjoin_ex|_+new_sem_wait\\w*|_+timedwait(_cp)?)(@.*)?$`,
    ),
    /^libsystem_\w+\.dylib#(_*psynch_cvwait|_*semwait_signal|_*ulock_wait2?|kevent(64)?|_*select|poll|semaphore_(timed)?wait_trap|mach_msg(2|_overwrite)?_trap|_pthread_cond_wait)$/,
    new RegExp(`^${JVM}#(Unsafe_Park|JVM_Sleep|JVM_MonitorWait|Parker::park|(os::)?PlatformEvent::park|ObjectMonitor::wait|omrthread_(park|sleep|monitor_wait)|.*ParkEvent)`),
];

const NATIVE_FILE_CALL = new RegExp(
    `^${LIBC}#_*(GI_+)?(read|readv|write|writev|pread(64)?|pwrite(64)?|preadv|pwritev|fsync|fdatasync|msync|open(at)?(64)?|f?stat(at|x)?(64)?|sendfile(64)?)$`,
);
const NATIVE_SOCKET_CALL = new RegExp(`^${LIBC}#_*(GI_+)?(recv|recvfrom|recvmsg|send|sendto|sendmsg|connect|accept4?)$`);

/** The C library with no symbol, which async-profiler prints as a path. A cleaned report has lost the folder. */
const UNRESOLVED_LIBC = /^native#(?:\/.*\/)?(lib(c|pthread)(-[\d.]+)?\.so|ld-musl|libc\.musl|libsystem_\w+\.dylib)[^/]*$/;

/**
 * Java methods that are the wait. JDK 19 to 25 moved Object#wait and Thread#sleep
 * onto native methods named wait0, sleep0 and sleepNanos0; OpenJ9 uses waitImpl
 * and sleepImpl. The Java engine shows only these, on every operating system.
 */
const WAIT_METHODS: Array<[WaitSource, RegExp]> = [
    ['spin', /^java\.lang\.(Thread|VirtualThread)#(onSpinWait|yield|yield0|tryYield)$/],
    ['park', /^(jdk\.internal|sun)\.misc\.Unsafe#park$/],
    ['park', /^java\.util\.concurrent\.locks\.LockSupport#park/],
    ['park', /^java\.lang\.Object#(wait|wait0|waitImpl)$/],
    ['park', /^java\.lang\.(VirtualThread|BaseVirtualThread|ThreadBuilders\$BoundVirtualThread)#(park|parkNanos|parkOnCarrierThread|yieldContinuation)$/],
    ['park', /^jdk\.internal\.vm\.Continuation#(yield|yield0|doYield)$/],
    ['sleep', /^java\.lang\.(Thread|VirtualThread)#sleep(0|Nanos|Nanos0|Impl)?$/],
    ['listen', /^java\.lang\.ref\.Reference#waitForReferencePendingList$/],
    // the JDK's own threads that wait for the system to report a change, in native methods that name no wait
    ['listen', /^java\.lang\.VirtualThread#takeVirtualThreadListToUnblock$|^sun\.net\.dns\.ResolverConfigurationImpl#notifyAddrChange0$/],
    ['listen', /^sun\.nio\.fs\.(LinuxWatchService#poll|MacOSXWatchService#CFRunLoopRun|WindowsNativeDispatcher#GetQueuedCompletionStatus0?)$/],
    ['listen', /^java\.lang\.(ProcessHandleImpl#waitForProcessExit0|ProcessReaper#)/],
    ['listen', /^sun\.nio\.ch\.(Net|ServerSocketChannelImpl|UnixDomainSockets)#accept0?$/],
    ['listen', /^java\.net\.(PlainSocketImpl#socketAccept|DualStackPlainSocketImpl#accept0|TwoStacksPlainSocketImpl#socketAccept)$/],
    ['select', /^sun\.nio\.ch\.(EPoll|EPollSelectorImpl|EPollArrayWrapper|KQueue|KQueueSelectorImpl|WEPoll|WEPollSelectorImpl|PollSelectorImpl|WindowsSelectorImpl(\$SubSelector)?)#(wait|poll|doSelect|select|epollWait)/],
    ['select', /^sun\.nio\.ch\.Iocp#getQueuedCompletionStatus$/],
    ['select', /^io\.netty\.channel\.(epoll\.Native#epollWait|kqueue\.Native#keventWait|uring\.Native#ioUringEnter)/],
    ['network', /^sun\.nio\.ch\.(Net#(poll|connect0|pollConnect)|(Socket|Datagram|UnixDomainSocket)Dispatcher#\w+0|DatagramChannelImpl#(receive0|send0))$/],
    ['network', /^java\.net\.(SocketInputStream#socketRead0?|SocketOutputStream#socketWrite0?|(\w*PlainSocketImpl)#(socketConnect|connect0|waitForConnect)|(\w*PlainDatagramSocketImpl)#(receive0?|peekData))$/],
    ['network', /^java\.net\.Inet[46]AddressImpl#(lookupAllHostAddr|getHostByAddr)$/],
    ['file', /^sun\.nio\.ch\.(Unix)?FileDispatcherImpl#\w+0$/],
    ['file', /^java\.io\.(RandomAccessFile|FileInputStream|FileOutputStream)#(read0?|readBytes0?|write|writeBytes0?|open0)$/],
    ['file', /^java\.io\.FileDescriptor#(sync0?|force0)$|^java\.nio\.MappedMemoryUtils#force0?$/],
    ['file', /^sun\.nio\.fs\.(Unix|Linux|Bsd|MacOSX|Windows)NativeDispatcher#|^java\.io\.(Unix|WinNT)FileSystem#\w+0$/],
];

const QUEUE = String.raw`java\.util\.concurrent\.(\w*Blocking(Queue|Deque)|SynchronousQueue|LinkedTransferQueue|DelayQueue|ScheduledThreadPoolExecutor\$DelayedWorkQueue)(\$\w+)?`;
const SERVER = String.raw`net\.minecraft\.server\.(v\w+\.)?(MinecraftServer|dedicated\.DedicatedServer|DedicatedServer)`;
const TASKS = String.raw`net\.minecraft\.(util\.thread\.BlockableEventLoop|class_1255)`;
const CHUNK_TASKS = String.raw`net\.minecraft\.(server\.level\.ServerChunkCache\$MainThreadExecutor|class_3215\$class_4212)`;

/**
 * Why a stack was waiting, or what it was doing. The first match wins, so the
 * specific entries come before the broad ones. Minecraft methods are listed by
 * their Mojang, SRG (`m_`) and intermediary (`method_`) names.
 */
const MARKERS: Array<[Marker, RegExp]> = [
    // pools and loops between two pieces of work
    ['idle', /^java\.util\.concurrent\.(ThreadPoolExecutor#getTask|ForkJoinPool#awaitWork)/],
    ['idle', /^java\.lang\.ref\.(ReferenceQueue#(remove|await)|Finalizer|Reference\$ReferenceHandler#)/],
    ['idle', /^java\.util\.TimerThread#mainLoop$/],
    ['idle', new RegExp(`^${SERVER}#(waitUntilNextTick|m_130012_|method_16208|sleepForTick|recordTaskExecutionTimeWhileWaiting)$`)],
    ['idle', /\$TickThreadRunner#/],
    // the task a Paper worker runs sits inside the loop that looks for one, so it has to be recognised first
    ['task', /^ca\.spottedleaf\.concurrentutil\.executor\..*#(executeTask|lambda\$createTask\$\d+)$/],
    ['idle', /^ca\.spottedleaf\.concurrentutil\.executor\.(.*(QueueExecutorThread|PrioritisedThread|WorkerThread)#|QueueExecutorRunnable#(mainLoop|doRun|run)$)/],
    ['idle', /(^|\.)netty\..*#(epollWait\w*|epollBusyWait|kqueueWait|select|takeTask|waitForWork)$|(^|\.)netty\.util\.HashedWheelTimer\$Worker#waitForNextTick$/],
    ['idle', /(^|\.)coroutines\.scheduling\.CoroutineScheduler\$Worker#(park|tryPark)$|(^|\.)kotlinx\.coroutines\.DefaultExecutor#run$/],
    ['idle', /(^|\.)(disruptor\..*WaitStrategy#waitFor|okhttp3\.internal\.concurrent\.TaskRunner(\$RealBackend)?#(awaitTaskToRun|coordinatorWait))$/],
    ['idle', /(^|\.)netty\.channel\.local\.LocalIoHandler#run$|(^|\.)jboss\.threads\.EnhancedQueueExecutor\$PoolThreadNode#park$/],
    // a game client between two frames, and its workers without a sound to play or a chunk to build
    ['idle', /(^|\.)(FramerateLimiter|RenderSystem)#limitDisplayFPS$|(^|\.)sodium\..*\.ChunkJobQueue#waitForNextJob$/],
    ['idle', /^net\.minecraft\.(client\.sounds\.SoundEngineExecutor#waitForTasks|class_4238#method_20813)$/],
    // before the markers for databases and requests, which these loops belong to
    ['housekeeping', /^sun\.net\.www\.http\.KeepAliveCache#run$|(^|\.)h2\.mvstore\.MVStore\$BackgroundWriterThread#run$/],
    ['housekeeping', /(^|\.)mongodb\.internal\.connection\.AsynchronousClusterEventListener#publishEvents$/],
    ['housekeeping', /(^|\.)okhttp3\.ConnectionPool(\$[$\w]*)?#(run|lambda\$new\$\d+)$/],
    // a person typing, or a peer that speaks when it wants to
    ['idle', /^org\.jline\.|^java\.io\.Console#|^jdk\.internal\.io\.JdkConsole|^java\.lang\.System\$In#/],
    ['idle', /^net\.minecrell\.terminalconsole\.SimpleTerminalConsole#readCommands$/],
    ['idle', /(^|\.)(redis\.clients\.jedis\.|jedis\.)\w*PubSub\w*#|(^|\.)mongodb\.internal\.connection\.DefaultServerMonitor/],
    ['idle', /(^|\.)(neovisionaries\.ws\.client\.\w+|java_websocket\..*|okhttp3\.internal\.(ws\.\w+|http2\.Http2Reader)|rabbitmq\.client\.impl\.AMQConnection\$MainLoop|nats\.client\.impl\.NatsConnection\w+)#/],

    // shading drops the library's name, so only the two places that wait: events run on the reading thread too
    ['idle', /(^|\.)ws\.client\.(WritingThread#waitForFrames|WebSocketInputStream#read\w*)$/],

    ['lock', /^java\.util\.concurrent\.locks\.(ReentrantLock(\$\w+)?#(lock|lockInterruptibly|tryLock|tryLockNanos|initialTryLock)|ReentrantReadWriteLock\$\w+#(lock|lockInterruptibly|tryLock)|StampedLock#(acquire\w*|readLock\w*|writeLock\w*|try\w*Lock))$/],
    // Notifier is a signal and not a lock: workers without a task wait on it
    ['lock', /^ca\.spottedleaf\.concurrentutil\.lock\.(?!Notifier\b)|^ca\.spottedleaf\..*ThreadedTicketLevelPropagator\$UpdateQueue#(await|acquireNextOrWait)$/],
    ['permit', /^java\.util\.concurrent\.Semaphore#(acquire|tryAcquire)\w*$/],

    ['producer', new RegExp(`^${QUEUE}#(put\\w*|offer\\w*|transfer|tryTransfer)$`)],
    ['queue', new RegExp(`^${QUEUE}#(take|poll|xfer|await\\w*)\\w*$`)],
    ['receive', /^sun\.nio\.ch\.(DatagramChannelImpl#(blockingReceive|trustedBlockingReceive|receive)|ServerSocketChannelImpl#|NioSocketImpl#(accept|timedAccept))|^java\.net\.(DatagramSocket#receive|ServerSocket#(accept|implAccept))$/],
    ['future', /^java\.util\.concurrent\.(CompletableFuture#(join|get|waitingGet|timedGet)|CompletableFuture\$Signaller#|FutureTask#(get|awaitDone)|ForkJoinTask#(join|get|invoke|awaitDone|externalAwaitDone|doJoin|quietlyJoin)|CountDownLatch#await|CyclicBarrier#|Phaser#|Exchanger#|ThreadPoolExecutor#awaitTermination|AbstractExecutorService#invoke)/],
    ['future', /^java\.lang\.(Thread#join|ProcessImpl#waitFor|UNIXProcess#waitFor)$/],
    ['future', /(^|\.)netty\.util\.concurrent\.DefaultPromise#(await\w*|sync\w*|get)$|(^|\.)util\.concurrent\.AbstractFuture\w*#get$|^kotlinx\.coroutines\.(BlockingCoroutine#joinBlocking|BuildersKt\w*#runBlocking\w*)$/],

    // tasks a thread runs while it waits are work, so these come before the wait around them
    ['foreground', new RegExp(`^(${SERVER}|${TASKS}|${CHUNK_TASKS})#(pollTask|pollTaskInternal|doRunTask|runAllTasks|m_7245_|m_129961_|m_6367_|m_18699_|method_16075|method_20415|method_18859|method_5383)$`)],
    ['chunk', new RegExp(`^${CHUNK_TASKS}#`)],
    ['chunk', /^net\.minecraft\.(server\.level\.ServerChunkCache#(syncLoad|getChunk\w*|m_7587_|m_7131_)|class_3215#method_12121)$/],
    ['chunk', /^ca\.spottedleaf\..*(ChunkHolderManager#load\w*Chunk|ChunkTaskScheduler#sync\w*)$|^org\.bukkit\.craftbukkit\.(v\w+\.)?CraftWorld#(getChunkAt|loadChunk)$/],
    ['future', new RegExp(`^${TASKS}#(managedBlock|m_18701_|method_18857)$`)],

    ['database', /(^|\.)(hikari\.\w|mysql\.(cj|jdbc)\.|mariadb\.jdbc\.|postgresql\.(core|jdbc|Driver)|sqlite\.(core|jdbc\d?|SQLite\w*)\b|h2\.(engine|mvstore|store|command|jdbc\w*)\.|mongodb\.(internal|client|connection)\.|redis\.clients\.jedis\.|lettuce\.core\.|redisson\.|dbcp2?\.)/],
    ['request', /^(sun\.net\.www\.|java\.net\.(http\.|Inet\w*Address(Impl)?#(lookup|get(All)?By|getHostBy))|jdk\.internal\.net\.http\.HttpClient(Impl|Facade)#send$)|(^|\.)(okhttp3\.|apache\.(http|hc)\.)/],

    ['foreground', new RegExp(`^${SERVER}#(tickServer|tickChildren|m_5705_|m_5703_|method_3748|method_3813|func_71217_p|func_71190_q|initServer|m_7038_|method_3823|loadLevel|m_130006_|method_3735|prepareLevels|stopServer|m_7041_|method_3782|saveEverything|saveAllChunks|reloadResources)$`)],
    ['foreground', /^net\.minecraft\.(server\.level\.ServerLevel#(tick|m_8793_)|class_3218#method_18765|server\.v\w+\.WorldServer#doTick|server\.TickTask#run)$/],
    ['foreground', /^io\.papermc\.paper\.threadedregions\.(TickRegionScheduler\$RegionScheduleHandle#(runTick|runTasks)|TickRegions\$ConcreteRegionTickHandle#|RegionizedServer(\$GlobalTickTickHandle)?#(tick\w*|globalTick\w*))/],
    ['foreground', /^org\.bukkit\.(plugin\.(RegisteredListener|SimplePluginManager)#(callEvent|fireEvent)|craftbukkit\.(v\w+\.)?(scheduler\.CraftScheduler#mainThreadHeartbeat|CraftServer#(enablePlugins|dispatchCommand)))$/],
    ['foreground', /^io\.papermc\.paper\.plugin\.manager\.PaperEventManager#callEvent$|^com\.mojang\.brigadier\.CommandDispatcher#execute$|^com\.velocitypowered\.proxy\.event\.VelocityEventManager#|^net\.md_5\.bungee\.(event\.EventBus#post|api\.plugin\.PluginManager#(callEvent|dispatchCommand))$/],
    ['foreground', /(^|\.)netty\.(channel\.AbstractChannelHandlerContext#(invoke|fire)|util\.concurrent\.(SingleThreadEventExecutor#runAllTasks|AbstractEventExecutor#(safeExecute|runTask)))/],

    // after the netty entries above, which are more specific
    ['nonblocking', /(^|\.)netty\.channel\.|^jdk\.internal\.net\.http\.|^sun\.nio\.ch\.(EventFD|SelectorImpl|\w+SelectorImpl)#|^sun\.nio\.ch\.IOUtil#(write1|drain1?)$/],

    ['task', /^java\.util\.concurrent\.(ThreadPoolExecutor(\$Worker)?#|FutureTask#run|ForkJoinPool#(runWorker|scan|topLevelExec)|ForkJoinTask#doExec|CompletableFuture\$Async\w+#)/],
    ['task', /^org\.bukkit\.craftbukkit\.(v\w+\.)?scheduler\.CraftAsyncTask#run$/],

    ['loop', new RegExp(`^${SERVER}#(runServer|m_130011_|method_29741|run)$`)],
];

/** Code between the wait and whoever asked for it. */
const LIBRARY = new RegExp(
    String.raw`^(java|javax|jdk|sun|com\.sun|kotlin|kotlinx)\.|(^|\.)(netty\.util\.concurrent|google\.common\.util\.concurrent|okio|benmanes\.caffeine)\.|^ca\.spottedleaf\.concurrentutil\.lock\.|^ca\.spottedleaf\..*\$UpdateQueue#|^${TASKS}#|^${CHUNK_TASKS}#`,
);

function nativeBitsOf(key: string): number {
    let bits = 0;
    if (MONITOR_ENTER.test(key)) {
        bits |= NATIVE_MONITOR;
    }
    if (JVM_PAUSE.test(key)) {
        bits |= NATIVE_PAUSE;
    }
    if (ASLEEP.some((pattern) => pattern.test(key))) {
        bits |= NATIVE_ASLEEP;
    }
    if (NATIVE_FILE_CALL.test(key)) {
        bits |= NATIVE_FILE;
    }
    if (NATIVE_SOCKET_CALL.test(key)) {
        bits |= NATIVE_SOCKET;
    }
    if (UNRESOLVED_LIBC.test(key)) {
        bits |= NATIVE_UNRESOLVED;
    }
    return bits;
}

function describeFrame(className: string, methodName: string): FrameTraits {
    const key = `${className}#${methodName}`;
    if (NATIVE_CLASS.test(className)) {
        return { native: true, nativeBits: nativeBitsOf(key), library: true, wait: null, marker: null };
    }
    return {
        native: false,
        nativeBits: 0,
        library: LIBRARY.test(key),
        wait: WAIT_METHODS.find(([, pattern]) => pattern.test(key))?.[0] ?? null,
        marker: MARKERS.find(([, pattern]) => pattern.test(key))?.[0] ?? null,
    };
}

/**
 * Large reports hold 300,000 nodes but only some 20,000 distinct methods, so the
 * patterns run once per method. The limit keeps a long-running process that
 * reads many reports from collecting names forever.
 */
const CACHE_LIMIT = 200_000;
const cache = new Map<string, Map<string, FrameTraits>>();
let cached = 0;

/** The labels of one frame. Cached, so callers may ask for the same method repeatedly. */
export function frameTraits(className: string, methodName: string): FrameTraits {
    let methods = cache.get(className);
    const known = methods?.get(methodName);
    if (known) {
        return known;
    }
    if (cached >= CACHE_LIMIT) {
        cache.clear();
        cached = 0;
        methods = undefined;
    }
    if (!methods) {
        methods = new Map();
        cache.set(className, methods);
    }
    const traits = describeFrame(className, methodName);
    methods.set(methodName, traits);
    cached++;
    return traits;
}
