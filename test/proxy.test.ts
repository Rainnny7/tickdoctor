/**
 * What is said about a proxy, on made-up recordings with one thing wrong in each.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderProblems, type FindingsResult, type ProblemGroup } from '../src/core/findings/index.ts';
import { problemsOf, type MadeUp, type Stack } from './support/madeup.ts';

const LOOP = ['java.lang.Thread#run', 'io.netty.channel.epoll.EpollIoHandler#run'];
const POOL = ['java.lang.Thread#run', 'java.util.concurrent.ThreadPoolExecutor#runWorker'];
const ASLEEP: string[] = [...LOOP, 'io.netty.channel.epoll.Native#epollWait'];
const NO_TASK = ['java.lang.Thread#run', 'java.util.concurrent.ThreadPoolExecutor#runWorker', 'java.util.concurrent.ThreadPoolExecutor#getTask', 'java.util.concurrent.LinkedBlockingQueue#take', 'java.util.concurrent.locks.LockSupport#park', 'jdk.internal.misc.Unsafe#park'];
const EVENT = 'com.velocitypowered.proxy.event.VelocityEventManager#fire';
/** Shop is a plugin, see madeup.ts. */
const HANDLER = 'com.shop.PriceTask#onLogin';
const ANSWER = ['java.net.Socket$SocketInputStream#read', 'sun.nio.ch.NioSocketImpl#implRead', 'sun.nio.ch.NioSocketImpl#park', 'sun.nio.ch.Net#poll'];
const VELOCITY = 'com.velocitypowered.proxy.';
const COMPRESSION = [...LOOP, `${VELOCITY}protocol.netty.MinecraftCompressorAndLengthEncoder#encode`, 'com.velocitypowered.natives.compression.LibdeflateVelocityCompressor#deflate'];

/** Six network threads that spark shows as one, for a minute, with `stacks` in place of sleep. */
const pooled = (stacks: Stack[]): Record<string, Stack[]> => {
    const used = stacks.reduce((all, [, cost]) => all + (cost as number), 0);
    return { 'Netty epoll Worker (x6)': [...stacks, [ASLEEP, 360_000 - used]] };
};

const proxy = (threads: Record<string, Stack[]>, more: MadeUp = {}): Promise<FindingsResult> =>
    problemsOf({ type: 'PROXY', platform: 'Velocity', ticks: 0, players: 40, threads, ...more });
const oneLine = (result: FindingsResult): string => renderProblems(result).replace(/\s+/g, ' ');
const titles = (group: ProblemGroup | null): string[] => group!.problems.map(({ title }) => title);

test('a plugin that waits on a network thread comes first, whatever costs more', async () => {
    const result = await proxy(pooled([[[...LOOP, EVENT, HANDLER, ...ANSWER], 7200], [COMPRESSION, 12_000]]));
    const { verdict, main } = result;
    assert.equal(verdict.level, 'problem');
    assert.deepEqual({ ...verdict.proxy, awakePercent: Math.round(verdict.proxy!.awakePercent! * 10) / 10 }, {
        // 7.2 s of 6 threads for 60 s each, and 12 s of work
        cause: 'blocked-network-thread', networkThreads: 6, combined: true, awakePercent: 3.3, blockedPercent: 2, plugin: 'Shop', method: 'PriceTask#onLogin',
    });
    assert.equal(titles(main)[0], 'Shop makes players wait for an answer over the network');
    assert.ok(main!.problems[1]!.cost.percent > main!.problems[0]!.cost.percent);
    // who chose the thread is not in the report, and the text must not pretend that it is
    const text = oneLine(result);
    assert.match(text, /may not have chosen the thread: an earlier handler of the same event/);
    assert.match(text, /move the wait to another thread/);
    assert.match(main!.problems[0]!.brief, /async = false/);
    assert.doesNotMatch(text, /\btick/i);
});

test('sleeping threads are neither a problem nor work', async () => {
    const result = await proxy({
        ...pooled([]),
        'java': [[['libjli.so#JavaMain', 'libc.so.6#pthread_join'], 60_000]],
        'Shop - Task Executor #1': [[NO_TASK, 60_000]],
        // a timer of a plugin that sleeps between two rounds
        'shop-timer': [[['java.lang.Thread#run', 'com.shop.PriceTask#loop', 'java.lang.Thread#sleep'], 60_000]],
    });
    assert.equal(result.verdict.level, 'healthy');
    assert.equal(result.main, null);
    assert.match(result.answerable.message!, /next to nothing to do/);
});

test('a slow handler on threads of its own holds up one login and not those who play', async () => {
    const result = await proxy({
        ...pooled([]),
        'Shop - Task Executor #1': [[[...POOL, EVENT, HANDLER, ...ANSWER], 30_000], [NO_TASK, 30_000]],
    });
    assert.equal(result.verdict.proxy!.cause, 'slow-handler');
    assert.equal(result.verdict.proxy!.blockedPercent, 0);
    assert.match(result.verdict.reasons.join(' '), /not the players who are already online/);
    assert.equal(titles(result.main)[0], 'Shop handles an event and waits for an answer over the network');
});

