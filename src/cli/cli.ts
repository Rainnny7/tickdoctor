#!/usr/bin/env node
import { stat } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { basename, resolve as resolvePath } from 'node:path';

import { listed } from '../core/findings/wording.ts';

import { analyse } from '../core/details/analyze.ts';
import { analyseAllocations } from '../core/details/alloc.ts';
import { buildClassifier } from '../core/classify/attribute.ts';
import { decode, type Decoded } from '../core/format/decode.ts';
import { modelEnvironment } from '../core/runtime/environment.ts';
import { findProblems } from '../core/findings/index.ts';
import { judgeHealth, modelWithoutThreads, stateOf, type StateSettings } from '../core/health/index.ts';
import type { PluginUpdate } from '../core/plugins/updates.ts';
import { healthResult, heapResult, problemIds, profileResult, safeReport, type ReportResult } from '../core/result/index.ts';
import { load } from './fetch.ts';
import { loadConfig } from '../files/config.ts';
import { readShipped } from '../files/shipped.ts';
import { parseTarget } from '../report/target.ts';
import { recommendFlags } from '../core/runtime/flags.ts';
import { looksSaved } from '../history/entry.ts';
import { judgeReport } from '../report/judge.ts';
import { lookupText, minuteLines, minutesAt, noMinute, noSuchName, problemList } from '../report/lookup.ts';
import { openFile } from '../report/open.ts';
import { analyseHeap } from '../core/details/heap.ts';
import { histogramFromHprof, isHprof } from '../hprof/hprof.ts';
import { analysisDigest } from '../history/digest.ts';
import { checkServerName, isReference } from '../history/store.ts';
import { checkUpdates } from '../plugins/updates.ts';
import { renderFlags } from './flags.ts';
import { renderHealth } from './health.ts';
import { runHistory, saveReport } from './history.ts';
import { moreLine, renderAllocation, renderHeap, renderOverview, renderSampler, renderScan } from './report.ts';
import { renderSaved } from './saved.ts';
import { renderUpdates } from './state.ts';
import { selectRules, targetOf, type RulePack } from '../core/rules/index.ts';
import { configuredRuleFiles, readRuleFiles } from '../rules/added.ts';
import { detectPacks, PACKS, readOverlapGroups, readSettings, resolveRules } from '../rules/builtin.ts';
import { scanCodebase } from '../source/scan.ts';
import { loadIndex, sourceLookup } from '../source/source.ts';
import { detectTickThreads, describeDetection } from '../core/classify/threads.ts';
import { buildModel } from '../core/tree/tree.ts';
import type { Config, Model } from '../core/format/types.ts';

