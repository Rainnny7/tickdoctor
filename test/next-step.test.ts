/**
 * The one next step fits the verdict, and its numbers are those of the printed list.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderProblems } from '../src/core/findings/index.ts';
import { ENTITIES, problemsOf, SHOP, ZOMBIE, type MadeUp, type Stack } from './support/madeup.ts';

const WORK: Stack[] = [[SHOP, 40_000], [ZOMBIE, 20_000]];
const slow: MadeUp = { stacks: WORK, players: 5, tps: 10, ticks: 600, medianMs: 95, p95Ms: 110, maxMs: 120 };

test('a healthy server needs nothing, and the command fits its platform', async () => {
    const { nextStep } = await problemsOf({ stacks: WORK, players: 5 });
    assert.match(nextStep!.text, /^Nothing needs fixing\. If players feel lag/);
    assert.equal(nextStep!.command, '/spark profiler start --timeout 600');
    assert.match((await problemsOf({ stacks: WORK, type: 'CLIENT' })).nextStep!.command!, /^\/sparkc /);
});

test('an overloaded server starts with the first row of the printed list', async () => {
    const many = Array.from({ length: 40 }, (_, i): Stack => [[...ENTITIES, `net.minecraft.world.entity.Kind${i}#tick`], 1500]);
    for (const stacks of [WORK, [...many, [SHOP, 20_000]] as Stack[]]) {
        const result = await problemsOf({ ...slow, stacks });
        const [, number, title] = /number (\d+) in the list, "(.+)" \(/.exec(result.nextStep!.text)!;
        assert.equal(number, '1');
        assert.ok(renderProblems(result).split('\n').some((line) => line.startsWith('  1. ') && line.includes(title!)), title);
    }
});

test('a likely cause outside of the list comes before the list', async () => {
    const { nextStep } = await problemsOf({ ...slow, cpu: { process: 0.3, system: 0.99 } });
    assert.match(nextStep!.text, /^Start with this, before anything in the list: The machine's processor is 99% busy\. Move the other programs/);
});

test('spikes are recorded, and a report that counts no time is told to', async () => {
    const spikes = await problemsOf({ stacks: WORK, players: 5, maxMs: 700 });
    assert.match(spikes.nextStep!.text, /Record only the slow ticks/);
    assert.match(spikes.nextStep!.command!, /--only-ticks-over 100 /);
    const memory = await problemsOf({ ...slow, mode: 'ALLOCATION' });
    assert.match(memory.nextStep!.text, /does not measure what takes time/);
});

test('too few ticks without slow ones do not blame the first row', async () => {
    const { nextStep } = await problemsOf({ stacks: WORK, players: 5, minutes: 10, tps: 15, ticks: 900, medianMs: 10, p95Ms: 15, maxMs: 30 });
    assert.match(nextStep!.text, /^Check whether the processor/);
});

test('on a proxy it names the plugin that makes players wait, not the largest cost', async () => {
    const loop = ['java.lang.Thread#run', 'io.netty.channel.epoll.EpollEventLoop#run'];
    const { nextStep, verdict } = await problemsOf({
        type: 'PROXY', platform: 'Velocity', ticks: 0, players: 40,
        threads: { 'Netty epoll Worker (x6)': [
            [[...loop, 'com.velocitypowered.proxy.event.VelocityEventManager#fire', 'com.shop.PriceTask#onLogin', 'java.net.SocketInputStream#socketRead0'], 7200],
            [[...loop, 'com.velocitypowered.proxy.protocol.netty.MinecraftCompressDecoder#decode'], 12_000],
            [[...loop, 'io.netty.channel.epoll.Native#epollWait'], 340_800],
        ] },
    });
    assert.equal(verdict.level, 'problem');
    assert.match(nextStep!.text, /^Start with number 1 in the list, "Shop makes players wait/);
});
