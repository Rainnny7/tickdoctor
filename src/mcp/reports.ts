/**
 * Loads and judges reports for the tools, and keeps the last ones, since an agent
 * asks several questions about the same report.
 *
 * @author Braydon (Rainnny)
 */
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { load, parseTarget, type Target } from '../cli/fetch.ts';
import { buildClassifier } from '../core/classify/attribute.ts';
import { analyseHeap } from '../core/details/heap.ts';
import { findProblems, type FindingsInput } from '../core/findings/index.ts';
import { decode } from '../core/format/decode.ts';
import type { Model } from '../core/format/types.ts';
import { judgeHealth, stateOf, type StateSettings } from '../core/health/index.ts';
import { callPaths, healthResult, heapResult, problemIds, profileResult, safeReport, type CallPaths, type ReportResult } from '../core/result/index.ts';
import { selectRules, targetOf } from '../core/rules/index.ts';
import { modelEnvironment } from '../core/runtime/environment.ts';
import { buildModel } from '../core/tree/tree.ts';
import { analysisDigest } from '../history/digest.ts';
import { looksSaved, readSaved } from '../history/entry.ts';
import { isReference, readReference } from '../history/store.ts';
import { readOverlapGroups } from '../plugins/overlaps.ts';
import { detectPacks, readSettings, resolveRules } from '../rules/index.ts';

/** Room for several of the largest reports seen. */
const MAX_KEPT_BYTES = 512 * 1024 * 1024;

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
const withoutPaths = (result: ReportResult): OpenReport => ({ result, pathsOf: async () => null, bytes: JSON.stringify(result).length * 2 });

async function open(target: Target): Promise<OpenReport> {
    const { buffer, type } = await load(target);
    if (target.kind === 'file' && looksSaved(buffer)) {
        try {
            return withoutPaths(readSaved(buffer));
        } catch (error) {
            throw new Error(`this file looks like a saved result, but ${(error as Error).message}`, { cause: error });
        }
    }
    const raw = decode(buffer, type);
    // taken before the report is cleaned: only values that a problem names are shown
    const settings: StateSettings = { catalogue: readSettings(), files: raw.data.metadata?.server_configurations, overlapGroups: readOverlapGroups() };
    const decoded = safeReport(raw);
    const digest = await analysisDigest();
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

/**
 * Makes the function that opens a report by link, code or path, or a result of the
 * history by `saved:<server>/<id>`. It forgets the ones
 * not used for longest. `sparkOnly` is for callers that pass on what others wrote.
 */
export function createReports({ maxBytes = MAX_KEPT_BYTES, sparkOnly = true } = {}): (named: string) => Promise<OpenReport> {
    // a Map keeps the order of insertion, so the first is the one not used for longest
    const kept = new Map<string, { report: Promise<OpenReport>; bytes: number }>();

    const makeRoom = (): void => {
        let total = [...kept.values()].reduce((sum, { bytes }) => sum + bytes, 0);
        for (const [key, { bytes }] of kept) {
            if (total <= maxBytes) {
                break;
            }
            kept.delete(key);
            total -= bytes;
        }
    };

    return async (named) => {
        if (isReference(named.trim())) {
            return withoutPaths(await readReference(named.trim()));
        }
        const target = parseTarget(named.trim(), { sparkOnly });
        let key = target.code;
        if (target.kind === 'file') {
            // a file that was written again is another report
            const info = await stat(target.path).catch(() => null);
            key = `${resolve(target.path)}\n${info?.mtimeMs}\n${info?.size}`;
        }
        let entry = kept.get(key);
        kept.delete(key);
        if (!entry) {
            const created = { report: open(target), bytes: 0 };
            entry = created;
            created.report.then(({ bytes }) => {
                created.bytes = bytes;
                makeRoom();
            }, () => {
                if (kept.get(key) === created) {
                    kept.delete(key);
                }
            });
        }
        kept.set(key, entry);
        return entry.report;
    };
}
