/**
 * Advice for problems no rule explains, by what kind of problem it is.
 *
 * It says what to look at and who can fix it. Settings are looked up in
 * settings/, and no saving is promised, because a profile does not know it.
 *
 * @author Braydon (Rainnny)
 */
import { compareVersions, isDevelopmentBuild, parseVersion } from '../plugins/versions.ts';
import { AREAS, CONTEXTS } from './areas.ts';
import type { Pick } from './pick.ts';
import { proxyGuide } from './proxy/texts.ts';
import type { ProxyThreads } from './proxy/types.ts';
import type { Advice, Measure, ProblemOwner } from './types.ts';

export interface Guide {
    explanation: string;
    advice: Advice[];
}

/** What the guide needs to know about a problem. */
export interface GuideSubject {
    pick: Pick;
    owner: ProblemOwner;
    /** 'plugin' or 'mod', as this platform calls them. */
    addon: string;
    /** Installed version of the plugin or mod, when the report lists it. */
    version: string | null;
    /** The method of the plugin to start with, when one is known. */
    start: string | null;
    measure: Measure;
    /** Whether this is the game itself, whose player has no server to run. */
    client: boolean;
    /** For a proxy: which of its threads these are, and whether it is Velocity. */
    proxy: { threads: ProxyThreads; velocity: boolean } | null;
    /** Whether the threads that wait are the ones that tick. */
    onTick: boolean;
    /** Whether the work starts in the code of a block. */
    block: boolean;
    /** Name of the server fork, or null on the common servers. */
    fork: string | null;
    /** Minecraft version, or null when the report does not say. */
    minecraft: string | null;
}

/** The first Minecraft version with the randomTickSpeed game rule. */
const RANDOM_TICK_SPEED_SINCE = parseVersion('1.8')!;

/** Whether this version is older than the game rule. An unknown one counts as newer, like nearly all servers. */
function withoutRandomTickSpeed(minecraft: string | null): boolean {
    const version = minecraft === null ? null : parseVersion(minecraft);
    return version !== null && (compareVersions(version, RANDOM_TICK_SPEED_SINCE) ?? 0) < 0;
}

const safe = (...texts: string[]): Advice[] => texts.map((text) => ({ text, gameplay: null, from: null }));

/** Who can change the code, and how to reach them. */
export function whoFixes({ owner, addon, version, start, client, proxy }: GuideSubject): string {
    if (owner.type === 'yours') {
        return 'This is your own code. Start with the methods listed here.';
    }
    if (owner.type === 'plugin' && version && isDevelopmentBuild(version)) {
        return `${owner.name} ${version} looks like a development build. If it is yours, ${start ? `start with ${start}` : 'start with the methods listed here'}. If not, look for a newer build and at its settings, send this report to its developers, or test without the ${addon}.`;
    }
    if (owner.type === 'plugin') {
        return `Check for a newer ${owner.name}${version ? ` (you run ${version})` : ''} and its settings. If that does not help, send this report to its developers, or test without the ${addon}.`;
    }
    if (client) {
        return 'This is part of the game itself. See whether a video setting or a mod changes it, for example by testing without mods.';
    }
    return `This is part of the ${proxy ? 'proxy' : 'server'} software. Check for a newer build, and report it to its developers with this link if it stays.`;
}

/** Says why this costs time and what to try, from the kind of problem alone. */
export function guideFor(subject: GuideSubject): Guide {
    const { pick, owner, proxy } = subject;
    const guide = (proxy && proxyGuide({ kind: pick.kind, owner, ...proxy })) ?? guideForServer(subject);
    // chunk loaders, pre-generated worlds and other players are the concerns of a server owner
    return subject.client && subject.owner.type === 'server' ? { ...guide, advice: safe(whoFixes(subject)) } : guide;
}

