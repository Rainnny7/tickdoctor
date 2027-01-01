/**
 * The made-up report behind "See an example" on the web page. build/web.ts writes it
 * beside the page, so it is never out of date and no real server is in it.
 *
 * It is a server with a bit of everything: villagers that crowd one place, a shop
 * plugin that costs more than it should, a plugin that rewrites items, and one
 * minute in which a backup stops the server.
 *
 * @author Braydon (Rainnny)
 */
import { gzipSync } from 'node:zlib';
import { ENTITIES, IDLE, madeUpReport, madeUpWorld, PARK, TICK, type Stack } from './madeup.ts';
import { encode, type RawReport } from './raw.ts';

const MINUTES = 20;
/** The minute of the backup, from 0. */
const FROZEN = 13;
/** 14:00 on a Saturday in the time zone of most visitors from Europe, so that nothing depends on when it is built. */
const BEGAN = Date.UTC(2026, 2, 14, 13, 0);
const MINUTE_MS = 60_000;
const GIB = 1024 ** 3;
/** spark writes a tick length down every ten seconds. */
const SERIES_STEP_MS = 10_000;

/** Numbers that look random and are the same in every build. */
function numbers(seed: number): () => number {
    let state = seed;
    return () => {
        state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9 >>> 0;
        return ((state ^ (state >>> 13)) >>> 0) / 2 ** 32;
    };
}

/** The same cost in every minute, give or take a tenth. */
function steady(seed: number, cost: number): number[] {
    const next = numbers(seed);
    return Array.from({ length: MINUTES }, () => Math.round(cost * (0.9 + next() * 0.2)));
}

/** A cost that is there in one minute only. */
const once = (cost: number): number[] => Array.from({ length: MINUTES }, (_, minute) => (minute === FROZEN ? cost : 0));

const TIMERS = [...TICK.slice(0, 3), 'org.bukkit.craftbukkit.scheduler.CraftScheduler#mainThreadHeartbeat', 'org.bukkit.craftbukkit.scheduler.CraftTask#run'];
const EVENTS = [
    ...TICK.slice(0, 3), 'net.minecraft.server.network.ServerConnectionListener#tick', 'net.minecraft.network.Connection#tick',
    'org.bukkit.plugin.SimplePluginManager#callEvent', 'org.bukkit.plugin.RegisteredListener#callEvent',
];
const COMMANDS = [
    ...TICK.slice(0, 3), 'net.minecraft.server.network.ServerConnectionListener#tick', 'net.minecraft.network.Connection#tick',
    'org.bukkit.craftbukkit.CraftServer#dispatchCommand', 'org.bukkit.command.SimpleCommandMap#dispatch', 'org.bukkit.command.PluginCommand#execute',
];
const BRAIN = ['net.minecraft.world.entity.LivingEntity#aiStep', 'net.minecraft.world.entity.npc.Villager#customServerAiStep', 'net.minecraft.world.entity.ai.Brain#tick'];
const VILLAGER = [...ENTITIES, 'net.minecraft.world.entity.npc.Villager#tick', ...BRAIN];
const ZOMBIE = [...ENTITIES, 'net.minecraft.world.entity.monster.Zombie#tick', 'net.minecraft.world.entity.LivingEntity#aiStep'];
const PLAYER = [...TICK.slice(0, 3), 'net.minecraft.server.level.ServerPlayer#tick'];
const HOPPER = [...TICK, 'net.minecraft.world.level.Level#tickBlockEntities', 'net.minecraft.world.level.block.entity.HopperBlockEntity#pushItemsTick'];

