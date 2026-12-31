/**
 * The detailed report: how time is split, how waits read, and what the JSON
 * leaves out.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import protobuf from 'protobufjs';

import { analyse } from '../src/core/details/analyze.ts';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { renderHeap, renderSampler } from '../src/cli/report.ts';
import { analyseHeap } from '../src/core/details/heap.ts';
import { buildModel } from '../src/core/tree/tree.ts';
import type { Config, SamplerData } from '../src/core/format/types.ts';
import { sourceLookup } from '../src/source/source.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NO_SOURCE: Config = { codebases: [] };

interface Frame {
    class_name: string;
    method_name: string;
    times: number[];
}

/** A raw thread from stacks written outermost frame first, each with its time. */
function thread(name: string, stacks: Array<[number, string[]]>) {
    const children: Array<Frame & { children_refs: number[] }> = [];
    const roots: number[] = [];
    for (const [time, frames] of stacks) {
        let siblings = roots;
        for (const frame of frames) {
            const [className, methodName] = frame.split('#') as [string, string];
            let ref = siblings.find((i) => children[i]!.class_name === className && children[i]!.method_name === methodName);
            if (ref === undefined) {
                ref = children.push({ class_name: className, method_name: methodName, times: [0], children_refs: [] }) - 1;
                siblings.push(ref);
            }
            children[ref]!.times[0]! += time;
            siblings = children[ref]!.children_refs;
        }
    }
    return { name, times: [stacks.reduce((total, [time]) => total + time, 0)], children_refs: roots, children };
}

const TICK = ['net.minecraft.server.MinecraftServer#tickServer', 'net.minecraft.server.level.ServerLevel#tick'];

/** A tick thread that runs one method for 60 and waits on a lock inside it for 40. */
async function rendered(metadata: Record<string, unknown> = {}, statistics: Record<string, number> = {}) {
    const model = buildModel({
        metadata,
        time_windows: [1],
        time_window_statistics: { 1: statistics },
        threads: [
            thread('Server thread', [
                [60, [...TICK, 'com.example.Board#update']],
                [40, [...TICK, 'com.example.Board#update', 'libjvm.so#ObjectMonitor::enter', 'libc.so.6#__futex_abstimed_wait_common']],
            ]),
        ],
    } as unknown as SamplerData);
    const analysis = await analyse(model, NO_SOURCE, sourceLookup(NO_SOURCE, new Map()));
    return { analysis, text: renderSampler(analysis, buildClassifier(NO_SOURCE)) };
}

test('a stuck method is a row of its own that reads as waiting, not work', async () => {
    const { analysis, text } = await rendered();

    assert.deepEqual(
        analysis.hot.map((h) => [h.title, h.state, h.wait, h.share]),
        [
            ['com.example.Board.update', 'running', null, 0.6],
            ['com.example.Board.update', 'blocked', 'lock', 0.4],
        ],
    );
    assert.match(text, /com\.example\.Board\.update {2}40\.0% of active · waiting for a lock/);
    assert.match(text, /com\.example\.Board\.update {2}60\.0% of active\n/);
    assert.match(text, /running\s+60\.0% · of active/);
    assert.match(text, /blocked\s+40\.0% · of active: a cost/);
    assert.match(text, /unclear\s+0% · of active/);
    assert.match(text, /idle\s+0% · of sampled/);
    assert.match(text, /name\s+role\s+threads\s+share\s+busy\s+blocked\n {2}Server thread\s+tick\s+1\s+100\.0%\s+100\.0%\s+40\.0%/);
});

test('the detail gives evidence and no advice, and nothing about config or growth', async () => {
    const { analysis, text } = await rendered();
    assert.ok(analysis.hot.every((h) => !('findings' in h)));
    assert.doesNotMatch(text, / why | fix |anti-pattern|code you own|attributable to your code|Regressions|--background/);
    assert.match(text, /one minute of data .*\/spark profiler start --timeout 600/);
});

test('the header says what a lock or slow-tick profile measured', async () => {
    assert.match((await rendered({ sampler_mode: 'LOCK' })).text, /time spent waiting for locks/);
    const slow = await rendered({ data_aggregator: { type: 'TICKED', tick_length_threshold: 150_000, number_of_included_ticks: 7 } });
    assert.match(slow.text, /only ticks over 150ms were sampled \(7 ticks\)/);
    assert.doesNotMatch((await rendered()).text, /were sampled|waiting for locks/);
});

