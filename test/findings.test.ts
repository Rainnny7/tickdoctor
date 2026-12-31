/**
 * The ranked problems of made-up profiles whose answers were worked out by hand.
 *
 * @author Braydon (Rainnny)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildClassifier } from '../src/core/classify/attribute.ts';
import { findProblems, ownCostText, renderProblems, type FindingsResult, type ProblemGroup } from '../src/core/findings/index.ts';
import { PACKS, resolveRules } from '../src/rules/index.ts';
import { buildIndex, sourceLookup } from '../src/source/source.ts';
import { ENTITIES, IDLE, madeUp, PARK, problemsOf, SHOP, TICK, ZOMBIE, type Stack } from './support/madeup.ts';
import { projectConfig } from './support/profiles.ts';

const POI = 'net.minecraft.world.entity.ai.village.poi.PoiManager';
const MONITOR = ['libjvm.so#ObjectMonitor::enter', 'libc.so.6#__futex_abstimed_wait_common'];
const SPAWNING = [...TICK, 'net.minecraft.world.level.NaturalSpawner#spawnForChunk'];

/** Rows as `[title, percent]`, for comparing whole lists. */
const rows = (group: ProblemGroup | null): Array<[string, number]> =>
    group!.problems.map((problem) => [problem.title, Math.round(problem.cost.percent * 10) / 10]);

function assertAddsUp(result: FindingsResult): void {
    for (const group of [result.main, ...result.others]) {
        if (group) {
            const listed = group.problems.reduce((all, problem) => all + problem.cost.percent, 0);
            assert.ok(Math.abs(listed + group.unexplained.percent - 100) < 1e-6, `${group.label}: ${listed} + ${group.unexplained.percent}`);
        }
    }
}

test('a healthy server gets a cost list that does not call anything a problem', async () => {
    const result = await problemsOf({ stacks: [[ZOMBIE, 6000], [SPAWNING, 4000], [IDLE, 50_000]] });
    assert.equal(result.verdict.level, 'healthy');
    assert.match(result.main!.title, /no problem found/);
    // idle time is not part of the 10 s
    assert.deepEqual(rows(result.main), [['Entities: Zombie', 60], ['Mob spawning', 40]]);
    // 6000 ms over 1200 ticks
    assert.equal(result.main!.problems[0]!.cost.msPerTick, 5);
    assert.equal(result.main!.problems[0]!.evidence.samples, 1500);
});

test('too few busy samples: no ranking, and the command that gets enough', async () => {
    // 1996 ms at one sample per 4 ms is 499 samples, one short
    const result = await problemsOf({ stacks: [[ZOMBIE, 1996], [IDLE, 58_000]] });
    assert.equal(result.answerable.ok, false);
    assert.equal(result.main, null);
    assert.match(result.answerable.message!, /499 samples/);
    assert.match(result.answerable.capture!.command, /^\/spark profiler start --timeout \d+$/);
    assert.equal((await problemsOf({ stacks: [[ZOMBIE, 2000]] })).answerable.ok, true);
});

test('the verdict follows the tick times and points to a recording of the slow ticks', async () => {
    const stacks: Stack[] = [[ZOMBIE, 10_000]];
    const overloaded = await problemsOf({ stacks, tps: 14, medianMs: 70, p95Ms: 90, maxMs: 200 });
    assert.equal(overloaded.verdict.level, 'overloaded');

    const spikes = await problemsOf({ stacks, tps: 19.8, medianMs: 20, p95Ms: 90, maxMs: 900 });
    assert.equal(spikes.verdict.level, 'spikes');
    assert.match(spikes.verdict.capture!.command, /--only-ticks-over 100/);

    const captured = await problemsOf({ stacks, tps: 19.8, medianMs: 20, p95Ms: 90, maxMs: 900, ticksOver: { ms: 100, included: 40 } });
    assert.equal(captured.verdict.capture, null, 'this recording already holds only the slow ticks');
    assert.equal(captured.main!.problems[0]!.cost.msPerTick, 250, '10 s over the 40 recorded ticks');
    assert.ok(captured.limits.some((limit) => /Only ticks over 100 ms/.test(limit)));
});