/** What the tick thread did, in ms of each minute. */
function tickStacks(): Stack[] {
    const costs: Array<[frames: string[], cost: number]> = [
        [[...VILLAGER, 'net.minecraft.world.entity.ai.behavior.AcquirePoi#start', 'net.minecraft.world.entity.ai.village.poi.PoiManager#findAllClosestFirstWithType'], 6100],
        [[...VILLAGER, 'net.minecraft.world.entity.ai.behavior.Behavior#tryStart'], 3300],
        [[...VILLAGER, 'net.minecraft.world.entity.ai.sensing.NearestLivingEntitySensor#doTick'], 2900],
        [[...ZOMBIE, 'net.minecraft.world.entity.ai.goal.GoalSelector#tick'], 1900],
        [[...ENTITIES, 'net.minecraft.world.entity.item.ItemEntity#tick'], 1300],
        [[...ENTITIES, 'net.minecraft.world.entity.animal.Cow#tick', 'net.minecraft.world.entity.LivingEntity#aiStep'], 900],
        [[...ENTITIES, 'net.minecraft.world.entity.animal.Chicken#tick', 'net.minecraft.world.entity.LivingEntity#aiStep'], 700],
        // the shop
        [[...TIMERS, 'com.acme.shop.price.PriceTask#run', 'com.acme.shop.price.PriceBook#refresh', 'com.acme.shop.price.PriceBook#average'], 4700],
        [[...TIMERS, 'com.acme.shop.price.PriceTask#run', 'com.acme.shop.sign.SignUpdater#updateAll', 'org.bukkit.craftbukkit.block.CraftSign#update'], 2400],
        [[...EVENTS, 'com.acme.shop.listener.MoveListener#onMove', 'com.acme.shop.region.RegionIndex#find'], 2900],
        [[...COMMANDS, 'com.acme.shop.command.SellCommand#onCommand', 'com.acme.shop.price.PriceBook#priceOf'], 800],
        // the plugin that rewrites items
        [[...TIMERS, 'com.acme.backpacks.LoreTask#run', 'org.bukkit.craftbukkit.inventory.CraftInventory#setItem', 'org.bukkit.craftbukkit.inventory.CraftItemStack#asNMSCopy'], 1700],
        [[...PLAYER, 'net.minecraft.world.inventory.InventoryMenu#broadcastChanges', 'net.minecraft.world.item.ItemStack#matches', 'net.minecraft.core.component.PatchedDataComponentMap#equals'], 5200],
        [[...PLAYER, 'net.minecraft.world.entity.LivingEntity#travel'], 1900],
        // small ones
        [[...TIMERS, 'com.acme.quests.QuestTimer#run'], 620],
        [[...TIMERS, 'com.acme.holograms.HologramTask#run'], 480],
        [[...EVENTS, 'com.acme.chat.ChatListener#onChat'], 260],
        [[...TIMERS, 'com.acme.antilag.ClearTask#run'], 210],
        // the server itself
        [[...HOPPER, 'net.minecraft.world.level.block.entity.HopperBlockEntity#suckInItems'], 2700],
        [[...TICK, 'net.minecraft.world.ticks.LevelTicks#tick'], 1900],
        [[...TICK, 'net.minecraft.server.level.ServerChunkCache#tick', 'net.minecraft.server.level.ChunkMap#newTrackerTick'], 3100],
        [[...TICK, 'net.minecraft.server.level.ServerChunkCache#tick', 'net.minecraft.world.level.NaturalSpawner#spawnForChunk'], 2300],
        [[...TICK, 'net.minecraft.server.level.ServerLevel#tickChunk'], 1500],
    ];
    return [
        ...costs.map(([frames, cost], i): Stack => [frames, steady(i + 1, cost)]),
        // saving everything at once stops the server for more than two seconds
        [[...TIMERS, 'com.acme.backup.BackupTask#run', 'com.acme.backup.WorldCopier#copyAll', 'java.io.FileOutputStream#write'], once(2280)],
        [IDLE, steady(99, 2600)],
    ];
}

