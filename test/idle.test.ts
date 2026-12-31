/**
 * Telling waiting threads from working ones.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildModel } from '../src/core/tree/tree.ts';
import type { SamplerData } from '../src/core/format/types.ts';

test('active time is reported per thread, with parked threads excluded', async () => {
    const { activeByThread } = await import('../src/core/classify/idle.ts');

    const data = {
        metadata: {},
        time_windows: [1],
        threads: [
            {
                name: 'Server thread',
                times: [100],
                children_refs: [0],
                children: [
                    { class_name: 'net.minecraft.server.MinecraftServer', method_name: 'runServer', times: [100], children_refs: [1, 2] },
                    { class_name: 'net.minecraft.server.level.ServerLevel', method_name: 'tick', times: [30], children_refs: [] },
                    { class_name: 'java.util.concurrent.locks.LockSupport', method_name: 'parkNanos', times: [70], children_refs: [] },
                ],
            },
            {
                name: 'idle-pool',
                times: [500],
                children_refs: [0],
                children: [{ class_name: 'jdk.internal.misc.Unsafe', method_name: 'park', times: [500], children_refs: [] }],
            },
        ],
    } as unknown as SamplerData;

    const rows = activeByThread(buildModel(data));
    assert.deepEqual(
        rows.map((r) => [r.name, r.total, r.active]),
        [
            ['Server thread', 100, 30],
            ['idle-pool', 500, 0],
        ],
        'a thread parked all minute cost nothing, however much of the sample it is',
    );
});

test('a blocking read is idle under the console and a stall under a region file', async () => {
    const { activeByThread } = await import('../src/core/classify/idle.ts');

    const data = {
        metadata: {},
        time_windows: [1],
        threads: [
            {
                name: 'Server console handler',
                times: [280],
                children_refs: [0],
                children: [
                    { class_name: 'org.jline.keymap.BindingReader', method_name: 'readCharacter', times: [280], children_refs: [1] },
                    { class_name: 'org.jline.terminal.impl.AbstractPty$PtyInputStream', method_name: 'read', times: [280], children_refs: [2] },
                    { class_name: 'libc.so.6', method_name: 'read', times: [280], children_refs: [] },
                ],
            },
            {
                name: 'RegionFile I/O Thread',
                times: [40],
                children_refs: [0],
                children: [
                    { class_name: 'net.minecraft.world.level.chunk.storage.RegionFile', method_name: 'getChunkDataInputStream', times: [40], children_refs: [1] },
                    { class_name: 'libc.so.6', method_name: 'read', times: [40], children_refs: [] },
                ],
            },
        ],
    } as unknown as SamplerData;

    const model = buildModel(data);
    assert.deepEqual(
        activeByThread(model).map((r) => [r.name, r.total, r.active]),
        [
            ['RegionFile I/O Thread', 40, 40],
            ['Server console handler', 280, 0],
        ],
        'the console thread waits on a human and costs nothing; the same libc leaf under a region file is a real stall',
    );

    assert.equal(
        model.frames.get('libc.so.6#read')?.selfTotal,
        40,
        'only the real read survives into the frame table, so it cannot rank as the hottest frame on the server',
    );
});

test('stdin without jline and a blocking UDP receive are idle', async () => {
    const { activeByThread } = await import('../src/core/classify/idle.ts');

    const data = {
        metadata: {},
        time_windows: [1],
        threads: [
            {
                name: 'Server console handler',
                times: [300],
                children_refs: [0],
                children: [
                    { class_name: 'net.minecrell.terminalconsole.SimpleTerminalConsole', method_name: 'readCommands', times: [300], children_refs: [1] },
                    { class_name: 'java.io.BufferedReader', method_name: 'readLine', times: [300], children_refs: [2] },
                    { class_name: 'java.lang.System$In', method_name: 'read', times: [300], children_refs: [3] },
                    { class_name: 'java.io.FileInputStream', method_name: 'readBytes', times: [300], children_refs: [4] },
                    { class_name: 'libc.so.6', method_name: 'read', times: [300], children_refs: [] },
                ],
            },
            {
                name: 'VoiceChatServerThread',
                times: [300],
                children_refs: [0],
                children: [
                    { class_name: 'java.net.DatagramSocket', method_name: 'receive', times: [300], children_refs: [1] },
                    { class_name: 'sun.nio.ch.DatagramChannelImpl', method_name: 'blockingReceive', times: [300], children_refs: [2] },
                    { class_name: 'sun.nio.ch.DatagramChannelImpl', method_name: 'receive0', times: [300], children_refs: [3] },
                    { class_name: 'libc.so.6', method_name: 'recvfrom', times: [300], children_refs: [] },
                ],
            },
            {
                name: 'Server thread',
                times: [50],
                children_refs: [0],
                children: [
                    { class_name: 'net.minecraft.server.level.ServerLevel', method_name: 'tick', times: [50], children_refs: [] },
                ],
            },
        ],
    } as unknown as SamplerData;

    assert.deepEqual(
        activeByThread(buildModel(data)).map((r) => [r.name, r.total, r.active]),
        [
            ['Server thread', 50, 50],
            ['Server console handler', 300, 0],
            ['VoiceChatServerThread', 300, 0],
        ],
        'stacks copied from a GolemPaper profile: both threads sat in a syscall all hour waiting for input',
    );
});

test('glibc internal futex waits and the io_uring completion wait are idle', async () => {
    const { activeByThread } = await import('../src/core/classify/idle.ts');

    const data = {
        metadata: {},
        time_windows: [1],
        threads: [
            {
                name: 'ForkJoinPool-4-worker-1',
                times: [300],
                children_refs: [0],
                children: [
                    { class_name: 'jdk.internal.misc.Unsafe', method_name: 'park', times: [300], children_refs: [1] },
                    { class_name: 'libjvm.so', method_name: 'Unsafe_Park', times: [300], children_refs: [2] },
                    { class_name: 'libjvm.so', method_name: 'Parker::park', times: [300], children_refs: [3] },
                    { class_name: 'libc.so.6', method_name: '___pthread_cond_wait', times: [300], children_refs: [4] },
                    { class_name: 'libc.so.6', method_name: '__futex_abstimed_wait_common', times: [300], children_refs: [] },
                ],
            },
            {
                name: 'Netty IO_Uring IO #0',
                times: [300],
                children_refs: [0],
                children: [
                    { class_name: 'io.netty.channel.uring.Native', method_name: 'ioUringEnter', times: [300], children_refs: [1] },
                    { class_name: 'native', method_name: '/tmp/libnetty_transport_native_io_uring42_x86_64.so', times: [300], children_refs: [2] },
                    { class_name: 'libc.so.6', method_name: 'syscall', times: [300], children_refs: [] },
                ],
            },
            {
                name: 'Server thread',
                times: [50],
                children_refs: [0],
                children: [
                    { class_name: 'net.minecraft.server.level.ServerLevel', method_name: 'tick', times: [40], children_refs: [1] },
                    { class_name: 'libc.so.6', method_name: 'syscall', times: [10], children_refs: [] },
                ],
            },
            {
                name: 'Server console handler',
                times: [300],
                children_refs: [0],
                children: [
                    { class_name: 'java.lang.System$In', method_name: 'read', times: [300], children_refs: [1] },
                    { class_name: 'java.io.FileInputStream', method_name: 'readBytes', times: [300], children_refs: [2] },
                    { class_name: 'libc.so.6', method_name: '__GI___read', times: [300], children_refs: [] },
                ],
            },
        ],
    } as unknown as SamplerData;

    assert.deepEqual(
        activeByThread(buildModel(data)).map((r) => [r.name, r.total, r.active]),
        [
            ['Server thread', 50, 50],
            ['ForkJoinPool-4-worker-1', 300, 0],
            ['Netty IO_Uring IO #0', 300, 0],
            ['Server console handler', 300, 0],
        ],
        'stacks copied from a GolemPaper profile on glibc 2.34+; a bare syscall outside io_uring stays work',
    );
});

test('a thread stopped at a safepoint is waiting, not burning a bare libc syscall', async () => {
    const { activeByThread } = await import('../src/core/classify/idle.ts');

    const data = {
        metadata: {},
        time_windows: [1],
        threads: [
            {
                name: 'Netty Epoll IO',
                times: [90],
                children_refs: [0],
                children: [
                    { class_name: 'io.netty.channel.epoll.Native', method_name: 'epollWait0', times: [90], children_refs: [1] },
                    { class_name: 'libjvm.so', method_name: 'JavaThread::check_special_condition_for_native_trans', times: [90], children_refs: [2] },
                    { class_name: 'libjvm.so', method_name: 'SafepointSynchronize::block', times: [90], children_refs: [3] },
                    { class_name: 'libjvm.so', method_name: 'LinuxWaitBarrier::wait', times: [90], children_refs: [4] },
                    { class_name: 'libc.so.6', method_name: 'syscall', times: [90], children_refs: [] },
                ],
            },
            {
                name: 'Server thread',
                times: [20],
                children_refs: [0],
                children: [
                    { class_name: 'net.minecraft.server.level.ServerLevel', method_name: 'tick', times: [20], children_refs: [1] },
                    { class_name: 'libc.so.6', method_name: 'syscall', times: [20], children_refs: [] },
                ],
            },
        ],
    } as unknown as SamplerData;

    const model = buildModel(data);
    assert.deepEqual(
        activeByThread(model).map((r) => [r.name, r.total, r.active]),
        [
            ['Server thread', 20, 20],
            ['Netty Epoll IO', 90, 0],
        ],
        'the GC pause stalls the thread without it doing any work; a syscall outside a safepoint still counts',
    );
    assert.equal(model.frames.get('libc.so.6#syscall')?.selfTotal, 20, 'the safepoint wait cannot rank as a hotspot');
});
