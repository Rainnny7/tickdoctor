import type { AllocReport, AllocSite } from '../core/details/alloc.ts';
import type { Analysis, Hotspot } from '../core/details/analyze.ts';
import type { Classifier } from '../core/classify/attribute.ts';
import type { Environment } from '../core/runtime/environment.ts';
import { renderProblems, type FindingsResult } from '../core/findings/index.ts';
import type { FlagAdvice } from '../core/runtime/flags.ts';
import { byOwner, type HeapReport } from '../core/details/heap.ts';
import { parseThreadLabel } from '../core/classify/threads.ts';
import type { Model, SamplerMetadata } from '../core/format/types.ts';
import type { WaitKind } from '../core/classify/waits/classify.ts';
import { aggregationMode, profileDurationMs } from '../core/tree/windows.ts';

const useColour = process.stdout.isTTY && !process.env['NO_COLOR'];
const c = (code: string) => (s: string) => (useColour ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = c('1');
const dim = c('2');
const red = c('31');
const yellow = c('33');
const cyan = c('36');

const BARS = '▁▂▃▄▅▆▇█';

function sparkline(values: number[]): string {
    const finite = values.filter((v) => Number.isFinite(v));
    if (!finite.length) return '';
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    const span = max - min || 1;
    return values
        .map((v) => (Number.isFinite(v) ? (BARS[Math.round(((v - min) / span) * (BARS.length - 1))] ?? ' ') : ' '))
        .join('');
}

/**
 * Adaptive precision. On a wall-clock profile with 200+ threads, real code lands
 * in the hundredths of a percent, and a fixed 1-decimal format prints "0.0%" for
 * everything and looks broken (it was).
 */
function pct(v: number): string {
    const p = v * 100;
    if (p === 0) return '0%';
    if (p >= 10) return `${p.toFixed(1)}%`;
    if (p >= 1) return `${p.toFixed(2)}%`;
    if (p >= 0.01) return `${p.toFixed(3)}%`;

    const decimals = Math.min(100, Math.ceil(-Math.log10(p)) + 1);
    return `${p.toFixed(decimals)}%`;
}

/**
 * Render a `label value` field where `value` may span multiple lines (the
 * systemic `fix` fields are numbered steps). Continuation lines are indented to
 * sit flush under the first line's value, so a multi-line fix reads as a list
 * rather than wrapping back to the left margin. `indent` is the leading padding
 * before the label; `label` is the visible (uncoloured) label text.
 */
function labeled(indent: string, label: string, value: string): string {
    const cont = ' '.repeat(indent.length + label.length + 1);
    return value
        .split('\n')
        .map((line, i) => (i === 0 ? `${indent}${dim(label)} ${line}` : `${cont}${line}`))
        .join('\n');
}

const ms = (v: number) => `${v.toFixed(2)}ms`;

/** Wrap prose to a width. Only the runtime findings need it; everything else is tabular. */
function wrap(text: string, width: number, indent: string): string[] {
    const out: string[] = [];
    let line = '';
    for (const word of text.split(' ')) {
        if (line && line.length + word.length + 1 > width) {
            out.push(indent + line);
            line = word;
        } else {
            line = line ? `${line} ${word}` : word;
        }
    }
    if (line) out.push(indent + line);
    return out;
}

function bytes(n: number): string {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n;
    let i = 0;
    while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
    }
    return `${v.toFixed(i === 0 ? 0 : 1)}${units[i]}`;
}