test('an average of several network threads is not taken for each of them', async () => {
    const encode = [...LOOP, `${VELOCITY}protocol.netty.MinecraftCipherEncoder#encode`];
    const hidden = await proxy(pooled([[encode, 72_000]]));
    assert.equal(hidden.verdict.level, 'unknown');
    assert.match(hidden.verdict.reasons.join(' '), /one full thread among 6 would add only 17%/);
    assert.match(hidden.verdict.capture!.command, /--not-combined/);

    // the same work, with each thread on its own
    const loops = Object.fromEntries([1, 2, 3, 4, 5, 6].map((number) => [`Netty epoll Worker #${number}`, [[encode, number === 1 ? 57_000 : 3000], [ASLEEP, number === 1 ? 3000 : 57_000]] as Stack[]]));
    const shown = await proxy(loops);
    assert.equal(shown.verdict.level, 'overloaded');
    assert.equal(shown.verdict.proxy!.cause, 'full-network-thread');
    assert.match(shown.verdict.reasons.join(' '), /the busiest one 95%/);
});

test('heavy work of a plugin on network threads is a problem of its own', async () => {
    const { verdict } = await proxy(pooled([[[...LOOP, EVENT, 'com.shop.PriceTask#count'], 45_000], [COMPRESSION, 5000]]));
    assert.deepEqual([verdict.level, verdict.proxy!.cause, verdict.proxy!.plugin, verdict.proxy!.method], ['problem', 'plugin-on-network', 'Shop', 'PriceTask#count']);
    assert.match(verdict.reasons.join(' '), /90% of all their work/);
});

test('without a fault the largest costs are information, by name and with settings', async () => {
    const packet = (name: string): string[] => [...LOOP, `${VELOCITY}connection.MinecraftConnection#channelRead`, `${VELOCITY}${name}`];
    const result = await proxy(pooled([
        [COMPRESSION, 6000],
        [[...LOOP, 'io.netty.channel.epoll.AbstractEpollStreamChannel#doWriteSingle'], 5000],
        [packet('protocol.packet.AvailableCommandsPacket#decode'), 4000],
        [packet('connection.client.InitialLoginSessionHandler#handle'), 3000],
        [packet('connection.client.StatusSessionHandler#handle'), 2000],
    ]));
    assert.equal(result.verdict.level, 'healthy');
    assert.deepEqual(titles(result.main), ['Compressing and unpacking packets', 'Sending and receiving packets', 'The command list sent to players', 'Players joining and switching servers', 'Answering pings of the server list']);
    const text = oneLine(result);
    assert.match(text, /no problem found/);
    // the file is not in the report, so its value stays open
    assert.match(text, /If you still use the default of -1 \(which means 6\) for compression-level/);
    assert.match(text, /set compression-level back to -1/);
    assert.match(text, /nearly idle, with less than 10%/);
    assert.equal(text.match(/less certain than for game servers/g)!.length, 1);
    assert.doesNotMatch(text, /online-mode|forwarding-mode|\btick/i);
});

test("spark's own work is a note and no finding", async () => {
    const result = await proxy({
        ...pooled([[COMPRESSION, 6000]]),
        'spark-java-sampler-1-thread (x6)': [[[...POOL, 'me.lucko.spark.common.sampler.java.JavaSampler#run'], 90_000]],
    }, { sources: { spark: { name: 'spark', version: '1' } } });
    assert.equal(titles(result.main)[0], 'Compressing and unpacking packets');
    const listed = [result.main, ...result.others].flatMap((group) => group?.problems ?? []);
    assert.ok(listed.every(({ title }) => !/spark/i.test(title)));
});

test('a machine without processor time left is told apart from a busy proxy', async () => {
    const { verdict } = await proxy(pooled([[COMPRESSION, 6000]]), { cpu: { process: 0.05, system: 0.99 } });
    assert.equal(verdict.proxy!.cause, 'machine-busy');
    assert.match(verdict.headline, /not the proxy that uses it/);
});

test('stops of the collector are judged without ticks, and one after the recording does not count', async () => {
    const often = await proxy(pooled([[COMPRESSION, 6000]]), {
        gc: { 'G1 Young Generation': { total: 400, avg_time: 350, avg_frequency: 9000 } },
        recentGc: { 'G1 Young Generation': { total: 6, avg_time: 350, avg_frequency: 9000 } },
    });
    assert.equal(often.verdict.proxy!.cause, 'collector');
    assert.ok(often.machine.some(({ likelyCause }) => likelyCause));
    assert.match(oneLine(often), /delays every player at once/);
    assert.doesNotMatch(oneLine(often), /\btick/i);

    const last = await proxy(pooled([[COMPRESSION, 6000]]), {
        gc: { 'G1 Young Generation': { total: 40, avg_time: 20, avg_frequency: 90_000 } },
        recentGc: { 'G1 Young Generation': { total: 1, avg_time: 900, avg_frequency: 0 } },
    });
    assert.equal(last.verdict.level, 'healthy');
    assert.deepEqual(last.machine, []);
});

test('BungeeCord calls plugins on the network thread, and Waterfall is at its end of life', async () => {
    const BUNGEE = 'net.md_5.bungee.';
    const threads: Record<string, Stack[]> = {
        'Netty Worker IO Thread #0': [
            [[...LOOP, `${BUNGEE}event.EventBus#post`, HANDLER, ...ANSWER], 6000],
            [[...LOOP, `${BUNGEE}netty.LengthPrependerAndCompressor#encode`], 4000],
            [ASLEEP, 50_000],
        ],
    };
    const bungee = await proxy(threads, { platform: 'BungeeCord' });
    assert.equal(bungee.verdict.proxy!.cause, 'blocked-network-thread');
    const text = oneLine(bungee);
    assert.match(text, /calls all plugins there/);
    assert.match(text, /network_compression_threshold/);
    assert.doesNotMatch(text, /async = false|velocity|end of life/i);
    assert.match(bungee.main!.problems[0]!.brief, /registerIntent/);

    const waterfall = await proxy(threads, { platform: 'Waterfall' });
    assert.match(waterfall.verdict.reasons[0]!, /end of life/);
});
