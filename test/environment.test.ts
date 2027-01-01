/**
 * Runtime statistics and startup flag advice.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * Numbers below are lifted from two real profiles of one server, not invented. The pair is the point: the same
 * server, same flags, same JDK, one stuttering and one healthy. The GC verdict
 * must fire on the first and stay silent on the second.
 */
const AIKAR_30G =
    '-Xms30G -Xmx30G -XX:+UseG1GC -XX:MaxGCPauseMillis=200 -XX:+AlwaysPreTouch ' +
    '-XX:G1NewSizePercent=30 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M ' +
    '-XX:SurvivorRatio=32 -XX:MaxTenuringThreshold=1 -XX:-UseBiasedLocking';

function metadataFrom(o: {
    uptime: number;
    youngTotal: number;
    youngAvg: number;
    youngFreq: number;
    recentYoungAvg: number;
    msptMean: number;
    msptP95: number;
    msptMax: number;
    /** Bytes live in the heap. Defaults to the busy profile's 23.7GB. */
    heapUsed?: number;
}) {
    return {
        sampler_engine: 'ASYNC' as const,
        system_statistics: {
            uptime: o.uptime,
            os: { name: 'Ubuntu 26.04 LTS', arch: 'amd64' },
            cpu: { threads: 32, model_name: 'AMD Ryzen 9 5950X 16-Core Processor', process_usage: { last1m: 0.072 } },
            java: { vendor: 'Eclipse Adoptium', version: '25.0.4', vendor_version: 'Temurin-25.0.4+7', vm_args: AIKAR_30G },
            gc: {
                'G1 Young Generation': { total: o.youngTotal, avg_time: o.youngAvg, avg_frequency: o.youngFreq },
            },
        },
        platform_statistics: {
            player_count: 124,
            memory: { heap: { used: o.heapUsed ?? 23_700_000_000, committed: 32_212_254_720, max: 32_212_254_720 } },
            gc: { 'G1 Young Generation': { total: 18, avg_time: o.recentYoungAvg, avg_frequency: 4_773_272 } },
            mspt: {
                last5m: { mean: o.msptMean, median: o.msptMean, percentile95: o.msptP95, max: o.msptMax, min: 8 },
                game_max_ideal_mspt: 50,
            },
        },
    };
}

test('runtime section names a GC pause the frame list cannot show', async () => {
    const { describeEnvironment, parseVmArgs, parseSize } = await import('../src/core/runtime/environment.ts');

    // flags: value form, boolean +/- form, and heap sizes
    const flags = parseVmArgs(AIKAR_30G);
    assert.equal(flags['Xmx'], '30G');
    assert.equal(flags['G1MaxNewSizePercent'], '40');
    assert.equal(flags['UseG1GC'], 'true');
    assert.equal(flags['UseBiasedLocking'], 'false');
    assert.equal(parseSize('30G'), 30 * 1024 ** 3);
    assert.equal(parseSize('8M'), 8 * 1024 ** 2);
    assert.equal(parseSize('not-a-size'), null);

    // the stuttering profile: 107ms mean pause, p95 tick 16.5ms, worst 194ms
    const bad = describeEnvironment(
        metadataFrom({
            uptime: 85_985_182,
            youngTotal: 3919,
            youngAvg: 72.5,
            youngFreq: 21_868,
            recentYoungAvg: 107.2,
            msptMean: 12.8,
            msptP95: 16.5,
            msptMax: 194.5,
        }),
        { hasNativeSymbols: true, engine: 'ASYNC' },
    );
    assert.ok(bad, 'environment derived');
    const badIds = bad.findings.map((f) => f.id);
    assert.ok(badIds.includes('gc-pause-dominates-mspt'), `expected the GC verdict, got ${badIds.join(', ')}`);
    assert.equal(bad.findings.find((f) => f.id === 'gc-pause-dominates-mspt')?.level, 'high');

    // 3919 * 21868 lands within 20% of uptime, so the interval is trustworthy
    assert.equal(bad.gc[0]?.everyMs, 21_868, 'reconciled interval is reported');
    assert.equal(bad.gc[0]?.avgTimeMs, 72.5, 'lifetime mean comes from system_statistics');
    assert.equal(bad.gc[0]?.recentAvgTimeMs, 107.2, 'window mean comes from platform_statistics');

    // the healthy profile: same flags, 27ms pause, worst tick 71ms on a 50ms budget.
    // Nothing is hurting, so no verdict.
    const good = describeEnvironment(
        metadataFrom({
            uptime: 66_218_307,
            youngTotal: 1344,
            youngAvg: 27.0,
            youngFreq: 49_242,
            recentYoungAvg: 28.2,
            msptMean: 7.2,
            msptP95: 10.7,
            msptMax: 70.7,
        }),
        { hasNativeSymbols: true, engine: 'ASYNC' },
    );
    const goodIds = good!.findings.map((f) => f.id);
    assert.ok(!goodIds.includes('gc-pause-dominates-mspt'), `verdict must stay silent, got ${goodIds.join(', ')}`);
});

