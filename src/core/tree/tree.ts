/**
 * Builds the model every analysis reads: the chosen threads, what each was doing,
 * and the time of every method summed over all of them.
 *
 * @author Braydon (Rainnny)
 */
import type { Frame, Model, SamplerData, Thread } from '../format/types.ts';
import { classifyThread } from '../classify/waits/classify.ts';
import { addSelf, frameKey, IDLE } from './calltree.ts';

function addInto(target: Float64Array, source: Float64Array): void {
    for (let i = 0; i < target.length; i++) {
        target[i]! += source[i]!;
    }
}

const sum = (values: Float64Array): number => values.reduce((total, value) => total + value, 0);

/**
 * Sums self time per method across every call path and thread.
 *
 * Self time is the safe thing to aggregate this way; inclusive time would
 * double-count under recursion.
 * Idle nodes are left out so the frame table sums to active time. One frame key
 * can be both: libc read is a stall under a region file and idle under the
 * console, and only the console nodes drop. Blocked time stays, on the native
 * leaf it was sampled at; blame.ts moves it to the method that waited.
 */
function sumFrames(threads: Thread[], windowCount: number): Map<string, Frame> {
    const frames = new Map<string, Frame>();
    const byNumber: Frame[] = [];
    for (const thread of threads) {
        for (let node = 0; node < thread.count; node++) {
            if (thread.state[node] === IDLE) {
                continue;
            }
            const number = thread.frame[node]!;
            let frame = byNumber[number];
            if (!frame) {
                const key = frameKey(thread.names, number);
                frame = frames.get(key) ?? {
                    key,
                    className: thread.names.classNames[number]!,
                    methodName: thread.names.methodNames[number]!,
                    lines: new Set<number>(),
                    selfByWindow: new Float64Array(windowCount),
                    selfTotal: 0,
                    threads: new Set<string>(),
                };
                frames.set(key, frame);
                byNumber[number] = frame;
            }
            addSelf(frame.selfByWindow, thread, node);
            if (thread.line[node]) {
                frame.lines.add(thread.line[node]!);
            }
            frame.threads.add(thread.name);
        }
    }
    for (const frame of frames.values()) {
        frame.selfTotal = sum(frame.selfByWindow);
    }
    return frames;
}

/**
 * @param opts.threadFilter keep only threads whose name satisfies this
 * predicate. A real profile samples every thread on the server (221 on the
 * sample this was tuned against), and scoping to the tick threads is usually the
 * only way to get a meaningful denominator. See threads.ts for auto-detection.
 */
export function buildModel(data: SamplerData, opts: { threadFilter?: (name: string) => boolean } = {}): Model {
    const windows = [...(data.time_windows ?? [])];
    const windowCount = windows.length;
    const mode = data.metadata?.sampler_mode ?? 'EXECUTION';
    const threads = (data.threads ?? [])
        .filter((tree) => (opts.threadFilter ? opts.threadFilter(tree.name) : true))
        .map((tree): Thread => ({ ...tree, ...classifyThread(tree, mode) }));

    const totalByWindow = new Float64Array(windowCount);
    for (const thread of threads) {
        addInto(totalByWindow, thread.totalByWindow);
    }

    return {
        windows,
        windowCount,
        threads,
        frames: sumFrames(threads, windowCount),
        totalByWindow,
        total: sum(totalByWindow),
        mode,
        metadata: data.metadata ?? {},
        windowStats: data.time_window_statistics ?? {},
        classSources: data.class_sources ?? {},
    };
}
