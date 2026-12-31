#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { basename, dirname, join, resolve as resolvePath } from 'node:path';

import { analyse } from '../core/details/analyze.ts';
import { analyseAllocations } from '../core/details/alloc.ts';
import { buildClassifier } from '../core/classify/attribute.ts';
import { decode, type Decoded } from '../core/format/decode.ts';
import { modelEnvironment } from '../core/runtime/environment.ts';
import { findProblem, findProblems } from '../core/findings/index.ts';
import { heapResult, problemIds, profileResult, safeReport, type ReportResult } from '../core/result/index.ts';
import { load, parseTarget } from './fetch.ts';
import { recommendFlags } from '../core/runtime/flags.ts';
import { splitTime } from '../core/classify/idle.ts';
import { analyseHeap } from '../core/details/heap.ts';
import { histogramFromHprof, isHprof } from '../hprof/hprof.ts';
import { renderFlags } from './flags.ts';
import { renderAllocation, renderHeap, renderSampler, renderScan } from './report.ts';
import { selectRules, targetOf, type RulePack } from '../core/rules/index.ts';
import { configuredRuleFiles, detectPacks, PACKS, readRuleFiles, readSettings, resolveRules } from '../rules/index.ts';
import { scanCodebase } from '../source/scan.ts';
import { loadIndex, sourceLookup } from '../source/source.ts';
import { detectTickThreads, describeDetection } from '../core/classify/threads.ts';
import { buildModel } from '../core/tree/tree.ts';
import type { Config } from '../core/format/types.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const USAGE = `
spark-reader · read a spark report from any Minecraft server or proxy

  node src/cli/cli.ts <code|url|file> [options]

  node src/cli/cli.ts mcp       serve reports to an AI agent over MCP (stdio)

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
  --rules-file <path>  add rules from a YAML file; repeat for more. One with the id of a
                    built-in rule replaces it. See docs/development.md
  --scan            skip the profile entirely and STATICALLY scan source for every
                    catalogued anti-pattern (source patterns). ○-confidence:
                    locations, not proof of hotness; cross-check against a profile.
                      node src/cli/cli.ts scan               scan config.json codebases
                      node src/cli/cli.ts scan ./src         scan one directory, no config
                      node src/cli/cli.ts scan ./src --rules kotlin,folia   specific packs
  --flags           recommend JVM flags from THIS profile's runtime statistics
                    (heap, GC pause behaviour, tick budget, CPU) and print the
                    memory and collector flags with the changes applied. Every
                    recommendation cites the number behind it; a check with no
                    evidence in the profile prints nothing.
  --explain <problem>  only the whole task for one problem, by its number in the list or
                    its id: settings, a part for the developer, how to check the fix
  --stacks          print the full stack of each hotspot
  --json            print one documented JSON result that is safe to share: no names of
                    people, addresses, disk paths, startup arguments or server configs.
                    See docs/result.md
  --include-private for your own eyes: adds the report's code and comment and all
                    startup arguments, and does not mask thread names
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

const print = (result: ReportResult): void => {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
};

