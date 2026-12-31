/**
 * Turns the bytes of a report into a judged result, with the built-in rules and no
 * source. Runs in a browser too.
 *
 * @author Braydon (Rainnny)
 */
import { buildClassifier } from '../core/classify/attribute.ts';
import { analyseHeap } from '../core/details/heap.ts';
import { findProblems, type FindingsInput } from '../core/findings/index.ts';
import { decode } from '../core/format/decode.ts';
import type { Model, SparkType } from '../core/format/types.ts';
import { judgeHealth, stateOf, type StateSettings } from '../core/health/index.ts';
import { callPaths, healthResult, heapResult, problemIds, profileResult, safeReport, type CallPaths, type ReportResult } from '../core/result/index.ts';
import { selectRules, targetOf } from '../core/rules/index.ts';
import { modelEnvironment } from '../core/runtime/environment.ts';
import { buildModel } from '../core/tree/tree.ts';
import { analysisState } from '../files/shipped.ts';
import { detectPacks, readOverlapGroups, readSettings, resolveRules } from '../rules/builtin.ts';

/** A judged report. */
export interface OpenReport {
    result: ReportResult;
    /** The call paths of a problem of this report. Null for an id it does not have, and for a saved result. */
    pathsOf(id: string): Promise<CallPaths | null>;
    /** Roughly how much memory it takes. */
    bytes: number;
}

/** The arrays of the call trees are nearly all of a model. */
const weigh = (model: Model): number =>
    model.threads.flatMap((thread) => Object.values(thread)).reduce((sum, value) => (ArrayBuffer.isView(value) ? sum + value.byteLength : sum), 0);

/** What holds no call paths: a saved result, a heap summary or a health report. */
export const withoutPaths = (result: ReportResult): OpenReport => ({ result, pathsOf: async () => null, bytes: JSON.stringify(result).length * 2 });

/** Judges an unpacked report. `type` is what the server said it is, if it did. */
export async function judgeReport(buffer: Uint8Array, type: SparkType | null): Promise<OpenReport> {
    const raw = decode(buffer, type);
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
        throw new Error('this report holds no threads, so there is nothing to look at');
    }
    const rules = selectRules(resolveRules(detectPacks(model)), targetOf(model));
    const input: FindingsInput = {
        model,
        environment: modelEnvironment(model),
        classifier: buildClassifier({ codebases: [] }, model.classSources),
        rules: rules.rules,
    };
    const findings = await findProblems({ ...input, settings });
    return {
        result: profileResult({ model, findings, rules, state: stateOf(model, findings, settings), digest }),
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
        bytes: weigh(model),
    };
}