const USAGE = `
tickdoctor · read a spark report from any Minecraft server or proxy

  tickdoctor <code|url|file> [options]

  tickdoctor compare <before> <after>
                                say whether a fix worked, going by reports from before and
                                after it. Several on each side can prove smaller changes:
                                compare --before a --before b --after c --after d
                                Each can also be a result from --json, or a saved one as
                                saved:<server>/<id>

  tickdoctor history [server]
                                results saved with --save: how a server developed and what
                                changed when. history --help lists the rest

  tickdoctor mcp       serve reports to an AI agent over MCP (stdio)

  <code|url|file>   a spark code (abc123def), a spark.lucko.me or bytebin URL,
                    or a path to a downloaded profile, health report or heap dump

It prints the verdict, what to do next and the ranked list. --details adds the
measurements behind them. Percentages are over ACTIVE time (idle threads left out,
blocked ones kept), so a wide thread scope does not distort them.

Options:
  --details         everything: each row in full, the machine, the timeline, whose
                    code ran, the hottest methods and settings worth checking
  --find <name>     what one plugin or method costs, by its name or a part of it,
                    also when it is not in the list
  --at <HH:MM>      what one minute spent its time on, by its time in UTC
  --thread <regex>  only analyse threads whose name matches
                    e.g. --thread 'Server thread|Region|Async World'
  --tick-threads    auto-scope to the server's tick threads only, so the frame
                    list isn't diluted by async/netty/plugin pools.
  --all-threads     analyse every sampled thread (default on).
  --no-micro        with --details: leave out the list of your own methods.
  --micro           --details with every method you own (on in --details).
  --ours            --details with only frames attributable to your code. Needs a config.
  --all             include frames not attributable to your code (default on).
  --limit <n>       rows in the hotspot list of --details     (default 12)
  --bad <n>         how many minutes the timeline of --details marks as worst
  --rules <packs>   comma-separated: ${PACKS.join(',')}  (default: auto-detect)
  --rules-file <path>  add rules from a YAML file; repeat for more. One with the id of a
                    built-in rule replaces it. See docs/rules.md
  --scan            skip the profile entirely and STATICALLY scan source for every
                    catalogued anti-pattern (source patterns). ○-confidence:
                    locations, not proof of hotness; cross-check against a profile.
                      tickdoctor scan               scan config.json codebases
                      tickdoctor scan ./src         scan one directory, no config
                      tickdoctor scan ./src --rules kotlin,folia   specific packs
  --flags           recommend JVM flags from THIS profile's runtime statistics
                    (heap, GC pause behaviour, tick budget, CPU) and print the
                    memory and collector flags with the changes applied. Every
                    recommendation cites the number behind it; a check with no
                    evidence in the profile prints nothing.
  --explain <problem>  only the whole task for one problem, by its number in the list or
                    its id: settings, a part for the developer, how to check the fix
  --check-updates   look for newer versions of the plugins and mods of the report. Sends
                    their names to modrinth.com and hangar.papermc.io, and nothing else.
                    Newer does not mean faster
  --stacks          --details with the full stack of each hotspot
  --json            print one documented JSON result that is safe to share: no names of
                    people, addresses, disk paths, startup arguments or server configs.
                    It does hold world names and coordinates of crowded places.
                    See docs/result.md
  --save <server>   also keep the JSON result on this computer, under a name you choose for
                    the server. See docs/history.md
  --include-private for your own eyes: adds the report's code and comment and all
                    startup arguments, and does not mask thread names
  --config <path>   codebase config. Resolution order: --config, then
                    $TICKDOCTOR_CONFIG, then config.json in ~/.tickdoctor.
                    Optional: without one, frames are not mapped to your source.
                    Relative paths in it start at its own folder.
  --refresh-index   rebuild the class-to-file index from disk
  --version         print the version
  -h, --help        this text. compare, history, scan and mcp have their own

Everything about it: https://github.com/Rainnny7/tickdoctor

Examples:
  tickdoctor YOUR_CODE --tick-threads --thread 'Server thread'
  tickdoctor YOUR_CODE --ours --tick-threads
  tickdoctor ./dump.sparkprofile --rules jvm,paper --details
  tickdoctor YOUR_CODE --find Shop
`;

const SCAN_USAGE = `tickdoctor scan                  search the codebases of your config for known problem patterns
tickdoctor scan <folder>         search one folder, no config needed
  --rules <packs>      only these packs: ${PACKS.join(',')}
  --rules-file <path>  add rules from a YAML file, see docs/rules.md
  --limit <n>          matches shown for each rule (default 12)
  --config <path>      the config to read the codebases from
  --json               the same as data
A match is a place to look, not proof that it is slow.`;

const MCP_USAGE = `tickdoctor mcp       serve reports to an AI agent over MCP, on standard input and output
Add it to the MCP settings of your agent as the command "tickdoctor" with the argument "mcp".
Its tools only read: diagnose, explain_problem, call_paths, describe_server, look_up,
show_minute, compare_reports and server_history.`;

/** Options whose output is not the whole result in its safe form, which is all that a history keeps. */
const NOT_SAVED = [
    ['thread', 'the result would hold only some of the threads'],
    ['tick-threads', 'the result would hold only some of the threads'],
    ['include-private', 'the result would hold private data and unmasked thread names'],
    ['explain', 'it prints one problem and not the result'],
    ['flags', 'it prints only advice on flags and not the result'],
    ['scan', 'it reads source code and no report'],
    ['limit', 'the result would hold as many rows as the limit says'],
    ['find', 'it prints one plugin or method and not the result'],
    ['at', 'it prints one minute and not the result'],
    ['ours', 'the result would hold only your own code'],
] as const;

