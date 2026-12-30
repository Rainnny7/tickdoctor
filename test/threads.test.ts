/**
 * Finding the tick threads.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';

test('auto-detects tick threads structurally and by name, excluding idle pools', async () => {
    const { detectTickThreads } = await import('../src/threads.ts');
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

    const d = detectTickThreads(threads);
    assert.ok(d.names.has('Server thread'));
    assert.ok(d.names.has('Async World Thread - world_nether'));
    assert.ok(d.names.has('Folia Region Scheduler Thread #3'));
    assert.ok(!d.names.has('Netty Epoll Server IO #2'), 'idle IO thread excluded');
    assert.ok(!d.names.has('Craft Scheduler Thread - 12'), 'async plugin scheduler excluded');
    assert.ok(!d.names.has('C2 CompilerThread0'), 'JIT thread excluded');
    assert.equal(d.byFrame, 1, 'exactly one detected by tick frame');
    assert.equal(d.names.size, 3);
});
