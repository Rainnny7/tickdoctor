/**
 * Health reports: judged by the server's own figures, never by code nobody recorded,
 * and in the same words in the text, the JSON and the result's schema.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { renderHealth } from '../src/cli/health.ts';
import { decode } from '../src/core/format/decode.ts';
import type { SystemStatistics } from '../src/core/format/types.ts';
import { judgeHealth, type HealthReport } from '../src/core/health/index.ts';
import { healthResult, safeReport, type ReportResult } from '../src/core/result/index.ts';
import { readOverlapGroups } from '../src/plugins/overlaps.ts';
import { readSettings } from '../src/rules/index.ts';
import { madeUpHealth, madeUpReport, madeUpWorld, SHOP, type MadeUp } from './support/madeup.ts';
import { encode } from './support/raw.ts';

const CLI = fileURLToPath(new URL('../src/cli/cli.ts', import.meta.url));
const validate = new Ajv2020({ allowUnionTypes: true }).compile(JSON.parse(await readFile(new URL('../docs/result.schema.json', import.meta.url), 'utf8')));
const GIGABYTE = 1024 ** 3;

interface Judged {
    report: HealthReport;
    result: ReportResult;
    /** The text output on one line. */
    text: string;
}

/** From the bytes of a report to all it says, the way the command line does it. */
function judged(options: MadeUp, { ping, ...system }: Partial<SystemStatistics> & { ping?: number } = {}): Judged {
    const data = madeUpHealth(options);
    Object.assign(data.metadata!.system_statistics!, system);
    if (ping !== undefined) {
        const spread = { mean: ping, median: ping, percentile95: ping, max: ping, min: 1 };
        Object.assign(data.metadata!.platform_statistics!, { ping: { last15m: spread } });
    }
    const raw = decode(encode('spark.HealthData', data), null);
    const files = raw.data.metadata?.server_configurations;
    const safe = safeReport(raw);
    assert.ok(safe.type === 'health');
    const report = judgeHealth(safe.data, { catalogue: readSettings(), files, overlapGroups: readOverlapGroups() });
    const result = healthResult(report, safe.data.metadata?.generated_time, { digest: 'test' });
    assert.ok(validate(result), JSON.stringify(validate.errors));
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
    return { report, result, text: renderHealth(report, undefined).replace(/\s+/g, ' ') };
}

const SLOW: MadeUp = { tps: 14, medianMs: 70, p95Ms: 90, minutes: 3, players: 30 };

test('a healthy server is called healthy, and only its figures are given', () => {
    const { result, text } = judged({ minutes: 3, world: madeUpWorld({ world: [[0, 0, { 'minecraft:cow': 12 }]] }) });
    assert.deepEqual([result.report.kind, result.findings!.verdict.level], ['health', 'healthy']);
    assert.deepEqual([result.findings!.main, result.findings!.others, result.details, result.health!.concerns, result.worthChecking], [null, [], null, [], []]);
    assert.deepEqual([result.entities!.total, result.entities!.places], [12, []]);
    assert.match(text, /cannot say which code, plugin or mod is slow/);
    assert.match(text, /If it lags at another time.*\/spark profiler start --timeout 600/);
    assert.match(text, /no place stands out/);
    assert.doesNotMatch(text, /Worth checking|native frames/i);
});

test('a slow server gets the recording that would show why', () => {
    const slow = judged(SLOW);
    assert.equal(slow.result.findings!.verdict.level, 'overloaded');
    assert.equal(slow.result.findings!.answerable.ok, false);
    assert.equal(slow.result.findings!.answerable.capture!.command, '/spark profiler start --timeout 600');
    const spikes = judged({ minutes: 3, medianMs: 20, p95Ms: 120, maxMs: 900 });
    assert.equal(spikes.result.findings!.verdict.level, 'spikes');
    assert.match(spikes.result.findings!.answerable.capture!.command, /--only-ticks-over \d+/);
});

test('a proxy has no ticks or worlds to judge, but players and a ping', () => {
    const { result, text } = judged({ type: 'PROXY', platform: 'Velocity', players: 40 }, { ping: 42 });
    assert.deepEqual([result.runtime!.playerCount, result.runtime!.ping!.medianMs, result.entities], [40, 42, null]);
    assert.match(text, /40 players.*ping 42ms median/);
    assert.doesNotMatch(text, /Entities|could not check| 0 players/i);
    assert.equal(result.findings!.verdict.level, 'unknown');
    assert.match(text, /A proxy has no ticks/);
});

test('a full disk and a high ping are named beside the tick, from where they start to matter', () => {
    const concerns = (used: number, ping: number) => judged({}, { disk: { used: used * GIGABYTE, total: 100 * GIGABYTE }, ping }).result.health!;
    assert.deepEqual(concerns(50, 40), { disk: { usedBytes: 50 * GIGABYTE, totalBytes: 100 * GIGABYTE, usedPercent: 50 }, concerns: [] });
    const { concerns: found } = concerns(97, 250);
    assert.deepEqual(found.map(({ id }) => id), ['disk-nearly-full', 'high-ping']);
    assert.match(found[0]!.title, /97% full, with 3\.0 GB left/);
    assert.match(found[1]!.title, /ping of 250 ms or more/);
    assert.equal(judged({}, { disk: { used: 5, total: 0 } }).result.health!.disk, null);
});

