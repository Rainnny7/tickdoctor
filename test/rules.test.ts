/**
 * Rule packs firing on the frames they describe.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { analyse } from '../src/analyze.ts';
import { buildIndex } from '../src/source.ts';
import { buildModel } from '../src/tree.ts';
import type { SamplerData } from '../src/types.ts';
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
    assert.ok(byId.get('folia-region-ownership-violation')!.trace!.test('ca.spottedleaf.moonrise.common.util.TickThread#ensureTickThread'));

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
    // frames lifted verbatim from a real JDK 25 spark dump (UniverseSpigot
    // 1.21.11, kotlinx-coroutines), each paired with the rule that must catch it.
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