test('a proxy shows no tick rate, and a concurrent collector shows cycles', async () => {
    const { text } = await rendered(
        {
            platform_statistics: { tps: { last1m: 0 }, mspt: { last1m: { max: 0 } }, player_count: 3 },
            system_statistics: {
                uptime: 100_000,
                gc: { 'ZGC Major Cycles': { total: 2, avg_time: 500 }, 'ZGC Major Pauses': { total: 2, avg_time: 1 } },
            },
        },
        { tps: 0, players: 3 },
    );
    assert.doesNotMatch(text, /\btps\b|mspt max/);
    assert.match(text, /ZGC Major Cycles\s+cycle 500ms/);
    assert.match(text, /ZGC Major Pauses\s+avg 1ms/);
    assert.match(text, /a cycle runs beside the server and is not a pause/);
});

test('your own method is listed however many platform frames outrank it', async () => {
    const platform = Array.from({ length: 250 }, (_, i): [number, string[]] => [10, [...TICK, `net.minecraft.world.Part${i}#run`]]);
    const model = buildModel({
        metadata: {},
        time_windows: [1],
        threads: [thread('Server thread', [...platform, [1, [...TICK, 'com.example.Small#work']]])],
    } as unknown as SamplerData);
    const config: Config = { codebases: [{ name: 'mine', path: '.', sourceRoots: [], packages: ['com.example.'], extensions: ['.java'] }] };

    const analysis = await analyse(model, config, sourceLookup(config, new Map()), { micro: true, onlyOurs: true });
    assert.deepEqual(analysis.ours.map((h) => h.title), ['com.example.Small.work']);
    assert.deepEqual(analysis.hot.map((h) => h.title), ['com.example.Small.work']);
});

test('the kernel vdso and a removed library are native frames', () => {
    const classifier = buildClassifier(NO_SOURCE);
    for (const library of ['[vdso]', 'libnetty_epoll.so (deleted)', 'libfoo.so.1.2 (deleted)']) {
        assert.equal(classifier.ownerOf(library, 'clock_gettime'), 'native', library);
    }
});

test('heap sizes are called shallow', () => {
    const config: Config = { codebases: [{ name: 'mine', path: '.', sourceRoots: [], packages: ['com.example.'], extensions: ['.java'] }] };
    const classifier = buildClassifier(config);
    const report = analyseHeap({ entries: [{ type: 'com.example.Thing', size: 10, instances: 1 }] }, classifier);
    assert.match(renderHeap(report, classifier), /Your types by shallow size/);
    assert.doesNotMatch(renderHeap(report, classifier), /retained/);
});

test('JSON output names nobody and repeats no startup arguments or server configs', async (t) => {
    const root = new protobuf.Root();
    root.resolvePath = (_origin, target) => join(ROOT, 'proto', target.replace(/^.*proto[\\/]/, ''));
    await root.load('spark/spark_sampler.proto', { keepCase: true });
    const SamplerData = root.lookupType('spark.SamplerData');

    // every value that must stay out contains "planted"
    const data = {
        metadata: {
            creator: { type: 'PLAYER', name: 'planted-player', unique_id: 'planted-uuid' },
            comment: 'planted-comment',
            server_configurations: { 'server.properties': '{"server-ip":"planted-ip"}' },
            extra_platform_metadata: { address: 'planted-address' },
            platform_metadata: { type: 'SERVER', name: 'Paper', version: '1.21' },
            system_statistics: {
                java: { version: '21', vm_args: '-Xmx4G -XX:HeapDumpPath=/home/planted-home -Dtoken=planted-token' },
                uptime: 100_000,
            },
            sampler_mode: 'EXECUTION',
            sampler_engine: 'ASYNC',
        },
        time_windows: [1],
        threads: [thread('Server thread', [[10, TICK]])],
    };
    const directory = await mkdtemp(join(tmpdir(), 'planted-folder-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, 'report.sparkprofile');

    for (const [mode, args] of [['EXECUTION', []], ['ALLOCATION', []], ['EXECUTION', ['--flags']]] as const) {
        data.metadata.sampler_mode = mode;
        await writeFile(file, SamplerData.encode(SamplerData.fromObject(data)).finish());
        const run = spawnSync(process.execPath, [join(ROOT, 'src', 'cli', 'cli.ts'), file, '--json', ...args], { encoding: 'utf8' });
        assert.equal(run.status, 0, run.stderr);
        assert.doesNotMatch(run.stdout, /planted/, `${mode} ${args.join(' ')}`);

        const output = JSON.parse(run.stdout);
        assert.equal(output.code, 'report.sparkprofile');
        if (!args.length) {
            assert.equal(output.metadata.platform.name, 'Paper');
        }
        if (mode === 'EXECUTION' && !args.length) {
            assert.deepEqual(Object.keys(output.time), ['total', 'idle', 'blocked', 'unclear', 'running', 'active', 'gc', 'jit']);
        }
    }
});
