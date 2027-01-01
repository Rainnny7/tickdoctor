/**
 * One report or comparison being worked on. Each has a worker of its own, so it can
 * be dropped at any moment, with all its memory, when the visitor opens another.
 *
 * @author Braydon (Rainnny)
 */
import type { CallPaths, Lookup, LookupName } from '../../src/core/result/types.ts';
import { WORKER_CODE } from './code.ts';
import type { Answer, Failure, Question, Request } from './messages.ts';

/** An answer takes seconds at most. Some browsers end a worker that ran out of memory without a word. */
const ANSWER_TIMEOUT_MS = 60_000;

type Finished = Extract<Answer, { kind: 'opened' | 'compared' }>;
type Reply = Extract<Answer, { kind: 'paths' | 'found' | 'names' }>;

export interface JobEvents {
    onStage(stage: Extract<Answer, { kind: 'stage' }>): void;
    onFinished(answer: Finished): void;
    onFailed(failure: Failure): void;
}

/** What can be asked about an open report. Each fails when the worker is gone or does not answer. */
export interface Questions {
    /** The call paths of a problem. Null when there are none to show. */
    pathsOf(problem: string): Promise<CallPaths | null>;
    /** What a plugin or method costs. Null for a name that the report does not have. */
    find(name: string): Promise<Lookup | null>;
    /** Every name that `find` knows. */
    names(): Promise<LookupName[]>;
}

export interface Job extends Questions {
    stop(): void;
}

/** Joins a question with its answer. */
const keyOf = (message: Question | Reply): string => (message.kind === 'paths' ? `paths ${message.problem}` : message.kind === 'names' ? 'names' : `find ${message.name}`);

let workerUrl: string | undefined;

/** Starts a worker on something. */
export function startJob(request: Extract<Request, { kind: 'open' | 'compare' }>, events: JobEvents): Job {
    workerUrl ??= URL.createObjectURL(new Blob([WORKER_CODE], { type: 'text/javascript' }));
    const worker = new Worker(workerUrl);
    const waiting = new Map<string, Array<{ resolve: (reply: Reply) => void; reject: (reason: Error) => void }>>();
    const giveUp = (): void => {
        for (const { reject } of [...waiting.values()].flat()) {
            reject(new Error('this could not be looked up'));
        }
        waiting.clear();
    };
    let finished = false;
    let gone = false;
    const end = (): void => {
        gone = true;
        worker.terminate();
        giveUp();
    };
    const fail = (failure: Failure): void => {
        // the report stays on screen when only a question about it could not be answered
        if (finished) {
            giveUp();
        } else {
            end();
            events.onFailed(failure);
        }
    };
    worker.addEventListener('message', ({ data }: MessageEvent<Answer>) => {
        if (data.kind === 'stage') {
            events.onStage(data);
        } else if (data.kind === 'failed') {
            fail(data.failure);
        } else if (data.kind === 'opened' || data.kind === 'compared') {
            finished = true;
            events.onFinished(data);
        } else {
            waiting.get(keyOf(data))?.forEach(({ resolve }) => resolve(data));
            waiting.delete(keyOf(data));
        }
    });
    // for example when the browser has no memory left
    worker.addEventListener('error', (event) => {
        event.preventDefault();
        end();
        fail({ kind: 'unexpected', message: event.message || 'the browser stopped the work, maybe because the memory was full', position: null });
    });
    worker.postMessage(request);
    const ask = (question: Question): Promise<Reply> => new Promise((resolve, reject) => {
        const key = keyOf(question);
        const entry = { resolve, reject };
        waiting.set(key, [...(waiting.get(key) ?? []), entry]);
        if (gone) {
            giveUp();
            return;
        }
        worker.postMessage(question satisfies Request);
        setTimeout(() => {
            if (waiting.get(key)?.includes(entry)) {
                end();
            }
        }, ANSWER_TIMEOUT_MS);
    });
    return {
        pathsOf: async (problem) => {
            const reply = await ask({ kind: 'paths', problem });
            return reply.kind === 'paths' ? reply.paths : null;
        },
        find: async (name) => {
            const reply = await ask({ kind: 'find', name });
            return reply.kind === 'found' ? reply.lookup : null;
        },
        names: async () => {
            const reply = await ask({ kind: 'names' });
            return reply.kind === 'names' ? reply.names : [];
        },
        stop: end,
    };
}
