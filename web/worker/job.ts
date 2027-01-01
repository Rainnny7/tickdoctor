/**
 * One report or comparison being worked on. Each has a worker of its own, so it can
 * be dropped at any moment, with all its memory, when the visitor opens another.
 *
 * @author Braydon (Rainnny)
 */
import type { CallPaths } from '../../src/core/result/types.ts';
import { WORKER_CODE } from './code.ts';
import type { Answer, Failure, Request } from './messages.ts';

/** Looking them up takes seconds at most. Some browsers end a worker that ran out of memory without a word. */
const PATHS_TIMEOUT_MS = 60_000;

type Finished = Extract<Answer, { kind: 'opened' | 'compared' }>;

export interface JobEvents {
    onStage(stage: Extract<Answer, { kind: 'stage' }>): void;
    onFinished(answer: Finished): void;
    onFailed(failure: Failure): void;
}

export interface Job {
    /** The call paths of a problem. Null when there are none to show. Fails when the worker is gone or does not answer. */
    pathsOf(problem: string): Promise<CallPaths | null>;
    stop(): void;
}

let workerUrl: string | undefined;

/** Starts a worker on something. */
export function startJob(request: Extract<Request, { kind: 'open' | 'compare' }>, events: JobEvents): Job {
    workerUrl ??= URL.createObjectURL(new Blob([WORKER_CODE], { type: 'text/javascript' }));
    const worker = new Worker(workerUrl);
    const waiting = new Map<string, Array<{ resolve: (paths: CallPaths | null) => void; reject: (reason: Error) => void }>>();
    const giveUp = (): void => {
        for (const { reject } of [...waiting.values()].flat()) {
            reject(new Error('the call paths could not be looked up'));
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
        // the report stays on screen when only its call paths could not be found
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
        } else if (data.kind === 'paths') {
            waiting.get(data.problem)?.forEach(({ resolve }) => resolve(data.paths));
            waiting.delete(data.problem);
        } else {
            finished = true;
            events.onFinished(data);
        }
    });
    // for example when the browser has no memory left
    worker.addEventListener('error', (event) => {
        event.preventDefault();
        end();
        fail({ kind: 'unexpected', message: event.message || 'the browser stopped the work, maybe because the memory was full', position: null });
    });
    worker.postMessage(request);
    return {
        pathsOf: (problem) => new Promise((resolve, reject) => {
            waiting.set(problem, [...(waiting.get(problem) ?? []), { resolve, reject }]);
            if (gone) {
                giveUp();
                return;
            }
            worker.postMessage({ kind: 'paths', problem } satisfies Request);
            setTimeout(() => {
                if (waiting.has(problem)) {
                    end();
                }
            }, PATHS_TIMEOUT_MS);
        }),
        stop: end,
    };
}
