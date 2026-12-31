#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';

import { analyse, type Hotspot } from '../core/details/analyze.ts';
import { analyseAllocations } from '../core/details/alloc.ts';
import { buildClassifier } from '../core/classify/attribute.ts';
import { decode, type Decoded } from '../core/format/decode.ts';
import { modelEnvironment, type Environment } from '../core/runtime/environment.ts';
import { findProblems } from '../core/findings/index.ts';
import { load } from './fetch.ts';
import { recommendFlags } from '../core/runtime/flags.ts';
import { splitTime } from '../core/classify/idle.ts';
import { analyseHeap } from '../core/details/heap.ts';
import { histogramFromHprof, isHprof } from '../hprof/hprof.ts';
import { renderAllocation, renderFlags, renderHeap, renderSampler, renderScan } from './report.ts';
import { detectPacks, PACKS, resolveRules } from '../core/rules/index.ts';
import { scanCodebase } from '../source/scan.ts';
import { loadIndex, sourceLookup } from '../source/source.ts';
import { detectTickThreads, describeDetection } from '../core/classify/threads.ts';
import { buildModel } from '../core/tree/tree.ts';
import type { Config, Model } from '../core/format/types.ts';
import { aggregationMode, profileDurationMs } from '../core/tree/windows.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const USAGE = `
spark-reader · read a spark report from any Minecraft server or proxy

  node src/cli/cli.ts <code|url|file> [options]

  <code|url|file>   a spark code (abc123def), a spark.lucko.me or bytebin URL,
                    or a path to a downloaded profile / heap dump

Defaults are broad: all threads, all frames, and the full micro worklist are
on unless you narrow them. Percentages stay over ACTIVE time (idle threads
excluded, blocked ones kept), so a wide thread scope doesn't distort them.

Options:
  --thread <regex>  only analyse threads whose name matches
                    e.g. --thread 'Server thread|Region|Async World'
  --tick-threads    auto-scope to the server's tick threads only, so the frame
                    list isn't diluted by async/netty/plugin pools.
  --all-threads     analyse every sampled thread (default on).
  --no-micro        hide the per-method micro-optimisation worklist.
  --micro           list EVERY method you own, no noise floor (default on).
  --ours            only frames attributable to your code.
  --all             include frames not attributable to your code (default on).
  --limit <n>       rows in the hotspot list                 (default 12)
  --bad <n>         how many minutes the timeline marks as worst
  --rules <packs>   comma-separated: ${Object.keys(PACKS).join(',')}  (default: auto-detect)
  --scan            skip the profile entirely and STATICALLY scan source for every
                    catalogued anti-pattern (source patterns). ○-confidence:
                    locations, not proof of hotness; cross-check against a profile.
                      node src/cli/cli.ts scan               scan config.json codebases
                      node src/cli/cli.ts scan ./src         scan one directory, no config
                      node src/cli/cli.ts scan ./src --rules kotlin,folia   specific packs
  --flags           recommend JVM flags from THIS profile's runtime statistics
                    (heap, GC pause behaviour, tick budget, CPU) and print the
                    running command line with the changes applied. Every
                    recommendation cites the number behind it; a check with no
                    evidence in the profile prints nothing.
  --stacks          print the full stack of each hotspot
  --json            emit the analysis as JSON, without names of people, startup
                    arguments or server configs
  --config <path>   codebase config. Resolution order: --config, then
                    $SPARK_READER_CONFIG, then config.json in the tool's folder.
                    Optional: without one, frames are not mapped to your source.
  --refresh-index   rebuild the class-to-file index from disk
  --help

Examples:
  node src/cli/cli.ts LeBHWb63vo --tick-threads --thread 'Server thread'
  node src/cli/cli.ts LeBHWb63vo --ours --tick-threads
  node src/cli/cli.ts ./dump.sparkprofile --rules jvm,paper --no-micro
