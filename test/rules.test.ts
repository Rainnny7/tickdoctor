/**
 * Rule packs firing on the frames they describe.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { buildForest } from '../src/core/findings/forest.ts';
import { createFrameTable } from '../src/core/findings/frames.ts';
import { createInspector, RULE_COVERAGE } from '../src/core/findings/inspect.ts';
import { pickProblems } from '../src/core/findings/pick.ts';
import { PACKS, resolveRules } from '../src/core/rules/index.ts';
import { buildModel } from '../src/core/tree/tree.ts';
import type { SamplerData } from '../src/core/format/types.ts';
import { madeUp } from './support/madeup.ts';

test('folia pack auto-detects on regionised-threading frames and flags port hazards', async () => {
    const { FOLIA_RULES } = await import('../src/core/rules/folia.ts');
    const { detectPacks } = await import('../src/core/rules/index.ts');
    const { buildModel } = await import('../src/core/tree/tree.ts');
    const byId = new Map(FOLIA_RULES.map((r) => [r.id, r]));

    // BukkitRunnable is fine on Paper but throws on Folia, so the rule must catch it
    assert.ok(byId.get('folia-legacy-scheduler-unsupported')!.source!.test('new BukkitRunnable().runTaskTimer(this, 1L, 1L)'));
    assert.ok(byId.get('folia-sync-teleport')!.source!.test('p.teleport(loc)'));
    assert.ok(!byId.get('folia-sync-teleport')!.source!.test('p.teleportAsync(loc)'), 'teleportAsync is the correct call, not flagged');
    assert.ok(!byId.get('folia-legacy-scheduler-unsupported')!.source!.test('entity.getScheduler().run(plugin, t -> {}, null)'), 'Folia EntityScheduler is fine');

    // the pack only turns on when io.papermc.paper.threadedregions is present
    const foliaProfile = {
        metadata: { platform_metadata: { name: 'Folia' } },
        time_windows: [1],
        threads: [
            {
                name: 'Folia Region Scheduler Thread #1',
                times: [100],
                children_refs: [0],
                children: [{ class_name: 'io.papermc.paper.threadedregions.TickRegionScheduler$RegionScheduleHandle', method_name: 'runTick', times: [100], children_refs: [] }],
            },
        ],
    } as unknown as SamplerData;
    assert.ok(detectPacks(buildModel(foliaProfile)).includes('folia'), 'folia pack enabled on threadedregions frames');

    // a plain Paper profile must NOT enable the folia pack (BukkitRunnable is fine there)
    const paperProfile = {
        metadata: {},
        time_windows: [1],
        threads: [{ name: 'Server thread', times: [100], children_refs: [0], children: [{ class_name: 'net.minecraft.server.level.ServerLevel', method_name: 'tick', times: [100], children_refs: [] }] }],
    } as unknown as SamplerData;
    assert.ok(!detectPacks(buildModel(paperProfile)).includes('folia'), 'folia pack stays off on regular Paper');
});

test('kotlin pack fires on real JDK 25 coroutine/reflection frames', async () => {
    const { KOTLIN_RULES } = await import('../src/core/rules/kotlin.ts');
    const byId = new Map(KOTLIN_RULES.map((r) => [r.id, r]));
    // frames lifted verbatim from a real JDK 25 spark dump (kotlinx-coroutines
    // heavy), each paired with the rule that must catch it.
    const expect: Array<[string, string]> = [
        ['kotlin-runblocking-on-tick', 'kotlinx.coroutines.BuildersKt__Builders_concurrentKt#runBlockingK'],
        ['kotlin-coroutine-launch-hot', 'kotlinx.coroutines.BuildersKt__Builders_commonKt#launch'],
        ['kotlin-coroutine-launch-hot', 'kotlinx.coroutines.AbstractCoroutine#start'],
        ['kotlin-coroutine-context-fold', 'kotlin.coroutines.CombinedContext#fold'],
        ['kotlin-coroutine-resume-hot', 'kotlin.coroutines.jvm.internal.BaseContinuationImpl#resumeWith'],
        ['kotlin-flow-collect-hot', 'kotlinx.coroutines.flow.SharedFlowImpl#tryEmit'],
        ['kotlin-sequence-iteration-hot', 'kotlin.sequences.TransformingSequence$iterator$1#next'],
        ['kotlin-sequence-terminal-copy', 'kotlin.sequences.SequencesKt___SequencesKt#toList'],
        ['kotlin-defensive-copy-hot', 'kotlin.collections.CollectionsKt___CollectionsKt#toMutableList'],
        ['kotlin-reflection-hot', 'kotlin.reflect.jvm.internal.CachesKt#getOrCreateKotlinClass'],
        ['kotlin-reflection-hot', 'kotlin.reflect.full.KClassifiers#createType'],
        ['kotlin-lazy-getvalue', 'kotlin.SynchronizedLazyImpl#getValue'],
        ['kotlin-base64-codec-hot', 'kotlin.io.encoding.Base64#decodeImpl'],
    ];
    for (const [id, frame] of expect) {
        const rule = byId.get(id);
        assert.ok(rule, `rule ${id} exists`);
        assert.ok(rule.trace, `rule ${id} has a trace signal`);
        assert.ok(rule.trace.test(frame), `${id} should match real frame "${frame}"`);
    }

    // the inline eager operators must NOT be matched, since they're never frames.
    // This guards against the fake-rigor rule the pack deliberately avoids.
    const noMatch = ['kotlin.collections.CollectionsKt___CollectionsKt#map', 'kotlin.jvm.internal.Intrinsics#checkNotNullParameter'];
    for (const frame of noMatch) {
        for (const r of KOTLIN_RULES) {
            if (r.trace) assert.ok(!r.trace.test(frame), `no rule should match inlined/negligible frame "${frame}" (matched ${r.id})`);
        }
    }
});

test('inventory-full-resend fires on full resends, not on the per-tick delta it recommends', async () => {
    const { PAPER_RULES } = await import('../src/core/rules/paper.ts');
    const rule = PAPER_RULES.find((r) => r.id === 'inventory-full-resend')!;

    assert.ok(rule.trace!.test('net.minecraft.world.inventory.AbstractContainerMenu#broadcastFullState'));
    assert.ok(rule.trace!.test('org.bukkit.craftbukkit.entity.CraftPlayer#updateInventory'));
    assert.ok(!rule.trace!.test('net.minecraft.world.inventory.AbstractContainerMenu#broadcastChanges'));
});

/** A leaf-first stack of `class#method` keys, in the order a report lists them when read upwards. */
const stack = (...keys: string[]): string[] => keys;

