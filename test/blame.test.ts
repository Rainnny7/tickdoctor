/**
 * Charging time to the method responsible for it.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { analyse } from '../src/core/details/analyze.ts';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { buildIndex, sourceLookup } from '../src/source/source.ts';
import { buildModel } from '../src/core/tree/tree.ts';
import type { Config, SamplerData } from '../src/core/format/types.ts';
import { sampler, projectConfig } from './support/profiles.ts';

test('rolls every contributing leaf frame into one row against buildLore', async () => {
    const model = await sampler();
    const config = projectConfig();
    const index = await buildIndex(config);
    const analysis = await analyse(model, config, sourceLookup(config, index), { badCount: 1 });

    const top = analysis.hot.find((h) => h.title === 'com.example.menu.MenuUtils.buildLore');
    assert.ok(top, 'buildLore has a row');
    assert.equal(top.state, 'running');
    assert.equal(top.wait, null);

    // five windows where it is 5 of 105 and one where it is 60 of 160
    const expected = (5 * (5 / 105) + 60 / 160) / 6;
    assert.ok(Math.abs(top.share - expected) < 1e-6, `share ${top.share}`);

    // the whole point of grouping: buildLore appears once, not once per leaf
    const buildLoreRows = analysis.hot.filter((h) => h.title.endsWith('MenuUtils.buildLore'));
    assert.equal(buildLoreRows.length, 1, 'buildLore is reported exactly once');
    assert.ok(top.contributors.length >= 3, 'the leaf frames are listed as contributors');
});

test('maps the blamed method back to real source', async () => {
    const model = await sampler();
    const config = projectConfig();
    const index = await buildIndex(config);
    const analysis = await analyse(model, config, sourceLookup(config, index), { badCount: 1 });

    const top = analysis.hot.find((h) => h.title === 'com.example.menu.MenuUtils.buildLore');
    assert.ok(top, 'buildLore has a row');
    assert.ok(top.repoPath?.endsWith('com/example/menu/MenuUtils.groovy'), `repoPath was ${top.repoPath}`);
    assert.ok(top.blame?.viaClosure, 'blamed through a synthetic closure class');
    // owner is the configured codebase name, so this works for any repo
    assert.equal(top.blame?.owner, 'example');
    assert.ok(top.source.length > 0, 'source excerpt was read');
});

/**
 * A shared hot leaf must be split across the call paths that ran it.
 *
 * Planted below, hand-computed:
 *   ConcurrentHashMap#get runs 10 under our Cache#read on "Server thread"
 *   and 190 under NMS on "Netty Epoll IO". Self time is 10 and 190.
 *
 * The bug this locks out aggregated the frame globally (200), picked the single
 * heaviest node, and charged the whole 200 to whichever method sat above it,
 * with a thread list taken from the global frame. On a real profile that
 * over-reported one plugin's cache read by ~9x and named threads it never ran on.
 */
test('a hot leaf shared by several callers is split per caller, not blamed wholesale', async () => {
    const { attributeFrames } = await import('../src/core/tree/blame.ts');

    const shared = {
        metadata: {},
        time_windows: [1],
        threads: [
            {
                name: 'Server thread',
                times: [10],
                children_refs: [0],
                children: [
                    {
                        class_name: 'com.example.plugin.Cache',
                        method_name: 'read',
                        line_number: 42,
                        times: [10],
                        children_refs: [1],
                    },
                    { class_name: 'java.util.concurrent.ConcurrentHashMap', method_name: 'get', times: [10], children_refs: [] },
                ],
            },
            {
                name: 'Netty Epoll IO',
                times: [190],
                children_refs: [0],
                children: [
                    {
                        class_name: 'net.minecraft.network.Connection',
                        method_name: 'doSendPacket',
                        times: [190],
                        children_refs: [1],
                    },
                    { class_name: 'java.util.concurrent.ConcurrentHashMap', method_name: 'get', times: [190], children_refs: [] },
                ],
            },
        ],
    } as unknown as SamplerData;

    const config: Config = {
        rulePacks: 'auto',
        codebases: [{ name: 'mine', path: '.', sourceRoots: [], packages: ['com.example.plugin.'], extensions: ['.java'] }],
    };
    const model = buildModel(shared);
    const frames = attributeFrames(model, buildClassifier(config, model.classSources));

    const mapGets = frames.filter((f) => f.methodName === 'get' && f.className.endsWith('ConcurrentHashMap'));
    assert.equal(mapGets.length, 2, 'one bucket per calling method, not one global bucket');

    const blamed = mapGets.find((f) => f.blame?.className === 'com.example.plugin.Cache');
    assert.ok(blamed, 'the call under our code is blamed to our method');
    assert.equal(blamed.selfTotal, 10, 'our method is charged only the 10 it actually ran');
    assert.deepEqual([...blamed.threads], ['Server thread'], 'and only on the thread it ran on');

    const platform = mapGets.find((f) => f.blame === null);
    assert.ok(platform, 'the call under NMS stays unblamed');
    assert.equal(platform.selfTotal, 190);
    assert.ok(!platform.threads.has('Server thread'));
});

/**
 * Two attribution rules that only matter together:
 *   - time inside the JDK belongs to whoever called it, so a plugin whose whole
 *     cost is a hot map still appears
 *   - spark's class_sources is widened to the package prefix, because it only
 *     names the classes it resolved, but never into a shaded common library
 */
test('called time is charged to the caller, and class sources widen without claiming shaded libs', async () => {
    const { ownerSelfTime } = await import('../src/core/tree/blame.ts');

    const data = {
        metadata: {},
        time_windows: [1],
        // spark named ONE Leaderboard class, and not the one that runs hot
        class_sources: {
            'me.vendor.board.storage.SqlStore': 'Leaderboard',
            'it.unimi.dsi.fastutil.objects.Object2IntOpenHashMap': 'Leaderboard',
        },
        threads: [
            {
                name: 'Craft Scheduler Thread',
                times: [100],
                children_refs: [0],
                children: [
                    { class_name: 'me.vendor.board.agent.UpdateAgent$2', method_name: 'run', times: [100], children_refs: [1] },
                    { class_name: 'java.util.concurrent.ConcurrentHashMap$EntryIterator', method_name: 'next', times: [100], children_refs: [] },
                ],
            },
            {
                name: 'Server thread',
                times: [40],
                children_refs: [0],
                children: [
                    { class_name: 'net.minecraft.server.level.ServerLevel', method_name: 'tick', times: [40], children_refs: [1] },
                    { class_name: 'it.unimi.dsi.fastutil.objects.Object2IntOpenHashMap', method_name: 'getInt', times: [40], children_refs: [] },
                ],
            },
        ],
    } as unknown as SamplerData;

    const config: Config = { rulePacks: 'auto', codebases: [] };
    const model = buildModel(data);
    const shares = ownerSelfTime(model, buildClassifier(config, model.classSources));

    assert.equal(
        shares.get('plugin:Leaderboard'),
        100,
        'UpdateAgent$2 is not in class_sources, but me.vendor.board is unambiguous, and the JDK time it drove is its own',
    );
    assert.equal(
        shares.get('minecraft'),
        40,
        'fastutil under NMS belongs to NMS; the plugin that happened to load fastutil is not responsible for it',
    );
    assert.equal(shares.get('jdk'), undefined, 'no JDK frame is left standing on its own');
});