/** The number given to an option that counts rows or minutes. */
function countOf(option: string, value: string | undefined): number | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!/^[1-9]\d*$/.test(value)) {
        throw new Error(`--${option} needs a whole number of 1 or more, not "${value}"`);
    }
    return Number(value);
}

/** A reader such as `head` may close the pipe before everything is written, which is no failure. */
function ignoreClosedPipes(): void {
    for (const stream of [process.stdout, process.stderr]) {
        stream.on('error', (error: NodeJS.ErrnoException) => {
            if (error.code !== 'EPIPE') {
                throw error;
            }
            // with the notes gone the result can still be written, but without the result nothing is left to do
            if (stream === process.stdout) {
                process.exit();
            }
        });
    }
}

/** Options that only choose which threads and rows are measured. */
const NARROWING = ['thread', 'tick-threads', 'ours', 'limit', 'bad', 'stacks', 'micro', 'no-micro', 'find', 'at'] as const;

/** Refuses options that would change nothing, instead of leaving them unsaid. */
function refuse(values: Record<string, unknown>, options: readonly string[], reason: string): void {
    const given = options.filter((option) => values[option] !== undefined && values[option] !== false);
    if (given.length) {
        throw new Error(`--${given.join(' and --')} cannot be used here: ${reason}`);
    }
}

/** Looks for newer versions. Only for `--check-updates`, because it sends the names of the plugins away. */
async function lookUpUpdates(model: Model): Promise<PluginUpdate[]> {
    const { platform, minecraft } = targetOf(model);
    process.stderr.write('· looking for newer versions: the names of the plugins and mods are sent to modrinth.com and hangar.papermc.io\n');
    return checkUpdates(model.metadata.sources, { platform, minecraft }, {
        onProgress: (done, total) => {
            // a line that is rewritten on a terminal, and a line for every tenth one elsewhere
            if (process.stderr.isTTY) {
                process.stderr.write(`\r· ${done} of ${total} looked up${done === total ? '\n' : ''}`);
            } else if (done % 10 === 0 || done === total) {
                process.stderr.write(`· ${done} of ${total} looked up\n`);
            }
        },
    });
}

/** Says which advice was not written by this tool. */
function reportAdded(packs: RulePack[]): void {
    const builtIn = new Set(packs.length > 0 ? resolveRules(PACKS).map(({ id }) => id) : []);
    for (const { rules } of packs) {
        const replaced = rules.filter(({ id }) => builtIn.has(id)).length;
        process.stderr.write(`· ${rules.length} rule(s) added from ${rules[0]?.origin.name}${replaced ? `, replacing ${replaced} built-in` : ''} · not checked by TickDoctor\n`);
    }
}

