/**
 * Plain names for the parts of a Minecraft server.
 *
 * The call tree of a tick starts with frames that only hand work on. Naming one
 * of them as a problem helps nobody, so those are passed through, and some of
 * them say what the work beneath is part of. The frames that do one recognisable
 * job are named as areas instead. Anything not listed here still gets ranked,
 * under its method name.
 *
 * Methods are listed by their Mojang names, plus the SRG (`m_`, `func_`) and
 * intermediary (`method_`) names of modded servers for the common ones.
 *
 * @author Braydon (Rainnny)
 */
import { NESTED_PROXY_AREAS, PROXY_AREAS, PROXY_CONTEXTS } from './proxy/areas.ts';
import type { Advice } from './types.ts';

/** What a server owner should know about one area. Its settings are in settings/dials.ts. */
export interface AreaGuide {
    title: string;
    explanation: string;
    advice: Advice[];
}

const safe = (text: string): Advice => ({ text, gameplay: null, from: null });

export const AREAS = {
    ...PROXY_AREAS,
    'mob-spawning': {
        title: 'Mob spawning',
        explanation: 'The server looks for places to spawn mobs around every player, and counts the mobs that already exist to respect the limits.',
        advice: [
            safe('Check whether farms or chunk loaders keep many chunks active. Every active chunk is tried for spawning.'),
        ],
    },
    'random-ticks': {
        title: 'Random block ticks (crops, grass, leaves, fire)',
        explanation: 'Each loaded chunk near a player updates a few random blocks per tick. The cost follows the number of loaded chunks.',
        advice: [
            safe('Check that the randomTickSpeed game rule is at its default. A raised value multiplies this cost.'),
        ],
    },
    'scheduled-ticks': {
        title: 'Scheduled block ticks (redstone, water, lava)',
        explanation: 'Blocks that asked to be updated, mostly redstone clocks and flowing liquids.',
        advice: [safe('Look for redstone clocks and large liquid flows that never stop. This report does not say where they are.')],
    },
    'chunk-unloading': {
        title: 'Unloading chunks',
        explanation: 'Chunks that nobody needs any more are packed up and saved. Many at once means players move fast or something keeps loading chunks briefly.',
        advice: [safe('Look for a plugin or mod that loads chunks for a moment, such as random teleport or map rendering, and pre-generate the world so exploring costs less.')],
    },
    'chunk-sending': {
        title: 'Loading and sending chunks for players',
        explanation: 'The server works out which chunks each player should see and sends them.',
        advice: [
            safe('Pre-generate the world, so chunks only need loading.'),
        ],
    },
    'entity-tracking': {
        title: 'Sending entity updates to players',
        explanation: 'For each entity the server checks which players are near and sends them its changes. The cost is entities times nearby players.',
        advice: [
            safe('Look for spots with many entities and many players together, and for plugins that change display entities every tick.'),
        ],
    },
    players: {
        title: 'Updating the players themselves',
        explanation: 'Movement, effects, hunger and the inventory of each player, every tick. The cost follows the number of players.',
        advice: [safe('See which part is the largest. An effect, enchantment or attribute added by a plugin or mod is the usual surprise.')],
    },
    'item-comparison': {
        title: 'Comparing items to see whether they changed',
        explanation: 'Every tick the server compares every inventory slot of every player with what it held before. Since Minecraft 1.20.5 that is nearly free, until something replaces an item by an equal copy. From then on the whole item, with its name and description, is compared again every tick.',
        advice: [
            safe('Look for what rewrites items that did not change: menus that set the same buttons again, plugins that convert items as players receive or hold them, and timers that refresh items. It should set an item only when it differs.'),
            safe('To find out which, record once while nobody has a menu open, then on a test server without one suspect at a time. This row shrinks when the right one is gone.'),
        ],
    },
    advancements: {
        title: 'Checking advancements',
        explanation: 'Each time an item in an inventory changes, the server tests every advancement and recipe the player does not have yet. Other actions of players do the same for theirs.',
        advice: [
            safe('Look for plugins that change items in inventories all the time, such as a counter or timer in the item text. Each change starts all these tests again.'),
            safe('Data packs with many advancements make each test longer.'),
        ],
    },
    'inventory-sync': {
        title: 'Keeping player inventories up to date',
        explanation: 'Every tick the server goes through each slot of the inventory or menu a player has open, and sends what changed.',
        advice: [safe('Look for menus that are open for long and refresh all their buttons on a timer.')],
    },
    explosions: {
        title: 'Explosions',
        explanation: 'Every explosion traces rays through the blocks around it and checks each entity in range.',
        advice: [safe('Find out what explodes so often. Many at the same spot, such as TNT machines, are the usual reason.')],
    },
    saving: {
        title: 'Saving the world and players',
        explanation: 'Worlds, players and mod data are written during the tick, so everything stops until it is done.',
        advice: [safe('See which part is the largest. Large data files written in one go are the usual reason. On a slow disk they take longer.')],
    },
    'command-list': {
        title: 'Building the command list for players',
        explanation: 'The whole command list is walked and permission-checked for each player it is sent to.',
        advice: [safe('Look for a plugin that refreshes commands or permissions on a timer. It should do so only for a player whose permissions changed.')],
    },
    'data-pack-functions': {
        title: 'Functions of data packs',
        explanation: 'Data packs can run commands at the start of every tick.',
        advice: [safe('Turn data packs off one at a time, and record again after each.')],
    },
} satisfies Record<string, AreaGuide>;

