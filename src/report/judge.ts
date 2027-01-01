/**
 * Turns the bytes of a report into a judged result, with the built-in rules and no
 * source. Runs in a browser too.
 *
 * @author Braydon (Rainnny)
 */
import { buildClassifier } from '../core/classify/attribute.ts';
import { analyseAllocations } from '../core/details/alloc.ts';
import { analyse } from '../core/details/analyze.ts';
import { analyseHeap } from '../core/details/heap.ts';
import { findProblems, type FindingsInput } from '../core/findings/index.ts';
import { decode, type Decoded } from '../core/format/decode.ts';
import { NO_SOURCE } from '../core/format/source.ts';
import type { Model, SparkType } from '../core/format/types.ts';
import { judgeHealth, stateOf, type StateSettings } from '../core/health/index.ts';
import { callPaths, healthResult, heapResult, lookUp, lookupNames, problemIds, profileResult, safeReport, type CallPaths, type Lookup, type LookupName, type ReportResult } from '../core/result/index.ts';
import { selectRules, targetOf } from '../core/rules/index.ts';
import { modelEnvironment } from '../core/runtime/environment.ts';
import { buildModel } from '../core/tree/tree.ts';
import { analysisState } from '../files/shipped.ts';
import { detectPacks, readOverlapGroups, readSettings, resolveRules } from '../rules/builtin.ts';
import { ReportError } from './errors.ts';

/** A judged report. */
export interface OpenReport {
    result: ReportResult;
    /** The call paths of a problem of this report. Null for an id it does not have, and for a saved result. */
    pathsOf(id: string): Promise<CallPaths | null>;
    /** What one plugin or method costs, by its name or a part of it. Null for a name the report does not have, and for a saved result. */
    find(name: string): Promise<Lookup | null>;
    /** All that `find` knows, the most expensive first. Empty for a saved result. */
    names(): Promise<LookupName[]>;
    /** It was saved as JSON and came as a file, so anyone can have written its text and its commands. */
    savedFile: boolean;
    /** Roughly how much memory it takes. */
    bytes: number;
}

/** The arrays of the call trees are nearly all of a model. */
const weigh = (model: Model): number =>
    model.threads.flatMap((thread) => Object.values(thread)).reduce((sum, value) => (ArrayBuffer.isView(value) ? sum + value.byteLength : sum), 0);

/** What holds no call paths: a saved result, a heap summary or a health report. */
export const withoutPaths = (result: ReportResult, savedFile = false): OpenReport => ({ result, savedFile, pathsOf: async () => null, find: async () => null, names: async () => [], bytes: JSON.stringify(result).length * 2 });

/** As many rows as the command line shows when it is not told otherwise. */
const METHODS = 12;
const ALLOCATION_SITES = 25;

export interface JudgeOptions {
    /** Also fills `details` and `allocation`, which takes longer. */
    details?: boolean;
    /** Called when the report was read and the judging begins. */
    onRead?: () => void;
}

function read(buffer: Uint8Array, type: SparkType | null): Decoded {
    try {
        return decode(buffer, type);
    } catch (error) {
        throw new ReportError('damaged', error instanceof Error ? error.message : 'could not read this spark report', { cause: error });
    }
}

/** Judges an unpacked report. `type` is what the server said it is, if it did. */
export async function judgeReport(buffer: Uint8Array, type: SparkType | null, { details = false, onRead }: JudgeOptions = {}): Promise<OpenReport> {
    const raw = read(buffer, type);
    onRead?.();
    // taken before the report is cleaned: only values that a problem names are shown
    const settings: StateSettings = { catalogue: readSettings(), files: raw.data.metadata?.server_configurations, overlapGroups: readOverlapGroups() };
    const decoded = safeReport(raw);
    const digest = await analysisState();
    if (decoded.type === 'heap') {
        return withoutPaths(heapResult(decoded.data, analyseHeap(decoded.data, buildClassifier({ codebases: [] })), { digest }));
    }

    if (decoded.type === 'health') {
        return withoutPaths(healthResult(judgeHealth(decoded.data, settings), decoded.data.metadata?.generated_time, { digest }));
    }

    const model = buildModel(decoded.data);
    if (!model.threads.length) {
        throw new ReportError('empty', 'this report holds no threads, so there is nothing to look at');
    }
    const rules = selectRules(resolveRules(detectPacks(model)), targetOf(model));
    const classifier = buildClassifier({ codebases: [] }, model.classSources);
    const input: FindingsInput = {
        model,
        environment: modelEnvironment(model),
        classifier,
        rules: rules.rules,
    };
    const findings = await findProblems({ ...input, settings });
    const measured = !details ? {}
        : model.mode === 'ALLOCATION' ? { allocation: await analyseAllocations(model, NO_SOURCE, classifier, { limit: ALLOCATION_SITES }) }
            : { analysis: await analyse(model, { codebases: [] }, NO_SOURCE, { limit: METHODS, onlyOurs: false, micro: true }) };
    return {
        result: profileResult({ model, findings, rules, state: stateOf(model, findings, settings), digest, ...measured }),
        // looked up again on demand: it takes less than a second, and the samples would double the memory.
        // The settings change no path, so the private files are not kept for it
        pathsOf: async (id) => {
            let paths: CallPaths | null = null;
            await findProblems({
                ...input,
                onGroup: (group, samples) => {
                    const pick = samples.picks[problemIds(group).findIndex((known) => known === id)];
                    paths ??= pick ? callPaths(model, samples, pick) : null;
                },
            });
            return paths;
        },
        find: (name) => lookUp(input, name),
        names: () => lookupNames(input),
        savedFile: false,
        bytes: weigh(model),
    };
}
