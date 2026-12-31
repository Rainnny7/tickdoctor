/**
 * The tool works for any server: no config needed, no server-specific names, and
 * platforms are not mistaken for plugins.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROFILE = join(ROOT, 'test', 'support', 'fixture.sparkprofile');

/** Runs the real command with no config variable set. */
function cli(args: string[], env: Record<string, string> = {}) {
    const environment = { ...process.env };
    delete environment['SPARK_READER_CONFIG'];
    return spawnSync(process.execPath, [join(ROOT, 'src', 'cli', 'cli.ts'), ...args], { encoding: 'utf8', env: { ...environment, ...env } });
}

test('a report is analysed with no config file', { skip: existsSync(join(ROOT, 'config.json')) }, () => {
    const run = cli([PROFILE, '--json']);
    assert.equal(run.status, 0, run.stderr);
    assert.ok(JSON.parse(run.stdout).hot.length > 0);
    assert.equal(run.stderr.split('\n').filter((line) => line.includes('no source configured')).length, 1);
});

test('the verdict comes before the details, and the JSON carries the same findings', { skip: existsSync(join(ROOT, 'config.json')) }, () => {
    const text = cli([PROFILE]).stdout;
    const verdict = text.search(/^\[(OK|SPIKES|OVERLOADED|UNKNOWN)\]/m);
    assert.ok(verdict >= 0 && verdict < text.indexOf('\nDetails\n'), text.slice(0, 800));

    const { findings } = JSON.parse(cli([PROFILE, '--json']).stdout);
    const label = { healthy: 'OK', spikes: 'SPIKES', overloaded: 'OVERLOADED', unknown: 'UNKNOWN' }[findings.verdict.level as string];
    assert.ok(text.includes(`[${label}] ${findings.verdict.headline.slice(0, 40)}`));
});

test('a config file the user named has to exist', () => {
    const missing = join(ROOT, 'no-such-config.json');
    for (const run of [cli([PROFILE, '--config', missing]), cli([PROFILE], { SPARK_READER_CONFIG: missing })]) {
        assert.equal(run.status, 1);
        assert.match(run.stderr, /cannot read config at .*no-such-config\.json/);
    }
});

test('--rules rejects a pack that does not exist', () => {
    const run = cli([PROFILE, '--rules', 'jvm,nope']);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /unknown rule pack: nope/);
});

test('server platforms, mod loaders and proxies are not shown as plugins or unknown code', () => {
    const classifier = buildClassifier({ codebases: [] });
    const expected: Record<string, string> = {
        'org.purpurmc.purpur.PurpurConfig': 'minecraft',
        'org.dreeam.leaf.async.AsyncPath': 'minecraft',
        'io.canvasmc.canvas.Config': 'minecraft',
        'gg.pufferfish.pufferfish.PufferfishConfig': 'minecraft',
        'net.fabricmc.loader.impl.launch.knot.Knot': 'fabric',
        'net.minecraftforge.eventbus.EventBus': 'forge',
        'net.neoforged.bus.EventBus': 'neoforge',
        'com.velocitypowered.proxy.VelocityServer': 'velocity',
        'net.md_5.bungee.UserConnection': 'bungeecord',
        'io.github.waterfallmc.waterfall.conf.WaterfallConfiguration': 'bungeecord',
    };
    for (const [className, owner] of Object.entries(expected)) {
        assert.equal(classifier.ownerOf(className, 'run'), owner, className);
    }
});

test('a plugin is only guessed from a package prefix of three segments or more', () => {
    const classifier = buildClassifier({ codebases: [] }, { 'me.author.one.Main': 'One', 'me.vendor.board.Store': 'Board' });
    assert.equal(classifier.ownerOf('me.author.two.Listener', 'run'), 'other', 'me.author alone says nothing about which plugin');
    assert.equal(classifier.ownerOf('me.vendor.board.agent.Agent', 'run'), 'plugin:Board');
});

test('no name belonging to one server appears in the code, docs or tests', async () => {
    // spelled in pieces so this file does not match itself
    const banned = new RegExp(['mc' + 'hub', 'ark' + 'groovy', 'ngx' + 'dev', 'CLAUDE' + '\\.md', 'universe' + 'spigot'].join('|'), 'i');
    const files = ['README.md', 'REMEDIATION.md', 'config.json.example', 'package.json'];
    for (const directory of ['src', 'test', 'docs']) {
        for (const entry of await readdir(join(ROOT, directory), { recursive: true, withFileTypes: true })) {
            if (entry.isFile() && /\.(ts|md|groovy|json)$/.test(entry.name)) {
                files.push(join(entry.parentPath, entry.name).slice(ROOT.length));
            }
        }
    }
    for (const file of files) {
        const match = banned.exec(await readFile(join(ROOT, file), 'utf8'));
        assert.equal(match, null, `${file} mentions "${match?.[0]}"`);
    }
});

test('the core never touches files, the network or anything else only Node has', async () => {
    const core = (await readdir(join(ROOT, 'src', 'core'), { recursive: true })).filter((file) => file.endsWith('.ts'));
    assert.ok(core.length > 20);
    for (const file of core) {
        const text = await readFile(join(ROOT, 'src', 'core', file), 'utf8');
        const outside = [...text.matchAll(/from '([^']+)'|import\('([^']+)'\)/g)].map((match) => match[1] ?? match[2]!)
            .filter((target) => target.startsWith('node:') || /\/(cli|source|hprof|mcp)\//.test(target));
        assert.deepEqual(outside, file.endsWith('decode.ts') ? ['node:url', 'node:path'] : [], file);
    }
});