test('locks on one class are one problem with its sites, whichever kind of lock', async () => {
    const result = await problemsOf({
        stacks: [
            [[...ZOMBIE, `${POI}#getInRange`, ...MONITOR], 3000],
            [[...TICK, 'net.minecraft.server.level.ChunkMap#tick', `${POI}#tick`, 'java.util.concurrent.locks.ReentrantLock#lock', 'java.util.concurrent.locks.AbstractQueuedSynchronizer#acquire', ...PARK], 1000],
            [ZOMBIE, 6000],
        ],
    });
    assert.deepEqual(rows(result.main), [['Entities: Zombie', 60], ['Threads queue for one lock in PoiManager', 40]]);
    const lock = result.main!.problems[1]!;
    assert.equal(lock.rule, 'lock-contention');
    assert.deepEqual(lock.evidence.sites, [{ name: 'PoiManager#getInRange', percentOfProblem: 75 }, { name: 'PoiManager#tick', percentOfProblem: 25 }]);
    assert.deepEqual(lock.evidence.callers.map(({ name }) => name), ['Zombie#tick', 'ChunkMap#tick']);
    assertAddsUp(result);
});

test('a chunk loaded during the tick names the plugin code that asked for it', async () => {
    const load = [...TICK, 'org.bukkit.plugin.RegisteredListener#callEvent', 'com.shop.MoveListener#onMove', 'org.bukkit.craftbukkit.CraftWorld#getChunkAt',
        'net.minecraft.server.level.ServerChunkCache#getChunk', 'net.minecraft.server.level.ServerChunkCache#syncLoad', 'net.minecraft.util.thread.BlockableEventLoop#managedBlock', ...PARK];
    const [problem] = (await problemsOf({ stacks: [[load, 8000], [ZOMBIE, 2000]], tps: 14 })).main!.problems;
    assert.equal(problem!.title, 'Shop waits for chunks to load during the tick');
    assert.deepEqual(problem!.owner, { type: 'plugin', name: 'Shop' });
    assert.equal(problem!.evidence.callers[0]!.name, 'MoveListener#onMove');
    assert.match(problem!.advice[1]!.text, /newer Shop \(you run 2\.0\)/, 'an owner cannot change the code of someone else');
});

test('a plugin owns the server work it asks for, and no sample is counted twice', async () => {
    const result = await problemsOf({
        stacks: [
            [SHOP, 1000],
            [[...SHOP, 'net.minecraft.server.level.ServerLevel#getEntities'], 3000],
            // a query to the database, still Shop's, but a problem of its own
            [[...SHOP, 'com.zaxxer.hikari.pool.HikariPool#getConnection', ...PARK], 4000],
            [[...TICK, 'net.minecraft.server.level.ServerLevel#getEntities'], 2000],
        ],
    });
    assert.deepEqual(rows(result.main).slice(0, 2), [['Shop waits for the database during the tick', 40], ['Shop and the server work it triggers', 40]]);
    assert.deepEqual(rows(result.main)[2], ['ServerLevel#getEntities', 20], "only the call that was not Shop's");
    assert.equal(result.main!.unexplained.percent, 0);
    assertAddsUp(result);
});

