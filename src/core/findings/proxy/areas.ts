/**
 * Plain names for the parts of a proxy: Velocity, BungeeCord and Waterfall.
 *
 * A proxy mostly passes packets on, so its frames say which packet or which step
 * of the connection the work belongs to. Compression is told by the class that
 * asks for it, because the library beneath it changes between versions.
 *
 * Settings are advised by rules/velocity.yaml and rules/bungeecord.yaml.
 *
 * @author Braydon (Rainnny)
 */
import type { AreaGuide, FramePlace } from '../areas.ts';
import type { Advice } from '../types.ts';

const safe = (text: string): Advice => ({ text, gameplay: null, from: null });

export const PROXY_AREAS = {
    'proxy-compression': {
        title: 'Compressing and unpacking packets',
        explanation: 'The proxy compresses what it sends to players and unpacks what servers send. The cost follows how much data players receive, which is mostly chunks.',
        advice: [safe('Run the proxy on 64-bit Linux if it is not already: there it can use faster native code for this.')],
    },
    'proxy-encryption': {
        title: 'Encrypting packets',
        explanation: 'Everything sent to a player who logged in with an account is encrypted. The cost follows how much data players receive.',
        advice: [safe('Run the proxy on 64-bit Linux if it is not already: there it can use faster native code for this. Leave encryption itself on.')],
    },
    'proxy-traffic': {
        title: 'Sending and receiving packets',
        explanation: 'Handing data to the network and passing packets on unread. This is what a proxy is for, and the cost follows how much the servers and players send.',
        advice: [safe('Nothing is wrong when this is among the largest. It shrinks when the servers behind the proxy send less.')],
    },
    'proxy-login': {
        title: 'Players joining and switching servers',
        explanation: 'Checking the account, setting up encryption and connecting to a server, once for each join or switch.',
        advice: [safe('Compare it with how many players join. Far more joins than players usually means bots or a server that players are thrown back and forth from.')],
    },
    'proxy-ping': {
        title: 'Answering pings of the server list',
        explanation: 'Every player who has the server list open asks for the description and the player count. So do websites that list servers.',
        advice: [safe('Nothing to do while the load is low. If it is high, check where the pings come from: a flood of them is better stopped before it reaches the proxy.')],
    },
    'proxy-command-tree': {
        title: 'The command list sent to players',
        explanation: 'On each join and each server switch the proxy reads the list of commands of that server, adds its own, and sends it on. The cost follows joins and the number of commands.',
        advice: [safe('On the servers behind the proxy, look for plugins that send the list again and again, such as on a timer.')],
    },
    'proxy-chat': {
        title: 'Commands and chat',
        explanation: 'Reading what players type, checking it, and running or passing on their commands.',
        advice: [safe('This follows how much players type. One player sending far more than others is worth a look.')],
    },
    'proxy-tab-list': {
        title: 'The tab list',
        explanation: 'The proxy reads and passes on each change to the list of players, its header and its footer.',
        advice: [safe('Look for a plugin that updates the tab list many times a second. Once a second is hardly different to look at.')],
    },
    'proxy-plugin-messages': {
        title: 'Plugin messages',
        explanation: 'Messages that plugins and mods send between players, the proxy and the servers.',
        advice: [safe('Look for a plugin that sends them on a timer or for each movement.')],
    },
} satisfies Record<string, AreaGuide>;

/** Areas called from inside the others, the most specific one first. */
export const NESTED_PROXY_AREAS = ['proxy-compression', 'proxy-encryption', 'proxy-traffic'] as const satisfies ReadonlyArray<keyof typeof PROXY_AREAS>;

export const PROXY_CONTEXTS = {
    'proxy-events': {
        title: 'Handing events to plugins',
        rest: 'Handing events to plugins, without what the plugins do',
        explanation: 'The proxy finds the plugins that want to know about an event and calls them one by one.',
        advice: [safe('This follows how often events happen and how many plugins listen. Remove plugins you do not need.')],
    },
    'proxy-packets': {
        title: 'Handling packets',
        rest: 'Handling packets, spread over many kinds',
        explanation: 'Taking packets apart, deciding where they go and putting them together again.',
        advice: [safe('This follows the number of players and what the servers send them.')],
    },
} satisfies Record<string, AreaGuide & { rest: string }>;

type Place = { type: 'area'; area: keyof typeof PROXY_AREAS } | { type: 'pass'; context: keyof typeof PROXY_CONTEXTS };

const VELOCITY = String.raw`com\.velocitypowered\.proxy\.`;
const BUNGEE = String.raw`net\.md_5\.bungee\.`;
/** The packets of either, whose classes are named after what they carry. */
const PACKET = String.raw`(${VELOCITY}protocol\.packet\.|${BUNGEE}protocol\.packet\.)(\w+\.)*`;

