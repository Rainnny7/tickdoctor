/**
 * Finding the tick threads.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { treesOf } from './support/raw.ts';

test('auto-detects tick threads structurally and by name, excluding idle pools', async () => {
    const { detectTickThreads } = await import('../src/core/classify/threads.ts');
    const threads = [
        // by tick frame, the fork-agnostic signal
        { name: 'Server thread', children: [{ class_name: 'net.minecraft.server.level.ServerLevel', method_name: 'tick' }] },
        // by name: a per-world thread whose tick frame we don't pattern-match
        { name: 'Async World Thread - world_nether', children: [{ class_name: 'scripts.foo.Bar', method_name: 'doThing' }] },
        // Folia region thread, by name
        { name: 'Folia Region Scheduler Thread #3', children: [] },
        // idle infrastructure, must be excluded
        { name: 'Netty Epoll Server IO #2', children: [{ class_name: 'libc.so.6', method_name: 'epoll_wait' }] },
        { name: 'Craft Scheduler Thread - 12', children: [{ class_name: 'scripts.foo.Async', method_name: 'run' }] },
        { name: 'C2 CompilerThread0', children: [] },
    ];

    const d = detectTickThreads(treesOf(threads));
    assert.ok(d.names.has('Server thread'));
    assert.ok(d.names.has('Async World Thread - world_nether'));
    assert.ok(d.names.has('Folia Region Scheduler Thread #3'));
    assert.ok(!d.names.has('Netty Epoll Server IO #2'), 'idle IO thread excluded');
    assert.ok(!d.names.has('Craft Scheduler Thread - 12'), 'async plugin scheduler excluded');
    assert.ok(!d.names.has('C2 CompilerThread0'), 'JIT thread excluded');
    assert.equal(d.byFrame, 1, 'exactly one detected by tick frame');
    assert.equal(d.names.size, 3);
});

const tickThreadsOf = async (name: string, className = 'x.Y', methodName = 'z') => {
    const { detectTickThreads } = await import('../src/core/classify/threads.ts');
    return detectTickThreads(treesOf([{ name, children: [{ class_name: className, method_name: methodName }] }]));
};

test('finds the tick loop under other mappings, whatever the thread is called', async () => {
    const loops: Array<[string, string]> = [
        ['net.minecraft.server.MinecraftServer', 'm_5705_'],
        ['net.minecraft.server.MinecraftServer', 'method_3748'],
        ['net.minecraft.server.MinecraftServer', 'func_71217_p'],
        ['net.minecraft.class_3218', 'method_18765'],
        ['net.minecraft.server.v1_12_R1.MinecraftServer', 'run'],
        ['net.minecraft.client.Minecraft', 'runTick'],
        ['io.papermc.paper.threadedregions.TickRegionScheduler$RegionScheduleHandle', 'runTick'],
    ];
    for (const [className, methodName] of loops) {
        assert.equal((await tickThreadsOf('worker', className, methodName)).byFrame, 1, `${className}#${methodName}`);
    }
});

test('does not take a similar name or a helper method for the tick', async () => {
    assert.equal((await tickThreadsOf('Server thread-memory-mapping')).names.size, 0);
    assert.equal((await tickThreadsOf('Server thread watcher')).names.size, 0);
    assert.equal(
        (await tickThreadsOf('Chunk System Worker #1', 'io.papermc.paper.threadedregions.TickRegions', 'getRegionChunkShift')).names.size,
        0,
        'a helper every thread may call',
    );
    assert.equal(
        (await tickThreadsOf('All (x120)', 'net.minecraft.server.MinecraftServer', 'tickServer')).names.size,
        0,
        'every thread merged into one is not a tick thread',
    );
});

test('a pooled label counts all its threads', async () => {
    const { describeDetection, parseThreadLabel } = await import('../src/core/classify/threads.ts');
    assert.deepEqual(parseThreadLabel('Region Scheduler Thread (x44)'), { name: 'Region Scheduler Thread', count: 44 });
    assert.deepEqual(parseThreadLabel('Server thread'), { name: 'Server thread', count: 1 });
    assert.equal(describeDetection(await tickThreadsOf('Region Scheduler Thread (x44)')), '44 by thread name');
});

test('gives each thread a role', async () => {
    const { threadRole } = await import('../src/core/classify/threads.ts');
    const roles: Array<[string, string]> = [
        ['Server thread', 'tick'],
        ['Netty Epoll Server IO (x4)', 'network'],
        ['Netty epoll Worker (x8)', 'network'],
        ['Worker-Main (x8)', 'chunk'],
        ['Chunk System Worker (x6)', 'chunk'],
        ['Craft Scheduler Thread (x12)', 'plugin'],
        ['helper-scheduler', 'plugin'],
        ['C2 CompilerThread0', 'jvm'],
        ['G1 Conc (x4)', 'jvm'],
        // names as Linux cuts them
        ['java', 'jvm'],
        ['Monitor Deflati', 'jvm'],
        ['Velocity DNS Resolver', 'network'],
        ['Netty Worker IO Thread #0', 'network'],
        ['HttpClient-1-SelectorManager', 'network'],
        ['Shop - Task Executor #3', 'plugin'],
        ['Shop Pool Thread #1', 'plugin'],
        ['spark-worker-pool-1-thread (x3)', 'plugin'],
        ['main', 'helper'],
        ['Server console handler', 'other'],
        ['All (x120)', 'other'],
    ];
    for (const [name, role] of roles) {
        assert.equal(threadRole(treesOf([{ name }])[0]!), role, name);
    }
});