/** Worlds with a trading hall, a farm and ordinary land around them. */
function world(): ReturnType<typeof madeUpWorld> {
    const next = numbers(7);
    const land = (side: number, types: string[]): Array<[number, number, Record<string, number>]> =>
        Array.from({ length: side * side }, (_, i) => [i % side - 4, Math.floor(i / side) - 6, Object.fromEntries(types.map((type) => [type, 1 + Math.floor(next() * 3)]))]);
    return madeUpWorld({
        world: [
            ...land(9, ['minecraft:cow', 'minecraft:chicken', 'minecraft:zombie']),
            [52, -31, { 'minecraft:villager': 148, 'minecraft:iron_golem': 6, 'minecraft:item': 11 }],
            [53, -31, { 'minecraft:villager': 97, 'minecraft:iron_golem': 3, 'minecraft:item': 8 }],
            [-88, 140, { 'minecraft:chicken': 121, 'minecraft:item': 64 }],
        ],
        world_nether: land(5, ['minecraft:zombified_piglin', 'minecraft:magma_cube']),
    }, [{ name: 'maxEntityCramming', default_value: '24', world_values: { world: '200' } }]);
}

/** The report as spark would upload it, before it is packed. */
export function exampleReport(): RawReport {
    const report = madeUpReport({
        minutes: MINUTES,
        threads: {
            'Server thread': tickStacks(),
            'Craft Scheduler Thread - 3 - AcmeShop': [
                [['java.lang.Thread#run', 'org.bukkit.craftbukkit.scheduler.CraftAsyncTask#run', 'com.acme.shop.storage.SaveTask#run', 'com.acme.shop.storage.Database#save'], steady(40, 2100)],
                [['java.lang.Thread#run', 'java.util.concurrent.ThreadPoolExecutor#getTask', ...PARK], steady(41, 57_000)],
            ],
        },
        tps: 17.1,
        medianMs: 57.4,
        p95Ms: 83.2,
        maxMs: 148,
        players: 64,
        cpu: { process: 0.31, system: 0.38 },
        world: world(),
        files: {
            'server.properties': { 'view-distance': 12, 'simulation-distance': 10, 'max-players': 100 },
            'spigot.yml': { 'world-settings': { default: { 'entity-activation-range': { animals: 48, monsters: 48, villagers: 64, 'tick-inactive-villagers': true }, 'merge-radius': { item: 0.5, exp: -1 } } } },
            'bukkit.yml': { 'spawn-limits': { monsters: 90, animals: 20 }, 'ticks-per': { 'monster-spawns': 1 } },
        },
        sources: Object.fromEntries(Object.entries({
            AcmeShop: '3.4.1', AcmeBackpacks: '1.9.0', AcmeQuests: '5.2', AcmeHolograms: '2.0.3', AcmeChat: '4.1', AcmeAntiLag: '1.2', AcmeBackup: '0.8.1',
        }).map(([name, version]) => [name.toLowerCase(), { name, version }])),
        gc: { 'G1 Young Generation': { total: 1840, avg_time: 24, avg_frequency: 11_700 } },
    });
    const metadata = report.metadata!;
    // the one plugin that madeUpReport always has
    delete metadata.sources!['shop'];
    const next = numbers(3);
    const medians = steady(50, 56);
    const longest = steady(51, 136).map((value, minute) => (minute === FROZEN ? 2410 : minute % 6 === 2 ? value + 90 : value));
    const steps = Array.from({ length: MINUTES * MINUTE_MS / SERIES_STEP_MS }, (_, i) => i);
    Object.assign(metadata, { start_time: BEGAN, end_time: BEGAN + MINUTES * MINUTE_MS, number_of_ticks: MINUTES * 1030 });
    Object.assign(metadata.platform_statistics!, {
        tps: { last1m: 17.3, last5m: 17.1, last15m: 16.9, game_target_tps: 20 },
        mspt: {
            last1m: { mean: 58.1, median: 56.8, percentile95: 81.4, max: 139, min: 41 },
            last5m: { mean: 59.6, median: 57.4, percentile95: 83.2, max: 148, min: 40 },
            game_max_ideal_mspt: 50,
        },
        ping: { last15m: { mean: 47, median: 38, percentile95: 126, max: 310, min: 9 } },
        memory: { heap: { used: 7.1 * GIB, committed: 12 * GIB, init: 12 * GIB, max: 12 * GIB } },
    });
    Object.assign(metadata.system_statistics!, {
        cpu: { threads: 12, process_usage: { last1m: 0.31, last15m: 0.3 }, system_usage: { last1m: 0.38, last15m: 0.37 }, model_name: 'Example CPU 12-Thread' },
        memory: { physical: { used: 21 * GIB, total: 32 * GIB } },
        disk: { used: 210 * GIB, total: 480 * GIB },
        os: { arch: 'amd64', name: 'Linux', version: '6.8' },
        java: { vendor: 'Example Vendor', version: '21.0.6', vendor_version: 'Example-21.0.6+7', vm_args: '-Xms12G -Xmx12G -XX:+UseG1GC -XX:MaxGCPauseMillis=50' },
        uptime: 6 * 60 * MINUTE_MS,
        net: {
            eth0: {
                rx_bytes_per_second: { mean: 410_000, median: 400_000, percentile95: 720_000, max: 900_000, min: 200_000 },
                tx_bytes_per_second: { mean: 3_900_000, median: 3_800_000, percentile95: 6_100_000, max: 8_000_000, min: 2_000_000 },
                rx_packets_per_second: { mean: 2900, median: 2850, percentile95: 4100, max: 5000, min: 1500 },
                tx_packets_per_second: { mean: 6400, median: 6300, percentile95: 9200, max: 11_000, min: 3000 },
            },
        },
    });
    metadata.metrics = {
        tick_duration: {
            start_timestamp_ms: BEGAN,
            timestamp_deltas_ms: steps.map((i) => (i ? SERIES_STEP_MS : 0)),
            values: steps.map((i) => {
                const minute = Math.floor(i * SERIES_STEP_MS / MINUTE_MS);
                const long = minute === FROZEN && i % 6 === 2 ? 2410 : i % 12 === 4 ? 205 + next() * 20 : 92 + next() * 30;
                return { mean: 58, median: medians[minute]!, percentile95: 80, max: long, min: 40 };
            }),
        },
    };
    const windows = Array.from({ length: MINUTES }, (_, minute) => BEGAN / MINUTE_MS + minute);
    return {
        ...report,
        time_windows: windows,
        time_window_statistics: Object.fromEntries(windows.map((id, minute) => [id, {
            ticks: minute === FROZEN ? 972 : 1030 + Math.round(next() * 20),
            tps: minute === FROZEN ? 15.8 : 16.9 + next() * 0.6,
            mspt_median: medians[minute]!,
            mspt_max: longest[minute]!,
            players: 58 + Math.round(minute / 3),
            entities: 900 + Math.round(next() * 40),
            tile_entities: 2100,
            chunks: 5400 + Math.round(next() * 200),
            cpu_process: 0.3,
            cpu_system: 0.37,
            start_time: id * MINUTE_MS,
            end_time: (id + 1) * MINUTE_MS,
            duration: MINUTE_MS,
        }])),
        class_sources: Object.fromEntries(Object.entries({
            AcmeShop: ['price.PriceTask', 'price.PriceBook', 'sign.SignUpdater', 'listener.MoveListener', 'region.RegionIndex', 'command.SellCommand', 'storage.SaveTask', 'storage.Database'].map((name) => `shop.${name}`),
            AcmeBackpacks: ['backpacks.LoreTask'],
            AcmeQuests: ['quests.QuestTimer'],
            AcmeHolograms: ['holograms.HologramTask'],
            AcmeChat: ['chat.ChatListener'],
            AcmeAntiLag: ['antilag.ClearTask'],
            AcmeBackup: ['backup.BackupTask', 'backup.WorldCopier'],
        }).flatMap(([plugin, classes]) => classes.map((name) => [`com.acme.${name}`, plugin]))),
    };
}

/** The file that the page opens, packed as spark packs its own. */
export const exampleFile = (): Uint8Array => gzipSync(encode('spark.SamplerData', exampleReport()), { level: 9 });