test('settings are worth checking only on a slow server, and plugins that do the same job always are named', () => {
    const more: MadeUp = {
        files: { 'bukkit.yml': { 'spawn-limits': { monsters: 280 } } },
        sources: { coreprotect: { name: 'CoreProtect', version: '1' }, logblock: { name: 'LogBlock', version: '1' } },
    };
    const slow = judged({ ...SLOW, ...more });
    assert.deepEqual(slow.result.worthChecking.map(({ id, now }) => [id, now]), [['spawn-limit-monsters', 280]]);
    assert.match(slow.text, /Worth checking \(not proven to cost anything here\) - spawn-limits\.monsters is 280 in bukkit\.yml/);
    const healthy = judged(more);
    assert.deepEqual(healthy.result.worthChecking, []);
    for (const { result, text } of [slow, healthy]) {
        assert.deepEqual(result.overlaps.map(({ id, plugins }) => [id, plugins]), [['block-loggers', ['CoreProtect', 'LogBlock']]]);
        assert.match(text, /CoreProtect and LogBlock both log block changes/);
    }
    assert.deepEqual(healthy.result.findings!.verdict, judged({}).result.findings!.verdict, 'neither changes the verdict');
});

test('a report without statistics is answered and not guessed', () => {
    const raw = safeReport(decode(encode('spark.HealthData', { metadata: { platform_metadata: { name: 'Paper' }, generated_time: 5 } }), 'health'));
    assert.ok(raw.type === 'health');
    const report = judgeHealth(raw.data, { catalogue: readSettings(), files: undefined, overlapGroups: readOverlapGroups() });
    const result = healthResult(report, 5, { digest: 'test' });
    assert.ok(validate(result), JSON.stringify(validate.errors));
    assert.deepEqual([result.findings!.verdict.level, result.entities, result.health!.disk], ['unknown', null, null]);
    assert.match(renderHealth(report, undefined), /does not say where they are/);
});

// ---- the command line ----

const folder = await mkdtemp(join(tmpdir(), 'spark-reader-'));
after(() => rm(folder, { recursive: true, force: true }));
const HEALTH = join(folder, 'health');
const PROFILE = join(folder, 'profile');
const CONFIG = join(folder, 'config.json');
/** Answers in place of the network, and writes down who was asked. */
const NETWORK = join(folder, 'network.mjs');
await Promise.all([
    writeFile(HEALTH, encode('spark.HealthData', madeUpHealth(SLOW))),
    writeFile(PROFILE, encode('spark.SamplerData', madeUpReport({ stacks: [[SHOP, 60_000]] }))),
    writeFile(CONFIG, '{"codebases":[]}'),
    writeFile(NETWORK, `globalThis.fetch = async (input) => {
        process.stderr.write('asked ' + new URL(input).host + '\\n');
        return new Response(new URL(input).pathname === '/v2/projects' ? '[]' : '{"hits":[],"result":[]}');
    };`),
]);
const run = (file: string, ...args: string[]): Promise<{ stdout: string; stderr: string }> =>
    promisify(execFile)(process.execPath, ['--import', pathToFileURL(NETWORK).href, CLI, file, '--config', CONFIG, ...args], { maxBuffer: 1e8 });

test('the command line reads a health report, and says why it has no problem to explain', async () => {
    const [text, json, flags] = await Promise.all([run(HEALTH), run(HEALTH, '--json'), run(HEALTH, '--flags')]);
    assert.match(text.stdout, /^.*spark health report/);
    const result = JSON.parse(json.stdout) as ReportResult;
    assert.ok(validate(result), JSON.stringify(validate.errors));
    assert.equal(result.updates, null);
    assert.ok(flags.stdout.length > 0);
    await assert.rejects(run(HEALTH, '--explain', '1'), /a health report has no problems to explain/);
});

test('nothing is sent anywhere without --check-updates', async () => {
    const outputs = await Promise.all([HEALTH, PROFILE].flatMap((file) => [[], ['--json'], ['--flags']].map((args) => run(file, ...args))));
    for (const { stderr } of outputs) {
        assert.doesNotMatch(stderr, /asked|modrinth|hangar/);
    }
});

test('--check-updates first says what is sent and to whom, and then asks only them', async () => {
    const [text, json] = await Promise.all([run(HEALTH, '--check-updates'), run(PROFILE, '--check-updates', '--json')]);
    for (const { stderr } of [text, json]) {
        const [said, ...asked] = stderr.slice(stderr.indexOf('· looking')).trim().split(/\r?\n/);
        assert.match(said!, /names of the plugins and mods are sent to modrinth\.com and hangar\.papermc\.io/);
        assert.deepEqual([...new Set(asked.filter((line) => line.startsWith('asked')))].sort(), ['asked api.modrinth.com', 'asked hangar.papermc.io']);
        assert.doesNotMatch(stderr.slice(0, stderr.indexOf('· looking')), /asked/);
    }
    assert.match(text.stdout, /Newer versions \(newer does not mean faster\)\s+- 1 not found/);
    const result = JSON.parse(json.stdout) as ReportResult;
    assert.ok(validate(result), JSON.stringify(validate.errors));
    assert.deepEqual(result.updates!.map(({ name, status }) => [name, status]), [['Shop', 'not found']]);
});