const clock = (d: Date) => `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;

function header(analysis: Analysis, scope?: string): string[] {
    const model: Model = analysis.model;
    const md = model.metadata;
    const pm = md.platform_metadata;
    const out: string[] = [];

    out.push(
        bold(
            `${pm?.brand ?? pm?.name ?? 'unknown platform'} ${pm?.version ?? ''}${
                pm?.minecraft_version ? ` (MC ${pm.minecraft_version})` : ''
            }`.trim(),
        ),
    );
    const duration = profileDurationMs(model);
    const length = duration === null ? `${model.windowCount}min` : interval(duration);
    const threadCount = model.threads.reduce((sum, thread) => sum + parseThreadLabel(thread.name).count, 0);
    out.push(
        dim(
            `${model.mode.toLowerCase()} profile · ${length} in ${model.windowCount} window${model.windowCount === 1 ? '' : 's'} · ${threadCount} thread${threadCount === 1 ? '' : 's'} · ` +
                `${md.interval ? `${md.interval / 1000}ms interval · ` : ''}${md.sampler_engine ?? 'JAVA'} engine` +
                `${md.comment ? ` · "${md.comment}"` : ''}`,
        ),
    );
    if (scope) out.push(cyan(`scope: ${scope}`));

    if (model.mode === 'ALLOCATION') {
        out.push(yellow('allocation profile · values below are bytes allocated, not milliseconds'));
    }
    if (model.mode === 'LOCK') {
        out.push(yellow('lock profile · values are time spent waiting for locks, not time running'));
    }
    out.push(...slowTicksOnly(md));
    return out;
}

/** Says so when fast ticks were thrown away, or every share reads as normal running. */
function slowTicksOnly(metadata: SamplerMetadata): string[] {
    const mode = aggregationMode(metadata);
    if (mode.kind === 'all') {
        return [];
    }
    return [
        yellow(`only ticks over ${mode.thresholdMs}ms were sampled (${mode.includedTicks.toLocaleString()} ticks)`),
        yellow('every figure below describes those slow ticks, not normal running'),
    ];
}

const hours = (v: number) => `${(v / 3_600_000).toFixed(1)}h`;
const interval = (v: number) => (v < 90_000 ? `${(v / 1000).toFixed(1)}s` : `${(v / 60_000).toFixed(1)}min`);

/**
 * Runs first because a stop-the-world pause is nobody's stack. A profile whose
 * frame list is entirely healthy can still stutter, and the only evidence is
 * here: pause length against tick percentiles. Burying it under the hotspots
 * means the reader finds the wrong answer first.
 */
function runtime(env: Environment | null): string[] {
    if (!env) return [];
    const out: string[] = [bold('Runtime and GC')];
    const row = (label: string, value: string) => out.push(`  ${dim(label.padEnd(8))} ${value}`);

    const server: string[] = [];
    if (env.players !== null) server.push(`${env.players} players`);
    // a proxy has no ticks and reports 0
    if (env.tps && env.tps.last1m > 0) server.push(`${env.tps.last1m.toFixed(2)} tps${env.tps.target ? ` of ${env.tps.target}` : ''}`);
    if (env.uptimeMs !== null) server.push(`up ${hours(env.uptimeMs)}`);
    if (env.ping) server.push(`ping ${env.ping.median.toFixed(0)}ms median, ${env.ping.p95.toFixed(0)}ms p95`);
    if (server.length) row('server', server.join(' · '));

    if (env.jdk) {
        const os = env.os ? ` · ${env.os.name}${env.os.arch ? ` ${env.os.arch}` : ''}` : '';
        row('jvm', `${env.jdk.build || env.jdk.vendor} (Java ${env.jdk.version})${os}`);
    } else if (env.os) {
        row('os', `${env.os.name} ${env.os.arch}`);
    }

    if (env.cpu) {
        const usage =
            env.cpu.process !== null
                ? ` · ${pct(env.cpu.process)} process${env.cpu.system !== null ? `, ${pct(env.cpu.system)} system` : ''}`
                : '';
        row('cpu', `${env.cpu.model || 'unknown'} · ${env.cpu.threads} threads${usage}`);
    }

    if (env.heap) {
        const max = env.heap.max ? ` of ${bytes(env.heap.max)} max` : '';
        const phys = env.physical ? ` · host ${bytes(env.physical.used)}/${bytes(env.physical.total)}` : '';
        row('heap', `${bytes(env.heap.used)} used, ${bytes(env.heap.committed)} committed${max}${phys}`);
    }

    if (env.mspt && env.mspt.max > 0) {
        const m = env.mspt;
        const worst = m.ideal && m.max > m.ideal ? red(`${m.max.toFixed(0)}ms`) : `${m.max.toFixed(0)}ms`;
        row(
            'tick',
            `mean ${m.mean.toFixed(1)}ms · median ${m.median.toFixed(1)}ms · ` +
                `${bold(`p95 ${m.p95.toFixed(1)}ms`)} · worst ${worst}${m.ideal ? dim(` (ideal ${m.ideal}ms)`) : ''}`,
        );
    }

    for (const [i, g] of env.gc.entries()) {
        const recent = g.recentAvgTimeMs !== null ? `, ${g.recentAvgTimeMs.toFixed(0)}ms recently` : '';
        const every = g.everyMs !== null ? `, one every ${interval(g.everyMs)}` : '';
        const measure = g.kind === 'concurrent' ? 'cycle' : 'avg';
        row(i === 0 ? 'gc' : '', `${g.name.padEnd(22)} ${measure} ${g.avgTimeMs.toFixed(0)}ms${recent}${every}`);
    }
    if (env.gc.length) {
        const cycles = env.gc.some((g) => g.kind === 'concurrent');
        out.push(dim('           means are per collector; counts and intervals are JVM lifetime'));
        if (cycles) {
            out.push(dim('           a cycle runs beside the server and is not a pause'));
        }
    }

    for (const f of env.findings) {
        out.push('');
        out.push(`  ${f.level === 'high' ? red('●') : yellow('○')} ${bold(f.title)}`);
        out.push(...wrap(f.detail, 84, '    ').map(dim));
    }
    return out;
}

/** `wholeLine` says that `env` holds all startup arguments, and not only the flags that are safe to show. */
export function renderFlags(advice: FlagAdvice, env: Environment, wholeLine: boolean): string {
    const out: string[] = [];
    const push = (lines: string[]) => out.push(...lines, '');

    push([
        bold('JVM flags'),
        dim('Derived from this profile. Every recommendation names the number behind it, and'),
        dim('a check with no evidence in the profile prints nothing at all.'),
    ]);

    if (advice.blind) {
        push([
            yellow('This report lists no memory or garbage collector flags, so nothing here can be'),
            dim('checked against them. Nothing to recommend.'),
        ]);
        return out.join('\n');
    }

    const facts = [
        env.jdk ? `${env.jdk.build || env.jdk.vendor} (Java ${env.jdk.version})` : null,
        advice.heapBytes ? `${bytes(advice.heapBytes)} heap` : null,
        env.cpu ? `${env.cpu.threads} threads` : null,
        env.os ? `${env.os.name} ${env.os.arch}`.trim() : null,
    ].filter((s): s is string => s !== null);
    push([`  ${dim('running')}  ${facts.join(' · ')}`]);

    if (!advice.changes.length) {
        push([
            bold('Nothing to change'),
            dim('No check found evidence in this profile for a different flag. That is a statement'),
            dim('about what this profile shows, not a blessing of the whole command line.'),
        ]);
    }

    // label on the first line, continuations flush under the text, not the label
    const field = (label: string, text: string): string[] =>
        wrap(text, 80, '').map((line, i) => (i === 0 ? `    ${dim(label.padEnd(4))} ${line}` : dim(`         ${line}`)));

    for (const c of advice.changes) {
        const tag = c.level === 'change' ? red('●') : yellow('○');
        out.push(`  ${tag} ${bold(c.title)}`);
        out.push(`    ${cyan(c.edit)}${c.applied ? '' : dim('   (not applied to the line below)')}`);
        out.push(...field('why', c.why));
        out.push(...field('cost', c.cost));
        out.push('');
    }

    if (advice.recommended.length) {
        push([
            bold(wholeLine ? 'Recommended command line' : 'Recommended memory and collector flags'),
            ...(wholeLine ? [
                dim('Your line with the applied changes above folded in. Everything unrelated is kept.'),
                yellow('It repeats your startup arguments. Check it for passwords before you share it.'),
            ] : [
                dim('Your flags with the applied changes above folded in. Keep the other arguments of your'),
                dim('command line, which are not shown here. --include-private shows the whole line.'),
            ]),
            dim('Change one thing at a time and re-profile; a line pasted whole teaches you nothing.'),
            '',
            advice.recommended.join(' '),
        ]);
    }

    if (advice.kept.length) {
        const width = Math.max(...advice.kept.map((k) => k.flag.length));
        push([
            bold('Left alone deliberately'),
            ...advice.kept.map((k) => `  ${cyan(k.flag.padEnd(width))}  ${dim(k.why)}`),
        ]);
    }

    return out.join('\n');
}

/**
 * The single most important framing in the report. Without it, every number
 * below looks absurdly small for no visible reason.
 */
function denominator(analysis: Analysis, autoScoped: boolean): string[] {
    const { time } = analysis;
    const ofSampled = (value: number) => (time.total > 0 ? value / time.total : 0);
    const ofActive = (value: number) => (time.active > 0 ? value / time.active : 0);
    const idleShare = ofSampled(time.idle);
    const out: string[] = [bold('What counts as time')];
    const row = (label: string, share: number, note: string) => out.push(`  ${label.padEnd(15)} ${pct(share).padStart(8)} ${dim(`· ${note}`)}`);

    out.push(`  sampled total   ${dim(time.total.toExponential(3))}`);
    row('idle', idleShare, 'of sampled: threads with nothing to do. Left out of everything below.');
    row('active', ofSampled(time.active), 'of sampled: every percentage below is a share of THIS');
    row('  running', ofActive(time.running), 'of active: using the CPU');
    if (time.gc > 0 || time.jit > 0) {
        row('    of which GC', ofActive(time.gc), 'of active: lower it by allocating less');
        row('    of which JIT', ofActive(time.jit), 'of active: normal after startup or reload');
    }
    row('  blocked', ofActive(time.blocked), 'of active: a cost. Stuck behind a lock, chunk, future or I/O.');
    row('  unclear', ofActive(time.unclear), 'of active: waiting, and the stacks do not show if work was held up');

    if (idleShare > 0.9) {
        out.push('');
        if (autoScoped) {
            // we already scoped to tick threads. The high idle figure is the
            // per-world tick threads idling on empty or quiet worlds, and it does
            // NOT distort the percentages, which are over active time
            out.push(dim(`  ${pct(idleShare)} idle across the tick threads is expected. Per-world threads idle when`));
            out.push(dim("  their world is quiet. Narrow with --thread 'Server thread' for one thread."));
        } else {
            out.push(dim(`  ${pct(idleShare)} idle is normal for a wall-clock profile: most threads have nothing to do.`));
            out.push(dim('  Use --tick-threads or --thread to narrow what is listed below.'));
        }
    }
    return out;
}

function timeline(analysis: Analysis): string[] {
    const { windows, split } = analysis;
    const withStats = windows.filter((w) => w.stats);
    if (!withStats.length) {
        return [dim('no per-window tick statistics, so there is no timeline')];
    }

    const out: string[] = [bold('Per-minute timeline')];
    const series = (label: string, values: number[], format: (n: number) => string) => {
        const known = values.filter(Number.isFinite);
        if (known.length) {
            out.push(`  ${label.padEnd(8)} ${sparkline(values)}  ${dim(`${format(Math.min(...known))} to ${format(Math.max(...known))}`)}`);
        }
    };

    // 0 means the statistic is missing, or there are no ticks to measure as on a proxy
    series('tps', withStats.map((w) => w.stats?.tps || NaN), (n) => n.toFixed(1));
    series('mspt max', withStats.map((w) => w.stats?.mspt_max || NaN), (n) => `${n.toFixed(0)}ms`);
    series('players', withStats.map((w) => w.stats?.players ?? NaN), (n) => String(Math.round(n)));

    const first = withStats[0];
    const last = withStats[withStats.length - 1];
    if (first && last) out.push(dim(`  ${clock(first.start)} → ${clock(last.start)} UTC`));

    if (split.bad.length) {
        const label = split.bad
            .map((w) => {
                const value = split.metric === 'tps' ? `${w.stats?.tps?.toFixed(1)} tps` : `${w.stats?.mspt_max?.toFixed(0)}ms`;
                return `${clock(w.start)} (${value})`;
            })
            .join(', ');
        out.push('');
        out.push(`  ${red('worst')}: ${label}`);
        out.push(dim(`  ranked by ${split.metric}`));
    } else if (windows.length === 1) {
        out.push(dim('  one minute of data · for a longer view run /spark profiler start --timeout 600'));
    }
    return out;
}

function ownership(analysis: Analysis, classifier: Classifier): string[] {
    const out: string[] = [
        bold('Where the active time goes'),
        dim('Time inside the JDK, netty and unattributed libraries is charged to the code'),
        dim('that called them, so a plugin whose whole cost is a hot HashMap still shows up.'),
    ];
    const width = Math.max(18, ...analysis.ownerShares.map((o) => o.owner.length));
    let accounted = 0;
    for (const { owner, share } of analysis.ownerShares) {
        accounted += share;
        const bar = '█'.repeat(share > 0 ? Math.max(1, Math.round(share * 40)) : 0);
        const tint = classifier.isOurs(owner) ? cyan : dim;
        out.push(`  ${owner.padEnd(width)} ${pct(share).padStart(9)} ${tint(bar)}`);
    }
    out.push('');
    out.push(dim(`  ${analysis.ownerShares.length} owners, nothing truncated. They account for ${pct(accounted)} of active time`));
    if (classifier.ourNames.length) {
        out.push(
            analysis.oursShare < 0.02
                ? dim(`  ${pct(analysis.oursShare)} of active time is in code you own. Most of the work is platform, plugins or JDK`)
                : `  ${bold(pct(analysis.oursShare))} of active time is in code you own`,
        );
    }
    return out;
}

/**
 * Which threads burn the active time. The owner table says which code ran; this
 * says where it ran, and they answer different questions. A packet path spread
 * across a dozen plugins is invisible in the owner table and unmissable here.
 */
function threads(analysis: Analysis, limit = 15): string[] {
    const rows = analysis.threadTimes.filter((t) => t.active > 0);
    const total = rows.reduce((a, t) => a + t.active, 0);
    if (total <= 0) return [];

    const shown = rows.slice(0, limit).filter((t) => t.active / total >= 0.002);
    const out: string[] = [
        bold('Which threads burn it'),
        dim('Active time per thread or pool. "busy" is how much of its sampled time was active,'),
        dim('"blocked" how much of its active time was stuck waiting.'),
    ];

    const names = shown.map((t) => parseThreadLabel(t.name).name);
    const width = Math.max(18, ...names.map((name) => name.length));
    const columns = (name: string, role: string, count: string, share: string, busy: string, blocked: string) =>
        `  ${name.padEnd(width)} ${role.padEnd(7)} ${count.padStart(7)} ${share.padStart(9)} ${busy.padStart(9)} ${blocked.padStart(9)}`;
    out.push(dim(columns('name', 'role', 'threads', 'share', 'busy', 'blocked')));
    shown.forEach((t, i) => {
        const busy = t.total > 0 ? t.active / t.total : 0;
        out.push(columns(names[i]!, t.role, String(t.threadCount), pct(t.active / total), pct(busy), pct(t.blocked / t.active)));
    });

    const rest = rows.length - shown.length;
    if (rest > 0) {
        const restShare = rows.slice(shown.length).reduce((a, t) => a + t.active, 0) / total;
        out.push(dim(`  + ${rest} more, ${pct(restShare)} together`));
    }
    return out;
}

const WAIT_TARGETS: Record<WaitKind, string> = {
    lock: 'for a lock',
    chunk: 'for a chunk',
    future: 'for a result from another thread',
    database: 'on a database',
    network: 'on the network',
    file: 'on a file',
    other: 'on something the stack does not name',
};

/** How a stuck row is described, so waiting never reads as work. Null when running. */
function waitingNote(h: Hotspot): string | null {
    if (h.state === 'running' || h.wait === null) {
        return null;
    }
    const waiting = `waiting ${WAIT_TARGETS[h.wait]}`;
    return h.state === 'unclear' ? `${waiting}, unclear if it held work up` : waiting;
}

/** The line of your own source a row points at. */
function sourceLine(line: number | undefined, source: Hotspot['source']): string[] {
    const found = source.find((entry) => entry.n === line);
    return found ? [`    ${dim(`${found.n}:`)} ${found.text.trim()}`] : [];
}

function hotspot(h: Hotspot, i: number, configured: boolean): string[] {
    const out: string[] = [];

    const title = `${h.title}${h.blame?.viaClosure ? dim(' (in a closure)') : ''}`;
    const waiting = waitingNote(h);
    out.push(`${bold(`${String(i + 1).padStart(2)}. ${title}`)}  ${pct(h.share)} of active${waiting ? yellow(` · ${waiting}`) : ''}`);

    if (h.repoPath) out.push(`    ${cyan(`${h.repoPath}:${h.location?.line ?? '?'}`)}`, ...sourceLine(h.location?.line, h.source));
    // without your source configured there is nothing to map a row to
    else if (configured && h.blame) out.push(dim(`    (no source file indexed for ${h.blame.className})`));
    else if (configured) out.push(dim('    not attributable to your code · platform, plugin or JDK frame'));

    if (h.msPerTick !== null && h.msPerTick > 0.0005) {
        out.push(`    ${bold(ms(h.msPerTick))}/tick${waiting ? ' spent waiting' : ''}`);
    }

    const inner = h.contributors.filter((cb) => cb.frame !== h.title);
    if (inner.length) {
        const shown = inner.slice(0, 3).map((cb) => `${cb.frame} ${pct(cb.share)}`);
        const label = waiting ? 'waiting in' : 'spent in';
        out.push(dim(`    ${label}: ${shown.join(' · ')}${inner.length > 3 ? ` · +${inner.length - 3} more` : ''}`));
    }
    out.push(dim(`    thread: ${h.threads.slice(0, 2).join(', ')}${h.threads.length > 2 ? ` +${h.threads.length - 2}` : ''}`));
    return out;
}

/** Compact one-liner per method, for the micro-optimisation worklist. */
function microRow(h: Hotspot, i: number): string {
    const perTick = h.msPerTick !== null && h.msPerTick > 0 ? `${h.msPerTick.toFixed(3)}ms/t` : '-';
    const waiting = waitingNote(h);
    return (
        `  ${String(i + 1).padStart(3)}. ${pct(h.share).padStart(9)} ${dim(perTick.padStart(10))}  ` +
        `${h.title}${h.repoPath ? dim(` · ${h.repoPath}:${h.location?.line ?? '?'}`) : ''}${waiting ? yellow(` · ${waiting}`) : ''}`
    );
}

/** The verdict and ranked list, then a divider before the measurements behind them. */
function summary(findings: FindingsResult): string[] {
    return [renderProblems(findings), '', dim('─'.repeat(96)), bold('Details')];
}

export function renderSampler(
    analysis: Analysis,
    classifier: Classifier,
    opts: { stacks?: boolean; micro?: boolean; scope?: string; autoScoped?: boolean; findings?: FindingsResult } = {},
): string {
    const out: string[] = [];
    const push = (lines: string[]) => {
        out.push(...lines, '');
    };

    push(header(analysis, opts.scope));
    if (opts.findings) {
        push(summary(opts.findings));
    }
    if (analysis.environment) push(runtime(analysis.environment));
    push(denominator(analysis, opts.autoScoped ?? false));
    push(timeline(analysis));
    push(ownership(analysis, classifier));
    const threadRows = threads(analysis);
    if (threadRows.length) push(threadRows);

    push([
        bold('Hottest overall'),
        dim('Ranked by time across the whole profile. A frame shared by several callers is'),
        dim('split between them, and a method that both ran and waited has a row for each.'),
    ]);
    analysis.hot.forEach((h, i) => push(hotspot(h, i, classifier.ourNames.length > 0)));

    if (opts.micro && analysis.ours.length) {
        push([
            bold(`Micro-optimisation worklist: every method you own (${analysis.ours.length})`),
            dim('Ranked by share of active time, no noise floor.'),
            dim('Most of these are individually negligible; the point is the tail, not any one row.'),
        ]);
        out.push(...analysis.ours.map((h, i) => microRow(h, i)));
        out.push('');
    }

    if (opts.stacks) {
        push([bold('Stacks'), dim('Hottest contributor per row, innermost first.')]);
        for (const h of analysis.hot) {
            out.push(bold(h.title));
            for (const line of h.stack) out.push(dim(`    ${line}`));
            out.push('');
        }
    }

    return out.join('\n');
}

/** One method's allocation row, with the library call it allocates through. */
function allocSite(s: AllocSite, i: number, totalBytes: number): string[] {
    const out: string[] = [];
    const share = totalBytes > 0 ? s.bytes / totalBytes : 0;
    const title = `${s.title}${s.blame.viaClosure ? dim(' (in a closure)') : ''}`;
    out.push(`${bold(`${String(i + 1).padStart(2)}. ${title}`)}  ${bold(bytes(s.bytes))} ${dim(`(${pct(share)} of allocation)`)}`);

    if (s.repoPath) out.push(`    ${cyan(`${s.repoPath}:${s.location?.line ?? '?'}`)}`, ...sourceLine(s.location?.line, s.source));
    else out.push(dim(`    ${s.blame.owner}`));

    if (s.bytesPerTick !== null) out.push(`    ${bold(`${bytes(s.bytesPerTick)}/tick`)}`);

    const via = s.via.filter((v) => v.frame !== s.title);
    if (via.length) {
        const shown = via.slice(0, 3).map((v) => `${v.frame} ${bytes(v.bytes)}`);
        out.push(dim(`    allocates via: ${shown.join(' · ')}${via.length > 3 ? ` · +${via.length - 3} more` : ''}`));
    }
    out.push(dim(`    thread: ${s.threads.slice(0, 2).join(', ')}${s.threads.length > 2 ? ` +${s.threads.length - 2}` : ''}`));

    return out;
}

export function renderAllocation(
    report: AllocReport,
    classifier: Classifier,
    opts: { stacks?: boolean; findings?: FindingsResult } = {},
): string {
    const out: string[] = [];
    const push = (lines: string[]) => out.push(...lines, '');
    const md = report.metadata;
    const pm = md.platform_metadata;

    push([
        bold(`${pm?.brand ?? pm?.name ?? 'unknown platform'} ${pm?.version ?? ''}${pm?.minecraft_version ? ` (MC ${pm.minecraft_version})` : ''}`.trim()),
        dim(`allocation profile · ${report.windowCount} window(s) · ${report.threadCount} threads · ${md.sampler_engine ?? 'JAVA'} engine`),
        ...slowTicksOnly(md),
    ]);
    if (opts.findings) {
        push(summary(opts.findings));
    }

    const rate =
        report.bytesPerSecond !== null && report.durationMs !== null
            ? [`  ${bold('per second')}      ${bold(`${bytes(report.bytesPerSecond)}/s`)} ${dim(`· over ${interval(report.durationMs)}`)}`]
            : [];
    push([
        bold('How much is being allocated'),
        `  total sampled   ${bold(bytes(report.totalBytes))}${report.bytesPerTick !== null ? dim(` over ${report.ticks?.toLocaleString()} ticks`) : ''}`,
        ...rate,
        ...(report.bytesPerTick !== null ? [`  ${bold('per tick')}        ${bold(bytes(report.bytesPerTick))} ${dim('· allocation rate is GC pressure; lower it and GC pauses shrink')}`] : []),
        dim('  Bytes here are objects allocated, not live heap. Allocation rate drives young-gen'),
        dim('  GC frequency, so the cure for GC pauses is almost always allocating less, not tuning.'),
    ]);

    const ownerLines = [bold('Where the allocation originates')];
    for (const { owner, bytes: b, share } of report.ownerBytes.slice(0, 10)) {
        if (share < 0.005) continue;
        const bar = '█'.repeat(Math.max(1, Math.round(share * 40)));
        const tint = classifier.isOurs(owner) ? cyan : dim;
        ownerLines.push(`  ${owner.padEnd(18)} ${pct(share).padStart(9)}  ${bytes(b).padStart(9)}  ${tint(bar)}`);
    }
    if (classifier.ourNames.length) {
        ownerLines.push('');
        ownerLines.push(
            report.oursShare < 0.02
                ? dim(`  ${pct(report.oursShare)} of allocation is in code you own. Most of it is platform, plugins or JDK`)
                : `  ${bold(pct(report.oursShare))} of allocation is in code you own`,
        );
    }
    push(ownerLines);

    if (report.sites.length && report.attribution === 'owned') {
        push([
            bold(`Your allocation hotspots, ranked by bytes allocated (${report.sites.length})`),
            dim('Each byte is attributed to the nearest method you own on its own call stack, so'),
            dim('the JVM allocation stubs roll up into the code that drove them.'),
        ]);
        report.sites.forEach((s, i) => push(allocSite(s, i, report.totalBytes)));
    } else if (report.sites.length) {
        push([
            bold(`Top allocators, best effort (${report.sites.length})`),
            dim('The nearest plugin, application or library method on each allocation stack.'),
            dim('Optional: if you have the source of one, a config.json maps its rows to file and line.'),
        ]);
        report.sites.forEach((s, i) => push(allocSite(s, i, report.totalBytes)));
    } else {
        push([bold('Allocation hotspots'), dim('no application frame found on any allocation stack · it is all JVM/JDK plumbing')]);
    }

    if (opts.stacks) {
        push([bold('Stacks'), dim('Biggest-allocating stack per hotspot, innermost first.')]);
        for (const s of report.sites) {
            out.push(bold(s.title));
            for (const line of s.stack) out.push(dim(`    ${line}`));
            out.push('');
        }
    }

    return out.join('\n');
}

export function renderScan(report: import('../source/scan.ts').ScanReport): string {
    const out: string[] = [];
    const push = (lines: string[]) => out.push(...lines, '');

    push([
        bold('Static source scan'),
        dim(`read ${report.filesScanned} files across ${report.codebases.join(', ') || '(no codebases)'} · ${report.ruleCount} rules with source patterns · packs: ${report.packs.join(', ')}`),
        yellow('These are places a catalogued anti-pattern appears in the code, not proof any is'),
        dim('hot. Cross-reference the top ones against a profile; a match in cold code is fine.'),
    ]);

    if (!report.filesScanned) {
        push([red('No source files read. Check "path", "sourceRoots" and "extensions" in your config.json.')]);
        return out.join('\n');
    }
    if (!report.results.length) {
        push([bold('Clean'), dim('no catalogued source pattern matched. Either the codebase is tidy or the packs need widening.')]);
        return out.join('\n');
    }

    for (const r of report.results) {
        const tags = dim(r.rule.tags.join('/'));
        const more = r.totalMatches > r.matches.length ? dim(` (showing ${r.matches.length} of ${r.totalMatches})`) : '';
        push([
            `${yellow('○')} ${bold(r.rule.title)}  ${tags}  ${bold(`${r.totalMatches}`)} ${dim(`match${r.totalMatches === 1 ? '' : 'es'} in ${r.fileCount} file${r.fileCount === 1 ? '' : 's'}`)}${more}`,
            labeled('    ', 'why ', r.rule.why),
            ...(r.rule.fixes.developer ? [labeled('    ', 'developer ', r.rule.fixes.developer)] : []),
            ...(r.rule.fixes.owner ? [labeled('    ', 'owner ', r.rule.fixes.owner)] : []),
            ...(r.rule.origin.builtIn ? [] : [dim(`    rule from ${r.rule.origin.name}, not checked by spark-reader`)]),
            ...r.matches.map((m) => `    ${cyan(`${m.repoPath}:${m.line}`)}  ${dim(m.text.length > 100 ? `${m.text.slice(0, 100)}…` : m.text)}`),
        ]);
    }

    const total = report.results.reduce((a, r) => a + r.totalMatches, 0);
    const supNote = report.suppressed ? ` · ${report.suppressed} silenced by spark-reader:ignore` : '';
    push([dim(`${total} total matches across ${report.results.length} rules${supNote}. Run a profile to see which of these actually ran hot.`)]);
    return out.join('\n');
}

export function renderHeap(report: HeapReport, classifier: Classifier, limit = 25): string {
    const out: string[] = [];
    out.push(bold(`Heap dump${report.generated ? ` · ${report.generated.toISOString()}` : ''}`));
    out.push(dim(`${bytes(report.totalSize)} across ${report.totalInstances.toLocaleString()} instances in ${report.rows.length} types`));
    out.push('');
    out.push(dim("spark's heap format is a flat class histogram with no reference graph, so nothing here"));
    out.push(dim('proves a leak. It shows what is large. Retention has to be argued from the code.'));
    out.push('');

    out.push(bold('By owner'));
    for (const g of byOwner(report)) {
        if (g.share < 0.005) continue;
        const tint = classifier.isOurs(g.owner) ? cyan : dim;
        out.push(
            `  ${g.owner.padEnd(18)} ${pct(g.share).padStart(8)}  ${bytes(g.size).padStart(9)}  ${tint('█'.repeat(Math.max(1, Math.round(g.share * 40))))}`,
        );
    }
    out.push('');

    if (report.suspects.length) {
        out.push(bold('Worth a look'));
        for (const { row, reason } of report.suspects.slice(0, 10)) {
            out.push(`  ${red('●')} ${bold(row.type)}`);
            out.push(`    ${bytes(row.size)} · ${row.instances.toLocaleString()} instances · ${bytes(row.avgSize)} avg`);
            out.push(`    ${reason}`);
            out.push('');
        }
    }

    if (report.ours.length) {
        out.push(bold('Your types by shallow size'));
        for (const row of report.ours.slice(0, limit)) {
            out.push(`  ${bytes(row.size).padStart(9)}  ${String(row.instances).padStart(9)}  ${pct(row.share).padStart(8)}  ${row.type}`);
        }
        out.push('');
    } else if (classifier.ourNames.length) {
        out.push(yellow('No types from your configured packages in the histogram.'));
        out.push(dim('Script classes usually hold their data in framework collections, so the bytes'));
        out.push(dim('land under java.util.* rather than under your class names.'));
        out.push('');
    }

    out.push(bold('Largest types overall'));
    for (const row of report.rows.slice(0, limit)) {
        const tint = classifier.isOurs(row.owner) ? cyan : (s: string) => s;
        out.push(`  ${bytes(row.size).padStart(9)}  ${String(row.instances).padStart(9)}  ${pct(row.share).padStart(8)}  ${tint(row.type)}`);
    }

    return out.join('\n');
}