test('a plugin has its own cost beside the server work it triggers', async () => {
    const entities = [...SHOP, 'net.minecraft.server.level.ServerLevel#getEntities'];
    const result = await problemsOf({
        ticks: 1000,
        stacks: [
            [SHOP, 1000],
            // a library the plugin calls is its own doing, also when the JDK is in between
            [[...SHOP, 'java.util.ArrayList#sort', 'com.google.gson.Gson#toJson'], 2000],
            [entities, 3000],
            [[...entities, 'java.util.ArrayList#add'], 500],
            // the server asks the plugin back
            [[...entities, 'com.shop.MoveListener#test'], 1500],
            [ZOMBIE, 2000],
        ],
    });
    const shop = result.main!.problems.find(({ id }) => id === 'plugin:Shop')!;
    assert.equal(shop.cost.percent, 80);
    assert.deepEqual(shop.ownCost, { percent: 45, msPerTick: 4.5 });
    const text = renderProblems(result).replace(/\s+/g, ' ');
    assert.match(text, /80\.0% Shop and the server work it triggers \(8\.0 ms per tick\)/);
    assert.match(text, /own code 45\.0% \(4\.5 ms per tick\), with the server work it triggers 80\.0% \(8\.0 ms per tick\)/);
    assert.match(shop.brief, /Of that, 45\.0% \(4\.50 ms per tick\) is its own: .*The rest is server work it triggers\./);
    assert.ok(result.main!.problems.filter(({ kind }) => kind !== 'plugin').every(({ ownCost }) => ownCost === null));

    const alone = (await problemsOf({ stacks: [[SHOP, 5000], [ZOMBIE, 5000]] })).main!.problems.find(({ id }) => id === 'plugin:Shop')!;
    assert.match(alone.brief, /All of that is its own/);
    assert.equal(ownCostText(alone.cost, alone.ownCost), null, 'one figure is enough when both are the same');
});

test('rows and the unexplained rest add up to 100%', async () => {
    const small = Array.from({ length: 30 }, (_, i): Stack => [[...TICK, `net.minecraft.world.Part${i}#work`], 200]);
    const many = Array.from({ length: 12 }, (_, i): Stack => [[...TICK, `net.minecraft.world.Large${i}#work`], 1000 + i]);
    const result = await problemsOf({ stacks: [...small, ...many, [[...TICK, 'com.tiny.One#run'], 300], [[...TICK, 'com.tiny.Two#run'], 400]] });
    assert.equal(result.main!.problems.length, 8, 'at most eight rows');
    assert.ok(result.main!.problems.every((problem) => problem.cost.percent >= 3));
    assert.ok(result.main!.unexplained.percent > 40);
    assertAddsUp(result);
});

test('many small costs rank below one clear cause of about the same size', async () => {
    const types = ['Cow', 'Pig', 'Bat', 'Zombie'].map((name): Stack => [[...ENTITIES, `net.minecraft.world.entity.${name}#tick`], 1000]);
    const result = await problemsOf({ stacks: [...types, [SHOP, 3000], [SPAWNING, 3000]] });
    assert.equal(rows(result.main).at(-1)![0], 'Entities, spread over many types');
    assert.equal(rows(result.main).at(-1)![1], 40);
    assert.match(renderProblems(result), /rank lower than their size/);
});

test('several tick threads: one list over all of them, without figures per tick', async () => {
    const REGION = ['java.lang.Thread#run', 'io.papermc.paper.threadedregions.TickRegionScheduler$RegionScheduleHandle#runTick', 'net.minecraft.server.level.ServerLevel#tick'];
    const spawn = [...REGION, 'net.minecraft.world.level.NaturalSpawner#spawnForChunk'];
    const global = [...REGION.slice(0, 2), 'io.papermc.paper.threadedregions.scheduler.FoliaGlobalRegionScheduler$GlobalScheduledTask#run', 'com.shop.PriceTask#run'];
    const result = await problemsOf({
        platform: 'Folia', ticks: 0,
        threads: { 'Folia Region Scheduler Thread #1': [[spawn, 6000]], 'Folia Region Scheduler Thread #2': [[spawn, 2000], [global, 2000]] },
    });
    assert.deepEqual(rows(result.main), [['Mob spawning', 80], ['Shop and the server work it triggers', 20]]);
    assert.equal(result.main!.threadCount, 2);
    assert.equal(result.main!.problems[0]!.cost.msPerTick, null);
    assert.ok(result.main!.notes.some((note) => /several threads tick/.test(note)));
    assert.doesNotMatch(JSON.stringify(result), /every region waits/);
});

