/**
 * Rule packs firing on the frames they describe.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { analyse } from '../src/analyze.ts';
import { evaluate, PACKS, resolveRules } from '../src/rules/index.ts';
import { buildIndex } from '../src/source.ts';
import { buildModel } from '../src/tree.ts';
import type { Node, SamplerData } from '../src/types.ts';
import { sampler, projectConfig } from './support/profiles.ts';

test('fires the rules the trace actually proves', async () => {
    const model = await sampler();
    const config = projectConfig();
    const index = await buildIndex(config);
    const analysis = await analyse(model, config, index, { badCount: 1 });

    const ids = analysis.regressions[0]?.findings.map((f) => f.rule.id) ?? [];
    assert.ok(ids.includes('groovy-closure-hot-path'), `expected closure rule, got ${ids.join(', ')}`);
    assert.ok(ids.includes('minimessage-per-tick'), `expected minimessage rule, got ${ids.join(', ')}`);
    assert.equal(new Set(ids).size, ids.length, 'no rule is reported twice');
});

test('folia pack auto-detects on regionised-threading frames and flags port hazards', async () => {
    const { FOLIA_RULES } = await import('../src/rules/folia.ts');
    const { detectPacks } = await import('../src/rules/index.ts');
    const { buildModel } = await import('../src/tree.ts');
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
    const { KOTLIN_RULES } = await import('../src/rules/kotlin.ts');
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
    const { PAPER_RULES } = await import('../src/rules/paper.ts');
    const rule = PAPER_RULES.find((r) => r.id === 'inventory-full-resend')!;

    assert.ok(rule.trace!.test('net.minecraft.world.inventory.AbstractContainerMenu#broadcastFullState'));
    assert.ok(rule.trace!.test('org.bukkit.craftbukkit.entity.CraftPlayer#updateInventory'));
    assert.ok(!rule.trace!.test('net.minecraft.world.inventory.AbstractContainerMenu#broadcastChanges'));
});

/** A leaf-first stack from `class#method` keys, shaped like the frames of a real Folia report. */
function stack(...keys: string[]): Node[] {
    return keys.map((key) => {
        const [className, methodName] = key.split('#');
        return { className, methodName } as Node;
    });
}

/** The ids of the trace rules of every pack that fire on a stack. */
function firedOn(keys: Node[]): string[] {
    return evaluate(resolveRules(Object.keys(PACKS)), keys, []).map((finding) => finding.rule.id);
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
    assert.deepEqual(firedOn(stack('libjvm.so#ObjectMonitor::enter_internal')), ['lock-contention']);
    for (const parked of ['libjvm.so#Parker::park', 'libjvm.so#PlatformEvent::park', 'libjvm.so#Unsafe_Park', 'java.util.concurrent.locks.AbstractQueuedSynchronizer$ConditionObject#await']) {
        assert.deepEqual(firedOn(stack(parked)), [], parked);
    }
});

test('a database call only counts on a tick thread, even when the stack is cut at your own code', () => {
    const rules = resolveRules(['paper']);
    const full = stack('com.zaxxer.hikari.pool.HikariPool#getConnection', 'com.example.Shop#buy', SERVER_TICK);
    assert.deepEqual(evaluate(rules, full.slice(0, 2), [], full).map((finding) => finding.rule.id), ['database-on-tick']);
    assert.deepEqual(evaluate(rules, stack('com.zaxxer.hikari.pool.HikariPool#getConnection', 'java.lang.Thread#run'), []), []);
});

test('an unknown rule pack is an error that lists the valid ones', () => {
    assert.throws(() => resolveRules(['jvm', 'papre']), /unknown rule pack: papre\nValid packs: jvm, kotlin, groovy, paper, folia/);
});