`;

/**
 * Loads the source config, most specific first: --config, then
 * $SPARK_READER_CONFIG, then config.json in the tool's folder. Only a file the
 * user named has to exist; without the default one, no source is configured.
 */
async function loadConfig(explicit?: string): Promise<{ config: Config; path: string | null }> {
    const named = explicit || process.env['SPARK_READER_CONFIG'];
    const path = named ? resolvePath(named) : join(ROOT, 'config.json');
    let text: string;
    try {
        text = await readFile(path, 'utf8');
    } catch (error) {
        if (!named && (error as NodeJS.ErrnoException).code === 'ENOENT') {
            return { config: { codebases: [] }, path: null };
        }
        throw new Error(`cannot read config at ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
        return { config: JSON.parse(text) as Config, path };
    } catch (error) {
        throw new Error(`config at ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
}

/**
 * What a report says about itself that names nobody. spark's metadata also holds
 * who ran the profiler, the startup arguments, server configs and a comment
 * typed by hand, so fields are picked one by one and new ones stay out.
 */
function safeMetadata(model: Model) {
    const metadata = model.metadata;
    const platform = metadata.platform_metadata;
    return {
        platform: platform
            ? {
                  type: platform.type,
                  name: platform.name,
                  brand: platform.brand,
                  version: platform.version,
                  minecraftVersion: platform.minecraft_version,
              }
            : null,
        startTime: metadata.start_time,
        endTime: metadata.end_time,
        durationMs: profileDurationMs(model),
        intervalMicros: metadata.interval,
        mode: model.mode,
        engine: metadata.sampler_engine,
        engineVersion: metadata.sampler_engine_version,
        numberOfTicks: metadata.number_of_ticks,
        aggregation: aggregationMode(metadata),
    };
}

/** The runtime facts without the startup arguments, which can carry paths and secrets. */
function safeEnvironment(environment: Environment | null) {
    if (!environment) {
        return null;
    }
    const { vmArgs: _vmArgs, flags: _flags, tps, ...safe } = environment;
    // a proxy has no ticks and reports 0
    return { ...safe, tps: tps && tps.last1m > 0 ? tps : null };
}

function serialise(h: Hotspot) {
    return {
        method: h.title,
        blame: h.blame,
        path: h.repoPath,
        line: h.location?.line ?? null,
        state: h.state,
        wait: h.wait,
        share: h.share,
        msPerTick: h.msPerTick,
        selfTotal: h.selfTotal,
        threads: h.threads,
        contributors: h.contributors,
        stack: h.stack,
        source: h.source,
    };
}

async function main(): Promise<void> {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            thread: { type: 'string' },
            'all-threads': { type: 'boolean', default: true },
            'tick-threads': { type: 'boolean', default: false },
            micro: { type: 'boolean', default: true },
            'no-micro': { type: 'boolean', default: false },
            limit: { type: 'string' },
            bad: { type: 'string' },
            all: { type: 'boolean', default: true },
            ours: { type: 'boolean', default: false },
            rules: { type: 'string' },
            scan: { type: 'boolean', default: false },
            flags: { type: 'boolean', default: false },
            stacks: { type: 'boolean', default: false },
            json: { type: 'boolean', default: false },
            config: { type: 'string' },
            'refresh-index': { type: 'boolean', default: false },
            help: { type: 'boolean', default: false },
        },
    });

    const requestedPacks = values.rules?.split(',').map((name) => name.trim());
    if (requestedPacks) {
        // fails on a mistyped pack before anything is fetched
        resolveRules(requestedPacks);
    }

    // `scan` reads the codebase directly and needs no profile. Two forms:
    //   cli.ts scan                 scan the codebases in config.json
    //   cli.ts scan <dir>           scan an ad-hoc directory, no config needed
    // (`--scan <dir>` works too). An explicit dir wins over config.json.
    const doScan = values.scan || positionals[0] === 'scan';
    const scanPath = positionals[0] === 'scan' ? positionals[1] : values.scan ? positionals[0] : undefined;
    const target = doScan ? undefined : positionals[0];
    if (values.help || (!target && !doScan)) {
        process.stdout.write(`${USAGE}\n`);
        process.exit(target || doScan ? 0 : 1);
    }

    if (doScan) {
        // an explicit directory synthesises a one-file-set codebase so you can
        // point scan at anything without writing a config.json first
        let config: Config;
        if (scanPath) {
            const abs = resolvePath(scanPath);
            config = {
                rulePacks: 'auto',
                codebases: [{ name: basename(abs) || 'scan', path: abs, sourceRoots: ['.'], packages: [], extensions: ['.java', '.kt', '.kts', '.groovy'] }],
            };
            process.stderr.write(`· scanning ${abs}\n`);
        } else {
            const loaded = await loadConfig(values.config);
            if (!loaded.path) {
                throw new Error('scan needs source to read: pass a directory (scan ./src) or a config (--config <path>)');
            }
            config = loaded.config;
            process.stderr.write(`· config ${loaded.path} · scanning source\n`);
        }
        const packs = requestedPacks ?? Object.keys(PACKS);
        const report = await scanCodebase(config, resolveRules(packs), packs, values.limit ? { limitPerRule: Number(values.limit) } : {});
        if (values.json) {
            process.stdout.write(
                `${JSON.stringify(
                    {
                        filesScanned: report.filesScanned,
                        codebases: report.codebases,
                        packs: report.packs,
                        suppressed: report.suppressed,
                        results: report.results.map((r) => ({
                            id: r.rule.id,
                            title: r.rule.title,
                            tags: r.rule.tags,
                            why: r.rule.why,
                            fix: r.rule.fix,
                            totalMatches: r.totalMatches,
                            fileCount: r.fileCount,
                            matches: r.matches,
                        })),
                    },
                    null,
                    2,
                )}\n`,
            );
        } else {
            process.stdout.write(`${renderScan(report)}\n`);
        }
        return;
    }

    if (!target) {
        process.stdout.write(`${USAGE}\n`);
        process.exit(1);
    }

    const { config, path: configPath } = await loadConfig(values.config);
    process.stderr.write(
        configPath ? `· config ${configPath}\n` : '· no source configured, so results are not mapped to your files (optional, see README)\n',
    );

    // A real binary heap dump (jmap / -XX:+HeapDumpOnOutOfMemoryError /
    // `/spark heapdump`) is far too large to buffer, so stream it into the same
    // flat histogram spark's heap summary yields instead of going through load().
    let decoded: Decoded;
    let code: string;
    if (await isHprof(target)) {
        process.stderr.write('· hprof binary heap dump · streaming class histogram\n');
        const data = await histogramFromHprof(target, (m) => process.stderr.write(m));
        decoded = { type: 'heap', data };
        code = basename(target);
    } else {
        process.stderr.write('· fetching\n');
        const loaded = await load(target);
        process.stderr.write('· decoding\n');
        decoded = await decode(loaded.buffer, loaded.type);
        // a file path would carry the user's account name into the JSON
        code = basename(loaded.code);
    }

    if (decoded.type === 'heap') {
        const classifier = buildClassifier(config);
        const report = analyseHeap(decoded.data, classifier);
        process.stdout.write(
            values.json ? `${JSON.stringify(report, null, 2)}\n` : `${renderHeap(report, classifier)}\n`,
        );
        return;
    }

    const index = await loadIndex(config, { refresh: values['refresh-index'] });
    if (config.codebases.length && index.size === 0) {
        process.stderr.write(`! no classes indexed from ${configPath}, check "path" and "sourceRoots"\n`);
    }

    process.stderr.write('· analysing\n');
    const allThreads = decoded.data.threads ?? [];
    let threadFilter: ((name: string) => boolean) | undefined;
    let scope: string;
    let autoScoped = false;

    if (values.thread) {
        let re: RegExp;
        try {
            re = new RegExp(values.thread, 'i');
        } catch (e) {
            throw new Error(`--thread is not a valid regex: ${e instanceof Error ? e.message : String(e)}`);
        }
        threadFilter = (n) => re.test(n);
        scope = `--thread '${values.thread}'`;
    } else if (values['tick-threads']) {
        // opt back into the old default: auto-detect the tick threads so real
        // work isn't divided by a mostly-idle 200-thread denominator
        const detected = detectTickThreads(allThreads);
        if (detected.names.size && detected.names.size < allThreads.length) {
            threadFilter = (n) => detected.names.has(n);
            autoScoped = true;
            scope = `auto-scoped to ${detected.names.size} tick thread(s) (${describeDetection(detected)})`;
            process.stderr.write(`· ${scope}\n`);
        } else if (detected.names.size >= allThreads.length && allThreads.length > 0) {
            // every sampled thread is already a tick thread, so nothing to scope
            scope = `all ${allThreads.length} threads (already all tick threads)`;
        } else {
            // no tick threads recognised: an unusual platform, or a proxy/client
            // profile. Analyse everything rather than silently showing nothing.
            scope = `all ${allThreads.length} threads (no tick threads recognised, unusual platform?)`;
        }
    } else {
        // default: every sampled thread. Percentages are still over ACTIVE time
        // (idle threads excluded from the denominator), so the mostly-idle
        // pool doesn't distort them. Use --tick-threads to narrow the frames.
        scope = `all ${allThreads.length} threads · --tick-threads to auto-scope`;
    }

    const model = buildModel(decoded.data, threadFilter ? { threadFilter } : {});
    if (!model.threads.length) {
        const available = allThreads.map((t) => t.name).slice(0, 20);
        throw new Error(
            `--thread '${values.thread}' matched no threads.\nAvailable (first 20):\n  ${available.join('\n  ')}`,
        );
    }
    if (!model.windowCount) {
        process.stderr.write('! no time windows in this profile, window comparison unavailable\n');
    }

    // --flags asks a question about the runtime, not the code, so it short-circuits
    // before the blame walk and source indexing that the hotspot report needs.
    if (values.flags) {
        const env = modelEnvironment(model);
        if (!env) {
            throw new Error('this profile carries no runtime statistics, so there are no flags to read');
        }
        const time = splitTime(model);
        const advice = recommendFlags({
            env,
            gcShareOfActive: time.active > 0 ? time.gc / time.active : null,
        });
        // the recommended line repeats every startup argument, so only the text output has it
        const { recommended: _recommended, ...safeAdvice } = advice;
        process.stdout.write(
            values.json
                ? `${JSON.stringify({ code, environment: safeEnvironment(env), advice: safeAdvice }, null, 2)}\n`
                : `${renderFlags(advice, env)}\n`,
        );
        return;
    }

    // --all / --micro default on; --ours / --no-micro opt back out.
    const onlyOurs = values.ours;
    const micro = values.micro && !values['no-micro'];

    const classifier = buildClassifier(config, model.classSources);
    const lookup = sourceLookup(config, index);
    const packs = requestedPacks ?? (config.rulePacks === 'auto' || !config.rulePacks ? detectPacks(model) : config.rulePacks);
    const findings = await findProblems({
        model,
        environment: modelEnvironment(model),
        classifier,
        rules: resolveRules(packs),
        source: lookup,
    });

    // Allocation profiles are a different question ("what allocates", in bytes)
    // and need per-node attribution, not the execution self-time model.
    if (model.mode === 'ALLOCATION') {
        const alloc = await analyseAllocations(model, lookup, classifier, {
            limit: values.limit ? Number(values.limit) : 25,
        });
        process.stdout.write(
            values.json ? `${JSON.stringify({ code, findings, scope, packs, ...alloc, metadata: safeMetadata(model) }, null, 2)}\n` : `${renderAllocation(alloc, classifier, { stacks: values.stacks, findings })}\n`,
        );
        return;
    }

    const analysis = await analyse(model, config, lookup, {
        limit: values.limit ? Number(values.limit) : 12,
        ...(values.bad ? { badCount: Number(values.bad) } : {}),
        onlyOurs,
        micro,
    });

    if (values.json) {
        process.stdout.write(
            `${JSON.stringify(
                {
                    code,
                    findings,
                    metadata: safeMetadata(model),
                    scope,
                    environment: safeEnvironment(analysis.environment),
                    threadCount: analysis.threadCount,
                    time: {
                        total: analysis.time.total,
                        idle: analysis.time.idle,
                        blocked: analysis.time.blocked,
                        unclear: analysis.time.unclear,
                        running: analysis.time.running,
                        active: analysis.time.active,
                        gc: analysis.time.gc,
                        jit: analysis.time.jit,
                    },
                    packs,
                    windows: analysis.windows.map((w) => ({ id: w.id, start: w.start.toISOString(), stats: w.stats })),
                    worstWindows: analysis.split.bad.map((w) => w.id),
                    rankedBy: analysis.split.bad.length ? analysis.split.metric : null,
                    oursShare: analysis.oursShare,
                    ownerShares: analysis.ownerShares,
                    hot: analysis.hot.map(serialise),
                    ...(micro ? { ours: analysis.ours.map(serialise) } : {}),
                },
                null,
                2,
            )}\n`,
        );
        return;
    }

    process.stdout.write(
        `${renderSampler(analysis, classifier, { stacks: values.stacks, micro, scope, autoScoped, findings })}\n`,
    );
}

main().catch((err: unknown) => {
    process.stderr.write(`\n${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
});
