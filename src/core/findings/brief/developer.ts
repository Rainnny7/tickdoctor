/**
 * The part of a brief for whoever changes the code: where to start, what to
 * change and what must keep working.
 *
 * A report shows which methods ran and never their code, so without a rule this
 * says how to go about it instead of claiming to know what is wrong.
 *
 * @author Braydon (Rainnny)
 */
import type { Rule } from '../../rules/index.ts';
import { proxySteps } from '../proxy/texts.ts';
import type { ProxyThreads } from '../proxy/types.ts';
import type { DeveloperTask, Evidence, Measure, Problem, ProblemKind, ProblemOwner } from '../types.ts';

/** What a developer's part is written from. */
export interface DeveloperSubject {
    kind: ProblemKind;
    title: string;
    owner: ProblemOwner;
    evidence: Evidence;
    source: Problem['source'];
    /** Whether the problem is one method or class of the server, not a whole area of the game. */
    code: boolean;
    measure: Measure;
    rule: Rule | null;
    bukkit: boolean;
    /** For a proxy: which of its threads these are, and whether it is Velocity. */
    proxy: { threads: ProxyThreads; velocity: boolean } | null;
    /** Whether several threads tick at once, each for a part of the world. */
    regions: boolean;
    /** Whether the thread that waits is one that ticks. */
    onTick: boolean;
}

/** Rules are written as steps with numbers. */
export const stepsOf = (text: string): string[] => text.split('\n').map((line) => line.replace(/^\s*\d+\.\s*/, '').trim()).filter(Boolean);

function changesFor({ kind, owner, measure, bukkit, proxy, evidence, onTick }: DeveloperSubject): string[] {
    const special = proxy && proxySteps({ kind, owner, ...proxy });
    if (special) {
        return special;
    }
    const off = onTick ? 'off the tick' : 'where nothing has to wait for it';
    switch (kind) {
        case 'chunk':
            return [bukkit
                ? 'Load the chunk with getChunkAtAsync and continue when it is there, or skip chunks that are not loaded.'
                : 'Ask first whether the chunk is loaded, and skip it or come back later when it is not.'];
        case 'database':
        case 'network':
        case 'file':
            return [`Do this ${off}, on a thread of its own, and hand the result back to the server when it is there.`,
                'Ask once and remember the answer if the same thing is asked for again and again.'];
        case 'future':
            return ['Continue in a callback instead of calling join() or get().'];
        case 'lock':
            return ['Find out what holds the lock for long, and do that work outside of it.', 'If it is only read most of the time, let readers in at the same time or give them a copy.'];
        case 'other-wait':
        case 'unclear-wait':
            return ['Find out what the thread waits for here. The report does not show it.', `If something else has to finish first, wait for it ${off}.`];
        case 'hot-method':
        case 'shared-method':
            return [evidence.callers.length > 1
                ? 'Lower the number of calls, starting with the first caller. Making the method itself quicker usually gains less.'
                : 'Lower the number of calls. Making the method itself quicker usually gains less.'];
        default:
            return measure === 'allocation'
                ? ['Look for objects that are made again on each call, such as copies of lists, text and items, and reuse or skip them.']
                : [`Find out how often it runs. Work that runs ${proxy ? 'for every packet or event' : 'every tick'} can often run less often, or only when something changed.`,
                    'Look for the same answer being worked out again on each run, and remember it.',
                    `Look for loops over all players${proxy ? ' or servers' : ', entities or blocks'}, and go through only those that matter.`];
    }
}

function keepsFor({ kind, measure, bukkit, proxy, regions, owner, onTick }: DeveloperSubject): string[] {
    const home = regions ? 'the thread of the region it belongs to' : 'the tick thread';
    switch (kind) {
        case 'chunk':
        case 'database':
        case 'network':
        case 'file':
        case 'future':
            return onTick ? [
                'The result comes later than now. Check that the player, the world and the block are still there before using it.',
                `Change the world, entities and inventories only on ${home}${bukkit ? ', which the scheduler of the server hands work to' : ''}.`,
                'Decide what happens until the answer is there, and when it never comes.',
            ] : ['Work that relied on the wait must still come after it.'];
        case 'lock':
            return ['What the lock protects must still be changed by one thread at a time.'];
        default:
            return [
                owner.type === 'server' && !proxy ? 'The game must play the same: farms, redstone and plugins depend on the order in which things happen.' : 'What players see and get must stay the same.',
                measure === 'allocation' ? 'A reused object must not be kept by someone else or shared between threads.' : 'A remembered answer goes stale. Decide what makes it wrong, and forget it then.',
            ];
    }
}

/** The developer's part, or null when no single piece of code is to blame. */
export function developerTask(subject: DeveloperSubject): DeveloperTask | null {
    const { kind, title, owner, evidence, source, code, rule } = subject;
    if (kind === 'small-plugins' || kind === 'rest' || (owner.type === 'server' && !code)) {
        return null;
    }
    // where a plugin waits is a method of the server, and the one that made it wait is its own
    const waiting = kind !== 'plugin' && kind !== 'lock' && owner.type !== 'server';
    const first = (waiting ? evidence.callers[0] : undefined) ?? evidence.sites[0] ?? (kind === 'plugin' || title.includes('#') ? null : evidence.inside[0]) ?? null;
    const own = /^\S+#\S+(?= itself$|, asked for| ?$)/.exec(title)?.[0];
    const method = own ?? first?.name ?? evidence.callers[0]?.name ?? null;
    const place = source.find((entry) => entry.method === method) ?? null;
    const known = rule?.fixes.developer ?? null;
    return {
        start: method === null ? null : {
            method,
            percentOfProblem: own ? 100 : first?.percentOfProblem ?? evidence.callers[0]?.percentOfProblem ?? 100,
            file: place?.file ?? null,
            line: place?.line ?? null,
            note: place?.note ?? null,
        },
        why: known ? rule!.why : null,
        change: known ? stepsOf(known) : changesFor(subject),
        keep: keepsFor(subject),
        from: known && !rule!.origin.builtIn ? rule!.origin.name : null,
    };
}