/** Says which advice was not written by this tool. */
function reportAdded(packs: RulePack[]): void {
    const builtIn = new Set(packs.length > 0 ? resolveRules(Object.keys(PACKS)).map(({ id }) => id) : []);
    for (const { rules } of packs) {
        const replaced = rules.filter(({ id }) => builtIn.has(id)).length;
        process.stderr.write(`· ${rules.length} rule(s) added from ${rules[0]?.origin.name}${replaced ? `, replacing ${replaced} built-in` : ''} · not checked by spark-reader\n`);
    }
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
            'rules-file': { type: 'string', multiple: true },
            scan: { type: 'boolean', default: false },
            flags: { type: 'boolean', default: false },
            explain: { type: 'string' },
            stacks: { type: 'boolean', default: false },
            json: { type: 'boolean', default: false },
            'include-private': { type: 'boolean', default: false },
            config: { type: 'string' },
            'refresh-index': { type: 'boolean', default: false },
            help: { type: 'boolean', default: false },
        },
    });

    if (positionals[0] === 'mcp') {
        const { serve } = await import('../mcp/server.ts');
        await serve();
        return;
    }

    const requestedPacks = values.rules?.split(',').map((name) => name.trim());
    if (requestedPacks) {
        // fails on a mistyped pack before anything is fetched
        resolveRules(requestedPacks);
    }
    const namedRules = readRuleFiles(values['rules-file'] ?? [], process.cwd());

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
        let addedRules = namedRules;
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
            addedRules = [...configuredRuleFiles(config.rulesFiles, loaded.path), ...namedRules];
            process.stderr.write(`· config ${loaded.path} · scanning source\n`);
        }
        const packs = requestedPacks ?? Object.keys(PACKS);
        reportAdded(addedRules);
        const report = await scanCodebase(config, resolveRules(packs, addedRules), packs, values.limit ? { limitPerRule: Number(values.limit) } : {});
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
                            origin: r.rule.origin,
                            why: r.rule.why,
                            fixes: r.rule.fixes,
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

    // read before anything is fetched, so a mistake in a rule file shows at once
    const addedRules = [...configuredRuleFiles(config.rulesFiles, configPath), ...namedRules];
    reportAdded(addedRules);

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
        const loaded = await load(parseTarget(target));
        process.stderr.write('· decoding\n');
        decoded = decode(loaded.buffer, loaded.type);
        // the folder of a file would carry the user's account name into the JSON
        code = basename(loaded.code);
    }

    const includePrivate = values['include-private'];
    // taken before the report is cleaned: only values that a problem names are shown
    const settingsFiles = decoded.data.metadata?.server_configurations;
    decoded = safeReport(decoded, { includePrivate });
    const owner = includePrivate ? { code } : undefined;

    if (decoded.type === 'heap') {
        const classifier = buildClassifier(config);
        const report = analyseHeap(decoded.data, classifier);
        if (values.json) {
            print(heapResult(decoded.data, report, owner));
        } else {
            process.stdout.write(`${renderHeap(report, classifier)}\n`);
        }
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
    // before the blame walk and source indexing that the hotspot report needs. The
    // JSON holds the same advice beside everything else.
    if (values.flags && !values.json) {
        const env = modelEnvironment(model);
        if (!env) {
            throw new Error('this profile carries no runtime statistics, so there are no flags to read');
        }
        const time = splitTime(model);
        const advice = recommendFlags({
            env,
            gcShareOfActive: time.active > 0 ? time.gc / time.active : null,
        });
        process.stdout.write(`${renderFlags(advice, env, includePrivate)}\n`);
        return;
    }

    // --all / --micro default on; --ours / --no-micro opt back out.
    const onlyOurs = values.ours;
    const micro = values.micro && !values['no-micro'];

    const classifier = buildClassifier(config, model.classSources);
    const lookup = sourceLookup(config, index);
    const packs = requestedPacks ?? (config.rulePacks === 'auto' || !config.rulePacks ? detectPacks(model) : config.rulePacks);
    const rules = selectRules(resolveRules(packs, addedRules), targetOf(model));
    const findings = await findProblems({
        model,
        environment: modelEnvironment(model),
        classifier,
        rules: rules.rules,
        source: lookup,
        settings: { catalogue: readSettings(), files: settingsFiles },
    });

    if (values.explain !== undefined) {
        const wanted = values.explain.trim();
        const groups = [findings.main, ...findings.others].filter((group) => group !== null);
        // the ids of the JSON result, which are unique also when two groups or methods share one
        const problem = groups.flatMap((group) => group.problems[problemIds(group).findIndex((id) => id === wanted)] ?? [])[0] ?? findProblem(findings, wanted);
        if (!problem) {
            const known = groups.flatMap(problemIds).map((id) => `\n  ${id}`);
            throw new Error(known.length ? `--explain names no problem of this report. Known ids:${known.join('')}` : 'nothing was ranked in this report, so there is nothing to explain');
        }
        process.stdout.write(`${problem.brief}\n`);
        return;
    }

    // Allocation profiles are a different question ("what allocates", in bytes)
    // and need per-node attribution, not the execution self-time model.
    if (model.mode === 'ALLOCATION') {
        const alloc = await analyseAllocations(model, lookup, classifier, {
            limit: values.limit ? Number(values.limit) : 25,
        });
        if (values.json) {
            print(profileResult({ model, findings, rules, allocation: alloc, ...(owner ? { private: owner } : {}) }));
        } else {
            process.stdout.write(`${renderAllocation(alloc, classifier, { stacks: values.stacks, findings })}\n`);
        }
        return;
    }

    const analysis = await analyse(model, config, lookup, {
        limit: values.limit ? Number(values.limit) : 12,
        ...(values.bad ? { badCount: Number(values.bad) } : {}),
        onlyOurs,
        micro,
    });

    if (values.json) {
        print(profileResult({ model, findings, rules, analysis, ...(owner ? { private: owner } : {}) }));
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