/**
 * The first match wins. Packets are recognised wherever they are read, handled or
 * written, so the row holds all three.
 */
const FRAMES: Array<[Place, RegExp]> = ([
    ['proxy-compression', new RegExp(`^${VELOCITY}protocol\\.netty\\.MinecraftCompress\\w*#|^${BUNGEE}(\\w+\\.)*(LengthPrependerAndCompressor|Packet(De)?[Cc]ompressor)#`)],
    ['proxy-encryption', new RegExp(`^${VELOCITY}protocol\\.netty\\.MinecraftCipher\\w*#|^${BUNGEE}(\\w+\\.)*Cipher(En|De)coder#`)],
    ['proxy-traffic', /^io\.netty\.channel\.(\w+\.)*\w+(\$\w+)?#(doWrite\w*|writeBytes\w*|doReadBytes\w*|writev\w*|sendAddress\w*|recvAddress\w*)$/],
    ['proxy-traffic', new RegExp(`^${VELOCITY}connection\\.(backend|client)\\.\\w+SessionHandler#handleUnknown$|^${VELOCITY}protocol\\.netty\\.MinecraftVarint\\w+#(decode|encode)$`)],

    ['proxy-command-tree', new RegExp(`^${PACKET}(AvailableCommandsPacket|Commands)(\\$\\w+)?#|^${VELOCITY}command\\.CommandGraphInjector(\\$\\w+)?#`)],
    ['proxy-tab-list', new RegExp(`^${PACKET}(UpsertPlayerInfo|RemovePlayerInfo|LegacyPlayerListItem|HeaderAndFooter|PlayerListItem\\w*|PlayerListHeaderFooter)(Packet)?(\\$\\w+)?#|^${VELOCITY}tablist\\.|^${BUNGEE}tab\\.`)],
    ['proxy-plugin-messages', new RegExp(`^${PACKET}PluginMessage(Packet)?(\\$\\w+)?#|^${VELOCITY}connection\\.backend\\.BungeeCordMessageResponder#`)],
    ['proxy-chat', new RegExp(`^${PACKET}(chat\\.|\\w*Chat\\w*#|\\w*Command\\w*#|TabComplete\\w*#)|^${VELOCITY}(command|connection\\.client)\\.(VelocityCommandManager|ChatQueue|CommandHandler)\\b`)],
    ['proxy-ping', new RegExp(`^${PACKET}(Status\\w*|LegacyPing\\w*|PingPacket|LegacyDisconnect)(\\$\\w+)?#|^${VELOCITY}connection\\.(client\\.StatusSessionHandler|util\\.ServerListPingHandler)(\\$\\w+)?#`)],
    ['proxy-login', new RegExp(`^${PACKET}(config\\.|(ServerLogin|Login|Encryption|SetCompression|JoinGame|Respawn)\\w*(\\$\\w+)?#)`)],
    ['proxy-login', new RegExp(`^${VELOCITY}connection\\.(PlayerDataForwarding|(client|backend)\\.\\w*(Login|Auth|Config|InitialConnect|Transition)\\w*|backend\\.VelocityServerConnection|client\\.ConnectedPlayer\\$ConnectionRequestBuilderImpl)(\\$\\w+)?#|^${BUNGEE}(connection\\.InitialHandler|ServerConnector|EncryptionUtil)(\\$\\w+)?#`)],
] satisfies Array<[keyof typeof PROXY_AREAS, RegExp]>).map(([area, pattern]) => [{ type: 'area', area }, pattern]);

const PASSED: Array<[Place, RegExp]> = [
    [{ type: 'pass', context: 'proxy-events' }, new RegExp(`^${VELOCITY}event\\.|^${BUNGEE}(event\\.EventBus|api\\.plugin\\.PluginManager)#`)],
    [{ type: 'pass', context: 'proxy-packets' }, new RegExp(`^${VELOCITY}(protocol\\.|connection\\.)|^${BUNGEE}(netty|protocol|connection)\\.`)],
];

/** Everything else is Java, a library or a plugin, and none of the patterns. */
const HAS_PLACES = new RegExp(`^(io\\.netty\\.channel\\.|${VELOCITY}|${BUNGEE})`);

/** The place of a frame in a proxy, or null for a method of its own. */
export function proxyPlace(className: string, methodName: string): FramePlace {
    if (!HAS_PLACES.test(className)) {
        return null;
    }
    const key = `${className}#${methodName}`;
    return FRAMES.find(([, pattern]) => pattern.test(key))?.[0] ?? PASSED.find(([, pattern]) => pattern.test(key))?.[0] ?? null;
}

/** The code that calls the event handlers of plugins. */
export const EVENT_CALL = new RegExp(`^${VELOCITY}event\\.VelocityEventManager#|^${BUNGEE}event\\.EventBus#post$`);