export type AreaId = keyof typeof AREAS;

/**
 * Areas that lie inside others and are called from several of them. Each gets a
 * row over all its callers when it is large enough, the most specific one first,
 * and stays part of its callers otherwise.
 */
export const NESTED_AREAS = ['item-comparison', 'advancements', ...NESTED_PROXY_AREAS] as const satisfies readonly AreaId[];

/** What passed-through frames say about the work beneath them. */
export const CONTEXTS = {
    ...PROXY_CONTEXTS,
    entities: {
        title: 'Entities',
        rest: 'Entities, spread over many types',
        explanation: 'Mobs, items and other entities are updated one by one every tick, so the cost follows how many are loaded.',
        advice: [
            safe('Count entities per type and find where they gather. Farms and forgotten item piles are the usual places.'),
        ],
    },
    'block-entities': {
        title: 'Block entities',
        rest: 'Block entities, spread over many types (hoppers, furnaces, machines)',
        explanation: 'Blocks with their own behaviour, such as hoppers and machines, are updated every tick.',
        advice: [safe('Find the chunks with the most of them. Long hopper lines and large machine rooms are the usual reason.')],
    },
    packets: {
        title: 'Player actions',
        rest: 'Handling what players do, spread over many actions',
        explanation: 'Moves, clicks and other actions sent by players are handled during the tick.',
        advice: [safe('This grows with the number of players. Check whether one action in the list stands out.')],
    },
    events: {
        title: 'Plugin events',
        rest: 'Running event listeners',
        explanation: 'The server announces something that happened, and every listener of a plugin or mod runs in turn.',
        advice: [safe('Listeners of very frequent events, such as player movement, should return early when there is nothing to do.')],
    },
    tasks: {
        title: 'Queued server tasks',
        rest: 'Queued server tasks, many small ones',
        explanation: 'Small jobs handed to the tick thread by chunk loading, the network and plugins.',
        advice: [safe('Nothing here stands out on its own.')],
    },
    'chunk-ticking': {
        title: 'Chunk updates',
        rest: 'Keeping loaded chunks going, many small jobs',
        explanation: 'Housekeeping for every loaded chunk. The cost follows how many chunks are loaded.',
        advice: [
            safe('Look for chunk loaders and plugins that keep areas loaded without players.'),
        ],
    },
    saving: { rest: 'Saving the world and players, many small parts', ...AREAS.saving },
} satisfies Record<string, AreaGuide & { rest: string }>;