test('runtime section refuses an interval that does not reconcile with uptime', async () => {
    const { describeEnvironment } = await import('../src/core/runtime/environment.ts');

    // avg_frequency is milliseconds and both sources derive it as uptime/total,
    // so total*frequency is the check. Reading the unit as microseconds turns a
    // 22-second interval into an 80-minute one, which is how this got caught.
    const env = describeEnvironment(
        metadataFrom({
            uptime: 85_985_182,
            youngTotal: 3919,
            youngAvg: 72.5,
            youngFreq: 21, // 3919 * 21 is nowhere near uptime
            recentYoungAvg: 107.2,
            msptMean: 12.8,
            msptP95: 16.5,
            msptMax: 194.5,
        }),
        { hasNativeSymbols: true, engine: 'ASYNC' },
    );
    assert.equal(env?.gc[0]?.everyMs, null, 'an interval that does not reconcile is withheld, not guessed');
    assert.equal(env?.gc[0]?.avgTimeMs, 72.5, 'the pause mean is still reported');
});

test('runtime section says when the native rules cannot fire at all', async () => {
    const { describeEnvironment } = await import('../src/core/runtime/environment.ts');
    const base = metadataFrom({
        uptime: 85_985_182,
        youngTotal: 3919,
        youngAvg: 72.5,
        youngFreq: 21_868,
        recentYoungAvg: 72.5,
        msptMean: 12.8,
        msptP95: 16.5,
        msptMax: 20,
    });

    const javaEngine = describeEnvironment({ ...base, sampler_engine: 'JAVA' }, { hasNativeSymbols: false, engine: 'JAVA' });
    assert.ok(javaEngine!.findings.some((f) => f.id === 'async-engine-unavailable'));

    const windows = {
        ...base,
        system_statistics: { ...base.system_statistics, os: { name: 'Windows Server 2022', arch: 'amd64' } },
    };
    const win = describeEnvironment(windows, { hasNativeSymbols: false, engine: 'ASYNC' });
    assert.ok(win!.findings.some((f) => f.id === 'async-engine-unavailable'));

    // Linux + async + no resolved symbols is the stripped-JDK case, which is a
    // different message: the engine works, the build has no symbols.
    const stripped = describeEnvironment(base, { hasNativeSymbols: false, engine: 'ASYNC' });
    assert.ok(stripped!.findings.some((f) => f.id === 'native-symbols-unresolved'));
    assert.ok(!stripped!.findings.some((f) => f.id === 'async-engine-unavailable'));

    // and with symbols present, neither fires
    const fine = describeEnvironment(base, { hasNativeSymbols: true, engine: 'ASYNC' });
    assert.ok(!fine!.findings.some((f) => f.id.startsWith('native-') || f.id.startsWith('async-')));
});

test('a profile without statistics degrades to no runtime section', async () => {
    const { describeEnvironment } = await import('../src/core/runtime/environment.ts');
    assert.equal(describeEnvironment({}, { hasNativeSymbols: false, engine: 'ASYNC' }), null);
});

