/**
 * Startup flag advice: every rule once with evidence, and once where it must
 * stay silent. Versions are from OpenJDK's own tables, see the links in the code.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { describeEnvironment } from '../src/core/runtime/environment.ts';
import { ergonomicRegionSize, recommendFlags, type FlagAdvice } from '../src/core/runtime/flags.ts';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const HOUR = 3_600_000;

interface Setup {
    java?: string;
    vendor?: string;
    /** Mean stop of the collector, or null for no collector statistics. */
    pauseMs?: number | null;
    collector?: string;
    everyMs?: number;
    /** Used and total memory of the machine, and what was moved to disk, in GB. */
    machine?: [used: number, total: number, swapped: number];
}

/** Advice for a server that has run for an hour. */
function adviceFor(args: string, setup: Setup = {}): FlagAdvice {
    const { java = '21.0.5', vendor = 'Eclipse Adoptium', pauseMs = 20, collector = 'G1 Young Generation', everyMs = 10_000, machine } = setup;
    return recommendFlags({
        env: describeEnvironment({
            system_statistics: {
                uptime: HOUR,
                java: { vendor, version: java, vm_args: args },
                ...(machine ? { memory: { physical: { used: machine[0] * GIB, total: machine[1] * GIB }, swap: { used: machine[2] * GIB, total: 8 * GIB } } } : {}),
                gc: pauseMs === null ? {} : { [collector]: { total: Math.round(HOUR / (everyMs + pauseMs)), avg_time: pauseMs, avg_frequency: everyMs } },
            },
            platform_statistics: {
                memory: { heap: { used: 2 * GIB, committed: 4 * GIB, max: 8 * GIB } },
                mspt: { last5m: { mean: 20, median: 18, percentile95: 30, max: 200 }, game_max_ideal_mspt: 50 },
            },
        }, { hasNativeSymbols: true, engine: 'ASYNC' })!,
    });
}

const ids = (advice: FlagAdvice): string[] => advice.changes.map(({ id }) => id);
const kept = (advice: FlagAdvice): string[] => advice.kept.map(({ flag }) => flag);

test('a flag is called dead only from the release that dropped it', () => {
    const dead: Array<[flag: string, lastAlive: string, firstDead: string]> = [
        ['UseConcMarkSweepGC', '11.0.2', '17.0.9'],
        ['UseParallelOldGC', '11.0.2', '17.0.9'],
        ['UseBiasedLocking', '17.0.9', '21.0.5'],
        ['G1UsePreventiveGC', '17.0.9', '21.0.5'],
        ['ZGenerational', '21.0.5', '25.0.1'],
    ];
    for (const [flag, lastAlive, firstDead] of dead) {
        assert.ok(!ids(adviceFor(`-Xmx8G -XX:+${flag}`, { java: lastAlive })).includes(`dead-flag-${flag}`), `${flag} on ${lastAlive}`);
        const advice = adviceFor(`-Xmx8G -XX:-${flag}`, { java: firstDead });
        assert.ok(ids(advice).includes(`dead-flag-${flag}`), `${flag} on ${firstDead}`);
        assert.deepEqual(advice.recommended, ['-Xmx8G']);
    }
    assert.match(adviceFor('-XX:+ZGenerational', { java: '25.0.1' }).changes[0]!.why, /accepted with a warning/);
    assert.match(adviceFor('-XX:+ZGenerational', { java: '26' }).changes[0]!.why, /only starts because it is told to ignore/);
    // Java 8 still has all of them, and flags that work today are not on the list
    assert.deepEqual(ids(adviceFor('-Xmx8G -XX:+UseConcMarkSweepGC -XX:+UseParallelOldGC -XX:+UseBiasedLocking', { java: '1.8.0_452' })), []);
    assert.deepEqual(ids(adviceFor('-XX:G1RSetUpdatingPauseTimePercent=5 -XX:+ParallelRefProcEnabled', { java: '25.0.1' })), []);
});

