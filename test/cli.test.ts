/**
 * The command line with wrong input: numbers, options that do not go together, configs,
 * folders to scan and a pipe that closes early.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import { loadConfig } from '../src/files/config.ts';
import { madeUpReport } from './support/madeup.ts';
import { encode } from './support/raw.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'src', 'cli', 'cli.ts');

let folder: string;
let profile: string;
let env: NodeJS.ProcessEnv;
before(async () => {
    folder = await mkdtemp(join(tmpdir(), 'tickdoctor-cli-'));
    env = { ...process.env, TICKDOCTOR_HOME: join(folder, 'home') };
    delete env['TICKDOCTOR_CONFIG'];
    profile = join(folder, 'recording');
    await writeFile(profile, encode('spark.SamplerData', madeUpReport({ minutes: 5, players: 3 })));
});
after(() => rm(folder, { recursive: true, force: true }));

const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env, cwd: folder, maxBuffer: 1 << 26 });

function refused(reason: RegExp, ...args: string[]): void {
    const { status, stderr } = run(...args);
    assert.equal(status, 1, `${args.join(' ')} was accepted`);
    assert.match(stderr, reason, args.join(' '));
}

test('--limit and --bad take a whole number of 1 or more', () => {
    for (const option of ['--limit', '--bad']) {
        for (const value of ['abc', '0', '-3', '1.5', '', '1e3']) {
            refused(new RegExp(`${option} needs a whole number`), 'no-such-file', `${option}=${value}`);
        }
    }
    assert.equal(run(profile, '--limit', '1', '--bad', '2').status, 0);
});

test('options that would be ignored are refused', () => {
    const heap = join(ROOT, 'test', 'support', 'fixture.sparkheap');
    refused(/a heap summary has no problems to explain/, heap, '--explain', '1');
    refused(/a heap summary holds no runtime statistics/, heap, '--flags');
    refused(/--explain and --flags each print one thing/, profile, '--flags', '--explain', '1');
    refused(/--explain prints one problem as text/, profile, '--json', '--explain', '1');
    refused(/cannot be used with --explain/, 'scan', '.', '--explain', '1');
    refused(/cannot be used with --flags/, 'scan', '.', '--flags');
});

test('--save refuses options that cut the result', () => {
    refused(/--save cannot be used with --limit/, profile, '--save', 'lobby', '--limit', '1');
    refused(/--save cannot be used with --ours/, profile, '--save', 'lobby', '--ours');
});

test('a reader that closes the pipe early is no failure', async () => {
    const child = spawn(process.execPath, [CLI, profile, '--json'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.destroy();
    let errors = '';
    child.stderr.on('data', (chunk) => {
        errors += chunk;
    });
    const status = await new Promise((done) => child.on('close', done));
    assert.doesNotMatch(errors, /EPIPE/);
    assert.equal(status, 0, errors);
});

test('scan fails on a folder that is not there, and on a file', () => {
    for (const path of ['nothing-here', profile]) {
        refused(/scan needs a folder of source/, 'scan', path);
    }
});

test('a mistake in a config names the field and what it has to hold', async () => {
    const project = { name: 'shop', path: '.', sourceRoots: ['.'], packages: ['com.example.'], extensions: ['.java'] };
    const path = join(folder, 'wrong.json');
    for (const [content, reason] of [
        [null, /the file has to be an object/],
        [[], /the file has to be an object/],
        [{}, /codebases has to be a list/],
        [{ codebases: {} }, /codebases has to be a list/],
        [{ codebases: [1] }, /codebases\[0\] has to be an object/],
        [{ codebases: [{ ...project, name: '' }] }, /codebases\[0\]\.name has to be a text/],
        [{ codebases: [{ ...project, path: 2 }] }, /codebases\[0\]\.path has to be a text/],
        [{ codebases: [{ ...project, extensions: undefined }] }, /codebases\[0\]\.extensions has to be a list of texts/],
        [{ codebases: [{ ...project, sourceRoots: '.' }] }, /codebases\[0\]\.sourceRoots has to be a list/],
        [{ codebases: [{ ...project, packages: [1] }] }, /codebases\[0\]\.packages has to be a list/],
        [{ codebases: [project, { ...project, exclude: 'x' }] }, /codebases\[1\]\.exclude has to be a list/],
        [{ codebases: [], rulePacks: ['nope'] }, /rulePacks has to be "auto" or a list of rule packs: jvm/],
        [{ codebases: [], rulePacks: 'jvm' }, /rulePacks has to be/],
        [{ codebases: [], rulesFiles: 'a.yaml' }, /rulesFiles has to be a list/],
    ] as const) {
        await writeFile(path, JSON.stringify(content));
        await assert.rejects(loadConfig(path), reason, JSON.stringify(content));
    }
    refused(/rulePacks has to be/, 'scan', '--config', await written('packs.json', { codebases: [], rulePacks: ['nope'] }));
});

async function written(name: string, content: unknown, start = ''): Promise<string> {
    const path = join(folder, name);
    await writeFile(path, `${start}${JSON.stringify(content)}`);
    return path;
}

test('a config may start with a byte order mark, and its relative paths start at its own folder', async () => {
    const inner = join(folder, 'configs');
    await mkdir(join(inner, 'src'), { recursive: true });
    await writeFile(join(inner, 'src', 'Shop.java'), 'class Shop {}\n');
    const project = { name: 'shop', path: 'src', sourceRoots: ['.'], packages: ['com.example.'], extensions: ['.java'] };
    const path = await written(join('configs', 'config.json'), { codebases: [project] }, '\ufeff');
    assert.equal((await loadConfig(path)).config.codebases[0]!.path, join(inner, 'src'));
    // run from another folder than the config is in
    const scan = run('scan', '--config', path, '--json');
    assert.equal(scan.status, 0, scan.stderr);
    assert.equal(JSON.parse(scan.stdout).filesScanned, 1);
});

test('scan takes its rule packs from the config', async () => {
    const path = await written('paper.json', { codebases: [], rulePacks: ['paper'] });
    const scan = run('scan', '--config', path, '--json');
    assert.equal(scan.status, 0, scan.stderr);
    assert.deepEqual(JSON.parse(scan.stdout).packs, ['paper']);
    assert.deepEqual(JSON.parse(run('scan', '--config', path, '--rules', 'jvm', '--json').stdout).packs, ['jvm']);
});

test('the short output fits a screen and says where the rest is', () => {
    const { status, stdout } = run(profile);
    assert.equal(status, 0);
    assert.ok(stdout.split('\n').length <= 80, stdout);
    assert.match(stdout, /add --details/);
    assert.doesNotMatch(stdout, /^Details$/m);
    assert.match(run(profile, '--details').stdout, /^Details$/m);
});

test('each command prints help for -h', () => {
    for (const [args, expected] of [
        [['compare', '-h'], /tickdoctor compare <before> <after>/],
        [['history', '-h'], /tickdoctor history <server>/],
        [['scan', '-h'], /tickdoctor scan <folder>/],
        [['mcp', '--help'], /serve reports to an AI agent/],
    ] as const) {
        const { status, stdout } = run(...args);
        assert.equal(status, 0, args.join(' '));
        assert.match(stdout, expected);
    }
});

test('options that cannot change the answer are refused with the reason', () => {
    refused(/needs a config that names your packages/, profile, '--ours');
    refused(/JSON result holds that advice/, profile, '--flags', '--json');
    refused(/--flags prints only advice/, profile, '--flags', '--check-updates');
    refused(/--find prints one thing only/, profile, '--find', 'Shop', '--json');
    refused(/--at prints one thing only/, profile, '--at', '12:00', '--flags');
});

test('a folder and a cut off heap dump are named as what they are', async () => {
    refused(/this is a folder and not a report/, '.');
    const dump = join(folder, 'cut.hprof');
    await writeFile(dump, Buffer.concat([Buffer.from('JAVA PROFILE 1.0.2\0', 'latin1'), Buffer.alloc(4)]));
    refused(/heap dump is cut off/, dump);
    refused(/Java heap dump, which only the command line reads/, 'compare', dump, profile);
});

test('a saved result is opened as one, and says that its text comes from a file', async () => {
    const saved = join(folder, 'result.json');
    await writeFile(saved, run(profile, '--json').stdout);
    const shown = run(saved);
    assert.equal(shown.status, 0, shown.stderr);
    assert.match(shown.stdout, /This is a saved result/);
    assert.match(run(saved, '--explain', '99').stderr, /--explain names no problem|nothing was ranked/);
    refused(/this is a saved result/, saved, '--flags');
});
