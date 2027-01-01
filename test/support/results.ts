/**
 * Small made-up results, with only what a test names set to something. The rest is
 * filled in from the published schema, so that each is complete.
 *
 * @author Braydon (Rainnny)
 */
import { readFileSync } from 'node:fs';
import type { ReportResult } from '../../src/core/result/types.ts';

export interface Made {
    startedAt?: string | null;
    endedAt?: string | null;
    kind?: ReportResult['report']['kind'];
    plugins?: Array<[name: string, version: string | null]>;
    pluginCount?: number;
    settings?: Array<[id: string, world: string | null, now: number | string | boolean]>;
    flags?: string[];
    maxHeap?: number;
    java?: string;
    cpu?: [model: string, threads: number];
    software?: string;
    version?: string;
    players?: number;
    /** Problems of the tick threads: id, percent, ms per tick. */
    problems?: Array<[id: string, percent: number, msPerTick: number | null]>;
    /** All that plugins cost on the tick threads: id, percent. */
    pluginCosts?: Array<[id: string, percent: number]>;
    slowTicksOverMs?: number;
    /** Which state of TickDoctor judged it. */
    analysis?: string | null;
}

interface Schema {
    $ref?: string;
    const?: unknown;
    enum?: unknown[];
    anyOf?: Schema[];
    type?: string | string[];
    properties?: Record<string, Schema>;
    items?: Schema;
}
const { $defs } = JSON.parse(readFileSync(new URL('../../docs/result.schema.json', import.meta.url), 'utf8')) as { $defs: Record<string, Schema> };

const EMPTY: Record<string, unknown> = { null: null, array: [], string: '', number: 0, integer: 0, boolean: false };

/** The value with every field its schema has: null, an empty list, or the first value allowed where none is given. */
function complete(value: unknown, schema: Schema): unknown {
    const resolved = schema.$ref ? $defs[schema.$ref.replace('#/$defs/', '')]! : schema;
    if (resolved.anyOf) {
        if (value === undefined || value === null) {
            return null;
        }
        return complete(value, resolved.anyOf.find(({ type }) => type !== 'null')!);
    }
    if (resolved.properties && value !== null) {
        const given = (value ?? {}) as Record<string, unknown>;
        return Object.fromEntries(Object.entries(resolved.properties).map(([name, inner]) => [name, complete(given[name], inner)]));
    }
    if (Array.isArray(value)) {
        return value.map((item) => complete(item, resolved.items!));
    }
    if (value !== undefined) {
        return value;
    }
    const types = [resolved.type].flat();
    return resolved.enum ? (resolved.enum.includes(null) ? null : resolved.enum[0]) : resolved.const ?? EMPTY[types.includes('null') ? 'null' : types[0]!];
}

export function made({ startedAt = '2026-01-01T10:00:00.000Z', endedAt = null, kind = 'time', plugins = [], pluginCount, settings, flags = [], maxHeap, java, cpu, software = 'Paper', version = '1', players, problems, pluginCosts = [], slowTicksOverMs, analysis = 'a' }: Made = {}): ReportResult {
    const result = {
        format: 'tickdoctor',
        version: 1,
        analysis,
        report: {
            kind, startedAt, endedAt, slowTicksOverMs: slowTicksOverMs ?? null,
            platform: { type: 'server', name: software, brand: null, version, minecraftVersion: '1.21.1' },
            plugins: plugins.map(([name, pluginVersion]) => ({ name, version: pluginVersion })),
            pluginCount: pluginCount ?? plugins.length,
        },
        findings: problems ? {
            verdict: { level: 'healthy', numbers: { tps1m: 20, medianMs: 10, p95Ms: 20 } },
            main: { id: 'tick', problems: problems.map(([id, percent, msPerTick]) => ({ id, title: `About ${id}`, kind: 'plugin', owner: { name: id.slice(id.indexOf(':') + 1) }, cost: { percent, msPerTick, megabytesPerTick: null } })), plugins: pluginCosts.map(([id, percent]) => ({ id, percent })) },
            others: [],
        } : null,
        runtime: kind === 'heap' ? null : {
            java: java ? { vendor: 'Any', version: java, build: java } : null,
            cpu: cpu ? { model: cpu[0], threads: cpu[1] } : null,
            heap: maxHeap ? { usedBytes: 1, committedBytes: 1, maxBytes: maxHeap } : null,
            collector: 'g1', memoryFlags: flags, playerCount: players ?? null,
        },
        details: null,
        knownSettings: settings ? settings.map(([id, world, now]) => ({ id, world, key: id, now })) : null,
        private: null,
    };
    return complete(result, $defs['ReportResult']!) as ReportResult;
}