test('flag recommendations rewrite the real command line without touching unrelated args', async () => {
    const { applyEdits, javaMajor } = await import('../src/core/runtime/flags.ts');

    assert.equal(javaMajor('25.0.4'), 25);
    assert.equal(javaMajor('21'), 21);
    assert.equal(javaMajor('1.8.0_452'), 8, 'legacy 1.x version scheme');
    assert.equal(javaMajor('garbage'), null);

    const line = '-Xms8G -Xmx8G --add-opens=java.base/java.net=ALL-UNNAMED -XX:+UseG1GC -XX:MaxGCPauseMillis=200 -XX:G1NewSizePercent=30 -Dfile.encoding=UTF-8';
    const out = applyEdits(line, [
        { kind: 'set', name: 'MaxGCPauseMillis', value: '50' },
        { kind: 'drop', name: 'G1NewSizePercent' },
        { kind: 'set', name: 'Xms', value: '8G' },
    ]);

    // a replaced flag keeps its position so the reader can diff against what they run
    assert.equal(out.indexOf('-XX:MaxGCPauseMillis=50'), 4, 'value replaced in place');
    assert.ok(!out.includes('-XX:MaxGCPauseMillis=200'));
    assert.ok(!out.some((t) => t.startsWith('-XX:G1NewSizePercent')), 'dropped flag is gone');
    // everything with nothing to do with GC survives untouched
    assert.ok(out.includes('--add-opens=java.base/java.net=ALL-UNNAMED'));
    assert.ok(out.includes('-Dfile.encoding=UTF-8'));
    assert.ok(out.includes('-XX:+UseG1GC'));

    // a set for a flag that isn't present is appended rather than dropped silently
    const added = applyEdits('-Xmx4G', [{ kind: 'set', name: 'MaxGCPauseMillis', value: '50' }]);
    assert.ok(added.includes('-XX:MaxGCPauseMillis=50'));
});

/** A day-long server with the given collectors and flags, everything else made up and unremarkable. */
function withCollectors(gc: Record<string, { total: number; avg_time: number; avg_frequency: number }>, vmArgs: string) {
    return {
        system_statistics: { uptime: 100_000, java: { version: '21.0.5', vm_args: vmArgs }, gc },
        platform_statistics: {
            memory: { heap: { used: 2 * 1024 ** 3, committed: 30 * 1024 ** 3, max: 30 * 1024 ** 3 } },
            tps: { last1m: 12, last5m: 15, last15m: 18, game_target_tps: 20 },
            mspt: {
                last1m: { mean: 80, median: 70, percentile95: 120, max: 400 },
                last5m: { mean: 20, median: 10, percentile95: 40, max: 300 },
                game_max_ideal_mspt: 50,
            },
        },
    };
}

const G1_FLAGS = '-Xms30G -Xmx30G -XX:+AlwaysPreTouch -XX:MaxGCPauseMillis=200 -XX:G1MaxNewSizePercent=40 -XX:G1HeapRegionSize=8M';

test('keeps the GC interval when collecting takes more than 20% of uptime', async () => {
    const { describeEnvironment } = await import('../src/core/runtime/environment.ts');
    // 10 collections of 3000ms in 100000ms is 30% of it, leaving (100000-30000)/10 = 7000 between them
    const env = describeEnvironment(
        withCollectors({ 'G1 Old Generation': { total: 10, avg_time: 3000, avg_frequency: 7000 } }, ''),
        { hasNativeSymbols: true, engine: 'ASYNC' },
    )!;
    assert.equal(env.gc[0]?.everyMs, 7000);
});

test('long full collections are a finding, short ones are not', async () => {
    const { describeEnvironment } = await import('../src/core/runtime/environment.ts');
    const ids = (avg: number) =>
        describeEnvironment(
            withCollectors({ 'G1 Old Generation': { total: 12, avg_time: avg, avg_frequency: 100_000 / 12 - avg } }, ''),
            { hasNativeSymbols: true, engine: 'ASYNC' },
        )!.findings;
    const long = ids(2500).find((finding) => finding.id === 'old-gc-long-pauses');
    assert.equal(long?.level, 'high');
    assert.match(long!.title, /2\.5s/);
    assert.equal(ids(300).find((finding) => finding.id === 'old-gc-long-pauses')?.level, 'note');
    assert.match(ids(300).find((finding) => finding.id === 'old-gc-long-pauses')!.title, /300ms/);
    assert.ok(!ids(20).some((finding) => finding.id === 'old-gc-long-pauses'));
});