async function main(): Promise<void> {
    ignoreClosedPipes();
    if (process.argv[2] === 'compare') {
        const { runCompare } = await import('./compare.ts');
        process.stdout.write(`${await runCompare(process.argv.slice(3))}\n`);
        return;
    }
    if (process.argv[2] === 'history') {
        // history.ts knows --help only
        process.stdout.write(`${await runHistory(process.argv.slice(3).map((argument) => (argument === '-h' ? '--help' : argument)))}\n`);
        return;
    }

    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            thread: { type: 'string' },
            'all-threads': { type: 'boolean', default: true },
            'tick-threads': { type: 'boolean', default: false },
            micro: { type: 'boolean', default: false },
            details: { type: 'boolean', default: false },
            find: { type: 'string' },
            at: { type: 'string' },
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
            'check-updates': { type: 'boolean', default: false },
            stacks: { type: 'boolean', default: false },
            json: { type: 'boolean', default: false },
            'include-private': { type: 'boolean', default: false },
            save: { type: 'string' },
            config: { type: 'string' },
            'refresh-index': { type: 'boolean', default: false },
            version: { type: 'boolean', short: 'v', default: false },
            help: { type: 'boolean', short: 'h', default: false },
        },
    });

    if (values.version) {
        process.stdout.write(`${(JSON.parse(readShipped('package.json')) as { version: string }).version}\n`);
        return;
    }
    if (positionals[0] === 'mcp') {
        if (values.help) {
            process.stdout.write(`${MCP_USAGE}\n`);
            return;
        }
        const { serve } = await import('../mcp/server.ts');
        await serve();
        return;
    }

    // all of these are refused before anything is fetched
    const limit = countOf('limit', values.limit);
    const badCount = countOf('bad', values.bad);

    if (values.save !== undefined) {
        // before anything is fetched, so that no wait ends in a refusal
        checkServerName(values.save);
        const given = { ...values, scan: values.scan || positionals[0] === 'scan' };
        const refused = NOT_SAVED.find(([option]) => given[option] !== undefined && given[option] !== false);
        if (refused) {
            throw new Error(`--save cannot be used with ${refused[0] === 'scan' ? 'scan' : `--${refused[0]}`}: ${refused[1]}`);
        }
    }
    if (positionals[0] !== undefined && isReference(positionals[0])) {
        throw new Error('a saved result can be compared, or read by an AI agent over MCP. To see everything about a report, open the report itself');
    }

    for (const single of ['find', 'at'] as const) {
        if (values[single] !== undefined) {
            refuse(values, ['flags', 'explain', 'json', 'details', 'check-updates', single === 'find' ? 'at' : 'find'], `--${single} prints one thing only`);
        }
    }
    if (values.find !== undefined) {
        refuse(values, ['thread', 'tick-threads', 'ours', 'limit', 'bad', 'stacks', 'micro', 'no-micro'], '--find looks at every thread of the report');
        if (!values.find.trim()) {
            throw new Error('--find needs the name of a plugin or method');
        }
    }
    if (values.flags) {
        refuse(values, ['check-updates'], '--flags prints only advice on flags');
        refuse(values, ['json'], 'the JSON result holds that advice under "flags" already, so leave --flags out');
    }

    if (values.explain !== undefined && (values.flags || values.json)) {
        throw new Error(values.flags
            ? '--explain and --flags each print one thing only, so use one of them'
            : '--explain prints one problem as text. With --json leave it out: the task of each problem is in its "brief"');
    }

    const requestedPacks = values.rules?.split(',').map((name) => name.trim());
    if (requestedPacks) {
        // fails on a mistyped pack before anything is fetched
        resolveRules(requestedPacks);
    }
    const namedRules = readRuleFiles(values['rules-file'] ?? [], process.cwd());

    // `scan` reads the codebase directly and needs no profile. Two forms:
    //   tickdoctor scan                 scan the codebases in config.json
    //   tickdoctor scan <dir>           scan an ad-hoc directory, no config needed
    // (`--scan <dir>` works too). An explicit dir wins over config.json.
    const doScan = values.scan || positionals[0] === 'scan';
    const scanPath = positionals[0] === 'scan' ? positionals[1] : values.scan ? positionals[0] : undefined;
    const target = doScan ? undefined : positionals[0];
    if (values.help || (!target && !doScan)) {
        process.stdout.write(`${doScan ? SCAN_USAGE : USAGE}\n`);
        process.exit(values.help ? 0 : 1);
    }

    if (doScan) {
        if (values.flags || values.explain !== undefined) {
            throw new Error(`scan reads source code and no report, so it cannot be used with ${values.flags ? '--flags' : '--explain'}`);
        }
        refuse(values, ['thread', 'tick-threads', 'ours', 'bad', 'stacks', 'micro', 'no-micro', 'details', 'find', 'at', 'check-updates', 'include-private'], 'scan reads source code and no report');
        // an explicit directory synthesises a one-file-set codebase so you can
        // point scan at anything without writing a config.json first
        let config: Config;
        let addedRules = namedRules;
        if (scanPath) {
            const abs = resolvePath(scanPath);
            if (!(await stat(abs).catch(() => null))?.isDirectory()) {
                throw new Error(`scan needs a folder of source, and there is none at ${abs}`);
            }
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
        const packs = requestedPacks ?? (config.rulePacks && config.rulePacks !== 'auto' ? config.rulePacks : PACKS);
        reportAdded(addedRules);
        const report = await scanCodebase(config, resolveRules(packs, addedRules), packs, limit === undefined ? {} : { limitPerRule: limit });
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
    if (values.ours && !config.codebases.length) {
        throw new Error('--ours needs a config that names your packages, and there is none (--config <path>, see README)');
    }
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
    /** Said of the sizes of a heap dump, which are worked out here and not measured. */
    let estimate = '';
    if (await isHprof(target)) {
        process.stderr.write('· hprof binary heap dump · streaming class histogram\n');
        const { layout, ...data } = await histogramFromHprof(target, (m) => process.stderr.write(m));
        estimate = `Sizes are estimates, worked out from the fields of each class for a ${layout.header} byte object header and ${layout.reference} byte references${layout.known ? ', as the dump says' : '. The dump does not say, so the layout of a heap under about 32 GB is taken'}.`;
        process.stderr.write(`· ${estimate}\n`);
        decoded = { type: 'heap', data };
        code = basename(target);
    } else {
        process.stderr.write('· fetching\n');
        const named = parseTarget(target);
        const loaded = await load(named);
        if (named.kind === 'file' && looksSaved(loaded.buffer)) {
            refuse(values, ['flags', 'save', 'details', 'check-updates', 'include-private', 'thread', 'tick-threads', 'ours', 'limit', 'bad', 'stacks', 'micro', 'no-micro', 'find'], 'this is a saved result, which holds no call trees. Give the original report instead');
            const { result } = await openFile(loaded.buffer);
            process.stdout.write(`${renderSaved(result, values)}\n`);
            return;
        }
        if (values.find !== undefined) {
            process.stderr.write('· looking it up\n');
            const report = await judgeReport(loaded.buffer, loaded.type);
            const found = await report.find(values.find.trim());
            if (!found) {
                throw new Error(noSuchName(values.find.trim(), await report.names()));
            }
            process.stdout.write(`${lookupText(found)}\n`);
            return;
        }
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
    const digest = await analysisDigest(config.codebases);
    const details = values.details || values.stacks || values.micro || values.ours || values['no-micro'] || limit !== undefined || badCount !== undefined;
    /** Prints the result as JSON or as text, and saves it when that was asked for. */
    const finish = async (makeResult: () => ReportResult, render: () => string): Promise<void> => {
        const result = values.json || values.save !== undefined ? makeResult() : null;
        process.stdout.write(`${values.json ? JSON.stringify(result, null, 2) : render()}\n`);
        if (values.save !== undefined) {
            process.stderr.write(`· ${await saveReport(values.save, result!)}\n`);
        }
    };
    const settings: StateSettings = { catalogue: readSettings(), files: settingsFiles, overlapGroups: readOverlapGroups() };
    // --explain and --flags print one thing only, so nothing is sent for them
    const updatesFor = async (model: Model): Promise<PluginUpdate[] | undefined> => (values['check-updates'] ? lookUpUpdates(model) : undefined);
    const printFlags = (model: Model): void => {
        const env = modelEnvironment(model);
        if (!env) {
            throw new Error('this report carries no runtime statistics, so there are no flags to read');
        }
        process.stdout.write(`${renderFlags(recommendFlags({ env }), env, includePrivate)}\n`);
    };

    if (decoded.type === 'heap') {
        refuse(values, NARROWING.filter((option) => option !== 'limit'), 'a heap summary holds no threads, methods or minutes');
        if (values.flags || values.explain !== undefined) {
            throw new Error(values.flags
                ? 'a heap summary holds no runtime statistics to read flags from. Use --flags with a profile or a health report'
                : 'a heap summary has no problems to explain. Run TickDoctor without --explain to see what is in memory');
        }
        const classifier = buildClassifier(config);
        const report = analyseHeap(decoded.data, classifier);
        const updates = await updatesFor(modelWithoutThreads({ metadata: decoded.data.metadata ?? {} }));
        const { data } = decoded;
        const rows = limit ?? (values.details ? 25 : 12);
        await finish(() => heapResult(data, report, { digest, updates, private: owner }), () => [
            renderHeap(report, classifier, { limit: rows, suspects: values.details ? 10 : 5, estimate }),
            ...(updates ? renderUpdates(updates) : []),
            ...(values.details || limit !== undefined ? [] : ['', moreLine('More types: add --details')]),
        ].join('\n'));
        return;
    }

    if (decoded.type === 'health') {
        refuse(values, NARROWING, 'a health report records no threads, code or minutes of work');
        if (values.explain !== undefined) {
            throw new Error('a health report has no problems to explain, because it does not record any code. Run TickDoctor without --explain to see what to record');
        }
        const report = judgeHealth(decoded.data, settings);
        if (values.flags && !values.json) {
            printFlags(report.model);
            return;
        }
        const updates = await updatesFor(report.model);
        const generated = decoded.data.metadata?.generated_time;
        await finish(() => healthResult(report, generated, { digest, updates, private: owner }), () => renderHealth(report, updates, { brief: !values.details }));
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
        printFlags(model);
        return;
    }

    // --all / --micro default on; --ours / --no-micro opt back out.
    const onlyOurs = values.ours;
    const micro = !values['no-micro'];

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
        settings,
    });

    const mainGroup = findings.main;
    const main = mainGroup ? listed(mainGroup.problems) : [];
    const groups = [mainGroup, ...findings.others].filter((group) => group !== null);

    if (values.explain !== undefined) {
        const wanted = values.explain.trim();
        // a number counts as the list is printed. The ids of the JSON result are unique also when two groups or methods share one
        const problem = /^\d+$/.test(wanted)
            ? main[Number(wanted) - 1]
            : groups.flatMap((group) => group.problems[problemIds(group).findIndex((id) => id === wanted)] ?? [])[0]
                ?? groups.flatMap((group) => group.problems).find(({ id }) => id === wanted);
        if (!problem) {
            const named = groups.map((group) => {
                const ids = problemIds(group);
                return listed(group.problems).map((one) => ({ id: ids[group.problems.indexOf(one)]!, title: one.title }));
            });
            const [first = [], ...others] = named;
            throw new Error(first.length ? `--explain names no problem of this report. Known, by number or id:\n${problemList(first, others.flat())}` : 'nothing was ranked in this report, so there is nothing to explain');
        }
        process.stdout.write(`${problem.brief}\n`);
        return;
    }

    if (values.at !== undefined) {
        const minutes = findings.minutes;
        const found = minutesAt(minutes, values.at);
        if (!found.length) {
            throw new Error(noMinute(minutes, values.at));
        }
        const titleOf = (id: string): string => main.find((problem) => problem.id === id)?.title ?? id;
        process.stdout.write(`${found.flatMap((minute) => minuteLines(minute, titleOf)).join('\n')}\n`);
        return;
    }

    const state = stateOf(model, findings, settings);
    const updates = await updatesFor(model);
    const summary = { findings, state, updates };
    const judged = { model, findings, rules, state, updates, digest, ...(owner ? { private: owner } : {}) };
    // the measurements take a while, and the short output shows none of them
    if (!details && !values.json && values.save === undefined) {
        process.stdout.write(`${renderOverview(model, summary, values.thread || autoScoped ? scope : undefined)}\n`);
        return;
    }

    // Allocation profiles are a different question ("what allocates", in bytes)
    // and need per-node attribution, not the execution self-time model.
    if (model.mode === 'ALLOCATION') {
        const alloc = await analyseAllocations(model, lookup, classifier, {
            limit: limit ?? 25,
        });
        await finish(() => profileResult({ ...judged, allocation: alloc }), () => (details ? renderAllocation(alloc, classifier, { stacks: values.stacks, summary }) : renderOverview(model, summary)));
        return;
    }

    const analysis = await analyse(model, config, lookup, {
        limit: limit ?? 12,
        ...(badCount === undefined ? {} : { badCount }),
        onlyOurs,
        micro,
    });

    await finish(() => profileResult({ ...judged, analysis }), () => (details
        ? renderSampler(analysis, classifier, { stacks: values.stacks, micro, scope, autoScoped, summary })
        : renderOverview(model, summary, values.thread || autoScoped ? scope : undefined)));
}

main().catch((err: unknown) => {
    process.stderr.write(`\n${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
});