test('a value given to a dead flag is never repeated', () => {
    const advice = adviceFor('-XX:UseBiasedLocking=hunter2', { java: '25.0.1' });
    assert.equal(advice.changes[0]!.edit, 'drop -XX:UseBiasedLocking');
    assert.doesNotMatch(JSON.stringify(advice.changes), /hunter2/);
});

test('shorter stops are asked for only when they are longer than a tick', () => {
    const args = '-Xms8G -Xmx8G -XX:+UseG1GC -XX:+UnlockExperimentalVMOptions -XX:MaxGCPauseMillis=200 -XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40';
    const long = adviceFor(args, { pauseMs: 90 });
    assert.deepEqual(ids(long), ['pause-target-above-tick-budget', 'young-gen-pinned']);
    assert.match(long.changes[0]!.why, /90ms on average.*50ms/);
    // 30% of 8 GB
    assert.match(long.changes[1]!.why, /2\.4GB or more/);
    // G1's own upper limit is 60%, so dropping the 40 would allow longer stops
    assert.equal(long.recommended.join(' '), '-Xms8G -Xmx8G -XX:+UseG1GC -XX:+UnlockExperimentalVMOptions -XX:MaxGCPauseMillis=50 -XX:G1MaxNewSizePercent=40');
    assert.deepEqual(kept(long), ['-XX:+UnlockExperimentalVMOptions']);

    assert.deepEqual(ids(adviceFor(args, { pauseMs: 30 })), [], 'the same flags with short stops');
    assert.match(adviceFor('-Xmx8G', { pauseMs: 90 }).changes[0]!.edit, /200 \(the default\) {2}-> {2}-XX:MaxGCPauseMillis=50/);
    // 90 of every 990 ms is 9%: more stops would make that worse
    assert.deepEqual(ids(adviceFor('-Xmx8G -XX:MaxGCPauseMillis=200', { pauseMs: 90, everyMs: 900 })), []);
});

test('G1 advice stays with G1', () => {
    const args = '-Xms30G -Xmx30G -XX:MaxGCPauseMillis=200 -XX:G1NewSizePercent=30 -XX:G1HeapRegionSize=8M -XX:+ParallelRefProcEnabled -Xmn10G';
    for (const collector of ['PS Scavenge', 'ParNew', 'Copy', 'ZGC Minor Pauses', 'Shenandoah Pauses']) {
        const advice = adviceFor(args, { collector, pauseMs: 90 });
        assert.deepEqual([ids(advice), kept(advice)], [[], []], collector);
    }
    assert.deepEqual(ids(adviceFor(args, { pauseMs: 90 })), ['pause-target-above-tick-budget', 'young-gen-pinned', 'region-size-below-default']);
});

test('other virtual machines get no advice made for HotSpot', () => {
    const advice = adviceFor('-Xmx8G -XX:+UseBiasedLocking -XX:+AlwaysPreTouch', { java: '21.0.5', vendor: 'IBM Corporation', collector: 'scavenge', pauseMs: 90 });
    assert.deepEqual([advice.changes, advice.kept], [[], []]);
});

test('the region size G1 picks depends on the Java version', () => {
    // up to 14: the middle of 1 and 30 GB is 15.5 GB, / 2048 = 7.75 MB, rounded down
    assert.equal(ergonomicRegionSize(30 * GIB, GIB, 11), 4 * MIB);
    assert.equal(ergonomicRegionSize(30 * GIB, 30 * GIB, 11), 8 * MIB);
    // from 15: 30 GB / 2048 = 15 MB, rounded up
    assert.equal(ergonomicRegionSize(30 * GIB, GIB, 17), 16 * MIB);
    assert.equal(ergonomicRegionSize(GIB, null, 21), MIB);
    assert.equal(ergonomicRegionSize(128 * GIB, null, 25), 32 * MIB);
    assert.equal(ergonomicRegionSize(30 * GIB, null, 11), null);
    assert.equal(ergonomicRegionSize(30 * GIB, 30 * GIB, null), null);

    const args = '-Xms30G -Xmx30G -XX:G1HeapRegionSize=8M -XX:MaxGCPauseMillis=50';
    const newer = adviceFor(args, { java: '21.0.5', pauseMs: 90 });
    assert.match(newer.changes[0]!.why, /3,840 regions of 8M.*would use 16M/);
    assert.equal(newer.changes[0]!.applied, false);
    assert.deepEqual(ids(adviceFor(args, { java: '11.0.2', pauseMs: 90 })), [], 'Java 11 would pick 8M too');
});