test('a concurrent cycle is not a pause, and G1 advice stays with G1', async () => {
    const { describeEnvironment, pauseCollector } = await import('../src/core/runtime/environment.ts');
    const { recommendFlags } = await import('../src/core/runtime/flags.ts');
    const zgc = describeEnvironment(
        withCollectors(
            {
                // cycles come first by count, and are long enough to have "explained" the 300ms worst tick
                'ZGC Minor Cycles': { total: 50, avg_time: 500, avg_frequency: 1500 },
                'ZGC Minor Pauses': { total: 40, avg_time: 0.03, avg_frequency: 2500 },
                'ZGC Major Cycles': { total: 5, avg_time: 5000, avg_frequency: 15_000 },
            },
            `-XX:+UseZGC ${G1_FLAGS}`,
        ),
        { hasNativeSymbols: true, engine: 'ASYNC' },
    )!;
    assert.equal(zgc.collector, 'zgc');
    assert.deepEqual(
        zgc.gc.map((stats) => `${stats.name}:${stats.kind}`),
        ['ZGC Minor Cycles:concurrent', 'ZGC Minor Pauses:pause', 'ZGC Major Cycles:concurrent'],
    );
    assert.equal(pauseCollector(zgc.gc)?.name, 'ZGC Minor Pauses');
    assert.deepEqual(zgc.findings, []);
    assert.deepEqual(recommendFlags({ env: zgc }).changes, []);

    // the same command line under G1, with stops longer than a tick, gets the G1 advice
    const g1 = describeEnvironment(
        withCollectors({ 'G1 Young Generation': { total: 10, avg_time: 80, avg_frequency: 9920 } }, G1_FLAGS),
        { hasNativeSymbols: true, engine: 'ASYNC' },
    )!;
    assert.equal(g1.collector, 'g1');
    assert.ok(recommendFlags({ env: g1 }).changes.some((c) => c.id === 'pause-target-above-tick-budget'));

    const shenandoah = describeEnvironment(
        withCollectors({ 'Shenandoah Cycles': { total: 2, avg_time: 900, avg_frequency: 49_100 } }, ''),
        { hasNativeSymbols: true, engine: 'ASYNC' },
    )!;
    assert.equal(shenandoah.gc[0]?.kind, 'concurrent');
    assert.equal(pauseCollector(shenandoah.gc), null);
});

test('exposes TPS and tick times over both periods', async () => {
    const { describeEnvironment } = await import('../src/core/runtime/environment.ts');
    const env = describeEnvironment(withCollectors({}, ''), { hasNativeSymbols: true, engine: 'ASYNC' })!;
    assert.deepEqual(env.tps, { last1m: 12, last5m: 15, last15m: 18, target: 20 });
    assert.deepEqual(env.mspt, { mean: 20, median: 10, p95: 40, max: 300, ideal: 50 });
    assert.deepEqual(env.msptLast1m, { mean: 80, median: 70, p95: 120, max: 400 });
    assert.equal(env.collector, null);
});

test('traffic is summed over real interfaces, without loopback and virtual doubles', async () => {
    const { describeEnvironment } = await import('../src/core/runtime/environment.ts');
    const average = (mean: number) => ({ mean, median: mean, min: mean, max: mean, percentile95: mean });
    const traffic = (bytes: number) => ({
        rx_bytes_per_second: average(bytes), tx_bytes_per_second: average(bytes * 2), rx_packets_per_second: average(bytes / 100), tx_packets_per_second: average(bytes / 50),
    });
    const networkOf = (names: string[]) => describeEnvironment({
        system_statistics: { net: Object.fromEntries(names.map((name) => [name, traffic(1000)])) },
    }, { hasNativeSymbols: true, engine: 'ASYNC' })!.network;
    assert.deepEqual(networkOf(['lo', 'eth0', 'enp3s0', 'docker0', 'br-1a2b', 'veth12ab', 'tun0', 'wg0', 'bond0', 'eth0.100']),
        { receivedBytesPerSecond: 2000, sentBytesPerSecond: 4000, receivedPacketsPerSecond: 20, sentPacketsPerSecond: 40 });
    assert.equal(networkOf(['lo', 'docker0']), null);
    assert.equal(networkOf([]), null);
});

test('the traffic of a report survives its cleaning', async () => {
    const { judgeReport } = await import('../src/report/judge.ts');
    const { unpack } = await import('../src/report/unpack.ts');
    const { exampleFile } = await import('./support/example.ts');
    const { result } = await judgeReport(await unpack(new Uint8Array(await exampleFile())), null);
    assert.ok(result.runtime!.network!.sentBytesPerSecond > 0);
});