export type ContextId = keyof typeof CONTEXTS;

/** What a frame is to the ranking. */
export type FramePlace = { type: 'area'; area: AreaId } | { type: 'pass'; context: ContextId | null } | null;

const SERVER = String.raw`net\.minecraft\.(server|client\.server)\.(v\w+\.)?(dedicated\.)?(MinecraftServer|DedicatedServer|IntegratedServer)`;
const LEVEL = String.raw`net\.minecraft\.(server\.level\.ServerLevel|world\.level\.Level|world\.(WorldServer|World)|class_3218|class_1937|server\.v\w+\.World(Server)?)`;
const CHUNK_SOURCE = String.raw`net\.minecraft\.(server\.level\.(ServerChunkCache|ChunkMap)|class_3215)`;

const AREA_FRAMES: Array<[AreaId, RegExp]> = [
    ['mob-spawning', /^net\.minecraft\.(world\.level\.NaturalSpawner|world\.level\.levelgen\.(PhantomSpawner|PatrolSpawner)|world\.entity\.npc\.CatSpawner|world\.entity\.ai\.village\.VillageSiege|class_1948|world\.SpawnerAnimals)(\$\w+)?#/],
    ['mob-spawning', new RegExp(`^${CHUNK_SOURCE}#tickSpawningChunk$|^${LEVEL}#(tickCustomSpawners|m_8799_)$`)],
    ['random-ticks', new RegExp(`^${LEVEL}#(tickChunk|optimiseRandomTick|tickPrecipitation|tickThunder|m_8714_|method_18203|func_147456_g)$`)],
    ['scheduled-ticks', /^net\.minecraft\.(world\.ticks\.LevelTicks|class_6757)#(tick|m_193225_|method_39377)$|^net\.minecraft\.world\.WorldServer#func_72955_a$/],
    ['chunk-unloading', /^net\.minecraft\.server\.level\.ChunkMap#(processUnloads|m_140353_)$|^ca\.spottedleaf\.moonrise\..*ChunkHolderManager#(processUnloads|unloadChunks)$/],
    ['chunk-sending', /^ca\.spottedleaf\.moonrise\..*(RegionizedPlayerChunkLoader(\$PlayerChunkLoaderData)?#(tick|updateQueues|update)|ChunkHolderManager#processTicketUpdates\w*)$|^net\.minecraft\.server\.network\.PlayerChunkSender#/],
    ['entity-tracking', new RegExp(`^${CHUNK_SOURCE}#(newTrackerTick|m_140421_|method_18727)$|^net\\.minecraft\\.server\\.level\\.(ServerEntity#sendChanges|ChunkMap\\$TrackedEntity#)|^net\\.minecraft\\.entity\\.EntityTracker#`)],
    ['players', /^net\.minecraft\.(server\.level\.ServerPlayer|class_3222)#(tick|doTick|m_8119_|m_9240_|method_5773|method_14226)$|^net\.minecraft\.entity\.player\.EntityPlayerMP#(func_70071_h_|func_71127_g)$/],
    ['item-comparison', /^net\.minecraft\.world\.item\.ItemStack#(matches|isSameItemSameComponents|isSameItemSameTags|m_41728_|m_150942_)$|^net\.minecraft\.core\.component\.PatchedDataComponentMap#equals$|^net\.minecraft\.class_1799#(method_7973|method_31577)$|^net\.minecraft\.item\.ItemStack#func_77989_b$/],
    ['advancements', /^net\.minecraft\.advancements\.(\w+\.)*\w+Trigger(\$\w+)?#/],
    ['inventory-sync', /^net\.minecraft\.world\.inventory\.(AbstractContainerMenu|InventoryMenu)#(broadcastChanges|broadcastFullState|broadcastSlotChange|m_38946_)$|^net\.minecraft\.class_1703#method_7623$|^net\.minecraft\.inventory\.Container#func_75142_b$/],
    ['explosions', /^net\.minecraft\.world\.level\.(Explosion|ServerExplosion)#(explode|m_46061_|finalizeExplosion)$/],
    ['command-list', /^net\.minecraft\.commands\.Commands#(sendCommands|sendAsync|fillUsableCommands)$/],
    ['data-pack-functions', /^net\.minecraft\.server\.ServerFunctionManager#(tick|executeTagFunctions|execute)$/],
];

/** What the update of a player is made of, in words. */
const PLAYER_PARTS: Array<[string, RegExp]> = [
    ['comparing items', /^net\.minecraft\.world\.item\.ItemStack#(matches|isSameItemSame\w+)$/],
    ['checking advancements', /^net\.minecraft\.(advancements\.|server\.PlayerAdvancements#)/],
    ['keeping the inventory up to date', /^net\.minecraft\.world\.inventory\.\w+Menu#/],
    ['checking equipment for changes', /^net\.minecraft\.world\.entity\.(LivingEntity|player\.Player)#(detectEquipmentUpdates|collectEquipmentChanges)$/],
    ['effects of worn and held items', /^net\.minecraft\.world\.entity\.player\.(Player#tickItemEffects|Inventory#tick)$|^net\.minecraft\.world\.item\.(ItemStack#(inventoryTick|tickItemEnchantments)|enchantment\.)/],
    ['movement and collisions', /^net\.minecraft\.world\.entity\.(LivingEntity|player\.Player|Entity)#(travel\w*|move|applyMovementInput|pushEntities)$/],
    ['touching blocks and water', /^net\.minecraft\.world\.entity\.Entity#(applyEffectsFromBlocks\w*|checkInsideBlocks|updateFluid\w*|updateInWater\w*)$/],
    ['potion effects', /^net\.minecraft\.world\.entity\.LivingEntity#tickEffects$/],
];

/** The part of a player's update that a method stands for, or null. */
export const playerPart = (key: string): string | null => PLAYER_PARTS.find(([, pattern]) => pattern.test(key))?.[0] ?? null;

const PASSED_FRAMES: Array<[ContextId | null, RegExp]> = [
    ['saving', new RegExp(`^${SERVER}#(saveEverything|saveAllChunks|autoSave|m_195514_|m_129885_|func_71267_a)$|^${LEVEL}#(save|saveLevelData|m_8643_|saveIncrementally)$|^${CHUNK_SOURCE}#(save|saveAllChunks|saveIncrementally|m_8419_)$`)],
    ['saving', /^net\.minecraft\.server\.players\.PlayerList#(saveAll|m_11302_)$|^net\.minecraft\.world\.level\.storage\.DimensionDataStorage#(save\w*|m_78151_)$/],
    ['packets', /^net\.minecraft\.network\.(protocol\.PacketUtils|PacketProcessor)(\$\w+)?#|^net\.minecraft\.server\.network\.Server(ConnectionListener|GamePacketListenerImpl|CommonPacketListenerImpl)#(tick|m_9721_|tickConnection)$|^net\.minecraft\.network\.(Connection|NetworkSystem|NetworkManager)#(tick|m_129483_|func_151269_c|func_74428_b)$/],
    ['entities', new RegExp(`^${LEVEL}#(guardEntityTick|tickNonPassenger|tickPassenger|m_46653_|m_8647_|m_8663_|func_72939_s|func_72870_g|func_72866_a)$|^net\\.minecraft\\.world\\.level\\.entity\\.EntityTickList#|^io\\.papermc\\.paper\\.threadedregions\\.RegionizedWorldData#forEachTickingEntity$`)],
    ['block-entities', new RegExp(`^${LEVEL}#(tickBlockEntities|m_46463_|method_18471)$|^net\\.minecraft\\.world\\.level\\.chunk\\.LevelChunk\\$\\w*(TickingBlockEntity|BlockEntityTicker)\\w*#`)],
    ['chunk-ticking', new RegExp(`^${CHUNK_SOURCE}#(tick|tickChunks|iterateTickingChunksFaster|collectTickingChunks|m_201912_|m_8490_|method_12127|method_14161)$`)],
    ['events', /^org\.bukkit\.plugin\.|^io\.papermc\.paper\.(plugin\.manager\.|event\.executor\.)|^co\.aikar\.timings\.|^net\.(minecraftforge|neoforged)\.eventbus\.|^cpw\.mods\.fml\.common\.eventhandler\.|^net\.fabricmc\.fabric\.(api|impl)\.(base\.)?event\.|^org\.bukkit\.craftbukkit\.(v\w+\.)?event\.CraftEventFactory#/],
    ['tasks', new RegExp(`^${SERVER}#(pollTask|pollTaskInternal|doRunTask|runAllTasks|managedBlock|waitUntilNextTick|recordTaskExecutionTimeWhileWaiting|m_7245_|m_129961_|m_6367_|method_16075|method_18859)$`)],
    ['tasks', /^net\.minecraft\.(util\.thread\.\w+|server\.TickTask|server\.level\.ServerChunkCache\$MainThreadExecutor|class_1255|class_3738)#/],
    [null, new RegExp(`^${SERVER}#(run|runServer|spin|tick|tickServer|tickChildren|processPacketsAndTick|m_130011_|m_5705_|m_5703_|m_177918_|method_29741|method_29739|method_3748|method_3813|func_71217_p|func_71190_q|func_71197_b)$`)],
    [null, new RegExp(`^${LEVEL}#(tick|doTick|m_8793_|method_18765|func_72835_b)$`)],
    // the schedulers of regionised servers, and Bukkit's
    [null, /^io\.papermc\.paper\.threadedregions\.|^org\.bukkit\.craftbukkit\.(v\w+\.)?scheduler\.|^ca\.spottedleaf\.concurrentutil\.|\$TickThreadRunner#/],
    // starting the game
    [null, /^net\.minecraft\.(client\.)?(main\.Main|Main|client\.Minecraft)#(main|run|runTick|m_91374_|m_91383_|method_1514|method_1523|func_99999_d|func_71411_J)$|^net\.minecraft\.(bundler|launchwrapper)\.|^net\.fabricmc\.loader\.|^cpw\.mods\.(modlauncher|bootstraplauncher)\.|^net\.minecraftforge\.fml\.loading\.|^org\.(multimc|prismlauncher)\.|^io\.papermc\.paperclip\./],
];

/**
 * The server waiting for its next tick. Queued tasks run beneath it, so work
 * there is done between ticks and not part of any tick's length.
 */
export const BETWEEN_TICKS = new RegExp(`^${SERVER}#(waitUntilNextTick|m_130012_|method_16208|recordTaskExecutionTimeWhileWaiting)$`);

/** Java, Kotlin and common libraries: a large part of all methods, and none of the patterns. */
const NEVER_A_PLACE = /^(java|javax|jdk|sun|kotlin|kotlinx|groovy|it\.unimi|com\.google|io\.netty)\./;

/** The place of a frame in the tick, or null for a method of its own. */
export function framePlace(className: string, methodName: string): FramePlace {
    if (NEVER_A_PLACE.test(className)) {
        return null;
    }
    const key = `${className}#${methodName}`;
    const area = AREA_FRAMES.find(([, pattern]) => pattern.test(key));
    if (area) {
        return { type: 'area', area: area[0] };
    }
    const passed = PASSED_FRAMES.find(([, pattern]) => pattern.test(key));
    return passed ? { type: 'pass', context: passed[0] } : null;
}

/**
 * The game client waiting for the next frame: the frame limiter and vsync. It
 * looks like work on the render thread, and is spare time.
 */
export const FRAME_PACING =
    /(^|\.)FramerateLimiter#|\.GLFW#(glfwSwapBuffers|glfwWaitEventsTimeout)$|\.SDLVideo#SDL_GL_SwapWindow$|^com\.mojang\.blaze3d\.systems\.RenderSystem#(limitDisplayFPS|flipFrame)$|^org\.lwjgl\.opengl\.Display#(sync|swapBuffers)$/;