test('other threads with heavy load are listed apart from the tick', async () => {
    const WORKER = ['java.lang.Thread#run', 'ca.spottedleaf.concurrentutil.executor.thread.PrioritisedThreadPool$PrioritisedThread#run'];
    const generate = [...WORKER, 'net.minecraft.world.level.levelgen.NoiseBasedChunkGenerator#fillFromNoise'];
    const threads = { 'Server thread': [[ZOMBIE, 10_000]] as Stack[], 'Tuinity Chunk System Worker #1': [[generate, 45_000]] as Stack[] };
    const result = await problemsOf({ threads });
    assert.deepEqual(rows(result.main), [['Entities: Zombie', 100]], 'the larger load of the workers takes nothing from the share');
    assert.equal(result.others.length, 1);
    assert.equal(result.others[0]!.averageBusyThreads, 0.75);
    assert.ok(result.others[0]!.notes.some((note) => /does not slow it directly/.test(note)));
    assertAddsUp(result);

    const light = await problemsOf({ threads: { ...threads, 'Tuinity Chunk System Worker #1': [[generate, 6000]] } });
    assert.equal(light.others.length, 0, 'a tenth of one processor thread is not heavy');
});

test("the Java sampler's rows admit that work may be waiting", async () => {
    const result = await problemsOf({ engine: 'JAVA', stacks: [[[...TICK, `${POI}#tick`], 10_000]] });
    assert.equal(result.main!.problems[0]!.confidence.level, 'medium');
    assert.ok(result.limits.some((limit) => /lock/.test(limit)));
});

test('an allocation report ranks bytes and never mentions time', async () => {
    const MEGABYTE = 1024 ** 2;
    const result = await problemsOf({
        mode: 'ALLOCATION', interval: 524_287, stacks: [[ZOMBIE, 600 * MEGABYTE], [SHOP, 1800 * MEGABYTE]],
    });
    assert.equal(result.measure, 'allocation');
    const { cost } = result.main!.problems[0]!;
    // 1800 MB in one minute of 1200 ticks
    assert.deepEqual([cost.percent, cost.megabytesPerSecond, cost.megabytesPerTick, cost.totalMs, cost.msPerTick], [75, 30, 1.5, null, null]);
    assert.match(renderProblems(result), /30\.0 MB\/s, 1\.5\d? MB per tick/);
    assert.doesNotMatch(renderProblems(result), /ms per tick|time they were busy/);
});

test('a lock report ranks waiting, and says when there is too little to matter', async () => {
    const stacks = (scale: number): Stack[] => [[[...TICK, `${POI}#tick`], 9 * scale], [[...ZOMBIE, 'net.minecraft.world.level.Level#getEntities'], scale]];
    const result = await problemsOf({ mode: 'LOCK', interval: 10_000, stacks: stacks(1000) });
    assert.equal(result.measure, 'lock-wait');
    assert.deepEqual(rows(result.main), [['Threads queue for one lock in PoiManager', 90], ['Threads queue for one lock in Level', 10]]);
    assert.equal(result.main!.problems[0]!.evidence.samples, null, 'the interval of a lock report is a threshold, not a rate');
    assert.equal((await problemsOf({ mode: 'LOCK', stacks: stacks(10) })).answerable.ok, false);
});

test('changes players would notice come last, with their effect and the way back', async () => {
    const lagging = { stacks: [[SPAWNING, 10_000]] as Stack[], tps: 14, medianMs: 70, files: { 'bukkit.yml': { 'spawn-limits': { monsters: 70 }, 'ticks-per': { 'monster-spawns': 1 } } } };
    const spawning = (await problemsOf(lagging)).main!.problems[0]!;
    assert.equal(spawning.advice[0]!.gameplay, null);
    assert.match(spawning.advice.at(-1)!.gameplay!.effect, /fewer monsters/);
    assert.ok(spawning.advice.at(-1)!.gameplay!.undo);
    const text = renderProblems(await problemsOf(lagging)).replace(/\s+/g, ' ');
    assert.match(text, /Players notice: fewer monsters.*To undo, /);

    const modded = (await problemsOf({ platform: 'Fabric', stacks: [[SPAWNING, 10_000]] })).main!.problems[0]!;
    assert.doesNotMatch(JSON.stringify(modded.advice), /bukkit\.yml|spigot\.yml/, 'files this server does not have');
});