/** The ids of the rules, of every pack, that would explain a problem made of this one stack. */
function firedOn(keys: string[]): string[] {
    const model = madeUp({ stacks: [[[...keys].reverse(), 10_000]] });
    const table = createFrameTable(buildClassifier({ codebases: [] }, {}), new Set());
    const forest = buildForest(model.threads, table, { runningOnly: false, skipPacing: false });
    const inspector = createInspector(forest, table, 1, 0);
    const wait = pickProblems(forest, table, 1).picks.find((pick) => pick.kind === 'lock');
    const sample = forest.cost.findIndex((cost) => cost > 0);
    if (sample < 0) {
        return [];
    }
    const pick = { key: 'test', kind: wait?.kind ?? 'server' as const, cost: 10_000, samples: [sample], anchors: [0], plugin: -1, area: null, context: null, subject: null };
    const { frames } = inspector.breakdown(pick);
    return resolveRules(Object.keys(PACKS)).filter((rule) => inspector.coverage(pick, rule, frames) >= RULE_COVERAGE).map((rule) => rule.id);
}

const SERVER_TICK = 'net.minecraft.server.level.ServerLevel#tick';
const GET_CHUNK = 'net.minecraft.server.level.ServerChunkCache#getChunk';
const OWNERSHIP_CHECK = 'ca.spottedleaf.moonrise.common.util.TickThread#ensureTickThread';
const HOLDERS = 'ca.spottedleaf.moonrise.patches.chunk_system.scheduling';