function guideForServer(subject: GuideSubject): Guide {
    const { pick, owner, addon, measure, onTick } = subject;
    const host = subject.proxy ? 'proxy' : 'server';
    const held = onTick ? 'the tick stands still' : 'the thread stands still';
    switch (pick.kind) {
        case 'lock':
            return {
                explanation: `Only one thread at a time may use this, and the others queue. While they queue, ${held}.`,
                advice: safe(whoFixes(subject)),
            };
        case 'chunk':
            return {
                explanation: `Something asked for a chunk that was not loaded, and ${held} until it is.`,
                advice: owner.type === 'server'
                    ? safe('See who asked for it, and pre-generate the world so that chunks only need loading.')
                    : safe(owner.type === 'yours' ? 'Load the chunk with getChunkAtAsync and continue when it is there, or skip chunks that are not loaded.' : whoFixes(subject)),
            };
        case 'database':
        case 'network':
        case 'file': {
            const what = { database: 'the database', network: 'an answer over the network', file: 'the disk' }[pick.kind];
            return {
                explanation: `The code waits for ${what}, and ${held} until it answers.`,
                advice: safe(owner.type === 'yours' ? 'Do this on another thread and hand the result back to the server.' : whoFixes(subject),
                    ...(pick.kind === 'database' && owner.type !== 'yours' ? ['Until then, a database close to the server makes each wait shorter.'] : [])),
            };
        }
        case 'future':
            return owner.type === 'server'
                ? {
                    explanation: `The ${host} handed work to helper threads and waits for them to finish, so ${held}. The real cost is what those threads do.`,
                    advice: safe('Look at what the other threads spend their time on, listed further down if the report has them. Fewer processor threads than helpers makes the wait longer.'),
                }
                : {
                    explanation: `The code started something on another thread and then waits for it, so ${held} as if it had never been moved.`,
                    advice: safe(owner.type === 'yours' ? 'Continue in a callback instead of calling join() or get().' : whoFixes(subject)),
                };
        case 'other-wait':
        case 'unclear-wait':
            return { explanation: 'The thread sleeps here. The report does not show what it waits for.', advice: safe(whoFixes(subject)) };
        case 'plugin':
            return {
                explanation: measure === 'allocation'
                    ? `Memory this ${owner.type === 'yours' ? 'code' : addon} asks for, including in other code it calls.`
                    : `Time in this ${owner.type === 'yours' ? 'code' : addon}, including the other code it calls.`,
                advice: safe(whoFixes(subject)),
            };
        case 'small-plugins':
            return {
                explanation: `Each of these ${addon}s costs little, and together they add up.`,
                advice: safe(`Remove ${addon}s you do not need. No single one is worth chasing.`),
            };
        case 'hot-method':
            return {
                explanation: `One method that costs a lot itself, wherever it is called from.`,
                advice: safe('See who calls it: fewer calls is usually the only way to lower it.', whoFixes(subject)),
            };
        case 'shared-method':
            return {
                explanation: `Several parts of the ${host} ask for this work, so each of them shows only a piece of it.`,
                advice: safe('See who asks for it most often. Doing it less often is usually the only way to lower it.'),
            };
        case 'rest': {
            const context = CONTEXTS[pick.context!];
            return { explanation: context.explanation, advice: context.advice };
        }
        case 'server': {
            if (subject.fork && subject.onTick && pick.key.startsWith('class:')) {
                return {
                    explanation: `This is not Minecraft's own code. It looks like a feature that ${subject.fork} adds to the server.`,
                    advice: safe(`Look for its setting in the configuration files of ${subject.fork}, and ask its developers why it costs this much. What you lose by turning it off is theirs to answer.`),
                };
            }
            if (!pick.area && !pick.context && subject.block) {
                return {
                    explanation: 'What one kind of block does when it is used or updated.',
                    advice: safe('Find where many of these blocks are active, such as farms and redstone machines. This report does not say where they are.'),
                };
            }
            if (pick.area === 'random-ticks' && withoutRandomTickSpeed(subject.minecraft)) {
                return { explanation: AREAS[pick.area].explanation, advice: safe('Check whether farms, chunk loaders or a large view distance keep many chunks loaded. Every loaded chunk adds to this cost.') };
            }
            const guide = pick.area ? AREAS[pick.area] : pick.context ? CONTEXTS[pick.context] : null;
            return guide
                ? { explanation: guide.explanation, advice: guide.advice }
                : { explanation: subject.client ? 'A part of the game itself, not of a mod.' : `A part of the ${host} software itself, not of a plugin or mod.`, advice: safe(whoFixes(subject)) };
        }
    }
}