test('a rule explains one problem at most, and only when it matches most of it', async () => {
    const sort = 'java.util.regex.Pattern#compile';
    const result = await problemsOf({
        stacks: [[[...SHOP, sort], 5000], [SHOP, 1000], [[...TICK, 'com.tiny.One#run', sort], 3000], [[...TICK, 'com.tiny.One#run'], 1000]],
    });
    assert.deepEqual(result.main!.problems.map((problem) => problem.rule), ['regex-recompile', null]);

    const minor = await problemsOf({ stacks: [[[...SHOP, sort], 4000], [SHOP, 6000]] });
    assert.equal(minor.main!.problems[0]!.rule, null, '40% is not most of it');
});

test('a mod that wraps the game is not blamed for the game beneath it', async () => {
    const wrapped = [...TICK, 'net.minecraft.server.level.ServerLevel#wrapOperation$abc000$shop$tickThings', 'com.shop.PriceTask#run'];
    const result = await problemsOf({
        platform: 'Fabric',
        stacks: [[[...wrapped, 'net.minecraft.server.level.ServerLevel#mixinextras$bridge$original$12', 'net.minecraft.world.level.NaturalSpawner#spawnForChunk'], 8000], [wrapped, 2000]],
    });
    assert.deepEqual(rows(result.main), [['Mob spawning', 80], ['Shop and the server work it triggers', 20]]);
});

test('causes no call stack shows are listed apart, in their own units', async () => {
    const result = await problemsOf({
        stacks: [[ZOMBIE, 10_000]], tps: 18.5, medianMs: 20, p95Ms: 40, maxMs: 1500,
        gc: { 'G1 Old Generation': { total: 12, avg_time: 900, avg_frequency: 300_000 } },
    });
    const [cause] = result.machine;
    assert.equal(cause!.id, 'full-collections');
    assert.equal(cause!.likelyCause, true);
    assert.match(cause!.title, /900 ms/);
    assert.match(renderProblems(result), /More likely the cause/);
});

test('a pause of the recording never goes with the count or interval since the start', async () => {
    const often = { total: 3499, avg_time: 29, avg_frequency: 1000 };
    const long = await problemsOf({
        stacks: [[ZOMBIE, 10_000]],
        gc: { 'G1 Young Generation': often }, recentGc: { 'G1 Young Generation': { total: 5, avg_time: 95, avg_frequency: 1000 } },
    });
    assert.equal(long.machine[0]!.title, 'Java stopped the server for 95 ms at a time during the recording to clean memory');
    assert.match(long.machine[0]!.detail, /Since the server started: 3,499 times, about every second, 29 ms on average\.$/);

    const recent = await problemsOf({
        stacks: [[ZOMBIE, 10_000]],
        gc: { 'G1 Young Generation': { total: 4000, avg_time: 20, avg_frequency: 880 } },
        recentGc: { 'G1 Young Generation': { total: 5, avg_time: 49, avg_frequency: 880 } },
    });
    assert.equal(recent.machine.length, 0, '49 of 880 ms would pass 5%, but those 49 ms do not belong to that interval');

    const steady = await problemsOf({ stacks: [[ZOMBIE, 10_000]], gc: { 'G1 Young Generation': { total: 4500, avg_time: 48, avg_frequency: 752 } } });
    assert.match(steady.machine[0]!.title, /^Java spent 6% /, '48 of every 800 ms');
});