test('taking the heap at startup is an idea only where it can explain a stop and fits', () => {
    const args = '-Xms8G -Xmx8G -XX:MaxGCPauseMillis=50';
    const offered = (pauseMs: number, machine?: Setup['machine'], line = args): boolean => ids(adviceFor(line, { pauseMs, ...(machine ? { machine } : {}) })).includes('no-pretouch');
    assert.equal(offered(90, [10, 32, 0]), true);
    assert.equal(offered(20, [10, 32, 0]), false, 'no long stops');
    assert.equal(offered(90, [28, 32, 0]), false, '4 GB free, and 6 GB of the heap are untouched');
    assert.equal(offered(90, [10, 32, 1]), false, 'already on the disk');
    assert.equal(offered(90), false, 'memory unknown');
    assert.equal(offered(90, [10, 32, 0], args.replace('-Xms8G', '-Xms2G')), false);
});

test('a heap larger than the machine is named, and different heap sizes are no fault', () => {
    const advice = adviceFor('-Xms1G -Xmx4G', { machine: [3, 4, 1] });
    assert.deepEqual(ids(advice), ['heap-larger-than-machine']);
    assert.equal(advice.recommended.join(' '), '-Xms1G -Xmx4G', 'no size is made up');
    assert.deepEqual(ids(adviceFor('-Xms1G -Xmx4G', { machine: [6, 8, 0] })), []);
});

test('generational ZGC is offered only where it is a choice', () => {
    const offered = (java: string, args: string, collector = 'ZGC Cycles'): boolean => ids(adviceFor(args, { java, collector })).includes('zgc-without-generations');
    assert.equal(offered('21.0.5', '-XX:+UseZGC'), true);
    assert.equal(offered('17.0.9', '-XX:+UseZGC'), false, 'Java 17 does not have it');
    assert.equal(offered('25.0.1', '-XX:+UseZGC'), false, 'the only kind there is');
    assert.equal(offered('21.0.5', '-XX:+UseZGC -XX:+ZGenerational', 'ZGC Minor Cycles'), false);
    assert.equal(offered('21.0.5', '-XX:+UseZGC -XX:-ZGenerational'), false, 'chosen on purpose');
});

test('a kept flag is praised only where it does something', () => {
    const args = '-XX:+DisableExplicitGC -XX:+ParallelRefProcEnabled -XX:+UnlockExperimentalVMOptions';
    assert.deepEqual(kept(adviceFor(args)), ['-XX:+DisableExplicitGC', '-XX:+ParallelRefProcEnabled']);
    assert.deepEqual(kept(adviceFor(args, { java: '1.8.0_452' })), ['-XX:+DisableExplicitGC']);
    assert.deepEqual(kept(adviceFor(args, { collector: 'ZGC Minor Cycles' })), []);
    assert.deepEqual(kept(adviceFor('-XX:-DisableExplicitGC -XX:-AlwaysPreTouch')), []);
});

test('without startup arguments nothing is advised', () => {
    const blind = recommendFlags({ env: describeEnvironment({ system_statistics: { uptime: 1000 } }, { hasNativeSymbols: true, engine: 'ASYNC' })! });
    assert.deepEqual([blind.blind, blind.changes, blind.recommended], [true, [], []]);
});
