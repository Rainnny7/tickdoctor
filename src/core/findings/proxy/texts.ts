/**
 * What to say about plugins that wait on a proxy.
 *
 * Why the same wait can be harmless or hold up hundreds of players depends on the
 * thread. On Velocity a handler runs on a thread of its plugin, unless it or an
 * earlier handler of the same event asked for the network thread: then all that
 * follow run there too, those of other plugins included. BungeeCord calls every
 * handler on the network thread.
 *
 * https://docs.papermc.io/velocity/dev/event-api/
 *
 * @author Braydon (Rainnny)
 */
import type { Advice, ProblemKind, ProblemOwner } from '../types.ts';
import type { ProxyThreads } from './types.ts';

/** What the texts need to know about a wait. */
export interface ProxyWait {
    kind: ProblemKind;
    owner: ProblemOwner;
    threads: ProxyThreads;
    velocity: boolean;
}

const WAITS_FOR: Partial<Record<ProblemKind, string>> = {
    'lock': 'a lock',
    'future': 'its own background work',
    'database': 'the database',
    'network': 'an answer over the network',
    'file': 'the disk',
    'other-wait': 'something the report does not name',
};

const safe = (...texts: string[]): Advice[] => texts.map((text) => ({ text, gameplay: null, from: null }));

/** Whether a plugin keeps somebody waiting here. */
const holdsUp = ({ kind, owner, threads }: ProxyWait): boolean => owner.type !== 'server' && threads !== 'other' && WAITS_FOR[kind] !== undefined;

/** The title of such a wait, or null when it is an ordinary problem. */
export function proxyTitle(wait: ProxyWait): string | null {
    if (!holdsUp(wait)) {
        return null;
    }
    return `${wait.owner.name} ${wait.threads === 'network' ? 'makes players wait for' : 'handles an event and waits for'} ${WAITS_FOR[wait.kind]}`;
}

/** Why such a wait matters and what to do about it, or null when it is an ordinary problem. */
export function proxyGuide(wait: ProxyWait): { explanation: string; advice: Advice[] } | null {
    if (!holdsUp(wait)) {
        return null;
    }
    const { owner, threads, velocity } = wait;
    const own = owner.type === 'yours';
    const send = own ? [] : [`Look for a newer ${owner.name}, or a setting that turns this off. If that does not help, send this report to its developers, or test without the plugin.`];
    if (threads === 'plugin') {
        return {
            explanation: 'A plugin that handles an event on its own thread holds up that one login, ping or action until it is done. Players who are already online are not affected.',
            advice: safe(...send, own
                ? 'Ask before the answer is needed, remember it, and give up after a short time.'
                : 'Check that what it asks, such as a database or a website, is close and answers fast.'),
        };
    }
    return {
        explanation: velocity
            ? 'Every player of this network thread waits with it. The plugin may not have chosen the thread: an earlier handler of the same event with "async = false", maybe of another plugin, puts all later ones there too.'
            : 'Every player of this network thread waits with it. This proxy calls all plugins there.',
        advice: safe(...send, ...(own ? proxySteps(wait)! : ['The developers have to move the wait to another thread. That is right whichever plugin chose the network thread.'])),
    };
}

/** What a developer changes, or null when it is an ordinary problem. */
export function proxySteps(wait: ProxyWait): string[] | null {
    if (!holdsUp(wait)) {
        return null;
    }
    if (wait.threads === 'plugin') {
        return ['Ask before the answer is needed and remember it, so that most players do not wait at all.',
            'Set a short time limit, and decide what happens when no answer comes.',
            ...(wait.velocity ? ['Return an EventTask that continues when the answer is there, instead of keeping a thread waiting.'] : [])];
    }
    return wait.velocity
        ? ['Do the waiting on another thread. If the event has to wait for the result, return EventTask.async or EventTask.resumeWhenComplete from the handler. This helps whoever chose the network thread.',
            'If this handler says "async = false", remove that unless it is needed. If it does not, look for an earlier handler of the same event that does.']
        : ['Do the waiting in a task of the scheduler (runAsync). If the event has to wait for the result and allows it, call registerIntent before and completeIntent after.',
            'Events without intents cannot wait. Load what they need before, such as when the player logs in.'];
}