test('a game client is not judged or advised like a server', async () => {
    const options = { type: 'CLIENT', platform: 'Fabric', stacks: [[SPAWNING, 6000], [[...TICK, 'net.minecraft.world.level.Level#getChunk'], 4000]] as Stack[] } as const;
    for (const [figures, level] of [[{}, 'healthy'], [{ medianMs: 70 }, 'overloaded'], [{ maxMs: 900 }, 'spikes']] as const) {
        const { verdict } = await problemsOf({ ...options, ...figures });
        assert.equal(verdict.level, level);
        assert.match(verdict.headline, /the game's built-in server .*from a game client.*frame rate cannot be judged/);
        assert.match(verdict.reasons.at(-1)!, /built-in server/);
    }
    const result = await problemsOf(options);
    assert.deepEqual(result.main!.problems.map((problem) => problem.owner), new Array(2).fill({ type: 'server', name: 'the game itself' }));
    assert.doesNotMatch(renderProblems(result), /server software|chunk loaders|bukkit|with players|the server keeps up/i);
});

test('a single player world is a game client, though spark calls it a server', async () => {
    const { verdict } = await problemsOf({ type: 'SERVER', platform: 'Fabric', threads: { 'Render thread': [[SPAWNING, 6000]], 'Server thread': [[SPAWNING, 6000]] } });
    assert.match(verdict.headline, /from a game client/);
});

test('work between ticks gets no figure per tick, and says so', async () => {
    const queued = [...IDLE.slice(0, 3), 'net.minecraft.server.MinecraftServer#pollTask', 'net.minecraft.world.level.chunk.ChunkGenerator#buildSurface'];
    // 12 s over 1200 ticks is 10 ms, against the 2 ms the server measured
    const stacks: Stack[] = [[queued, 9000], [[...TICK, 'net.minecraft.world.level.chunk.ChunkGenerator#buildSurface'], 1000], [ZOMBIE, 2000]];
    const result = await problemsOf({ medianMs: 2, stacks });
    assert.ok(result.main!.problems.every((problem) => problem.cost.msPerTick === null));
    assert.ok(result.main!.notes.some((note) => /75% of this work ran between ticks/.test(note)));
    assert.deepEqual(result.main!.problems.map((problem) => problem.evidence.betweenTicksPercent), [90, 0]);
    assert.match(renderProblems(result), /when: +90% of it ran between ticks/);

    const fitting = await problemsOf({ medianMs: 9, stacks });
    assert.equal(fitting.main!.problems[0]!.cost.msPerTick! > 8, true, '10 ms beside a measured 9 ms fits');
});

test('a plugin row lists the steps of the server that led to it', async () => {
    const menu = [...TICK, 'net.minecraft.network.protocol.PacketUtils#run', 'net.minecraft.server.level.ServerPlayerGameMode#useItemOn',
        'net.minecraft.server.level.ServerPlayer#openMenu', 'net.minecraft.world.level.storage.loot.LootTable#fill', 'java.util.function.Consumer#accept',
        'net.minecraft.world.level.chunk.ChunkGenerator#findNearestMapStructure', 'com.shop.PriceTask#run'];
    const result = await problemsOf({ stacks: [[[...menu, 'net.minecraft.world.level.levelgen.Noise#sample'], 8000], [SHOP, 2000]] });
    assert.deepEqual(result.main!.problems[0]!.evidence.callers, [
        'ServerPlayerGameMode#useItemOn', 'ServerPlayer#openMenu', 'LootTable#fill', 'ChunkGenerator#findNearestMapStructure',
    ].map((name) => ({ name, percentOfProblem: 80 })));
    assert.match(renderProblems(result).replace(/\s+/g, ' '), /led to by: ServerPlayerGameMode#useItemOn > ServerPlayer#openMenu > .*\(80% of it came this way\)/);

    // Forge names say nothing, and a method calling its parent's version is one step
    const forge = [...TICK, 'net.minecraft.world.entity.player.Player#m_8119_', 'net.minecraft.world.entity.LivingEntity#m_8119_', 'net.minecraft.world.entity.Entity#m_6478_', 'com.shop.PriceTask#run'];
    const [obfuscated] = (await problemsOf({ platform: 'Forge', stacks: [[forge, 10_000]] })).main!.problems;
    assert.deepEqual(obfuscated!.evidence.callers.map(({ name }) => name), ['Player', 'Entity']);

    const mixed = await problemsOf({ stacks: [[menu, 5000], [SHOP, 5000]] });
    assert.deepEqual(mixed.main!.problems[0]!.evidence.callers, [], 'half of it is not most of it');
});

test('only your own code gets a fix in code', async () => {
    const parse = 'net.kyori.adventure.text.minimessage.MiniMessageImpl#deserialize';
    const stacks: Stack[] = [[[...TICK, 'net.minecraft.world.level.Level#getText', parse], 10_000]];
    const server = (await problemsOf({ stacks })).main!.problems[0]!;
    const plugin = (await problemsOf({ stacks: [[[...SHOP, parse], 10_000]] })).main!.problems[0]!;
    const { fixes, why } = resolveRules(Object.keys(PACKS)).find((rule) => rule.id === 'minimessage-per-tick')!;
    for (const problem of [server, plugin]) {
        assert.equal(problem.rule, 'minimessage-per-tick');
        assert.ok(!problem.advice.some(({ text }) => text.includes(fixes.developer!)) && problem.explanation !== why);
    }
    assert.match(server.advice.map(({ text }) => text).join(' '), /server software/);
    assert.match(plugin.advice[0]!.text, new RegExp(fixes.owner!), 'what the owner can do comes first');
    assert.match(plugin.advice[1]!.text, /newer Shop/);
    assert.ok(!server.advice.some(({ text }) => text === fixes.owner), 'it speaks of a plugin, and none is involved');
    assert.deepEqual(plugin.developer!.change, [fixes.developer]);
    assert.equal(plugin.developer!.why, why);
});

test('one thread is spoken of as one', async () => {
    assert.match(renderProblems(await problemsOf({ stacks: [[ZOMBIE, 10_000]] })), /on the tick thread .*in % of the time it was busy/);
    const two = { 'Server thread': [[ZOMBIE, 10_000]] as Stack[], 'Paper Common Worker #1': [[['com.example.Work#a'], 25_000]] as Stack[], 'Paper Common Worker #2': [[['com.example.Work#a'], 25_000]] as Stack[] };
    assert.match(renderProblems(await problemsOf({ threads: two })), /threads, in % of the time they were busy/);
});

test("spark's own cost is a note, not a problem", async () => {
    const result = await problemsOf({ stacks: [[ZOMBIE, 9500], [[...TICK, 'me.lucko.spark.common.SparkPlatform#work'], 500]] });
    assert.deepEqual(rows(result.main), [['Entities: Zombie', 95]]);
    assertAddsUp(result);
});

test('whether a cost is there every minute decides how sure the row is', async () => {
    const minutes = 5;
    const result = await problemsOf({ minutes, stacks: [[ZOMBIE, new Array(minutes).fill(5000)], [SHOP, [20_000, 0, 0, 0, 0]]] });
    const shop = result.main!.problems.find((problem) => problem.owner.name === 'Shop')!;
    assert.deepEqual([shop.evidence.windows!.present, shop.evidence.windows!.of], [1, 5]);
    assert.equal(shop.confidence.level, 'medium');
});

test('your own code comes with file and line, and the rule that explains it', async () => {
    const model = madeUp({ stacks: [[[...TICK, 'com.example.menu.MenuUtils#buildLore', 'net.kyori.adventure.text.minimessage.MiniMessageImpl#deserialize'], 10_000]] });
    const config = projectConfig();
    const result = await findProblems({
        model, environment: null,
        classifier: buildClassifier(config, model.classSources),
        rules: resolveRules(Object.keys(PACKS)),
        source: sourceLookup(config, await buildIndex(config)),
    });
    const [problem] = result.main!.problems;
    assert.deepEqual(problem!.owner, { type: 'yours', name: 'example' });
    assert.equal(problem!.rule, 'minimessage-per-tick');
    assert.match(problem!.source[0]!.file, /^example\/.*MenuUtils\.groovy$/, 'not the path on this computer');
    assert.equal(problem!.source[0]!.line, 11);
    assert.match(renderProblems(result), /\[your code\]/);
});

test('the result survives JSON and the text cannot steer a terminal', async () => {
    const result = await problemsOf({ stacks: [[[...TICK, 'net.minecraft.Evil\u001b[31m#wo\u202erk'], 10_000]] });
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
    assert.doesNotMatch(renderProblems(result), /[\u001b\u202e]/);
});