test('chunk rules match blocking loads and generation steps, not bookkeeping or lookups', () => {
    const load = stack(
        'net.minecraft.util.thread.BlockableEventLoop#managedBlock',
        'net.minecraft.server.level.ServerChunkCache#syncLoad',
        'net.minecraft.server.level.ServerChunkCache#getChunkFallback',
        GET_CHUNK,
        SERVER_TICK,
    );
    assert.deepEqual(firedOn(load), ['chunk-load-on-tick']);

    for (const bookkeeping of [`${HOLDERS}.ChunkHolderManager#getChunkHolder`, `${HOLDERS}.NewChunkHolder#handleFullStatusChange`, GET_CHUNK]) {
        assert.deepEqual(firedOn(stack(bookkeeping, SERVER_TICK)), [], `${bookkeeping} loads nothing`);
    }
    assert.deepEqual(firedOn(stack('net.minecraft.world.level.chunk.ChunkGenerator#getMobsAt', SERVER_TICK)), []);

    const step = 'net.minecraft.world.level.levelgen.NoiseBasedChunkGenerator#fillFromNoise';
    assert.deepEqual(firedOn(stack(step, SERVER_TICK)), ['chunk-generate-on-tick']);
    assert.deepEqual(firedOn(stack(step, 'java.lang.Thread#run')), [], 'generating on a worker thread is normal');
});

test('thread-ownership rules need the failure path, not the check that passes', () => {
    assert.deepEqual(firedOn(stack('ca.spottedleaf.moonrise.common.util.TickThread#isTickThreadFor', SERVER_TICK)), []);
    assert.deepEqual(firedOn(stack(OWNERSHIP_CHECK, 'net.minecraft.world.entity.ai.village.poi.PoiManager#getOrLoad')), []);
    assert.deepEqual(firedOn(stack('org.spigotmc.AsyncCatcher#catchOp', SERVER_TICK)), []);
    assert.ok(firedOn(stack('java.lang.Throwable#<init>', OWNERSHIP_CHECK)).includes('folia-region-ownership-violation'));
    assert.ok(firedOn(stack('java.lang.Throwable#<init>', 'org.spigotmc.AsyncCatcher#catchOp')).includes('bukkit-api-async'));
});

test('lock-contention matches a contended monitor and not an idle parked thread', () => {
    const holder = 'net.minecraft.world.entity.ai.village.poi.PoiManager#tick';
    assert.deepEqual(firedOn(stack('libjvm.so#ObjectMonitor::enter_internal', holder)), ['lock-contention']);
    const reentrant = stack('libjvm.so#Unsafe_Park', 'java.util.concurrent.locks.LockSupport#park', 'java.util.concurrent.locks.AbstractQueuedSynchronizer#acquire', 'java.util.concurrent.locks.ReentrantLock#lock', holder);
    assert.deepEqual(firedOn(reentrant), ['lock-contention'], 'locks of java.util.concurrent count too');
    for (const parked of ['libjvm.so#Parker::park', 'libjvm.so#PlatformEvent::park', 'libjvm.so#Unsafe_Park', 'java.util.concurrent.locks.AbstractQueuedSynchronizer$ConditionObject#await']) {
        assert.deepEqual(firedOn(stack(parked)), [], parked);
    }
});

test('a database call only counts on a tick thread', () => {
    const query = stack('com.zaxxer.hikari.pool.HikariPool#getConnection', 'com.example.Shop#buy');
    assert.deepEqual(firedOn([...query, SERVER_TICK]), ['database-on-tick']);
    assert.deepEqual(firedOn([...query, 'java.lang.Thread#run']), []);
});

test('work on the global region is not said to hold up every region', async () => {
    const { PAPER_RULES } = await import('../src/core/rules/paper.ts');
    const rule = PAPER_RULES.find((entry) => entry.id === 'folia-global-tick-bottleneck')!;
    assert.ok(!rule.trace!.test('io.papermc.paper.threadedregions.RegionizedServer#globalTick'), 'its ordinary work is nobody\'s mistake');
    const guide = readFileSync(new URL('../REMEDIATION.md', import.meta.url), 'utf8');
    assert.doesNotMatch(guide, /every region waits/);
    assert.ok(rule.trace!.test('io.papermc.paper.threadedregions.scheduler.FoliaGlobalRegionScheduler$GlobalScheduledTask#run'));
    assert.doesNotMatch(rule.why, /every region waits/i);
});

test('an unknown rule pack is an error that lists the valid ones', () => {
    assert.throws(() => resolveRules(['jvm', 'papre']), /unknown rule pack: papre\nValid packs: jvm, kotlin, groovy, paper, folia/);
});
