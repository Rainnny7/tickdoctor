/**
 * Prints the advice on Java's startup flags.
 *
 * @author Braydon (Rainnny)
 */
import type { Environment } from '../core/runtime/environment.ts';
import type { FlagAdvice } from '../core/runtime/flags.ts';
import { bold, bytes, cyan, dim, red, wrap, yellow } from './style.ts';

/** `wholeLine` says that `env` holds all startup arguments, and not only the flags that are safe to show. */
export function renderFlags(advice: FlagAdvice, env: Environment, wholeLine: boolean): string {
    const out: string[] = [];
    const push = (lines: string[]) => out.push(...lines, '');

    push([
        bold('JVM flags'),
        dim('Derived from this report. Every recommendation names the number behind it, and'),
        dim('a check with no evidence in the report prints nothing at all.'),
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
            dim('No check found evidence in this report for a different flag. Only flags for memory'),
            dim('and the garbage collector are checked, and only against what this report shows.'),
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

    // without a change the line would only repeat what is running
    if (advice.changes.some((change) => change.applied)) {
        push([
            bold(wholeLine ? 'Recommended command line' : 'Recommended memory and collector flags'),
            ...(wholeLine ? [
                dim('Your line with the applied changes above folded in. Everything unrelated is kept.'),
                yellow('It repeats your startup arguments. Check it for passwords before you share it.'),
            ] : [
                dim('Your flags with the applied changes above folded in. Keep the other arguments of your'),
                dim('command line, which are not shown here. --include-private shows the whole line.'),
            ]),
            dim('Change one thing at a time and record again, so that you see which change helped.'),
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
